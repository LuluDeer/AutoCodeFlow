import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, Repository } from "typeorm";
import {
  ProjectMember,
  ProjectRole,
  PROJECT_ROLE_RANK,
  isProjectRole,
} from "./entities/project-member.entity";
import { DEFAULT_PROJECT_ID, Project } from "./project.entity";
// R32-A5（轴1/轴3）：成员授予前校验目标用户存在（project_members.userId 无 FK）。
import { UsersService } from "../users/users.service";
// R33-C1：「有效 admin」= role='admin' 且 users.isActive=true。需要联查 users
// 表时直接用实体（事务 manager 上的仓储），不新增 users↔project 构造注入。
import { User } from "../users/entities/user.entity";
// LANG-ERR-01（后端错误码化）：用户面抛出统一走 AppError（带稳定码，前端按
// 用户语言渲染）。AppError 按状态码挂到对应内置异常原型上，故既有按异常类
// 断言的 spec 不受影响。
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";

/**
 * AUTH-02（项目级角色细化）：项目成员管理与角色判定。
 *
 * 关键约定（ADR-013）：
 * - **只放行、不收紧**：本服务只在既有守卫（NF-03 属主守卫 / 执行类写面）
 *   的「拒绝分支」上追加一次项目角色判定。没有成员行或本服务未被注入时，
 *   行为与 AUTH-02 之前逐字节一致。
 * - 未分配 projectId 的资源按默认项目判定（AUTH-01「未分配 = 默认项目」）。
 * - 查询失败**按调用方姿态分流**（R32-B1 修正，旧版是"一律 fail-open"）：
 *   · 读面（`hasProjectRole` / `listRolesForUser` / 项目元信息）：仍然 fail-open
 *     记 warn、「按无成员处理」——权限表抖动不该让列表接口 500；
 *   · 执行类写面（trigger / pause / resume / rollback）：判定不可用是一个**故障**
 *     而不是"没有权限"，由 `TaskService.assertCanOperate` 消费
 *     `resolveRoleState` 的 `unavailable` 分支后 fail-closed（503
 *     `PROJECT_ROLE_UNAVAILABLE`）。
 *   旧版把两者都折成「非成员」，于是故障窗口里执行类写面的 viewer 拒绝**不会触发**，
 *   权限检查退化成"谁都能做"（R32-A5 登记）。两种语义从此在类型上分开：
 *   `resolveRole`（`ProjectRole | null`，二态，读面）/ `resolveRoleState`
 *   （`ProjectRoleResolution`，三态，写面）。
 */
/**
 * R32-B1：**角色判定的三态**（不是二态）。
 *
 * 缺陷成因就是「两种语义共用一个 null」：`resolveRole` 的返回类型
 * `ProjectRole | null` 里，null 同时表示「查到了，确实没有成员行」与「查询失败，
 * 判定没做完」。执行类写面（`TaskService.assertCanOperate`）只识别前者代表的
 * 「宽松放行」语义，于是把后者也一并放行了——数据库抖动的那十几秒里，权限检查
 * 变成「谁都能做」。把两种语义**在类型上分开**，任何调用点都必须显式回答
 * 「`unavailable` 怎么办」，这个 bug 才无法在下一个调用点复现。
 *
 * - `role`：判定成功且存在成员行；
 * - `none`：判定成功，但该用户在这个项目里没有成员行（"非成员"，合法答案）；
 * - `unavailable`：判定**没做完**（查询抛错）。这不是一个授权结论，而是一个故障，
 *   调用方必须自己决定降级姿态——读面宽容、执行类写面 fail-closed（503）。
 */
export type ProjectRoleResolution =
  | { readonly status: "role"; readonly role: ProjectRole }
  | { readonly status: "none" }
  | { readonly status: "unavailable" };

/**
 * P2-2: PG 外键冲突（23503）判定——addMember 的 INSERT 撞
 * fk_project_members_project（目标项目不存在/被并发删除）时据此归因 404。
 * 只认 driver 层的 code，不做错误消息匹配（防 PG 文案/版本漂移；与
 * users.service.isUniqueViolation 同款两处都看）。
 */
function isForeignKeyViolation(e: unknown): boolean {
  const err = e as
    { code?: unknown; driverError?: { code?: unknown } } | null | undefined;
  const code = err?.code ?? err?.driverError?.code;
  return code === "23503";
}

/**
 * R32-C1：项目 admin 行锁的运行时判据（真 TypeORM repo 必提供，内存替身通常没有）。
 * 有 manager.transaction 才走「锁 → 计数 → 写」的原子路径；否则退回无锁 count 检查。
 */
function hasTransactionalRepo(
  repo: Repository<ProjectMember>,
): repo is Repository<ProjectMember> & { manager: EntityManager } {
  const manager = (repo as { manager?: EntityManager }).manager;
  return (
    !!manager &&
    typeof (manager as { transaction?: unknown }).transaction === "function" &&
    typeof (manager as { getRepository?: unknown }).getRepository === "function"
  );
}

export interface ProjectMemberView {
  id: string;
  projectId: string;
  userId: number;
  role: ProjectRole;
  createdAt: Date;
  /**
   * 成员身份补全（2026-10-23）：`project_members` 只存 userId，列表若只回主键，
   * 管理台就只能显示「用户 1」。这里在服务端补上 username/email/isActive。
   *
   * 三态语义，别合并：
   *   · 有值 → 该用户当前的身份；
   *   · `null` → 查过了，用户已不存在（`project_members.userId` 无 FK，删用户
   *     后可能残留）——界面应显示「用户 #N（已删除）」这类**如实**文案；
   *   · 字段**缺席**（undefined）→ 身份补全不可用（usersService 未接线，或补全
   *     查询失败），此时退回只显示 `#N`，绝不编造用户名。
   */
  username?: string | null;
  email?: string | null;
  /** 属主账号是否启用（禁用账号的成员行仍存在，但已无法登录）。 */
  userActive?: boolean | null;
}

@Injectable()
export class ProjectAccessService {
  private readonly logger = new Logger(ProjectAccessService.name);

  constructor(
    @InjectRepository(ProjectMember)
    private readonly repo: Repository<ProjectMember>,
    // R32-A5（轴1/轴3）：成员授予前的目标用户存在性校验。@Optional + 置尾——
    // 既有单测/极简装配（new ProjectAccessService(repo)）不破，缺席时跳过校验
    // （与 AUTH-02 之前逐字节一致）。
    @Optional()
    private readonly usersService?: UsersService | null,
    // P2-2（2026-10-25 审计）：成员授予前的目标项目存在性预检。@Optional 同
    // usersService——极简装配不破，缺席时由 addMember catch 层的 23503 归因
    // 兜底。projects.module 的 forFeature 已含 Project，零装配改动。
    @Optional()
    @InjectRepository(Project)
    private readonly projectRepo?: Repository<Project> | null,
  ) {}

  /**
   * R32-B1：判定三态的唯一实现（`resolveRole` 是它的二态折叠，见下）。
   *
   * 与旧 `resolveRole` 的差异**只有一处**：catch 分支不再把故障折成「非成员」，
   * 而是原样标成 `unavailable` 交还调用方。日志文案逐字保留（既有
   * `project-access.service.spec.ts` 以子串 `resolveRole failed` 钉住它，
   * 且该 warn 是判定不可用时的唯一现场证据——不能因为「上层会 503」就不记）。
   */
  async resolveRoleState(
    userId: number | null | undefined,
    projectId?: string | null,
  ): Promise<ProjectRoleResolution> {
    if (userId == null) return { status: "none" };
    const pid = projectId ?? DEFAULT_PROJECT_ID;
    try {
      const row = await this.repo.findOne({
        where: { projectId: pid, userId },
      });
      // 保留 `row?.role ?? null` 的逐字节语义：脏数据（如 "superuser"）仍以
      // `role` 形态交出去，由 hasProjectRole 的 isProjectRole 校验拒绝，
      // 不在这里替调用方把它悄悄折成"非成员"。
      const role = row?.role;
      if (role === null || role === undefined) return { status: "none" };
      return { status: "role", role };
    } catch (e: unknown) {
      this.logger.warn(
        `[project-access] resolveRole failed (treated as non-member): ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      return { status: "unavailable" };
    }
  }

  /**
   * 项目内角色；非成员返回 null（ADMIN 主体由调用方先行短路）。
   *
   * R32-B1：**签名与语义逐字节不变**——读面（`hasProjectRole` /
   * `listRolesForUser` / `projects.controller` 的项目元信息）依赖这条
   * 「判定失败 → null → 上层按非成员处理」的宽容姿态：权限表抖动不应该让
   * 列表接口 500。写面的 fail-closed 由 `resolveRoleState` 的
   * `unavailable` 分支承担，不在这里改。
   */
  async resolveRole(
    userId: number | null | undefined,
    projectId?: string | null,
  ): Promise<ProjectRole | null> {
    const state = await this.resolveRoleState(userId, projectId);
    return state.status === "role" ? state.role : null;
  }

  /**
   * 是否达到 `minRole` 档位（viewer < editor < admin）。
   * 非成员 / 非法角色 / 查询失败 → false。
   */
  async hasProjectRole(
    userId: number | null | undefined,
    projectId: string | null | undefined,
    minRole: ProjectRole,
  ): Promise<boolean> {
    const role = await this.resolveRole(userId, projectId);
    if (!role || !isProjectRole(role)) return false;
    return PROJECT_ROLE_RANK[role] >= PROJECT_ROLE_RANK[minRole];
  }

  /** 该用户在哪些项目上具备角色（供列表过滤/「我的项目」）。 */
  async listRolesForUser(userId: number): Promise<ProjectMemberView[]> {
    try {
      const rows = await this.repo.find({ where: { userId } });
      return rows.map((r) => this.toView(r));
    } catch (e: unknown) {
      this.logger.warn(
        `[project-access] listRolesForUser failed: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      return [];
    }
  }

  async listMembers(projectId: string): Promise<ProjectMemberView[]> {
    const rows = await this.repo.find({
      where: { projectId },
      order: { createdAt: "ASC" },
    });
    const views = rows.map((r) => this.toView(r));
    return this.enrichIdentities(views);
  }

  /**
   * 批量补全成员身份（username / email / isActive）。
   *
   * 失败姿态：**补全失败不能让成员列表整页 500**——它是展示增强，不是授权判定。
   * 故 catch 后记 warn 并原样返回（字段缺席 = 前端退回显示 `#N`），与
   * `listRolesForUser` 的读面 fail-open 同口径。
   *
   * usersService 缺席（既有极简单测装配）时直接返回，行为与改动前逐字节一致。
   */
  private async enrichIdentities(
    views: ProjectMemberView[],
  ): Promise<ProjectMemberView[]> {
    if (!this.usersService || views.length === 0) return views;
    let byId: Map<
      number,
      { username: string; email: string; isActive: boolean }
    >;
    try {
      byId = await this.usersService.findIdentitiesByIds(
        views.map((v) => v.userId),
      );
    } catch (e: unknown) {
      this.logger.warn(
        `[project-access] member identity enrichment failed (showing ids only): ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      return views;
    }
    return views.map((v) => {
      const hit = byId.get(v.userId);
      // 查不到 ≠ 补全失败：用户已被删除（无 FK 的残留成员行），如实回 null。
      return {
        ...v,
        username: hit?.username ?? null,
        email: hit?.email ?? null,
        userActive: hit?.isActive ?? null,
      };
    });
  }

  async addMember(
    projectId: string,
    userId: number,
    role: ProjectRole,
  ): Promise<ProjectMemberView> {
    this.assertRole(role);
    // R32-A5（轴1 幽灵成员 / 轴3 成员管理）：授予对象必须在场。
    await this.assertTargetUserExists(userId);
    // P2-2（2026-10-25 审计）：授予目标项目也必须在场。project_members 对
    // projects 有真 FK（fk_project_members_project，迁移 1790000000015），
    // 此前不存在的 projectId 一路 INSERT 撞 23503 → 裸 500。入口预检给点名
    // 404（PROJECT_NOT_FOUND，projects 域既有点名码，不新增码）；仓储缺席
    // （@Optional 极简装配）时跳过预检，由下方 23503 兜底归因。预检与插入
    // 之间仍夹着「项目被并发删除」的 TOCTOU 窗口——那是 catch 层的职责。
    await this.assertProjectExists(projectId);
    return this.withMemberWriteLock(projectId, async (repo) => {
      // R32-C1：addMember 对已存在成员是 upsert（改角色）。旧角色是 admin 而
      // 新角色不是 admin 时，与 updateMember 同口径拒绝「最后一个 admin 降级」。
      // 先读旧行（不写），非 admin 目标零额外语义。
      const existing = await repo.findOne({ where: { projectId, userId } });
      await this.assertNotLastAdmin(repo, projectId, existing, role);
      // R58（ADR-026 规则 4）：先**条件 UPDATE**，再按需插入——不再 `findOne → 改字段 → 整行 save`。
      //
      // 那条旧路径有一个真实的复活窗口：并发的 removeMember 在 findOne 与 save 之间删掉这一行时，
      // save 会把这个「已不存在的成员」按旧快照写回去（授权行复活，且审计表记的是移除）。
      // UPDATE 天然不会复活已删行；affected===0 才走插入，插入撞唯一索引说明别人先建了 → 回退成更新。
      const updated = await repo.update({ projectId, userId }, { role });
      if (updated.affected) {
        const row = await repo.findOne({ where: { projectId, userId } });
        if (row) return this.toEnrichedView(row);
        throw new AppError(ErrorCode.PROJECT_NOT_MEMBER, { userId, projectId });
      }
      try {
        // 事务内 INSERT 撞唯一键会让整条事务进入 aborted 状态，后续重试 UPDATE
        // 会直接 25P02；有真 manager.query 时先包一层 SAVEPOINT，冲突时回滚到
        // 保存点（保留此前拿到的 admin 行锁），再走既有的「退化成更新」收敛。
        const hasSavepoint = typeof repo.manager?.query === "function";
        if (hasSavepoint)
          await repo.manager.query("SAVEPOINT project_add_member");
        try {
          const row = repo.create({ projectId, userId, role });
          return this.toEnrichedView(await repo.save(row));
        } catch (err) {
          if (hasSavepoint) {
            await repo.manager.query(
              "ROLLBACK TO SAVEPOINT project_add_member",
            );
          }
          throw err;
        }
      } catch (err) {
        // P2-2 第二层：预检（或 @Optional 仓储缺席跳过预检）与 INSERT 之间项目
        // 被并发删除 → INSERT 撞 fk_project_members_project（23503）。归因为
        // 点名 404，不让它冒成 500；同时避免把 23503 当「并发重复插入」去走
        // 下面的重试收敛（重试同样撞 FK，只会把原始错误再抛一遍）。
        if (isForeignKeyViolation(err)) {
          throw new AppError(ErrorCode.PROJECT_NOT_FOUND, { id: projectId });
        }
        // 并发 addMember：另一个请求刚插入了同一 (projectId, userId) —— 退化成更新（幂等收敛）。
        // 这条并发插入的行仍可能是 admin，收敛写入前重做一次不变式检查。
        const concurrent = await repo.findOne({ where: { projectId, userId } });
        await this.assertNotLastAdmin(repo, projectId, concurrent, role);
        const retried = await repo.update({ projectId, userId }, { role });
        if (!retried.affected) throw err;
        const row = await repo.findOne({ where: { projectId, userId } });
        if (!row) throw err;
        return this.toEnrichedView(row);
      }
    });
  }

  /**
   * P2-2：成员授予前的目标项目存在性闸（与 assertTargetUserExists 同形态）。
   *
   * projectRepo 缺席（既有单测/极简装配 `new ProjectAccessService(repo)`）时
   * 跳过——行为与改动前一致，兜底交给 addMember catch 层的 23503 归因。
   */
  private async assertProjectExists(projectId: string): Promise<void> {
    if (!this.projectRepo) return;
    const exists = await this.projectRepo.findOne({ where: { id: projectId } });
    if (!exists) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, { id: projectId });
    }
  }

  async updateMember(
    projectId: string,
    userId: number,
    role: ProjectRole,
  ): Promise<ProjectMemberView> {
    this.assertRole(role);
    return this.withMemberWriteLock(projectId, async (repo) => {
      // 先读旧角色再写：只对「当前 admin → 非 admin」做最后 admin 检查。
      const existing = await repo.findOne({ where: { projectId, userId } });
      if (!existing) {
        throw new AppError(ErrorCode.PROJECT_NOT_MEMBER, { userId, projectId });
      }
      await this.assertNotLastAdmin(repo, projectId, existing, role);
      // R58：条件 UPDATE —— affected===0 就是「这条成员关系已被并发删除」。
      // 旧实现 `findOne → row.role = role → save(row)` 同样有复活窗口：
      // 并发的 removeMember 删掉行之后，save 会按旧快照把它写回去。
      const updated = await repo.update({ projectId, userId }, { role });
      if (!updated.affected) {
        throw new AppError(ErrorCode.PROJECT_NOT_MEMBER, { userId, projectId });
      }
      const row = await repo.findOne({ where: { projectId, userId } });
      if (!row) {
        throw new AppError(ErrorCode.PROJECT_NOT_MEMBER, { userId, projectId });
      }
      return this.toEnrichedView(row);
    });
  }

  /**
   * 移除成员。
   *
   * PROJECT-MEMBER-404：目标没有成员行时抛 404 `PROJECT_NOT_MEMBER`，与
   * `updateMember` 同口径——此前是「删 0 行也返回 `{deleted:false}` + 200」，
   * 而前端 `MembersDrawer` 的成功回调**不看返回值**，直接弹「已移除」：并发
   * 场景下（另一管理员刚移除同一人）用户会拿到一条假成功提示，回列表才发现
   * 人早就不在了。同一个服务里两个写方法对「行不存在」给出相反结论，是缺陷
   * 而不是风格差异。
   *
   * 为什么不做成幂等 200：本端点的语义是「移除这条成员关系」，寻址失败与
   * 「已经是你想要的状态」在审计面上是两件事（`D3-B-P1-1` 对成员移除落了
   * 审计证，假成功会让审计表记下一次从未发生的授权变更）。
   */
  async removeMember(
    projectId: string,
    userId: number,
  ): Promise<{ deleted: boolean }> {
    return this.withMemberWriteLock(projectId, async (repo) => {
      const row = await repo.findOne({ where: { projectId, userId } });
      if (!row) {
        throw new AppError(ErrorCode.PROJECT_NOT_MEMBER, { userId, projectId });
      }
      await this.assertNotLastAdmin(repo, projectId, row, null);
      await repo.delete({ projectId, userId });
      return { deleted: true };
    });
  }

  /**
   * R32-C1：项目「至少一名 admin」不变式的实现层。
   *
   * 并发口径：真仓储（`repo.manager.transaction`）里先 `SELECT ... FOR UPDATE`
   * 锁住该项目全部 admin 行，再在同一事务里读目标行、计数、写；两个并发请求
   * 在锁上串行化，后到者重查时看到已提交的降级/删除，计数=1 即被拒。
   * 极简内存替身没有 manager.transaction，退回**无锁** count 检查——单测只证明
   * 分支逻辑，不证明并发安全（并发由真 PG e2e 证明）。
   */
  private async withMemberWriteLock<T>(
    projectId: string,
    work: (repo: Repository<ProjectMember>) => Promise<T>,
  ): Promise<T> {
    if (!hasTransactionalRepo(this.repo)) return work(this.repo);
    return this.repo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(ProjectMember);
      await repo
        .createQueryBuilder("m")
        .setLock("pessimistic_write")
        .where("m.projectId = :projectId", { projectId })
        .andWhere("m.role = :role", { role: "admin" })
        .orderBy("m.id", "ASC")
        .getMany();
      return work(repo);
    });
  }

  /** R32-C1：目标当前是 admin 且本次动作会移除/降级它时，检查是否最后一名。 */
  private async assertNotLastAdmin(
    repo: Repository<ProjectMember>,
    projectId: string,
    target: ProjectMember | null,
    nextRole: ProjectRole | null,
  ): Promise<void> {
    if (!target || target.role !== "admin" || nextRole === "admin") return;
    // R33-C1：有效 admin 必须是启用账号（role='admin' 且 users.isActive=true）。
    // 目标账号已停用/已不存在时本来就不是有效 admin，移除/降级这行成员关系不会
    // 减少有效 admin —— 不触发守卫（否则离职后残留的 admin 成员行永远清不掉）。
    if (!(await this.isTargetActiveAdminUser(repo, target.userId))) return;
    const admins = await this.countProjectAdmins(repo, projectId);
    if (admins <= 1) {
      throw new AppError(ErrorCode.PROJECT_LAST_ADMIN, {
        userId: target.userId,
        projectId,
      });
    }
  }

  /**
   * R33-C1：目标账号当前是否启用（账号不存在也算「不启用」，残留成员行不是
   * 有效 admin）。
   *
   * 在 withMemberWriteLock 的事务仓储上，`repo.manager` 就是该事务的
   * EntityManager —— 直接 `manager.getRepository(User)` 在**同一事务**里读
   * users，不新增 UsersService / users 仓储的构造注入（避免 users↔project 构造期
   * 依赖，也避免 UsersService 查询落到池里的另一条连接、脱离本事务）。
   * 极简内存替身没有 manager（仅单测装配）时按旧语义当作启用。
   */
  private async isTargetActiveAdminUser(
    repo: Repository<ProjectMember>,
    userId: number,
  ): Promise<boolean> {
    const manager = (repo as { manager?: EntityManager }).manager;
    if (!manager || typeof manager.getRepository !== "function") return true;
    const row = await manager.getRepository(User).findOne({
      where: { id: userId },
      select: { id: true, isActive: true },
    });
    return row?.isActive === true;
  }

  private async countProjectAdmins(
    repo: Repository<ProjectMember>,
    projectId: string,
  ): Promise<number> {
    // R33-C1：有效 admin = role='admin' 且 users.isActive=true（users 行不存在
    // 也不算）。在 withMemberWriteLock 的事务仓储上 innerJoin users：与上面的
    // admin 行 FOR UPDATE 同一事务、同一 queryRunner；锁后计数才能看到并发路径
    // 已提交的成员/账号状态（例如离职把账号置 isActive=false、或并发降级 admin）。
    // 不新增 UsersService 构造注入：直接联查 User 实体。
    const builder = (repo as { createQueryBuilder?: unknown })
      .createQueryBuilder;
    if (typeof builder === "function") {
      return repo
        .createQueryBuilder("m")
        .innerJoin(User, "u", "u.id = m.userId")
        .where("m.projectId = :projectId", { projectId })
        .andWhere("m.role = :role", { role: "admin" })
        .andWhere("u.isActive = true")
        .getCount();
    }
    // 极简内存替身没有 QueryBuilder：退回 find（只在旧单测装配走这里；真仓储
    // 恒有 QueryBuilder）。
    const rows = await repo.find({ where: { projectId, role: "admin" } });
    return Array.isArray(rows) ? rows.length : 0;
  }

  /**
   * R32-A5：成员授予的目标用户存在性闸。
   *
   * 缺陷现场：A-8 只补了「删除用户 → 清 project_members」这一侧，创建侧对
   * userId 零校验。project_members.userId 无 FK，于是
   * `POST /projects/:id/members {userId: 987654}` 能 201 一条指向**没有人**的
   * 成员行：成员面板展示一个无对应用户的成员，而 `resolveRole(987654, pid)`
   * 对该 id 是**既成授权**——id 复用、跨环境/备份导入时立刻变成真实访问权。
   * 授予是授权动作，故 fail-closed（与 hasProjectRole 判定侧的 fail-open 姿态相反）。
   *
   * 三条回落，都刻意如此：
   * - usersService 缺席（单测/极简装配）→ 跳过校验，行为与 AUTH-02 之前一致；
   * - **查询失败 → 503 DEPENDENCY_UNAVAILABLE（R32-C2 · L6：不放过、也不折成
   *   404）**。旧实现是 warn 后跳过，即"真 fail-open"：判定**没做完**的窗口里
   *   照样写出成员行，而 project_members.userId 无 FK ⇒ 又长出一条 A5 刚堵掉的
   *   幽灵成员/既成授权。三态必须分清：「存在」放行、「确定不存在」404、
   *   「**没能判定**」是第三种答案——既不是 404（那会把抖动报成"账号不存在"），
   *   也不是放行（那是 fail-open）。fail-closed 让调用方重试，且 warn 照留
   *   （503 是给调用方的姿势，不是免掉现场证据的理由）。
   *   注意：这条闸只覆盖「查询失败」；「查不到 → 404」与「@Optional 缺席 →
   *   跳过」两条行为逐字节未变。
   * - 不存在 → 404 USER_ID_NOT_FOUND（复用 users 域的既有点名码，不新增码）。
   */
  private async assertTargetUserExists(userId: number): Promise<void> {
    if (!this.usersService) return;
    let target: { id: number } | null | undefined;
    try {
      target = await this.usersService.findByIdOrNull(userId);
    } catch (e: unknown) {
      // R32-C2（L6）：判定不可用 ≠ 用户不存在。fail-closed（503）——见上方
      // 三条回落里「查询失败」那一条的理由；warn 保留（唯一的现场证据）。
      this.logger.warn(
        `[project-access] target user lookup failed (grant refused): ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE);
    }
    if (!target) {
      throw new AppError(ErrorCode.USER_ID_NOT_FOUND, { id: userId });
    }
  }

  private assertRole(role: unknown): asserts role is ProjectRole {
    if (!isProjectRole(role)) {
      throw new AppError(ErrorCode.PROJECT_INVALID_ROLE, {
        role: String(role),
      });
    }
  }

  private toView(row: ProjectMember): ProjectMemberView {
    return {
      id: row.id,
      projectId: row.projectId,
      userId: row.userId,
      role: row.role,
      createdAt: row.createdAt,
    };
  }

  /**
   * 单行视图 + 身份补全（addMember / updateMember 的回执用）。
   *
   * 与 `enrichIdentities` 同口径：补全失败只 warn、字段缺席——写面成功与否
   * 不该被一个展示字段的查询连坐。
   */
  private async toEnrichedView(row: ProjectMember): Promise<ProjectMemberView> {
    const [view] = await this.enrichIdentities([this.toView(row)]);
    return view;
  }
}
