import {
  Injectable,
  Logger,
  ForbiddenException,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { ModuleRef } from "@nestjs/core";
import {
  Repository,
  IsNull,
  In,
  Not,
  SelectQueryBuilder,
  EntityMetadata,
} from "typeorm";
import { Application, ApplicationStatus } from "./entities/application.entity";
// ADR-013：应用成员分享（viewer / editor）——可见性与写面共用同一份表。
import { ApplicationShare } from "./entities/application-share.entity";
// NETOPT-8③: 删除应用时 best-effort 通知执行器清理 apps/<appId>
import { AppDeployment } from "./entities/app-deployment.entity";
// A-5: 删除应用前校验在途部署（status/审批状态枚举同源）
import {
  DeploymentStatus,
  DeploymentApprovalStatus,
} from "./entities/app-deployment.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateApplicationDto,
  UpdateApplicationDto,
} from "./dto/application.dto";
// AUTH-01: 默认项目 uuid（"default" 过滤映射目标，与迁移 1790000000008
// 回填值共享同一常量出处 project.entity.ts）。
import { DEFAULT_PROJECT_ID } from "../project/project.entity";
import { spawn } from "child_process";
import {
  assertAndPinHttpUrl,
  assertSafeGitRepoUrl,
} from "../../common/utils/safe-http.util";
// LANG-ERR-01（D 项）：任务「已存在」判据——按稳定码优先、文本兜底
import { isTaskAlreadyExistsError } from "./task-already-exists.util";
// NETOPT-8③: 执行器通知走 assertAndPinExecutorUrl 同一安全通道（先例
// app-deployment.service.stop()——SSRF 复核 + 连接 pin 到已校验 IP）。
import {
  assertAndPinExecutorUrl,
  pinnedAxiosConfig,
} from "../../common/utils/safe-http.util";
import axios from "axios";
// NETOPT-8③: 扇出需要执行器地址拼 URL 与共享凭据（DB-first）。@Optional
// 注入（既有单测装配未提供时为 null → 扇出整体跳过），类型上仅为消除
// executor.service → application.entity 与本文件的无环引用。
import {
  ExecutorService,
  type ExecutorTransport,
} from "../executor/executor.service";
// A2-B: 属主校验的运行时证据落点
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { AiService } from "../ai/ai.service";
// D3-B-P1-2: 应用 CRUD/部署触发审计落证（@Optional 同 executor.service——
// 既有单测装配未提供时降级为仅日志，主链不因审计故障中断）。
import { AuditService } from "../audit/audit.service";
// 上传即产生版本：upload 路径落 application_versions 快照。@Optional 注入
// （既有单测装配未提供 repo 时跳过快照，不阻断上传主链）。
import { ApplicationVersion } from "./entities/application-version.entity";
// DEEP-AUDIT B·4.3: 删除扇出失败附通知。@Optional 同 audit——存量 spec 未
// 提供时降级为仅日志/审计，主链不因通知故障中断。
import { NotificationService } from "../notification/notification.service";
// LANG-ERR-01: 用户可见报错改为稳定错误码（文案由前端按用户语言渲染）。
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
// P3 duplicate-409：23505 判据与约束名读取统一走 common util（task.create 范式）。
// 严格按约束名分流——只把 applications.name 的冲突归因为重名，别的唯一冲突透传。
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../common/utils/pg-unique-violation.util";
// Round6 应用读面过滤：按当前用户绑定设备收口。只新增 @Optional 尾参，
// 生产由 ApplicationModule → ExecutorModule(export) 注入；单测缺席即降级。
import { ExecutorBindingService } from "../executor/executor-binding.service";
// 日志注入防线：应用名由用户经 DTO 直接写入（仅 @IsString/@MaxLength，
// 无控制字符校验），进单行日志前必须净化。
import { sanitizeLogText } from "../../common/utils/execution-summary.util";

/** Round6 读面过滤的用户形状（API-Key 主体没有 id/role，按未绑定处理）。 */
type ReadFilterUser = { id?: number; role?: UserRole } | null | undefined;

/**
 * P3 duplicate-409：`applications.name` 的 UNIQUE 约束名。
 *
 * 证据：`migrations/1717473142684-AddApplicationAndTaskFields.ts:20` 建表时内联
 * `"name" VARCHAR NOT NULL UNIQUE`；PG 对**内联列 UNIQUE** 自动命名为
 * `<table>_<column>_key` ⇒ `applications_name_key`（应用 schema 由迁移生成，
 * `synchronize=false`）。只用这个名字归因重名 409——别的 23505 一律透传，
 * 遵守 util 头注「any other unique violation must not be misreported」契约。
 */
const APPLICATION_NAME_UNIQUE_CONSTRAINT = "applications_name_key";

/**
 * R1-2（截断信号）：`GET /applications` 列表的**进程内**结果——行数组 + 截断
 * 元数据。只在 service ↔ controller 之间传递，**不**是对外响应体。
 *
 * 为什么不把它塞进 `data`：该端点的对外形状是信封里的裸数组
 * （`{ code, message, data: Application[] }`），前端 `client` 解包后按数组消费，
 * 仓库里 20+ 调用点（应用列表页、任务表单下拉、Agent tool-binder、部署
 * collaborator…）与已生成的 SDK 都按数组写。把 `data` 换成 `{ rows, truncated }`
 * 是破坏性契约变更：所有 `Array.isArray`/`.map` 的调用方一次性全红，且不带来
 * 任何这条端点真正需要的语义。截断事实因此**外带**在响应头
 * `X-Result-Truncated: 1` / `X-Result-Limit: <n>` 上——新增面，旧客户端忽略即可。
 */
export interface ApplicationListResult {
  rows: Application[];
  /** 命中上限 ⇒ 还有第 (limit+1) 条及更老的应用未返回。 */
  truncated: boolean;
  /** 本次生效的行数上限（当前 500，与 DTO/前端提示同源）。 */
  limit: number;
}

/**
 * R4: Promise wrapper around async child_process.spawn. Aggregates
 * stdout/stderr as utf-8 strings, enforces a wall-clock timeout (kills the
 * child and reports a non-zero status like spawnSync's timeout option did),
 * and resolves `{ status, stdout, stderr }` — the same shape the previous
 * spawnSync call sites consumed. Spawn errors (ENOENT, ...) resolve with
 * status = -1 and the error message on stderr so callers keep one failure
 * path. The event loop stays live for the whole duration.
 *
 * QA8: output aggregation is capped at 10 MB (same budget as executor-node
 * run-command.ts) and the timeout path also signals the child's whole
 * process group on POSIX, where the child is spawned detached so git's
 * helper processes (git-remote-https etc.) do not outlive the timeout.
 */
function spawnAsync(
  cmd: string,
  args: string[],
  opts: { timeout: number },
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // QA8: detached is POSIX-only, mirroring executor-node run-command.ts.
    // On POSIX it makes the child the leader of its own process group so the
    // timeout path can kill the whole tree; no signal semantics change for
    // the direct child (child.kill() still targets the leader). On Windows
    // detached would give the child its own console window while
    // child.kill() remains a direct kill regardless — so Windows keeps the
    // previous behavior. Trade-off accepted on POSIX: a child that survives
    // the parent's own death is possible (same as executor-node); here the
    // timeout still reaps the group while the process is alive.
    const child = spawn(cmd, args, {
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    // QA8: 10 MB aggregation cap (run-command.ts parity). Appending stops
    // once the cap is reached, so the captured tail may overshoot by at most
    // one chunk — a runaway clone must not balloon the admin-api heap.
    const CAP = 10 * 1024 * 1024;
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: NodeJS.Timeout | null = null;

    const finish = (status: number, errMsg?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      // Pull anything the child managed to write before exiting.
      child.stdout?.destroy?.();
      child.stderr?.destroy?.();
      resolve({
        status,
        stdout,
        stderr: errMsg ? `${errMsg}${stderr ? `\n${stderr}` : ""}` : stderr,
      });
    };

    child.stdout?.on("data", (c: Buffer) => {
      if (stdout.length < CAP) stdout += c.toString("utf-8");
    });
    child.stderr?.on("data", (c: Buffer) => {
      if (stderr.length < CAP) stderr += c.toString("utf-8");
    });
    child.on("error", (err: Error) => {
      finish(-1, err.message);
    });
    child.on("close", (code) => {
      finish(code ?? -1);
    });

    timer = setTimeout(() => {
      // Match spawnSync's timeout semantics: kill the child; the close
      // event then resolves with a non-zero status.
      child.kill();
      // QA8 (POSIX, detached): also signal the child's process group so
      // grandchildren cannot linger past the timeout. Best-effort — the
      // group may already be gone (ESRCH) or unpermitted (EPERM), in which
      // case the direct kill above is all we have.
      if (process.platform !== "win32" && child.pid) {
        try {
          process.kill(-child.pid);
        } catch {
          // group already gone / not permitted — direct kill above stands
        }
      }
      finish(-1, `Process timed out after ${opts.timeout}ms`);
    }, opts.timeout);
  });
}

@Injectable()
export class ApplicationService implements OnModuleInit {
  private logger = new Logger(ApplicationService.name);

  constructor(
    @InjectRepository(Application)
    private readonly repo: Repository<Application>,
    private readonly moduleRef: ModuleRef,
    private readonly aiService: AiService,
    // NETOPT-8③: 删除应用时 best-effort 通知执行器清理 apps/<appId>。
    // @Optional 同 executor.service applicationRepo 先例——既有单测装配未
    // 提供时为 null，扇出整体跳过（删除主链不受影响）。**必须是参数表最后
    // 两个**，不破坏既有位置装配。
    @Optional()
    @InjectRepository(AppDeployment)
    private readonly deploymentRepo: Repository<AppDeployment> | null = null,
    @Optional()
    private readonly executorService: ExecutorService | null = null,
    // D3-B-P1-2: 审计落证（@Optional 同上——存量 spec 未提供时降级）。
    @Optional()
    private readonly audit: AuditService | null = null,
    // 上传即产生版本（方案 A）：落 application_versions 快照。@Optional
    // 同上——存量 spec 未提供 repo 时跳过快照，不阻断上传主链。
    @Optional()
    @InjectRepository(ApplicationVersion)
    private readonly versionRepo: Repository<ApplicationVersion> | null = null,
    // DEEP-AUDIT B·4.3: 扇出失败通知（@Optional 同 audit——存量 spec 未提供
    // 时降级为仅日志/审计）。
    @Optional()
    private readonly notificationService: NotificationService | null = null,
    // Round6：设备绑定只读查询。@Optional 保持既有位置装配的单测兼容；
    // 缺席时普通用户走 fail-closed（只看见无部署的公共应用）。
    @Optional()
    private readonly bindings?: ExecutorBindingService | null,
    // ADR-013：share editor 写面放行（@Optional 保持既有位置装配兼容；
    // 缺席时等价于旧判定，仅 ADMIN / owner / 项目 editor 可写）。
    @Optional()
    @InjectRepository(ApplicationShare)
    private readonly shareRepo: Repository<ApplicationShare> | null = null,
  ) {}

  private _taskService: import("../task/task.service").TaskService | null =
    null;

  // AUTH-02: 项目级角色判定（lazy 解析，理由同 TaskService——避免与
  // ProjectsModule 形成模块环；解析不到时整体旁路，写面判定保持既有行为）。
  private _projectAccess:
    import("../project/project-access.service").ProjectAccessService | null =
    null;

  async onModuleInit() {
    // Lazy-resolve TaskService to avoid circular dependency with TaskModule
    try {
      const { TaskService } = await import("../task/task.service");
      this._taskService = this.moduleRef.get(TaskService, { strict: false });
    } catch (_e: unknown) {
      this.logger.warn(
        "TaskService not available — manifest auto-registration disabled",
      );
    }
    try {
      const { ProjectAccessService } =
        await import("../project/project-access.service");
      this._projectAccess = this.moduleRef.get(ProjectAccessService, {
        strict: false,
      });
    } catch {
      this._projectAccess = null;
    }
  }

  /**
   * Round6 读面过滤判据（三条路径共用）：
   *  - 无 user / ADMIN ⇒ null（不过滤，既有语义逐字节不变）；
   *  - 普通用户 ⇒ 绑定设备的 executorId 数组（空数组 = 一台都没绑定）。
   * 绑定服务缺席时返回 []（fail-closed：宁可少看，不可越权看别人的）。
   */
  private async readFilterExecutorIds(
    user: ReadFilterUser,
  ): Promise<string[] | null> {
    if (!user || user.role === UserRole.ADMIN) return null;
    if (!this.bindings || !user.id) return [];
    return await this.bindings.listBoundExecutorIds(user.id);
  }

  /**
   * R1（api-runtime-round2）：非管理员可见性判据的**唯一** SQL 出处。
   *
   * 语义与旧内存实现（round6 的 filterByBoundDevice）逐字等价：
   *   可见 ⇔ 自己绑定设备上有 deployment，或**完全没有** deployment。
   * 旧实现先把 `app_deployments` **整表**读进进程再 `includes` 比对
   * （O(D×E)、无 WHERE/LIMIT）——列表与详情各付一次；现在把它压成两条
   * 相关子查询，随主查询一条出结果，部署表一行都不物化。
   *
   * 为什么保留「无部署的公共应用」：任务表单下拉走
   * useTaskFormReferenceData → applicationsApi.list，所有登录用户都要能从
   * 这里选应用（含尚未部署、只定义了包/Git 源的应用）。若把无部署应用一并
   * 隐藏，普通用户将无法为这些应用建任务——属于把读面收口做成功能破坏。
   * 只隐藏「仅在他人设备上有部署、自己设备上一条都没有」的应用。
   */
  private static readonly APP_DEPLOYMENT_SQL =
    'SELECT 1 FROM app_deployments d WHERE d."applicationId" = app.id';

  /** ADR-013：被分享应用的可见性臂（与 scopeToBoundDevice 同一查询口径）。 */
  private static readonly APPLICATION_SHARE_SQL =
    "EXISTS (SELECT 1 FROM application_shares s WHERE s.application_id = app.id AND s.user_id = :__shareUserId)";

  /** R1：列表硬上限（同 executor.findAll 的 take 语义：按 createdAt DESC 截断）。 */
  private static readonly APPLICATION_LIST_LIMIT = 500;

  /**
   * R1：列表投影**不取**的重列。`manifest`/`env` 是 jsonb，行均体积的大头
   * （manifest 的 package/files 清单）；`webhookSecret` 是 select:false 的
   * 密钥列（默认本就不出，列进来只为让「排除项」自解释）。
   * 其余列全部投影——**用实体元数据驱动**而不是手抄列名：新增列默认进列表
   * （漏字段 = 前端下拉缺 runtime 这类事故），重列必须显式加进这里。
   */
  private static readonly LIST_EXCLUDED_COLUMNS = [
    "manifest",
    "env",
    "webhookSecret",
  ];

  /**
   * R1：把可见性判据挂到查询上（列表与详情共用同一份 SQL，避免两处判据漂移）。
   * `executorIds` 为空（一台都没绑定）时只留「无部署」单臂：TypeORM 1.x 把空
   * 数组展开成 `IN ()`（PG 语法错误），且单臂语义与旧实现一致。
   * ADR-013：`shareUserId` 非空时追加第三臂——该用户在 application_shares
   * 中有分享行的应用同样可见（与既有两臂取并集，仍在同一条有界查询内完成，
   * 不改 500 上限与 keyset/排序语义）。
   */
  private scopeToBoundDevice(
    qb: SelectQueryBuilder<Application>,
    executorIds: string[],
    shareUserId?: number,
  ): void {
    const sub = ApplicationService.APP_DEPLOYMENT_SQL;
    const arms = [`NOT EXISTS (${sub})`];
    const params: Record<string, unknown> = {};
    if (executorIds.length > 0) {
      arms.push(`EXISTS (${sub} AND d."executorId" IN (:...executorIds))`);
      params.executorIds = executorIds;
    }
    if (typeof shareUserId === "number") {
      arms.push(ApplicationService.APPLICATION_SHARE_SQL);
      params.__shareUserId = shareUserId;
    }
    // 括号不能省：本条件与 projectId 等 WHERE 是 AND 关系，任其裸接 OR 会让
    // 「自己的应用」绕过其它过滤条件。
    qb.andWhere(`(${arms.join(" OR ")})`, params);
  }

  /**
   * AUTH-01: 可选 projectId 过滤——"default" 映射为默认项目（未分配 NULL
   * 行一起归入默认项目视图）；具体 uuid 则精确匹配。不传时行为与既往完全
   * 一致（全量列表）。
   *
   * Round6: 可选 user——仅 controller 显式传入时按绑定设备收口；内部调用/
   * 缺省参数零变化（含 projectId 过滤语义不变）。
   *
   * R1（api-runtime-round2）：三条改动，响应**仍是数组**（前端契约不变）。
   *   ① 列投影：实体元数据驱动（除去 manifest/env/webhookSecret 三个重列），
   *      17 列里前端链路真正消费的 id/name/runtime/version/description/status/
   *      projectId/mutexGroupId/approvalRequired/gitRepo/… 全部在列；
   *   ② 可见性下推 SQL（scopeToBoundDevice）——非管理员的调用从
   *      「1 条应用查询 + 1 条 app_deployments 整表读」变成 **1 条查询**且
   *      部署表零物化；
   *   ③ `take(APPLICATION_LIST_LIMIT)` 上限：与 `executor.findAll` 同款
   *      「按 createdAt DESC 截断」语义。executor 那条靠 getRuntimeConfig 把
   *      listLimit 回传前端渲染「仅显示前 N」；本端点没有那个通道，R1-2 把
   *      截断事实走**响应头** `X-Result-Truncated: 1` / `X-Result-Limit: 500`
   *      （见 ApplicationController.findAll 与 ApplicationListResult 头注），
   *      响应体形状一字未动——这是本轮的**观测方式**，触顶另有 logger.warn
   *      一条供服务端排查。
   *
   * manifest 在列表只回 `{ tasks }` 子路径：`ApplicationListPage
   * .defaultRunModeFor` 是唯一读列表行 manifest 的消费点（读 `manifest.tasks`
   * 判断任务型应用的默认 runMode）；整份 manifest（package/files 清单）留在
   * 详情 `findById`，列表不再搬。无 tasks 或 manifest 为空时回 null（旧响应
   * 里该字段本就可能是 null；`app?.manifest?.tasks` 两种形态都取不到值）。
   */
  async findAll(
    projectId?: string,
    user?: ReadFilterUser,
  ): Promise<Application[]> {
    // R1-2：行数组与截断元数据同源产出；对外仍是裸数组（见 ApplicationListResult
    // 头注），20+ 内部调用点（tool-binder / 部署 collaborator…）拿到的结果不变。
    return (await this.findAllWithTruncation(projectId, user)).rows;
  }

  /**
   * R1-2：`findAll` 的**带元数据**版本——同一份投影/可见性/排序，额外回报
   * 「本次是否触顶」。HTTP 层（ApplicationController.findAll）用它把截断事实
   * 写进响应头；其余内部调用点继续走 `findAll`。
   *
   * ## 截断判定为什么多取一行（take(limit + 1)）
   *
   * 「返回行数 == 上限」**不等于**被截断：库里恰好 500 条时一行都没少，此时
   * 给前端报「仅显示前 500 条」是假警报（用户按提示去缩小范围，结果一行都没
   * 变）。多取 1 行把这件事变成可判定事实：
   *   · 取回 501 行 ⇒ 还有第 501 条及更老的行没返回 ⇒ 截到 500、truncated=true；
   *   · 取回 ≤500 行 ⇒ 全量已返回 ⇒ 原样、truncated=false。
   * 代价是多传 1 行（列投影后不含 manifest/env，可忽略），换来边界不撒谎。
   */
  async findAllWithTruncation(
    projectId?: string,
    user?: ReadFilterUser,
  ): Promise<ApplicationListResult> {
    const limit = ApplicationService.APPLICATION_LIST_LIMIT;
    const executorIds = await this.readFilterExecutorIds(user);
    const qb = this.repo
      .createQueryBuilder("app")
      .select(ApplicationService.listSelectColumns(this.repo.metadata))
      .addSelect("app.manifest -> 'tasks'", "manifest_tasks")
      .orderBy("app.createdAt", "DESC")
      // 多取 1 行只用于探测「还有更多」（见上），不进入返回集。
      .take(limit + 1);
    if (projectId === "default") {
      // 括号同样不能省：这一支本身是 OR，必须自成一个整体再接后面的 AND。
      qb.where("(app.projectId IS NULL OR app.projectId = :defaultProjectId)", {
        defaultProjectId: DEFAULT_PROJECT_ID,
      });
    } else if (projectId) {
      qb.where("app.projectId = :projectId", { projectId });
    }
    if (executorIds !== null) {
      this.scopeToBoundDevice(
        qb,
        executorIds,
        typeof user?.id === "number" ? user.id : undefined,
      );
    }
    const { entities, raw } = await qb.getRawAndEntities();
    const truncated = entities.length > limit;
    const page = truncated ? entities.slice(0, limit) : entities;
    if (truncated) {
      this.logger.warn(
        `应用列表触顶 ${limit} 行（已截断，响应头 X-Result-Truncated: 1）`,
      );
    }
    const rows = page.map((row, i) => {
      // 列表只回 manifest.tasks（见头注）：无 tasks/无 manifest 一律 null。
      // raw 与 entities 同序（单查询、无 join），故用 i 对齐是安全的。
      const tasks = raw[i]?.manifest_tasks;
      const manifest = tasks ? { tasks } : null;
      return this.maskReadSurface({ ...row, manifest });
    });
    return { rows, truncated, limit };
  }

  /**
   * R1：列表列投影（实体元数据驱动：新增列默认进列表，重列必须显式排除——
   * 手抄列名的老问题就是「漏一列 = 前端下拉缺 runtime」）。
   */
  private static listSelectColumns(
    md: Pick<EntityMetadata, "columns">,
  ): string[] {
    const excluded = ApplicationService.LIST_EXCLUDED_COLUMNS;
    return md.columns
      .filter((c) => c.isSelect && !excluded.includes(c.propertyName))
      .map((c) => `app.${c.propertyName}`);
  }

  async findById(id: string, user?: ReadFilterUser): Promise<Application> {
    const app = await this.repo.findOne({ where: { id } });
    if (!app) throw new AppError(ErrorCode.APPLICATION_NOT_FOUND, { id });
    await this.assertApplicationVisible(id, user);
    return this.maskReadSurface(app);
  }

  /**
   * 只读可见性判据（与 findById 共用同一实现，供应用子资源读端点复用）：
   *   · user 为空或 ADMIN ⇒ 直接放行（内部调用与既有语义逐字节不变）；
   *   · 非 ADMIN ⇒ 复用 readFilterExecutorIds + scopeToBoundDevice 的**唯一**
   *     SQL 口径，不复制谓词；不可见时与详情同形抛 APPLICATION_NOT_FOUND
   *     （404，不泄露资源存在性）。
   */
  async assertApplicationVisible(
    id: string,
    user?: ReadFilterUser,
  ): Promise<void> {
    const executorIds = await this.readFilterExecutorIds(user);
    if (executorIds === null) return;
    // R1：可见性并进一条**有界**查询（旧实现从 app_deployments 整表读再
    // 在内存里判定）。非属主与不存在同形 404（同一错误码/状态），不泄漏
    // 资源存在性。
    const qb = this.repo
      .createQueryBuilder("app")
      .select("app.id")
      .where("app.id = :id", { id });
    this.scopeToBoundDevice(
      qb,
      executorIds,
      typeof user?.id === "number" ? user.id : undefined,
    );
    if ((await qb.getCount()) === 0) {
      throw new AppError(ErrorCode.APPLICATION_NOT_FOUND, { id });
    }
  }

  /**
   * R1: internal callers (deploy/upgrade/rollback paths) need the raw
   * env so executors can pull secrets at deploy time. They go through
   * this RAW lookup to bypass the read-surface masking applied by
   * findById/findAll. The HTTP surface never reaches this method.
   */
  async findByIdRaw(id: string): Promise<Application> {
    const app = await this.repo.findOne({ where: { id } });
    if (!app) throw new AppError(ErrorCode.APPLICATION_NOT_FOUND, { id });
    return app;
  }

  /**
   * R1: the env map is operator-authored and frequently carries secrets
   * (DB URLs, API keys, signing tokens) that executors pull at deploy
   * time. The DB row keeps the raw values; the HTTP read surface masks
   * them — same posture as NotificationConfigService.maskChannel / N32
   * url-query masking so a non-admin authenticated user never sees
   * plaintext secrets. Returns a shallow clone so the stored entity is
   * not mutated (TypeORM reuses identity-mapped objects across requests).
   */
  /** R1/QA1: not private — AppDeploymentService reuses it to mask the
   *  nested application relation it returns alongside deployment rows.
   *
   *  SENSITIVE-READ: 凭据防线在 HTTP 出站口收口——除 env 的 secret 类键外，
   *  还**丢弃** `webhookSecret`（select:false 的 HMAC 密钥）。两条入站路径都会
   *  把它带进待返回对象：PATCH 的 patch 明文 spread 进 saved，以及误用显式
   *  addSelect 的查询；只靠「默认不加载」挡不住。用解构丢弃而非置 null，
   *  保持「未加载就不出现」的原语义（ApplicationResponseDto 该字段可选）。 */
  maskReadSurface(app: Application): Application {
    const { webhookSecret: _unusedSecret, ...rest } = app as Application & {
      webhookSecret?: string | null;
    };
    void _unusedSecret;
    if (!app.env || typeof app.env !== "object") return rest as Application;
    return { ...rest, env: this.maskEnvForRead(app.env) as any } as Application;
  }

  /** QA1: mask secret-class keys of an arbitrary env record for HTTP read
   *  surfaces — shared by the application surface above and the deployment /
   *  version-snapshot surfaces (deployment.env, relations.application.env,
   *  snapshot.env) so the same secrets cannot leak through a sibling read
   *  path while this one is masked. */
  maskEnvForRead(
    env: Record<string, string> | null | undefined,
  ): Record<string, string> | null | undefined {
    if (!env || typeof env !== "object") return env;
    const masked: Record<string, string> = {};
    for (const [k, v] of Object.entries(env)) {
      masked[k] = ApplicationService.SECRET_FIELD_RE.test(k) ? "***" : v;
    }
    return masked;
  }

  /** Mirror of NotificationConfigService.SECRET_FIELD_RE — kept local so
   *  the application module has no cross-module coupling on a private
   *  field naming rule. */
  private static readonly SECRET_FIELD_RE = /pass|secret|token|api[_-]?key/i;

  /**
   * R1: the admin form round-trips the masked read surface, so an untouched
   * secret-class key comes back as the '***' sentinel. Writing that sentinel
   * over the saved raw value would destroy the secret — same reason
   * NotificationConfigService.updateChannel skips isMaskedEcho entries.
   * Keep the saved raw value for any incoming '***' on a secret-class key;
   * everything else passes through.
   */
  private mergeEnvPreservingMaskedEcho(
    saved: Record<string, string> | null | undefined,
    incoming: Record<string, string>,
  ): Record<string, string> {
    const merged: Record<string, string> = { ...incoming };
    for (const [k, v] of Object.entries(merged)) {
      if (
        v === "***" &&
        ApplicationService.SECRET_FIELD_RE.test(k) &&
        saved &&
        Object.prototype.hasOwnProperty.call(saved, k)
      ) {
        merged[k] = saved[k];
      }
    }
    return merged;
  }

  async findByName(name: string): Promise<Application | null> {
    return this.repo.findOne({ where: { name } });
  }

  /**
   * Like findByName but also loads the webhookSecret column (excluded by default via select:false).
   * Use only when HMAC signature validation is needed — never expose the secret in API responses.
   */
  async findByNameWithSecret(name: string): Promise<Application | null> {
    return this.repo
      .createQueryBuilder("app")
      .addSelect("app.webhookSecret")
      .where("app.name = :name", { name })
      .getOne();
  }

  /**
   * NF-03（任务级 RBAC 预研）：写面属主守卫。语义与 task.service.assertCanWrite
   * 一致（ADMIN 全量 / 属主自己 / NULL 无主仅 ADMIN）。user 为 null（API-Key
   * 主体等）按非 ADMIN。
   */
  assertCanWrite(
    row: { ownerUserId: number | null },
    user: { id: number; role: UserRole } | null | undefined,
  ): void {
    // A2-B: 先落证再判定（同 task.service.assertCanWrite）。
    recordOwnershipAssertion("application", "write");
    if (user?.role === UserRole.ADMIN) return;
    if (row.ownerUserId === null) {
      throw new AppError(ErrorCode.APPLICATION_HAS_NO_OWNER);
    }
    if (row.ownerUserId !== user?.id) {
      throw new AppError(ErrorCode.APPLICATION_NOT_OWNER);
    }
  }

  /**
   * AUTH-02: NF-03 属主守卫之上叠加项目角色放行（只增放行、不收紧）。
   * 项目 editor/admin 可改该项目内的应用（含他人创建行与无主存量行）；
   * ADR-013：再叠加 share editor 放行——`application_shares` 中 role='editor'
   * 且 user_id=user.id 的成员可更新该应用。viewer/非成员维持属主守卫原判定。
   * ProjectAccessService / shareRepo 缺席时与 assertCanWrite 完全等价。
   */
  async assertCanWriteProjectAware(
    row: { id?: string; ownerUserId: number | null; projectId?: string | null },
    user: { id: number; role: UserRole } | null | undefined,
  ): Promise<void> {
    try {
      this.assertCanWrite(row, user);
      return;
    } catch (e: unknown) {
      if (!(e instanceof ForbiddenException)) throw e;
      if (!user?.id) throw e;
      if (
        this._projectAccess &&
        (await this._projectAccess.hasProjectRole(
          user.id,
          row.projectId ?? null,
          "editor",
        ))
      ) {
        return;
      }
      if (this.shareRepo && row.id) {
        const share = await this.shareRepo.findOne({
          where: {
            applicationId: row.id,
            userId: user.id,
            role: "editor",
          },
        });
        if (share) return;
      }
      throw e;
    }
  }

  /**
   * ADR-013：projectId 写面权限与规范化。
   * 'default' 映射为 DEFAULT_PROJECT_ID；非 ADMIN 需对目标项目具备 editor 角色。
   * 目标项目不存在时给 400（而非 FK 23503 → 500）。
   */
  private async resolveProjectIdForWrite(
    projectId: string | null | undefined,
    user: { id?: number; role?: UserRole } | null | undefined,
  ): Promise<string | null | undefined> {
    if (projectId === undefined) return undefined;
    if (projectId === null) return null;
    const resolved = projectId === "default" ? DEFAULT_PROJECT_ID : projectId;
    if (typeof this.repo.manager?.query === "function") {
      const rows = await this.repo.manager.query(
        `SELECT 1 FROM "projects" WHERE "id" = $1 LIMIT 1`,
        [resolved],
      );
      if (!rows[0]) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `project ${projectId} does not exist`,
        });
      }
    }
    if (user?.role === UserRole.ADMIN) return resolved;
    const allowed =
      Boolean(user?.id) &&
      Boolean(this._projectAccess) &&
      (await this._projectAccess!.hasProjectRole(
        user!.id!,
        resolved,
        "editor",
      ));
    if (!allowed) throw new AppError(ErrorCode.APPLICATION_NOT_OWNER);
    return resolved;
  }

  /**
   * D3-B-P1-2: best-effort 审计落证（fail-open，审计故障不阻断主链）。
   * P2 溯源修复（2026-10-26 审计）：payload 增加 username 透传——此前只落
   * userId，审计页把有操作人的真实用户操作显示成「系统（调度器/API）」，
   * 溯源失真。与 event-subscription.service.writeAudit（user.username）同形态；
   * deployFromGit 等无 actor 的机器面调用点不传 username，仍归「系统」。
   */
  private async writeAudit(payload: {
    userId?: number;
    username?: string;
    action: string;
    resourceId: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.userId,
        username: payload.username,
        action: payload.action,
        resource: "application",
        resourceId: payload.resourceId,
        detail: payload.detail as Record<string, any>,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${payload.action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /**
   * A-7①: 旧包文件清理——仅当同应用下没有**其他**版本快照仍引用该 URL、
   * 且该 URL 确为本服务 uploads/packages 下的本地文件时 unlink（best-effort，
   * 失败只 warn）。引用查询失败按「有引用」处理：宁留孤儿文件，不误删可能
   * 被回滚面引用的包。
   */
  private async unlinkSupersededPackage(
    packageUrl: string,
    appId: string,
    excludeVersionId: string,
  ): Promise<void> {
    const versionRepo = this.versionRepo;
    if (!versionRepo) return;
    const filePath = this.resolveLocalPackagePath(packageUrl);
    if (!filePath) return; // 远程/越界 URL 不归本服务清理
    try {
      const referenced = await versionRepo
        .createQueryBuilder("v")
        .where("v.applicationId = :appId", { appId })
        .andWhere("v.id != :excludeVersionId", { excludeVersionId })
        .andWhere("v.snapshot ->> 'packageUrl' = :url", { url: packageUrl })
        .getCount();
      if (referenced > 0) return;
      await fs.promises.unlink(filePath);
      // R5a：内容寻址嵌套路径删除后回收空 <sha>/<appId> 目录（best-effort，
      // 见 reclaimEmptyPackageDirs 头注；旧扁平文件无嵌套父目录，helper 自判跳过）。
      await this.reclaimEmptyPackageDirs(filePath);
      this.logger.log(
        `Removed superseded package file: ${sanitizeLogText(filePath)}`,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to clean superseded package file ${sanitizeLogText(filePath)}: ${sanitizeLogText(msg)}`,
      );
    }
  }

  /**
   * R5a：内容寻址落盘（uploads/packages/<appId>/<sha256>/<name>.zip）删除文件
   * 后 best-effort 回收空目录——先试 `<sha256>/`，空则再试其父 `<appId>/`。
   * rmdir 只在目录为空时成功：非空（同应用还有其他 sha 目录 / 并发上传刚落了
   * 新文件）或已不存在时静默放弃即正确语义，绝不用 recursive rm（那会把并发
   * 上传者刚落下的文件一起删掉）。旧扁平文件直接躺在 uploads/packages 根下，
   * 没有可回收的嵌套父目录——遇到上传根即停，uploads/packages 本身永不删除。
   */
  private async reclaimEmptyPackageDirs(filePath: string): Promise<void> {
    let dir = path.dirname(filePath);
    for (let depth = 0; depth < 2; depth++) {
      if (dir === ApplicationService.PACKAGE_UPLOAD_ROOT) return;
      try {
        await fs.promises.rmdir(dir);
      } catch {
        // ENOTEMPTY / ENOENT / 并发竞争——目录不空或已回收，到此为止。
        return;
      }
      dir = path.dirname(dir);
    }
  }

  /**
   * R5a：枚举应用当前行 + 全部版本快照引用的 packageUrl（去重）。必须在
   * repo.remove(app) 之前调用（版本行 CASCADE）。versionRepo 缺席（@Optional
   * 未装配）或查询失败时降级为只返回当前行 URL——清理是 best-effort，绝不因
   * 枚举失败阻断删除主链。
   */
  private async collectLocalPackageUrls(app: Application): Promise<string[]> {
    const urls = new Set<string>();
    if (app.packageUrl) urls.add(app.packageUrl);
    const versionRepo = this.versionRepo;
    if (!versionRepo) return [...urls];
    try {
      const versions = await versionRepo.find({
        where: { applicationId: app.id },
        select: { snapshot: true },
      });
      for (const v of versions) {
        const url = v.snapshot?.packageUrl;
        if (typeof url === "string" && url) urls.add(url);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `R5a: failed to enumerate version snapshots of ${app.id}: ${msg}`,
      );
    }
    return [...urls];
  }

  /**
   * R5a：全局引用检查——某 packageUrl 是否仍被**其他**行引用
   * （applications.packageUrl 实列 + application_versions 快照）。调用点在
   * repo.remove(app) 之后：被删应用自身及其级联版本行已不存在，命中即意味着
   * 别的应用（通常是用户手填 packageUrl 指进本应用的内容寻址子树，或共用旧
   * 扁平文件名）仍在使用该文件。任一查询失败按「有引用」处理——宁留孤儿
   * 文件，不误删可能被引用的包。
   */
  private async isPackageUrlReferencedElsewhere(
    packageUrl: string,
  ): Promise<boolean> {
    try {
      const appRefs = await this.repo
        .createQueryBuilder("a")
        .where("a.packageUrl = :url", { url: packageUrl })
        .getCount();
      if (appRefs > 0) return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `R5a: package refcount (applications) failed for ${packageUrl}: ${msg}`,
      );
      return true;
    }
    const versionRepo = this.versionRepo;
    if (!versionRepo) return false;
    try {
      const versionRefs = await versionRepo
        .createQueryBuilder("v")
        .where("v.snapshot ->> 'packageUrl' = :url", { url: packageUrl })
        .getCount();
      return versionRefs > 0;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `R5a: package refcount (application_versions) failed for ${packageUrl}: ${msg}`,
      );
      return true;
    }
  }

  /**
   * 上传即产生版本（zip 上传路径）：把上传落地后的应用状态写入
   * application_versions，使「上传新包」也在版本历史/回滚中可见——此前只有
   * git 部署路径（AppDeploymentService.saveVersionSnapshot）落版本行，zip 上传
   * 完全不留痕，用户上传新包后无法从版本历史回滚。
   *
   * sourceDeploymentId 置 null（区别于部署产生的版本行）。dedupe 键
   * (applicationId, version)：同一版本号重复上传视为同一次发布，避免唯一索引
   * 23505；best-effort——快照失败只 warn，绝不阻断上传主链。
   *
   * 写入边界重新 findByIdRaw：controller 传入的是 update() 的 masked 返回，
   * 不能把读面包上的 '***' 当作 env 快照持久化。raw 重读与快照写入同处
   * try，失败仍只 warn，保持 best-effort。
   *
   * A-7①: 同版本号重传是**文件替换**——既有快照必须同步刷新本次 raw 应用的
   * 完整上传字段（packageUrl/runtime/manifest/entrypoint/env 等），避免回滚时
   * 把新包与首传旧配置组合。packageUrl 变化时仍 best-effort 清理不再被任何
   * 快照引用的旧 zip。不做全量 GC 任务（记录在案）。
   *
   * status 取 **"released"**（不是 "uploaded"）：回滚面（本文件 rollbackApplication
   * 的 released 守卫、rollbackDeploymentToPrevious 的 released 过滤、前端
   * ApplicationDetailPage 的 rollbackDisabled 判据）历来只认 "released"。上传的包
   * 本身就是一个可回滚的发布态——用户上传 1.0.0 再上传 1.0.1 后，1.0.0 必须能一键
   * 回退。若这里写 "uploaded"，zip 上传出来的每一个旧版本在版本历史里都会显示
   * 「仅已发布版本可回滚」且按钮永久禁用（这正是本次用户报障）。故与部署路径
   * （saveVersionSnapshot(..., "released")）统一取 released 语义。
   */
  async recordUploadVersion(
    app: Application,
    user?: { id: number } | null,
  ): Promise<void> {
    if (!this.versionRepo) return;
    if (!app.version) return;
    try {
      // 快照是持久化写面：调用方可能持有 update() 返回的 masked 对象，
      // 这里只认数据库 raw 行，避免把 '***' 写入可回滚快照。
      const rawApp = await this.findByIdRaw(app.id);
      if (!rawApp.version) return;
      const snapshot = {
        id: rawApp.id,
        name: rawApp.name,
        description: rawApp.description,
        version: rawApp.version,
        runtime: rawApp.runtime,
        status: rawApp.status,
        gitRepo: rawApp.gitRepo,
        gitBranch: rawApp.gitBranch,
        gitCommit: rawApp.gitCommit,
        packageUrl: rawApp.packageUrl,
        manifest: rawApp.manifest,
        env: rawApp.env,
        entrypoint: rawApp.entrypoint,
      };
      const existing = await this.versionRepo.findOne({
        where: {
          applicationId: rawApp.id,
          version: rawApp.version,
          // TypeORM 1.x：where 里的 null 字面量会抛错（不再编译成 IS NULL）。
          // 上传路径的 sourceDeploymentId 恒为 NULL，必须显式 IsNull()。
          sourceDeploymentId: IsNull(),
        },
      });
      if (existing) {
        const oldPackageUrl =
          typeof existing.snapshot?.packageUrl === "string"
            ? existing.snapshot.packageUrl
            : null;
        // 同版本重传可能同时换包和换配置；完整刷新才能让回滚包与配置成对。
        existing.snapshot = snapshot;
        // adr-026-exempt: 单行配置/派生缓存按主键回写（非并发状态机条件迁移），字段由当前调用方独占生成
        await this.versionRepo.save(existing);
        if (
          oldPackageUrl &&
          rawApp.packageUrl &&
          oldPackageUrl !== rawApp.packageUrl
        ) {
          // 旧 zip 若已无其他快照引用则清理（best-effort，见 helper 注释）。
          await this.unlinkSupersededPackage(
            oldPackageUrl,
            rawApp.id,
            existing.id,
          );
        }
        return;
      }
      await this.versionRepo.save(
        this.versionRepo.create({
          applicationId: rawApp.id,
          version: rawApp.version,
          gitCommit: rawApp.gitCommit ?? null,
          sourceDeploymentId: null,
          // 上传即可回滚（详见方法头注）：与部署路径同取 released 语义，
          // 否则 zip 上传的版本会被回滚守卫判为「仅已发布版本可回滚」。
          status: "released",
          snapshot,
          createdBy: user?.id != null ? String(user.id) : null,
          description: "Package upload",
        }),
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      // 并发上传同一版本号时唯一索引 (applicationId, version) 会让后者 23505，
      // 首个写入者已落行——静默即可，不阻断上传。
      this.logger.warn(
        `recordUploadVersion: failed to snapshot ${app.id}@${app.version}: ${msg}`,
      );
    }
  }

  async create(
    dto: CreateApplicationDto,
    // P2 溯源修复：user 结构放宽出 username（控制器传完整 AuthUser），审计随行。
    user?: { id: number; username?: string; role?: UserRole } | null,
    /**
     * R71：`packageUrl` 的**来源声明**。上传控制器用 `API_BASE_URL` 自己拼 URL
     * （开发环境常见 `http://localhost:3000`），那不是用户输入 ⇒ 由它显式声明
     * `trustedPackageUrl: true` 跳过用户载荷闸；用户 POST/PATCH 的路径不传。
     */
    opts?: { trustedPackageUrl?: boolean },
  ): Promise<Application> {
    await this.assertUserSuppliedPackageUrl(dto.packageUrl, opts);
    const existing = await this.findByName(dto.name);
    if (existing) {
      throw new AppError(ErrorCode.APPLICATION_NAME_EXISTS, { name: dto.name });
    }
    // MUTEX-01：挂组前置校验（FK 只兜底 23503 → 500；前置给 400/404 更可读）。
    if (dto.mutexGroupId) await this.assertMutexGroupExists(dto.mutexGroupId);
    // ADR-013：projectId 规范化 + 项目 editor 权限（ADMIN 放行）。
    const projectId = await this.resolveProjectIdForWrite(dto.projectId, user);

    const app = this.repo.create({
      ...dto,
      ...(projectId !== undefined ? { projectId } : {}),
      status: dto.gitRepo
        ? ApplicationStatus.DEPLOYING
        : ApplicationStatus.ACTIVE,
      // NF-03: 创建即落 owner（含 ADMIN 创建——可追溯，为 AUTH-02 读面预铺）
      ownerUserId: user?.id ?? null,
    });
    let saved: Application;
    try {
      // adr-026-exempt: 创建 INSERT —— entity 来自 repo.create，无前置状态可断言。
      saved = await this.repo.save(app);
    } catch (err) {
      // 并发同名 TOCTOU：findByName 预检之后撞 applications.name 的唯一约束 → 409。
      // 严格判据：先认 23505，再按约束名精确匹配；命中别的唯一索引/主键时不吞，
      // 原样抛出交给全局 filter（避免把别的冲突误报成「应用名已存在」）。
      if (
        isUniqueViolation(err) &&
        uniqueConstraintName(err) === APPLICATION_NAME_UNIQUE_CONSTRAINT
      ) {
        throw new AppError(ErrorCode.APPLICATION_NAME_EXISTS, {
          name: dto.name,
        });
      }
      throw err;
    }
    this.logger.log(
      `Application created: ${sanitizeLogText(saved.name)} (${saved.id})`,
    );
    // D3-B-P1-2: 创建落证（applicationId + 操作人）。
    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "application.create",
      resourceId: saved.id,
      detail: { name: saved.name },
    });

    // If gitRepo is provided, trigger async deployment
    if (dto.gitRepo) {
      this.deployFromGit(
        saved.id,
        dto.gitRepo,
        dto.gitBranch || "main",
        dto.gitCommit,
      ).catch((err) => {
        this.logger.error(
          `Deployment failed for ${sanitizeLogText(saved.name)}: ${sanitizeLogText(err instanceof Error ? err.message : String(err))}`,
        );
      });
    }

    // SENSITIVE-READ: 与 findById/update 同一出站掩码——create 的 201 响应
    // 此前直接回 save() 的实体，用户提交的 env secret 类键明文随响应出站。
    // saved 里的 DB 值保持明文（部署推送要用），只在此处投影掩码副本。
    return this.maskReadSurface(saved);
  }

  /**
   * R71：**用户可写 `packageUrl` 的 accept 期 host 闸**。
   *
   * ## 为什么 admin 也需要这道闸（契约 `networkPolicy.enforcement`）
   * `CreateApplicationDto.packageUrl` 是用户可写的 URL，`create()`/`update()`
   * 用 `...dto` 直接落库；随后 zip 通道派发时 admin 把它**原样注入**下发载荷
   * （`executor.service.ts` 的 `buildDispatchTaskPayload(task, app.packageUrl)`），
   * 由**执行器**去下载。⇒ 一条「用户 → admin → 执行器」的 SSRF 路径：
   * 契约要求 `stage=accept`（同步拒）且 `mustNotLeaveLiveEntry`（不得留下
   * 指向内网/元数据的 live entry）——此前这条路**没有任何 host 闸**
   * （`gitRepo` 有 `assertSafeGitRepoUrl`，`packageUrl` 没有）。
   *
   * ## 为什么用 `policy: 'executor'` + 强制 `allowPrivateNetwork: true`
   * 这个 URL 是**执行器**去取的（posture 与执行器面同档）；而 RFC1918 必须放行
   * —— 上传流自己拼的 `packageUrl` 指向 admin 的 `API_BASE_URL`，内网部署下
   * 就是 `10.x`/`172.16.x`。把闸放在「用户输入」这一侧后，被拦住的恰好是
   * 恒拒类（元数据 / 链路本地 / 回环 / CGNAT / 组播 / 保留段），而不是内网文件服务。
   *
   * ## 为什么上传流要显式豁免
   * 上传控制器的 URL 由 `API_BASE_URL` 生成（开发环境 `localhost`），**不是用户
   * 输入**。若不区分来源而一刀切，`http://localhost:3000/...` 会被环回规则拒掉
   * ⇒ zip 上传直接坏掉（真实回归）。故只对「用户提交」的路径生效。
   *
   * `undefined` / 空串 ⇒ 不校验（未设置 packageUrl 是合法状态）。
   */
  private async assertUserSuppliedPackageUrl(
    packageUrl: string | undefined,
    opts?: { trustedPackageUrl?: boolean },
  ): Promise<void> {
    if (opts?.trustedPackageUrl === true) return;
    const value = typeof packageUrl === "string" ? packageUrl.trim() : "";
    if (!value) return;
    // 复用既有闸层（不写第二份判定）：executor posture + 私网放行。
    await assertAndPinHttpUrl(value, {
      allowPrivateNetwork: true,
      policy: "executor",
    });
  }

  /**
   * MUTEX-01：互斥组存在性校验（挂组写面的前置 404；经 repo.manager 直查
   * MutexGroup，避免为一次校验引入对 MutexGroupService 的依赖）。
   */
  private async assertMutexGroupExists(groupId: string): Promise<void> {
    const rows: Array<{ id: string }> = await this.repo.manager.query(
      `SELECT "id" FROM "mutex_groups" WHERE "id" = $1 LIMIT 1`,
      [groupId],
    );
    if (!rows[0]) {
      throw new AppError(ErrorCode.MUTEX_GROUP_NOT_FOUND, { groupId });
    }
  }

  async update(
    id: string,
    dto: UpdateApplicationDto,
    // P2 溯源修复：user 结构放宽出 username（控制器传完整 AuthUser），审计随行。
    user?: { id: number; role: UserRole; username?: string } | null,
    opts?: { systemBypass?: boolean; trustedPackageUrl?: boolean },
  ): Promise<Application> {
    // R71：与 create 同一道闸（update 同样是 accept 面，且是 PATCH 的主路径）。
    await this.assertUserSuppliedPackageUrl(
      (dto as { packageUrl?: string }).packageUrl,
      opts,
    );
    // NF-03: 写面属主守卫（先取原始行再校验，避免脱敏面误判）。
    // systemBypass：机器面（发版 webhook HMAC 已鉴权）更新版本号不走
    // 用户属主语义——webhook 是 @Public CI 通道，无 AuthUser 可言。
    if (!opts?.systemBypass) {
      const owned = await this.findByIdRaw(id);
      // AUTH-02: 项目 editor/admin 亦可改（只增放行）
      await this.assertCanWriteProjectAware(owned, user);
    }
    // ADR-013：显式提供 projectId 时校验目标项目写权（ADMIN 放行）。
    const projectId = opts?.systemBypass
      ? undefined
      : await this.resolveProjectIdForWrite(dto.projectId, user);
    // R1: load the RAW row, never the masked findById() result — saving a
    // masked entity back would persist '***' over the real secret env
    // values (webhook version bumps and upload upserts both flow through
    // here without touching env). The response is masked again so the
    // public webhook route can never echo raw secrets.
    // MUTEX-01：换组/挂组前置校验（同 create；显式 null = 摘组，放行）。
    if (dto.mutexGroupId) await this.assertMutexGroupExists(dto.mutexGroupId);
    const app = await this.findByIdRaw(id);
    const next: UpdateApplicationDto = dto.env
      ? {
          ...dto,
          env: this.mergeEnvPreservingMaskedEcho(app.env, dto.env),
        }
      : dto;
    if (projectId !== undefined) {
      (next as UpdateApplicationDto & { projectId?: string | null }).projectId =
        projectId;
    }
    // R61（ADR-026 规则 4）：只写本次 PATCH **真正带来的列**，不整行回写。
    //
    // `app` 是上面 findByIdRaw 的快照；整行 save 会把快照里的 status / manifest /
    // gitRepo 等一并写回。窗口内若有一次部署刚把 status 推到 DEPLOYING/RUNNING，
    // 这次「改描述」就会把它按旧值盖回去——而 deployFromGit 的收尾谓词要求
    // status=DEPLOYING，一旦被盖掉，那次部署就永远收不了尾（卡在 DEPLOYING）。
    // 注：env 已在上面按「保留掩码位」合并（R1），仍走 patch 原样落库。
    // adr-026-exempt: patch 只含 dto 显式带来的键（无顺手带回的旧值）；status 仅在调用方
    // 显式给出时进 patch，故不加状态谓词（加了会让管理员显式设状态在并发部署时凭空失败）。
    const patch = next as unknown as Record<string, unknown>;
    if (Object.keys(patch).length > 0) {
      await this.repo.update({ id }, patch);
    }
    const saved = { ...app, ...patch } as Application;
    // D3-B-P1-2: 更新落证（systemBypass=CI webhook 无操作人，userId 留空）。
    if (!opts?.systemBypass) {
      await this.writeAudit({
        userId: user?.id,
        username: user?.username,
        action: "application.update",
        resourceId: id,
      });
    }
    return this.maskReadSurface(saved);
  }

  /**
   * R18/R9c: local upload root for application packages (uploads/packages
   * under the process working directory — the same directory the upload
   * endpoint writes into and main.ts serves statically).
   */
  private static readonly PACKAGE_UPLOAD_ROOT = path.normalize(
    path.join(process.cwd(), "uploads", "packages"),
  );

  /**
   * P0（UX-AUDIT-2026-09-21 §P0-3）：删除前的**影响面预览**。
   *
   * 此前确认框只说"删除后无法恢复"，而实际后果远不止删掉这一条记录：
   *   ① 部署行被 `AppDeployment` 的 onDelete: CASCADE 静默删除（回滚点消失）；
   *   ② 本地打包 zip 被物理 unlink（不可恢复）；
   *   ③ **引用它的任务不会消失**，只是 applicationId 被 `onDelete: "SET NULL"`
   *      置空——任务照旧按 cron 调度，但代码来源已断，此后每次执行都失败，
   *      而排查入口（应用详情页）已经不存在了。
   *
   * ③ 是用户完全无从知晓的那一条，也是本接口存在的理由：让确认框能如实列出
   * "N 个任务将失去代码来源"。
   */
  async describeRemovalImpact(
    id: string,
    user?: { id: number; role: UserRole } | null,
  ): Promise<{
    applicationName: string;
    tasksLosingSource: number;
    deploymentCount: number;
    packageFileWillBeDeleted: boolean;
  }> {
    const app = await this.findById(id, user);
    if (user) await this.assertCanWriteProjectAware(app, user);
    const deployments = await this.findDeploymentsForRemovalFanout(id);
    // 任务数走 TaskService（弱引用，无 ORM 关系可直接 count）；TaskService 未
    // 接线时保守返回 0 而不是抛错——预览失败不该让"删除"整条路走不通。
    let tasksLosingSource = 0;
    if (this._taskService) {
      try {
        const result = await this._taskService.findAll({
          applicationId: id,
        } as never);
        // DEEP-AUDIT B·4.1：读**分页 total** 而非 items.length——findAll 是
        // 分页接口（缺省 pageSize=20），应用下任务超过一页时旧口径把影响面
        // 截死在 20，确认框会少报（"3 个任务失去代码来源"实为 37 个）。
        // total 缺席（旧返回形态/裸数组兼容）才回落 items.length。
        const paginated = result as { total?: number; items?: unknown[] };
        const items = (paginated?.items ?? result) as unknown[];
        tasksLosingSource =
          typeof paginated?.total === "number"
            ? paginated.total
            : Array.isArray(items)
              ? items.length
              : 0;
      } catch (err: unknown) {
        this.logger.warn(
          `Removal impact: task count unavailable for application ${id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return {
      applicationName: app.name,
      tasksLosingSource,
      deploymentCount: deployments.length,
      // 只对"本地托管的包"为真——远程/用户自带 URL 不会被 unlink
      packageFileWillBeDeleted: Boolean(
        app.packageUrl && this.resolveLocalPackagePath(app.packageUrl),
      ),
    };
  }

  async remove(
    id: string,
    // P2 溯源修复：user 结构放宽出 username（控制器传完整 AuthUser），审计随行。
    user?: { id: number; role: UserRole; username?: string } | null,
  ): Promise<void> {
    const app = await this.findById(id);
    // NF-03: 写面属主守卫（同 update）+ AUTH-02 项目角色放行
    await this.assertCanWriteProjectAware(app, user);
    // A-5: 删除前校验在途部署——deploy() 的推送是 fire-and-forget（重试约
    // 90s），窗口内删掉应用会把部署行级联删除，执行器随后跑起一个数据库里
    // 已无行对应的孤儿进程；审批中的请求被静默级联删除同样是用户无从知晓的
    // 丢动作。存在在途行（PENDING/DEPLOYING/UPGRADING 或待审批）时 409，
    // 让用户先取消/等终态再删。
    await this.assertNoInFlightDeployment(id, app.name);
    // NETOPT-8③: repo.remove 之前先取部署行——AppDeployment 对应用是
    // @ManyToOne(onDelete: CASCADE)，应用行一删部署行静默级联消失，此后
    // 既查不到执行器集合，/app-stop 通路也不可达。
    const deployments = await this.findDeploymentsForRemovalFanout(id);
    // R5a：先枚举本应用引用的全部本地包 URL（当前行 + 版本快照）。必须赶在
    // repo.remove 之前——版本行随应用行 CASCADE 消失，之后快照里的 URL 不可
    // 再枚举，钉住的历史包会退化为孤儿文件。
    const packageUrls = await this.collectLocalPackageUrls(app);
    // R261: 真实 TypeORM remove() 会就地清空 generated uuid 主键（实体 id →
    // undefined）。必须在 repo.remove 之前钉住稳定 appId 快照（优先实体 id，
    // 回退入参 id）与 name 快照：否则下面的 fanOutAppRemovalToExecutors(app.id,
    // app.name, ...) 拿到的是被清空的 id，application.remove.fanout 审计
    // resourceId=null / detail.appId 缺失，无法按应用 ID 检索。单测此前漏检是
    // 因为 appRepo.remove 的 mock 没清空实体 id。
    // 注意：application.delete 审计仍用**入参 id**（见下方 writeAudit），不随
    // 实体快照变化；name 快照供删除日志、delete 审计 detail 与扇出审计共用。
    const stableAppId = app.id ?? id;
    const appNameSnapshot = app.name;
    await this.repo.remove(app);
    // R18/R9c: the application row may point at a locally served package
    // (uploads/packages/...). Best-effort unlink AFTER the DB row is gone
    // (an unlink failure then only leaves a harmless orphan file; deleting
    // first would leave a live row pointing at a missing file) — but ONLY
    // for paths that resolve inside this service's own upload root (the
    // packageUrl host can be remote or user-supplied, so an unvalidated
    // unlink would allow deleting arbitrary absolute paths).
    // R5a：内容寻址后同一路径可能被多条版本快照钉住（同字节不同版本号），它们
    // 已随上面的级联一起消失；但其他应用行（用户手填 packageUrl 指进本应用
    // 子树/共用旧扁平文件名）仍可能引用同一文件——逐 URL 全局查引用，无其他
    // 引用才删（查询失败按有引用处理：宁留孤儿，不误删，同
    // unlinkSupersededPackage 哲学）。
    for (const url of packageUrls) {
      const toDelete = this.resolveLocalPackagePath(url);
      if (!toDelete) continue;
      try {
        if (await this.isPackageUrlReferencedElsewhere(url)) continue;
        await fs.promises.unlink(toDelete);
        await this.reclaimEmptyPackageDirs(toDelete);
        this.logger.log(`Deleted package file: ${sanitizeLogText(toDelete)}`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Failed to delete package file ${sanitizeLogText(toDelete)}: ${sanitizeLogText(msg)}`,
        );
      }
    }
    this.logger.log(`Application removed: ${sanitizeLogText(appNameSnapshot)}`);
    // D3-B-P1-2: 删除落证（applicationId + 操作人 + 名称）。resourceId 保持
    // 入参 id；name 用 repo.remove 之前钉住的快照（防御实体被 ORM 改写）。
    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "application.delete",
      resourceId: id,
      detail: { name: appNameSnapshot },
    });
    // NETOPT-8③: DB 删除完成后 best-effort 并行扇出（先 stop 后 uninstall）。
    // 任何失败只 warn，绝不外抛——删除应用不得因执行器不可达而失败。
    // DEEP-AUDIT B·4.3: 扇出不再"发完即忘"——成功/失败台数与失败目标落审计，
    // 有失败时附一条告警通知（通知自身 fail-open，不影响删除主链）。
    await this.fanOutAppRemovalToExecutors(
      stableAppId,
      appNameSnapshot,
      deployments,
      user?.id,
      user?.username,
    );
  }

  /**
   * NETOPT-8③: 单次执行器清理通知的超时（5s，处在任务要求的 5-10s 区间下
   * 沿——扇出最多 stop×N + 1 次 uninstall，收紧超时让删除接口不被慢执行器
   * 拖太久）。
   */
  private static readonly EXECUTOR_REMOVAL_NOTIFY_TIMEOUT_MS = 5_000;

  /**
   * R5（api-runtime-round2）：deployments 清理扇出的并发上限（审计要求 ≤4）。
   * 上限而非「全并行」：单台执行器要并发承接 D 个 stop，D 大时全开会把它打满
   * 且把控制面自己的连接池占住；4 与「串行 vs 一次全发」的中点，且 8 条
   * deployment 时正好两轮跑完。
   */
  private static readonly CLEANUP_FANOUT_CONCURRENCY = 4;

  /**
   * A-5: 删除应用前的在途部署校验。deploymentRepo 缺席（既有单测装配）时
   * 跳过校验（删除主链不受影响）；查询本身无 try/catch——DB 故障与其他
   * 删除路径的 DB 故障同一暴露面（500），不为安全闸做 fail-open。
   */
  private async assertNoInFlightDeployment(
    appId: string,
    appName: string,
  ): Promise<void> {
    if (!this.deploymentRepo) return;
    const inFlight = await this.deploymentRepo.findOne({
      where: [
        {
          applicationId: appId,
          status: In([
            DeploymentStatus.PENDING,
            DeploymentStatus.DEPLOYING,
            DeploymentStatus.UPGRADING,
          ]),
        },
        // 待审批行复用 status=PENDING，已被上一分支覆盖；此处按审批状态
        // 独立再拦一次（数据漂移容错——status 被人工改动过的行也出不去）。
        {
          applicationId: appId,
          approvalStatus: DeploymentApprovalStatus.PENDING_APPROVAL,
        },
      ],
    });
    if (inFlight) {
      const approval = inFlight.approvalStatus
        ? `, approval=${inFlight.approvalStatus}`
        : "";
      throw new AppError(ErrorCode.APPLICATION_HAS_IN_FLIGHT_DEPLOYMENT, {
        name: appName,
        detail: ` (id=${inFlight.id}, status=${inFlight.status}${approval})`,
      });
    }
  }

  /**
   * NETOPT-8③: 取该应用的部署行（id + executorAddress + executorId 三列）。
   * deploymentRepo 缺席（既有单测装配）或查询失败时返回空集——扇出跳过但删除
   * 主链照常。
   *
   * R32-C1（类别 1，同型漏改）：**必须把 executorId 一起 select 出来**。部署行
   * 自创建起就带行身份（deploy: `executorId: executor.id`，见 app-deployment.
   * entity.ts 的 executorId 列），此前这里只取 executorAddress，于是扇出只能按
   * 地址分组、传输解析也只能按地址（`repo.findOne({where:{address}})` = 首行
   * 获胜）。ADR-017 §5 允许 pull 模式同址多行并存，此时那条链路会：
   *   ① 把 app-stop/app-uninstall 投进**另一台执行器**的 pull 命令队列
   *      （executor.service.ts 的 resolveExecutorTransport 支持 id 优先，但拿不到
   *      id 就退化为地址 → 命中的是另一份安装的命令队列）；
   *   ② 同址两台被合并成一个目标，第二台的部署行没人清理（残留进程/目录）。
   * 取上行身份后同样的路径变成无歧义：按 executorId 分组、按 id 解析传输。
   * 存量/异常行（executorId 为 NULL）仍按地址分组，行为与引入前逐字节一致。
   */
  private async findDeploymentsForRemovalFanout(
    appId: string,
  ): Promise<
    { id: string; executorAddress: string | null; executorId: string | null }[]
  > {
    if (!this.deploymentRepo) return [];
    try {
      return await this.deploymentRepo.find({
        where: { applicationId: appId },
        select: { id: true, executorAddress: true, executorId: true },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `NETOPT-8③: 查询应用 ${appId} 的部署行失败，跳过执行器清理通知: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  /**
   * NETOPT-8③: 对每台有部署的执行器（R32-C1 起按**行身份**去重，无行身份才
   * 回落地址）并行扇出清理通知。
   * Promise.allSettled + 单台内部全兜底 ⇒ 整体绝不外抛。
   *
   * DEEP-AUDIT B·4.3: 扇出结果**可观测**——旧实现 allSettled 后把 per-台
   * 结果整体丢弃（单台内部又把失败吞成 warn 日志），管理台/审计里查无此败。
   * 现在收集每台结果：整体成功/失败台数 + 失败目标明细落审计
   * （action=application.remove.fanout），有失败再附一条告警通知。
   */
  private async fanOutAppRemovalToExecutors(
    appId: string,
    appName: string,
    deployments: {
      id: string;
      executorAddress: string | null;
      executorId?: string | null;
    }[],
    userId?: number,
    // P2 溯源修复：删除人 username 随扇出审计落证（同 remove 的 writeAudit）。
    username?: string,
  ): Promise<void> {
    // R32-C1（类别 1）：分组键优先用**行身份**（executorId），地址只是没有行
    // 身份时的回落（存量迁移前派发的行、或部署行早于 executorId 列的历史）。
    // 此前一律按地址分组：pull 同址多行时两台执行器会被折叠成一个目标，
    // 后者的部署行从此无人清理，而前者的队列会被塞进别人的命令。
    const targetsByKey = new Map<
      string,
      {
        key: string;
        executorId: string | null;
        address: string;
        deploymentIds: string[];
      }
    >();
    for (const d of deployments) {
      const executorId = d.executorId ?? null;
      // 既无行身份也无地址的行无法作为扇出目标（旧行为同样跳过）。
      if (!executorId && !d.executorAddress) continue;
      const key = executorId ? `id:${executorId}` : `addr:${d.executorAddress}`;
      const existing = targetsByKey.get(key);
      if (existing) {
        existing.deploymentIds.push(d.id);
        continue;
      }
      targetsByKey.set(key, {
        key,
        executorId,
        address: d.executorAddress ?? "",
        deploymentIds: [d.id],
      });
    }
    if (targetsByKey.size === 0) return;
    if (!this.executorService) {
      this.logger.warn(
        `NETOPT-8③: ExecutorService 缺席，跳过应用 ${appId} 的执行器清理通知`,
      );
      return;
    }
    const targets = [...targetsByKey.values()];
    const settled = await Promise.allSettled(
      targets.map(async (target) => ({
        address: target.address,
        ...(await this.uninstallAppOnExecutor(
          appId,
          { executorId: target.executorId, address: target.address },
          target.deploymentIds,
        )),
      })),
    );
    // allSettled 语义保持：单台 promise 本身 rejected（理论不可达，防御兜底）
    // 也计为该台失败，不让防御路径把结果统计打穿。
    const results = settled.map((r, i) => {
      const address = targets[i].address;
      if (r.status === "fulfilled") return r.value;
      return {
        address,
        ok: false,
        error: r.reason instanceof Error ? r.reason.message : String(r.reason),
      };
    });
    const failed = results.filter((r) => !r.ok);
    const detail = {
      appId,
      appName,
      total: results.length,
      succeeded: results.length - failed.length,
      failed: failed.length,
      failedTargets: failed.map((f) => ({
        address: f.address,
        error: f.error,
      })),
    };
    await this.writeAudit({
      userId,
      username,
      action: "application.remove.fanout",
      resourceId: appId,
      detail,
    });
    if (failed.length === 0) return;
    const targetSummary = failed
      .map((f) => `${f.address}${f.error ? `（${f.error}）` : ""}`)
      .join("; ");
    this.logger.warn(
      `应用 ${appName}(${appId}) 删除的执行器清理有 ${failed.length}/${results.length} 台失败: ${targetSummary}`,
    );
    if (this.notificationService) {
      try {
        await this.notificationService.sendAll({
          title: `应用删除清理部分失败: ${appName}`,
          content:
            `应用 ${appName}(${appId}) 已删除，但其执行器清理扇出有 ` +
            `${failed.length}/${results.length} 台失败。失败目标: ${targetSummary}。` +
            `请登录管理台检查对应执行器上的残留部署（apps/${appId}）并手工清理。`,
          level: "warning",
        });
      } catch (err: unknown) {
        this.logger.warn(
          `扇出失败通知发送异常（best-effort 忽略）: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  /**
   * NETOPT-8③: 单台执行器的清理通知：先逐 deploymentId POST /app-stop
   * （既有端点，旧执行器也支持），再 POST /app-uninstall（新端点——旧版
   * 执行器 404 属预期，按 best-effort 失败处理只 warn 继续）。任何失败
   * 绝不外抛。
   *
   * ARCH-33（ADR-016）：pull 执行器（NAT 内）改为把整批命令投进 pull 命令
   * 队列——LPUSH 入队 + RPOP 出队是 FIFO，故按「先 stop 后 uninstall」的
   * 顺序逐条入队即还原了 push 路径的时序（先停全部 daemon，再删目录）。
   */
  private async uninstallAppOnExecutor(
    appId: string,
    target: { executorId: string | null; address: string },
    deploymentIds: string[],
  ): Promise<{ ok: boolean; error?: string }> {
    const executorService = this.executorService;
    if (!executorService)
      return { ok: false, error: "ExecutorService unavailable" };
    // R32-C1（类别 1）：本台执行器的**地址**用于 push 的 URL 与日志；解析不到
    // 行时它就等于部署行记下的地址（引入前语义）。
    const address = target.address;

    // ARCH-33: 先判一次传输方式——整批命令要么全走 pull，要么全走 push，
    // 不允许一台执行器上两条路径混发（否则 stop 走队列、uninstall 走 HTTP，
    // 时序就乱了）。resolveExecutorTransport 是纯读判定，不会产生副作用。
    //
    // R32-C1（类别 1，同型漏改）：**传 executorId**（部署行自带，调用方已按行
    // 身份分组）。resolveExecutorTransport 本就是 id 优先、地址只是回落；此前
    // 调用点只给 address，于是 pull 同址多行时首行获胜 → 清理命令入错队列、
    // 另一台永远收不到自己的 app-stop/app-uninstall。
    const transport = await executorService
      .resolveExecutorTransport({
        executorId: target.executorId,
        address: target.address,
      })
      .catch((): ExecutorTransport => ({
        mode: "push" as const,
        executor: null,
      }));
    if (transport.mode === "unresolved") {
      // R260：unresolved 按 reason 分流文案——**歧义不是"行不存在"**。
      // 审计 detail.failedTargets[].error、告警、warn 日志都写真原因：同址多行
      // （legacy 部署行 executorId=null）被误报成悬空行会让排障方向完全相反
      // （口径同 pushDeployToExecutor / stop 的中文歧义文案）。
      // 两种 reason 都 fail-closed：不入队、不 push、不回退快照地址；清理是
      // best-effort，如实回报失败即可。
      const reason = transport.reason ?? "unknown";
      const msg =
        reason === "executor-address-ambiguous"
          ? `地址匹配多条执行器，无法确定清理目标（executorId=${target.executorId ?? "(none)"}，地址 ${address}）——请重新选择执行器后重试`
          : `executor row ${target.executorId ?? "(none)"} no longer exists`;
      this.logger.warn(
        `NETOPT-8③/R260: 清理命令跳过 appId=${appId}（地址 ${address}，reason=${reason}）：${msg}`,
      );
      return { ok: false, error: msg };
    }
    if (transport.mode === "pull" && transport.executor) {
      const executorId = transport.executor.id;
      try {
        for (const deploymentId of deploymentIds) {
          await executorService.enqueueExecutorCommand(executorId, "app-stop", {
            deploymentId,
          });
        }
        await executorService.enqueueExecutorCommand(
          executorId,
          "app-uninstall",
          {
            appId,
          },
        );
        this.logger.log(
          `NETOPT-8③/ARCH-33: 应用 ${appId} 的清理命令已入队（executor=${address}，` +
            `stop×${deploymentIds.length} + uninstall×1，pull 通道）`,
        );
        return { ok: true };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `NETOPT-8③/ARCH-33: 清理命令入队失败（best-effort 继续），executor=${address}: ${msg}`,
        );
        return { ok: false, error: msg };
      }
    }

    // DEEP-AUDIT B·4.3: 失败不再只留 warn 日志——逐台记录并回传给扇出层
    // 聚合落审计（app-stop/app-uninstall 的 best-effort 语义不变：单条失败
    // 继续走完剩余通知，绝不中断本轮清理）。
    //
    // R5（api-runtime-round2）：pin（`assertAndPinExecutorUrl` = DNS 解析 +
    // TLS 复核/连接固定）与 token headers（DB-first 解析）在一次清理里是
    // **不变量**：`address` 是本方法的入参常量（同一次调用不可能换执行器），
    // 两个端点又都由它派生 URL ⇒ 同 host。旧实现把这两步放在逐 deployment
    // 的循环里，D 条部署 = D 次 DNS+TLS+DB；现在各算一次。
    // deployments 的 stop 走**有界并发**（≤ CLEANUP_FANOUT_CONCURRENCY）；
    // app-uninstall 必须等全部 stop 落地后才发——顺序是语义的一部分
    // （先停全部 daemon 再删目录），故不并入同一个并发池。
    const stopUrl = executorService.getExecutorUrl(address, "api/app-stop");
    const uninstallUrl = executorService.getExecutorUrl(
      address,
      "api/app-uninstall",
    );
    // stop 与 uninstall 共用同一份请求配置（pin 是按 **host** 固定的 http(s)
    // Agent；两个 URL 的 host 同源 ⇒ 一次 pin 覆盖两个端点）。共享同一个字面量
    // 是安全的：axios 每个请求都先 mergeConfig 出**新** config、并把 headers 归一
    // 成新的 AxiosHeaders 实例，不会原地改这个对象。若将来给 axios 挂会改 config
    // 的拦截器，这里必须改成 `() => ({ ... })` 工厂。
    const requestConfig = {
      timeout: ApplicationService.EXECUTOR_REMOVAL_NOTIFY_TIMEOUT_MS,
      headers: await this.getExecutorAuthHeaders(executorService),
      maxRedirects: 0,
      ...pinnedAxiosConfig(await assertAndPinExecutorUrl(stopUrl)),
    };
    const stopErrors = await this.mapBounded(
      deploymentIds,
      ApplicationService.CLEANUP_FANOUT_CONCURRENCY,
      async (deploymentId) => {
        try {
          await axios.post(stopUrl, { deploymentId }, requestConfig);
          return null;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `NETOPT-8③: app-stop 通知失败（best-effort 继续），executor=${address} deployment=${deploymentId}: ${msg}`,
          );
          return `app-stop(${deploymentId}): ${msg}`;
        }
      },
    );
    // 栅栏：上面的 mapBounded 已 await 完**全部** stop（含失败者），此处才发
    // uninstall。汇总顺序与旧串行循环逐字一致（按 deploymentIds 顺序 join）。
    const errors = stopErrors.filter((e): e is string => e !== null);
    try {
      await axios.post(uninstallUrl, { appId }, requestConfig);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`app-uninstall: ${msg}`);
      this.logger.warn(
        `NETOPT-8③: app-uninstall 通知失败（旧版执行器可能不支持该端点，best-effort 忽略），executor=${address}: ${msg}`,
      );
    }
    if (errors.length > 0) {
      return { ok: false, error: errors.join("; ") };
    }
    return { ok: true };
  }

  /**
   * R5：有界并发 map（手写 worker 池，与 execution-callback 的
   * `runWithConcurrency` 同一形态；为一个扇出引入 p-limit 不值）。
   * 结果**按输入顺序**返回；单个 worker 的异常由 `fn` 自己兜住（本方法不聚合
   * 异常，调用方没有 reject 路径）。
   */
  private async mapBounded<T, R>(
    items: readonly T[],
    limit: number,
    fn: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let next = 0;
    const runners = Array.from(
      { length: Math.min(limit, items.length) },
      async () => {
        for (;;) {
          const index = next;
          next += 1;
          if (index >= items.length) return;
          results[index] = await fn(items[index]);
        }
      },
    );
    await Promise.all(runners);
    return results;
  }

  /** NETOPT-8③: executor 请求头（Bearer 共享令牌，DB-first 解析失败降级无头） */
  private async getExecutorAuthHeaders(
    executorService: ExecutorService,
  ): Promise<Record<string, string>> {
    try {
      const token = await executorService.getSharedToken();
      return token ? { Authorization: `Bearer ${token}` } : {};
    } catch {
      return {};
    }
  }

  /**
   * R18/R9c: map a stored packageUrl to a local file path under
   * uploads/packages, or return null when the URL is remote, malformed, or
   * escapes the upload root (path-traversal / arbitrary-delete guard).
   * R5a：两种并存形态——旧扁平 `uploads/packages/<name>_<ts>.zip`（单段，
   * 存量数据原地保留）与新内容寻址 `uploads/packages/<appId>/<sha256>/<name>.zip`
   * （三段）。其余段数（含更深层嵌套）一律拒绝，路径穿越守卫逐段生效。
   */
  private resolveLocalPackagePath(packageUrl: string): string | null {
    try {
      const url = new URL(packageUrl);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      const decoded = decodeURIComponent(url.pathname);
      const marker = "/uploads/packages/";
      const idx = decoded.indexOf(marker);
      if (idx === -1) return null;
      const segments = decoded.slice(idx + marker.length).split("/");
      // 只认两种合法段数：旧扁平（1 段）与新内容寻址（3 段）。两段或更深
      //（含构造性的半嵌套形态）都不属于任何一版上传写入过的布局，拒绝。
      if (segments.length !== 1 && segments.length !== 3) return null;
      if (
        segments.some(
          (segment) =>
            !segment || segment.includes("..") || segment.includes("\\"),
        )
      ) {
        return null;
      }
      const resolved = path.normalize(
        path.join(ApplicationService.PACKAGE_UPLOAD_ROOT, ...segments),
      );
      // Containment check: the resolved path must stay inside the upload root.
      if (
        resolved !== ApplicationService.PACKAGE_UPLOAD_ROOT &&
        !resolved.startsWith(ApplicationService.PACKAGE_UPLOAD_ROOT + path.sep)
      ) {
        return null;
      }
      return resolved;
    } catch {
      return null;
    }
  }

  /**
   * AI health analysis for an application.
   * Aggregates execution stats across all tasks belonging to this app,
   * then calls the AI service to produce a health assessment.
   */
  async analyzeHealth(appId: string): Promise<{
    appId: string;
    appName: string;
    analysis: string;
    stats: {
      totalTasks: number;
      avgSuccessRate: number;
      avgDuration: number;
      criticalTasks: string[];
    };
  }> {
    const app = await this.findById(appId);

    // Gather task-level stats via TaskService
    let tasks: Array<{ id: string; name: string }> = [];
    if (this._taskService) {
      const result = await this._taskService.findAll({
        applicationId: appId,
        page: 1,
        pageSize: 100,
      } as any);
      // R-21（DEFERRED-CROSS-SCOPE）: paginate 双键保留（list/items 并存），
      // 此处读 canonical items（范围外 packages/acf-cli 仍读 list，故不收敛）。
      tasks = (result.items || result) as Array<{ id: string; name: string }>;
    }

    // Gather stats for each task concurrently
    const statsResults = await Promise.allSettled(
      tasks.map((t) =>
        this._taskService
          ? this._taskService.getExecutionStats(t.id)
          : Promise.resolve({ successRate: 100, avgDuration: 0, totalRuns: 0 }),
      ),
    );

    const statsArray = statsResults
      .map((r, i) =>
        r.status === "fulfilled"
          ? { ...r.value, taskId: tasks[i].id, taskName: tasks[i].name }
          : null,
      )
      .filter(Boolean) as Array<{
      taskId: string;
      taskName: string;
      successRate: number;
      avgDuration: number;
      totalRuns: number;
    }>;

    const mean = (pick: (s: (typeof statsArray)[number]) => number): number =>
      statsArray.length === 0
        ? 0
        : statsArray.reduce((sum, s) => sum + pick(s), 0) / statsArray.length;
    // 无人跑过 ⇒ 中性值（成功率 100%、时延 0）；有数据时成功率保留 1 位小数。
    const successRate = Math.round(mean((s) => s.successRate) * 10) / 10;
    const avgSuccessRate = statsArray.length === 0 ? 100 : successRate;
    const avgDuration = Math.round(mean((s) => s.avgDuration));
    const criticalTasks = statsArray
      .filter((s) => s.successRate < 50 && s.totalRuns > 3)
      .map((s) => s.taskName);

    const analysis = await this.aiService.analyzeAppHealth(app.name, {
      totalTasks: tasks.length,
      avgSuccessRate,
      avgDurationMs: avgDuration,
      criticalTasks,
      perTask: statsArray.map((s) => ({
        name: s.taskName,
        successRate: s.successRate,
        avgDuration: s.avgDuration,
        totalRuns: s.totalRuns,
      })),
    });

    return {
      appId: app.id,
      appName: app.name,
      analysis:
        analysis || "AI analysis not available (AI provider not configured).",
      stats: {
        totalTasks: tasks.length,
        avgSuccessRate,
        avgDuration,
        criticalTasks,
      },
    };
  }

  async deployFromGit(
    id: string,
    gitRepo: string,
    gitBranch: string,
    gitCommit?: string,
  ): Promise<void> {
    // R1: this path saves the entity back (status/git metadata/manifest) —
    // it must operate on the RAW row, otherwise the masked read surface
    // would persist '***' over the real secret env values.
    const app = await this.findByIdRaw(id);
    app.status = ApplicationStatus.DEPLOYING;
    app.gitRepo = gitRepo;
    app.gitBranch = gitBranch;
    if (gitCommit) app.gitCommit = gitCommit;
    // R54（ADR-026 规则 4）：只写本次真正改变的 4 列，**不整行 save**。
    // 这个方法的窗口是**分钟级**（clone + 构建 + 部署），跨窗口的整行回写会把期间管理台改的
    // name / description / env / manifest 全部按进入方法时的快照写回。
    // 顺带把 R-01（掩码副本落库）从「靠 RAW 取数规避」变成**结构上不可能**：patch 里没有 env，
    // 就不存在把 '***' 写进 secrets 的路径。
    // 条件写：**同一应用同一时刻只允许一次部署**（与 app-deployment 模块的 in-flight
    // 唯一索引同一姿态）。DEPLOYING 是「已有人占位」的唯一含义，把它写进 WHERE：
    // 命中 0 说明另一个部署正在进行，本次直接让位（不再往下 clone/构建/收尾，
    // 否则两次部署会互相覆盖 status 与 manifest）。
    const started = await this.repo.update(
      { id, status: Not(In([ApplicationStatus.DEPLOYING])) },
      {
        status: ApplicationStatus.DEPLOYING,
        gitRepo,
        gitBranch,
        ...(gitCommit ? { gitCommit } : {}),
      },
    );
    if (!started.affected) {
      this.logger.warn(
        `deployFromGit(${id}): 已有部署在进行中（status=DEPLOYING），本次让位`,
      );
      return;
    }
    // D3-B-P1-2: git 部署触发落证（applicationId + git 元信息）。
    await this.writeAudit({
      action: "application.deploy",
      resourceId: id,
      detail: { gitRepo, gitBranch, gitCommit: gitCommit ?? null },
    });

    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "autocodeflow-deploy-"),
    );
    try {
      // SEC: validate branch name and repo URL to prevent command injection
      if (!/^[a-zA-Z0-9._/\-]+$/.test(gitBranch)) {
        throw new AppError(ErrorCode.GIT_BRANCH_NAME_INVALID, {
          branch: gitBranch,
        });
      }
      if (!/^(https?:\/\/|git@|ssh:\/\/)[\w.\-/:@]+(\.git)?$/.test(gitRepo)) {
        throw new AppError(ErrorCode.GIT_REPO_URL_FORMAT_INVALID, {
          repo: gitRepo,
        });
      }
      // R4: the regex above only checks the FORMAT — a well-formed
      // http://169.254.169.254/... or http://127.0.0.1:8080/... repo would
      // make `git clone` an unauthenticated-by-network SSRF first hop.
      // Reuse the safe-http classification to refuse metadata / link-local /
      // loopback / reserved hosts before the clone runs (public and private
      // LAN git servers keep working).
      await assertSafeGitRepoUrl(gitRepo);

      this.logger.log(`Cloning ${gitRepo}@${gitBranch} into ${tmpDir}`);
      // SEC: spawn with array args — no shell expansion, no injection risk.
      // R4: async (child_process spawn + Promise) instead of the blocking
      // sync spawn variant, which froze the entire NestJS event loop (every
      // request, heartbeat and BullMQ job) for up to the 120s clone timeout.
      // Error semantics are preserved: non-zero exit / timeout / spawn
      // failure surface stderr (or a generic message) as a thrown Error.
      const cloneResult = await spawnAsync(
        "git",
        ["clone", "--depth", "1", "--branch", gitBranch, gitRepo, tmpDir],
        { timeout: 120_000 },
      );
      if (cloneResult.status !== 0) {
        const errMsg = cloneResult.stderr || "git clone failed";
        throw new Error(errMsg);
      }

      const revResult = await spawnAsync(
        "git",
        ["-C", tmpDir, "rev-parse", "HEAD"],
        {
          timeout: 10_000,
        },
      );
      if (revResult.status !== 0)
        throw new AppError(ErrorCode.GIT_REV_PARSE_FAILED);
      app.gitCommit = (revResult.stdout || "").trim();

      // Parse manifest.json and auto-register tasks
      const manifestPath = path.join(tmpDir, "manifest.json");
      if (fs.existsSync(manifestPath)) {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
        app.manifest = manifest;
        app.runtime = manifest.runtime || app.runtime;
        app.entrypoint = manifest.entrypoint || app.entrypoint;

        if (Array.isArray(manifest.tasks) && this._taskService) {
          this.logger.log(
            `Auto-registering ${manifest.tasks.length} tasks from manifest.json`,
          );
          // R1/R5 同轮（size-caps 棘轮零预算）：与 syncTasksFromManifest 共用
          // 同一份注册循环；git 部署路径额外落 glue 两列（历史行为，逐字保留）。
          await this.registerManifestTasks(app.id, manifest, true);
        }
      }

      // R54：收尾同样只写 status 一列，且带前置状态——**只有在这次部署仍然持有
      // DEPLOYING 时**才收尾。若窗口内已被取消/被另一次部署推进/被删，命中 0 就
      // 不要按旧快照宣布「部署成功」（否则会覆盖别人刚写的状态）。
      app.status = ApplicationStatus.ACTIVE;
      // 收尾 patch 只包含**本次部署产生的结果列**：status + rev-parse 得到的 gitCommit
      // + manifest 派生的 manifest/runtime/entrypoint（这三列在 1324/1330-1332 就地赋值，
      // 旧实现靠收尾那次整行 save 顺带落库——改列级写后必须显式带上，否则会**静默丢失**）。
      const resultPatch: Record<string, unknown> = {
        status: ApplicationStatus.ACTIVE,
        gitCommit: app.gitCommit ?? null,
        manifest: app.manifest ?? null,
        runtime: app.runtime ?? null,
        entrypoint: app.entrypoint ?? null,
      };
      const settled = await this.repo.update(
        { id, status: ApplicationStatus.DEPLOYING },
        resultPatch,
      );
      if (!settled.affected) {
        this.logger.warn(
          `deployFromGit(${id}): 部署期间状态已被并发推进，跳过 ACTIVE 收尾以保留并发结果`,
        );
      }
      this.logger.log(`Application ${app.name} deployed successfully`);
    } catch (err: unknown) {
      app.status = ApplicationStatus.FAILED;
      // 失败收尾用「未终结」谓词而不是 =DEPLOYING：失败路径上状态可能已被别人改成别的
      // 中间态，但**只要还没落到终态**，把这次失败如实记下来仍然是对的。
      const failed = await this.repo.update(
        {
          id,
          status: Not(In([ApplicationStatus.ACTIVE, ApplicationStatus.FAILED])),
        },
        { status: ApplicationStatus.FAILED },
      );
      if (!failed.affected) {
        this.logger.warn(
          `deployFromGit(${id}): 失败收尾未命中（状态已是终态），保留并发结果`,
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Deployment failed for ${app.name}: ${msg}`);
      throw err;
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true });
      } catch (cleanErr: unknown) {
        const msg =
          cleanErr instanceof Error ? cleanErr.message : String(cleanErr);
        this.logger.warn(`Failed to clean up temp dir ${tmpDir}: ${msg}`);
      }
    }
  }

  /**
   * Parse manifest.json from a file path or raw JSON and sync task registrations.
   */
  async syncTasksFromManifest(
    appId: string,
    manifestPath?: string,
  ): Promise<number> {
    const app = await this.findById(appId);
    let manifest: Record<string, any> | undefined;
    if (manifestPath && fs.existsSync(manifestPath)) {
      manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    } else if (app.manifest) {
      manifest = app.manifest;
    }
    if (!manifest) return 0;
    return this.registerManifestTasks(app.id, manifest);
  }

  /**
   * manifest.tasks 逐条注册（deployFromGit 与 syncTasksFromManifest 共用一份，
   * 避免两处载荷各自漂移）。`includeGlue`：git 部署路径连带 taskDef 的
   * glueSource/glueLanguage 落库（历史行为）；手动 sync 路径不带这两列。
   *
   * 单条失败隔离：已存在 ⇒ warn 跳过（LANG-ERR-01：按**码优先、文本兜底**判定，
   * 见 task-already-exists.util.ts），其它 ⇒ error 并继续注册余下条目。
   */
  private async registerManifestTasks(
    appId: string,
    manifest: Record<string, any>,
    includeGlue = false,
  ): Promise<number> {
    const taskService = this._taskService;
    const tasks = manifest.tasks;
    if (!taskService || !Array.isArray(tasks)) return 0;
    let count = 0;
    for (const taskDef of tasks) {
      try {
        await taskService.create({
          name: taskDef.name || taskDef.id,
          id: taskDef.id,
          description: taskDef.description,
          cron: taskDef.cron,
          runtime: taskDef.runtime || manifest.runtime,
          entrypoint: taskDef.entrypoint || manifest.entrypoint,
          timeout: taskDef.timeout || manifest.timeout,
          requirements: taskDef.requirements,
          env: taskDef.env,
          applicationId: appId,
          ...(includeGlue
            ? {
                glueSource: taskDef.glueSource,
                glueLanguage: taskDef.glueLanguage,
              }
            : {}),
        } as any);
        count += 1;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isTaskAlreadyExistsError(err)) {
          this.logger.warn(
            `Task "${sanitizeLogText(String((taskDef.id || taskDef.name) ?? ""))}" already exists, skipping`,
          );
        } else {
          this.logger.error(
            `Failed to register task "${sanitizeLogText(String(taskDef.name ?? ""))}": ${sanitizeLogText(msg)}`,
          );
        }
      }
    }
    return count;
  }
}
