import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, UpdateResult } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { AgentThread } from "../employee/entities/agent-thread.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { Node } from "../node/entities/node.entity";
import { UserCredential } from "../user-credentials/entities/user-credential.entity";
import { AppAuthorization } from "../app-authorizations/entities/app-authorization.entity";
import { ApiKey } from "../api-keys/entities/api-key.entity";
import { ImIdentity } from "../im-identity/entities/im-identity.entity";
import {
  OffboardUserDto,
  UserOffboardResponseDto,
} from "./dto/offboard-user.dto";
import { User, UserRole } from "./entities/user.entity";
import { assertNotLastActiveProjectAdmin } from "./project-admin-invariant";
import { UserOffboardingReport } from "./offboarding/entities/user-offboarding-report.entity";
import type { OffboardingReportSummary } from "./offboarding/entities/user-offboarding-report.entity";

/**
 * 员工离职治理 v1（R346）· 软离职事务；R40-S11 补齐凭据/授权/Key/IM 回收面。
 *
 * 一次离职由八类写入组成：账号停用（isActive=false + sessionVersion+1）、
 * 全部 active 员工授权撤销、personal 在线/离线节点转 orphaned、active/idle
 * 员工线程关闭，外加 R40-S11 补齐的用户级凭据撤销、第三方应用同意行撤销、
 * API Key 撤销、IM 绑定解除（硬删）。所有写入必须在**同一事务**内完成，
 * 任何一步失败都不得留下半离职状态。
 *
 * 交接报告 `user_offboarding_reports` 在事务内落库：回收动作全部提交后报告才
 * 存在；任何一步失败整事务回滚，不会留下半截离职 + completed 报告的漂移。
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

        // 5. 用户级凭据（R39 user_credentials）：只撤销未撤行；version +1 使
        // 派生票据/缓存据 version 失效，与凭据 service 撤销语义同口径。
        const creds = manager.getRepository(UserCredential);
        const credUpdate = await creds
          .createQueryBuilder()
          .update()
          .set({
            revokedAt: () => "now()",
            revokeReason: "user offboarded",
            version: () => '"version" + 1',
            updatedAt: () => "now()",
          })
          .where('"userId" = :userId', { userId })
          .andWhere('"revokedAt" IS NULL')
          .returning("id")
          .execute();

        // 6. 第三方应用同意行（app_authorizations）：撤同意即阻断后续 refresh；
        // 同时清空在途令牌影子（select:false 列，更新面照写）。S10 的 refresh
        // token 行不在本切片处理——同意行撤销后 refresh 无有效同意可换。
        const authz = manager.getRepository(AppAuthorization);
        const authzUpdate = await authz
          .createQueryBuilder()
          .update()
          .set({
            revokedAt: () => "now()",
            accessTokenHash: null,
            accessTokenExpiresAt: null,
            updatedAt: () => "now()",
          })
          .where('"userId" = :userId', { userId })
          .andWhere('"revokedAt" IS NULL')
          .returning("id")
          .execute();

        // 7. API Key（api_keys）：只撤该用户名下仍有效行。system/agent 主体
        // 按各自归属主体存储，`userId` 精确匹配天然不命中，不会误撤 executor
        // 或全局共享 key。
        const keys = manager.getRepository(ApiKey);
        const keyUpdate = await keys
          .createQueryBuilder()
          .update()
          .set({ revokedAt: () => "now()" })
          .where('"userId" = :userId', { userId })
          .andWhere('"revokedAt" IS NULL')
          .returning("id")
          .execute();

        // 8. IM 绑定（im_identities）：该表无软撤销列，消费方按
        // (platform, imSenderId) 查行；硬删绑定映射可确保后续 IM 入口立即
        // 查不到、无法冒充已离职用户发起任务。无其他表外键引用本表（已核 DDL）。
        const ims = manager.getRepository(ImIdentity);
        const imDelete = await ims
          .createQueryBuilder()
          .delete()
          .where('"platformUserId" = :userId', { userId })
          .execute();

        const summary: OffboardingReportSummary = {
          disabledUser: deactivated,
          revokedEmployeeGrants: this.affectedRows(grantUpdate),
          orphanedPersonalNodes: this.affectedRows(nodeUpdate),
          closedThreads: this.affectedRows(threadUpdate),
          revokedCredentials: this.affectedRows(credUpdate),
          revokedAppAuthorizations: this.affectedRows(authzUpdate),
          revokedApiKeys: this.affectedRows(keyUpdate),
          removedImIdentities: imDelete.affected ?? 0,
          warnings: this.buildWarnings(
            deactivated,
            this.affectedRows(nodeUpdate),
          ),
        };

        // 报告与回收动作同事务提交；报告落库失败视为离职失败，整事务回滚。
        // 直接在事务 manager 上取报告仓储落库，不额外注入报告 service（保持
        // 既有装配面向后兼容）。
        const reportRepo = manager.getRepository(UserOffboardingReport);
        const savedReport = await reportRepo.save(
          reportRepo.create({
            targetUserId: userId,
            operatorUserId: actor.id,
            status: "completed",
            summary,
          }),
        );

        return {
          userId,
          deactivated,
          grantsRevoked: summary.revokedEmployeeGrants,
          nodesOrphaned: summary.orphanedPersonalNodes,
          threadsClosed: summary.closedThreads,
          reportId: savedReport.id,
          summary,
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
   * 人工跟进项（稳定 token，前端按 locale 翻译渲染）。只列需要人工处理或
   * 非终态的事项；已自动撤销/解除的凭据、授权、Key、IM 绑定不进 warnings。
   */
  private buildWarnings(deactivated: boolean, orphanedNodes: number): string[] {
    const warnings: string[] = [];
    if (!deactivated) {
      warnings.push("offboarding.warning.accountAlreadyInactive");
    }
    if (orphanedNodes > 0) {
      warnings.push("offboarding.warning.nodesOrphaned");
    }
    return warnings;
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
          revokedCredentials: result.summary?.revokedCredentials ?? 0,
          revokedAppAuthorizations:
            result.summary?.revokedAppAuthorizations ?? 0,
          revokedApiKeys: result.summary?.revokedApiKeys ?? 0,
          removedImIdentities: result.summary?.removedImIdentities ?? 0,
          reportId: result.reportId ?? null,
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
