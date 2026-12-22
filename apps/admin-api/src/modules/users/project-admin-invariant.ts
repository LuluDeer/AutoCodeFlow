import { EntityManager, In } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { ProjectMember } from "../project/entities/project-member.entity";
import { User } from "./entities/user.entity";

/**
 * R33-C1：删除用户 / 离职或停用账号前，守住「每个项目至少一名有效 admin」。
 *
 * 有效 admin = project_members.role = 'admin' 且 users.isActive = true —— 账号
 * 停用后成员行还在，但已无法登录，不能再算项目的可用管理员。旁路现场：
 *   · UsersService.remove 会无条件 delete({ userId }) 清掉其全部项目成员行；
 *   · UserOffboardingService.offboard 只把 users.isActive 置 false，成员行保留；
 *   · UsersService.update({ isActive: false }) 同样只停用账号、不动成员行。
 * 三条路径此前都只守平台级「最后一名 ADMIN」，不查项目级 admin。
 *
 * 并发口径（与 ProjectAccessService.withMemberWriteLock 相同）：在调用方的事务
 * 内，对目标用户担任 admin 的每个项目，按 projectId 升序、每项目内按 id 升序
 * `SELECT ... FOR UPDATE` 锁住该项目的全部 admin 行，锁后再数「活跃 admin」。
 * 两条路径锁的是同一批行、同一顺序 ⇒ 互相串行化，两个并发请求里后到者会看到
 * 已提交的结果（count=1）而被 409 拒绝；不同项目的多项目锁也按 projectId 定序，
 * 避免与只锁单个项目的成员写路径构成环。
 *
 * 注意：
 *  - 必须在事务的 manager 上调用；脱离事务时 FOR UPDATE 锁随语句结束即释放，
 *    起不到串行化作用。
 *  - 目标用户已停用（isActive === false）时不是有效 admin：删除 / 重复离职不会
 *    减少任何项目的有效 admin，直接放行（保持重复离职幂等）。
 *  - 只统计 users 表中存在且 isActive = true 的 admin 行；已停用账号的 admin
 *    成员行不算「有效 admin」（否则一个停用的旧 admin 会掩盖最后一个可用 admin
 *    的丢失）。
 */
export async function assertNotLastActiveProjectAdmin(
  manager: EntityManager,
  userId: number,
  targetIsActive: boolean | undefined,
): Promise<void> {
  if (targetIsActive === false) return;

  const members = manager.getRepository(ProjectMember);
  const candidates = await members.find({
    where: { userId, role: "admin" },
  });
  if (!Array.isArray(candidates) || candidates.length === 0) return;

  const projectIds = Array.from(
    new Set(candidates.map((row) => row.projectId)),
  ).sort();

  const users = manager.getRepository(User);
  for (const projectId of projectIds) {
    // 与 ProjectAccessService.withMemberWriteLock 完全同款的行锁：该项目全部
    // admin 行，按 id 升序。锁住后本事务内读到的 admin 集合不再被并发的成员
    // 写路径（removeMember/updateMember/addMember）改动。
    const lockedAdmins = await members
      .createQueryBuilder("m")
      .setLock("pessimistic_write")
      .where("m.projectId = :projectId", { projectId })
      .andWhere("m.role = :role", { role: "admin" })
      .orderBy("m.id", "ASC")
      .getMany();

    // 锁后重读的结果里没有目标用户 ⇒ 并发的降级/移除已先生效，本次动作不再
    // 会让这个项目失去 admin，跳过该项目。
    if (!lockedAdmins.some((row) => row.userId === userId)) continue;

    const adminUserIds = lockedAdmins.map((row) => row.userId);
    const activeAdmins = await users.find({
      where: { id: In(adminUserIds), isActive: true },
    });
    if (activeAdmins.length <= 1) {
      throw new AppError(ErrorCode.PROJECT_LAST_ADMIN, { userId, projectId });
    }
  }
}
