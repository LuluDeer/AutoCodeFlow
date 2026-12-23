import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, UpdateResult } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { AgentThread } from "../employee/entities/agent-thread.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { Node } from "../node/entities/node.entity";
import {
  OffboardUserDto,
  UserOffboardResponseDto,
} from "./dto/offboard-user.dto";
import { User, UserRole } from "./entities/user.entity";
import { assertNotLastActiveProjectAdmin } from "./project-admin-invariant";

/**
 * 员工离职治理 v1（R346）· 软离职事务。
 *
 * 一次离职由四类写入组成：账号停用（isActive=false + sessionVersion+1）、
 * 全部 active 员工授权撤销、personal 在线/离线节点转 orphaned、active/idle
 * 员工线程关闭。四类写入必须在**同一事务**内完成，任何一步失败都不得留下
 * 半离职状态。
 *
 * 审计 `user.offboard` 刻意放在**事务提交之后** best-effort 写：审计行本身
 * 不是业务副作用，写失败只 warn，不回滚已经完成的离职（与仓内既有
 * employee-grant 审计同姿态）。detail 只放计数与 reason，不含密码/令牌。
 */
@Injectable()
export class UserOffboardingService {
  private readonly logger = new Logger(UserOffboardingService.name);

  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly audit: AuditService,
  ) {}

  async offboard(
    userId: number,
    actor: Pick<AuthUser, "id" | "username">,
    dto?: OffboardUserDto,
  ): Promise<UserOffboardResponseDto> {
    const result = await this.usersRepository.manager.transaction(
      async (manager) => {
        const users = manager.getRepository(User);
        const target = await users.findOne({ where: { id: userId } });
        if (!target) throw new AppError("USER_ID_NOT_FOUND", { id: userId });
        if (actor.id === userId) {
          throw new AppError("USER_SELF_OFFBOARD_FORBIDDEN");
        }

        // R33-C1：守卫用的 isActive 取「拿到行锁后」的最新值（锁前的读可能被
        // 并发启用/停用改过：读到已停用会跳过守卫，而锁到时其实已启用）。
        let targetIsActive = target.isActive;
        // 与 remove/update 同款并发姿态：判定与写在同一事务内，并对管理员
        // 行集合 SELECT ... FOR UPDATE；两个并发离职请求下，后到者会在锁上
        // 等待并看到 count=1，从而拒绝（READ COMMITTED 下纯 count 会双过）。
        if (target.role === UserRole.ADMIN) {
          const admins = await users
            .createQueryBuilder("u")
            .setLock("pessimistic_write")
            .where("u.role = :role", { role: UserRole.ADMIN })
            .getMany();
          if (admins.length <= 1) {
            throw new AppError("USER_LAST_ADMIN_CANNOT_OFFBOARD");
          }
          targetIsActive =
            admins.find((admin) => admin.id === userId)?.isActive ??
            targetIsActive;
        } else {
          // R33-C1 锁序：平台 admin 已由上面的全量 admin 行 FOR UPDATE 覆盖
          // 目标行；非平台 admin 先显式锁目标用户行，再进项目 admin 行锁
          // （users → project_members，与 remove / update 停用同一顺序）。
          const lockedTarget = await users.findOne({
            where: { id: userId },
            lock: { mode: "pessimistic_write" },
          });
          if (!lockedTarget) {
            throw new AppError("USER_ID_NOT_FOUND", { id: userId });
          }
          targetIsActive = lockedTarget.isActive;
        }

        // R33-C1: 离职 = 停用账号（isActive=false），成员行保留。若该用户是某项目
        // 唯一「有效 admin」，停用会让项目失去最后一名可用管理员 → 409
        // PROJECT_LAST_ADMIN；与四类写同一事务、先锁项目 admin 行再判定。
        await assertNotLastActiveProjectAdmin(manager, userId, targetIsActive);

        // 1. 账号停用：条件 UPDATE，只有仍处于启用态才写并 bump 会话版本。
        // 已禁用账号不重复 bump——重复离职必须真正幂等（sessionVersion 不变）。
        let deactivated = false;
        if (targetIsActive) {
          const userUpdate = await users
            .createQueryBuilder()
            .update()
            .set({
              isActive: false,
              sessionVersion: () => '"sessionVersion" + 1',
              updatedAt: () => "now()",
            })
            .where("id = :id", { id: userId })
            .andWhere("isActive = true")
            .returning("id")
            .execute();
          deactivated = this.affectedRows(userUpdate) > 0;
        }

        // 2. 员工授权：只撤销 active 行；system 行 user_id=NULL 天然不命中。
        const grants = manager.getRepository(EmployeeGrant);
        const grantUpdate = await grants
          .createQueryBuilder()
          .update()
          .set({
            status: "revoked",
            revokedAt: () => "now()",
            updatedAt: () => "now()",
          })
          .where("user_id = :userId", { userId })
          .andWhere("status = 'active'")
          .returning("id")
          .execute();

        // 3. 节点：只处理 personal 的 online/offline；shared 不因单个使用者
        // 离职而停用（与 users.remove 同口径），已 orphaned/revoked 也不动。
        const nodes = manager.getRepository(Node);
        const nodeUpdate = await nodes
          .createQueryBuilder()
          .update()
          .set({ status: "orphaned", updatedAt: () => "now()" })
          .where("owner_user_id = :userId", { userId })
          .andWhere("capability_profile = 'personal'")
          .andWhere("status IN ('online', 'offline')")
          .returning("id")
          .execute();

        // 4. 员工线程：只关闭该用户的 active/idle 线程；system 线程
        // user_id=NULL 不命中，closed 线程保持不变。
        const threads = manager.getRepository(AgentThread);
        const threadUpdate = await threads
          .createQueryBuilder()
          .update()
          .set({
            status: "closed",
            closedAt: () => "now()",
            updatedAt: () => "now()",
          })
          .where("user_id = :userId", { userId })
          .andWhere("status IN ('active', 'idle')")
          .returning("id")
          .execute();

        return {
          userId,
          deactivated,
          grantsRevoked: this.affectedRows(grantUpdate),
          nodesOrphaned: this.affectedRows(nodeUpdate),
          threadsClosed: this.affectedRows(threadUpdate),
        } satisfies UserOffboardResponseDto;
      },
    );

    await this.writeAudit(userId, actor, dto, result);
    return result;
  }

  /** `RETURNING id` 的行数即本次真实影响数；退化时回落到 affected。 */
  private affectedRows(result: UpdateResult): number {
    if (Array.isArray(result.raw)) return result.raw.length;
    return result.affected ?? 0;
  }

  /**
   * 事务提交后的 best-effort 审计：失败只 warn，不影响已完成的离职。
   * detail 的键集合与顺序按冻结契约（§2.1 A-2），reason 缺省记 null。
   */
  private async writeAudit(
    userId: number,
    actor: Pick<AuthUser, "id" | "username">,
    dto: OffboardUserDto | undefined,
    result: UserOffboardResponseDto,
  ): Promise<void> {
    try {
      await this.audit.log({
        userId: actor.id,
        username: actor.username,
        action: "user.offboard",
        resource: "user",
        resourceId: String(userId),
        detail: {
          deactivated: result.deactivated,
          grantsRevoked: result.grantsRevoked,
          nodesOrphaned: result.nodesOrphaned,
          threadsClosed: result.threadsClosed,
          reason: dto?.reason ?? null,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for user.offboard (user #${userId}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
