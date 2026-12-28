/** ALLOW: Agent 控制器聚合会话/审批/触发器/配置全部 HTTP 面，新增定时巡检配置端点后拆分属独立重构任务。 */
import { ModuleRef } from "@nestjs/core";
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  Optional,
} from "@nestjs/common";
// LANG-ERR-01（后端错误码化）：用户面抛出统一走 AppError（带稳定码，前端按
// 用户语言渲染）。AppError 按状态码挂到对应内置异常原型上，故既有按异常类
// 断言的 spec 不受影响。
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiQuery,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiBody,
} from "@nestjs/swagger";
import { InjectQueue } from "@nestjs/bullmq";
import { InjectRepository } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import type { Queue } from "bullmq";
import type { Repository } from "typeorm";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";
import { AgentSessionService } from "./runtime/agent-session.service";
import { AgentSessionReclaimService } from "./runtime/agent-session-reclaim.service";
import { AgentBacklogService } from "./runtime/agent-backlog.service";
import { AgentQueueStallService } from "./runtime/agent-queue-stall.service";
import { AgentQueueIdleService } from "./runtime/agent-queue-idle.service";
import { AgentBudgetService } from "./runtime/agent-budget.service";
import { AgentApprovalsService } from "./runtime/agent-approvals.service";
import {
  computeApprovalPolicyFingerprint,
  classifyGrantPolicyState,
  AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
  AGENT_SESSION_GRANT_AUDIT_RESOURCE,
  AGENT_APPROVAL_TTL_MS,
} from "./runtime/agent-approvals.service";
import {
  normalizeRevokeReason,
  readRevokeReason,
} from "./runtime/agent-grant-revoke-reason";
// R68-C2（Wave 32）：`waitingFor` → 三态 + 自动续跑到期时刻的**服务端派生**。
// 分类口径（含 `等待审批` 前缀）只在 agent-approval-waiting.ts 出现一次。
import {
  deriveSessionWaitingState,
  type SessionWaitingState,
} from "./runtime/agent-approval-waiting";
// R300-A：撤销结果回写通用 append-only 审计（best-effort，缺席/失败不影响撤销落库）。
import { AuditService } from "../audit/audit.service";
// R288-A：人工拒绝后回填 employee 审计终态（ModuleRef 惰性解析，best-effort）。
import { EmployeeEvaluationService } from "../employee/evaluation/employee-evaluation.service";
import { ApprovalPhraseDto } from "./dto/approval-phrase.dto";
import { AgentApprovalGrantDto } from "./dto/agent-approval-grant.dto";
import { AgentSessionGrantDto } from "./dto/agent-session-grant.dto";
import { AgentSessionGrantRevokeResponseDto } from "./dto/agent-session-grant-revoke.dto";
import { AgentSessionGrantRevokeStaleResponseDto } from "./dto/agent-session-grant-revoke-stale.dto";
import { AgentSessionGrantRevocationDto } from "./dto/agent-session-grant-revocation.dto";
import {
  CreateAgentSessionDto,
  AgentSteerDto,
} from "./dto/agent-session-create.dto";
import {
  AgentSessionGrantRevokeDto,
  AgentSessionGrantRevokeStaleRequestDto,
} from "./dto/agent-session-grant-revoke-reason.dto";
import { parseApprovalPhrase } from "./runtime/approval-phrases";
// R68-C3（Wave 32）：上下文折叠账本的**只读投影**（白名单 + 三态 + 有界读侧）。
// 投影是纯函数、放在 dto 文件里，控制器只做「取会话 → 校验归属 → 调投影」。
import {
  AgentContextFoldResponseDto,
  projectContextFolds,
} from "./dto/agent-context-fold.dto";
import {
  appendToolCallStatusChangedEvent,
  isApprovalSelfDecision,
} from "./runtime/agent-approval-wakeup.service";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AGENT_QUEUE_NAME, type AgentJobData } from "./runtime/agent.processor";
import { manualResumeJobOptions } from "./runtime/agent-job-options";
import {
  type AgentSession,
  type AgentSessionKind,
} from "./entities/agent-session.entity";
import { AgentApproval } from "./entities/agent-approval.entity";
// ARCH-23 / N-12: Agent HTTP 面响应契约。
import {
  AgentBacklogResponseDto,
  AgentBudgetResponseDto,
  AgentQueueIdleResponseDto,
  AgentQueueStallResponseDto,
  AgentSessionCreateResponseDto,
  AgentSessionDetailResponseDto,
  AgentSessionListResponseDto,
  AgentSessionResumeResponseDto,
} from "./dto/agent-response.dto";
// C10（Wave 32）：per-session 队列事实（「为什么还没开始跑」）的响应契约。
// 单开一个 DTO 文件：`agent-response.dto.ts` 属其它切片，本切片不碰。
import { AgentSessionQueueFactsResponseDto } from "./dto/agent-session-queue-facts.dto";
import {
  AgentQueueFactsService,
  type BacklogResponse,
  type QueueIdleResponse,
  type QueueStallResponse,
} from "./runtime/agent-queue-facts.service";
// 审批处置响应（grant/deny/phrase 共用）：resumeReason 需在 OpenAPI 中声明。
import { AgentApprovalDecisionResponseDto } from "./dto/agent-interaction.dto";
// 终态屏障恢复口：resume 成功 reopen 后必须显式清理，否则后到 running 帧被吞。
import { AgentEventStreamService } from "./runtime/agent-event-stream.service";
// R278：待办收件箱的服务端聚合（S1）。新 provider，controller 只加两条薄路由。
import { AgentInboxService } from "./runtime/agent-inbox.service";
import {
  AgentInboxCountsResponseDto,
  AgentPendingApprovalsResponseDto,
} from "./dto/agent-inbox.dto";
// R308：TTFV opt-in 授权闭环。依赖全部走模块已有 provider，不新增 module 接线。
import { SystemConfigService } from "../config/config.service";
import { SecretsCryptoService } from "../../common/utils/secret-crypto.util.service";
import {
  TelemetryOptinService,
  TTFV_SYSTEM_GATE_KEY,
} from "./runtime/telemetry-optin.service";
import { Executor } from "../executor/entities/executor.entity";
import { TelemetryOptin } from "./entities/telemetry-optin.entity";
import {
  AgentTelemetryConsentDto,
  AgentTelemetryConsentResultDto,
  AgentTelemetryStatusDto,
} from "./dto/agent-telemetry.dto";
// R325（北极星 business_confirmed）：显式确认端点只加一条薄路由，业务/emit
// 逻辑全在独立 service；此处仅做依赖缺席 503 与 404 映射。
import { AgentExecutionConfirmationService } from "./runtime/agent-execution-confirmation.service";
// R327（北极星双口径看板）：只读读面 service + 响应契约。与 telemetry/status
// 同面（class 级 JwtAuthGuard + ADMIN），不进 metrics 的 @Public 抓取面。
import { NorthStarMetricsService } from "./runtime/north-star-metrics.service";
import { AgentNorthStarResponseDto } from "./dto/agent-north-star.dto";
// N8：waiting_input 期 steer 意图的 inbox（本地 Map + 跨副本 Redis list）。
import { SteerInboxService } from "./runtime/steer-inbox.service";
import { projectApprovalHistoryRow } from "./approval-history-projection.util";
import { assertAgentSessionAccess } from "./runtime/agent-session-ownership";
import { AgentSessionAssignCollaborator } from "./runtime/agent-session-assign.collaborator";
import {
  AssignAgentSessionDto,
  AssignAgentSessionResponseDto,
} from "./dto/agent-session-assign.dto";
// R292：同步策略快照只读面（R291 新增服务；本端点只做投影 + 同源指纹）。
import {
  AGENT_POLICY_KEYS,
  AgentPolicySnapshotService,
} from "./boundary/agent-policy-snapshot.service";
import { AgentPolicySnapshotResponseDto } from "./dto/agent-policy-snapshot.dto";
// ADR-045 发布结果可见性：审计/重试说明外提，避免 decideApproval 破体量棘轮。
import { auditReleaseOutcome } from "./runtime/release-outcome.audit";
// W1-S2：deny 后保守自动恢复（独立 collaborator，避免本棘轮文件增长）。
import {
  maybeResumeAfterDeny,
  type DenyResumeResult,
} from "./runtime/agent-deny-resume.collaborator";
// 定时环境巡检开关（中台配置优先 / env 兜底）：读面与 service 的 cron tick
// 共用 AGENT_TRIGGER_CRON_CONFIG_KEY + parseCronEnabled 同一口径。
import {
  AGENT_TRIGGER_CRON_CONFIG_KEY,
  parseCronEnabled,
} from "./trigger/agent-trigger.service";
import {
  AgentTriggerConfigDto,
  AgentTriggerConfigResponseDto,
  AgentTriggerConfigUpdateResponseDto,
} from "./dto/agent-trigger-config.dto";

/**
 * R279：把 `since` query（ISO-8601）解析成 `Date`；**解析不出 ⇒ `undefined`（不筛）**。
 *
 * 为什么非法值回落「不筛」而不是 400：与 `clampPagination` / `stalled` 的既有口径
 * 一致 —— 非法深链必须安全回落，一个坏 query 不该让整页 500。「不筛」是**旧行为**，
 * 也就是最保守的那个分支（多给行，不少给行）。
 *
 * 为什么在这里解析而不是在 service：`sessions.list` 的入参已是 `Date`，类型收窄的
 * 责任留在 HTTP 边界；service 不掺进字符串解析（它也被 SOP 兜底等内部调用方复用）。
 */
function parseSinceParam(raw?: string): Date | undefined {
  if (!raw) return undefined;
  const d = new Date(raw);
  // `NaN` 的 Date 直接进 SQL 会把整条查询打成语法错 ⇒ 必须在这里拦掉。
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * 会话读面视图：实体整行（只剥 `reviewKey`）+ R68-C2 的等待语义派生字段。
 *
 * `waitingKind`/`approvalKey`/`resumeAt` 均**不落库**，由 `waitingFor` 与
 * `updatedAt` 纯函数派生（`runtime/agent-approval-waiting.ts`）。放在这里而不是
 * service：三个读面（列表 / 详情 / 导出）共同经过本函数，加一处即三处一致。
 */
// 用 `Omit<AgentSession & SessionWaitingState, "reviewKey">` 而不是
// `Omit<...> & SessionWaitingState`：后者是**交叉类型**，TS 不会给它隐式索引签名，
// 于是既有 spec 里的 `as { session: Record<string, unknown> }` 会报 TS2352
// （"neither type sufficiently overlaps"）。Omit 是映射类型，保留隐式索引签名。
type SessionReadView = Omit<AgentSession & SessionWaitingState, "reviewKey">;

/**
 * R-RL-01（响应 DTO 投影）：`reviewKey` 是 sop_review 会话的**服务端去重键**
 * （`AgentSession` 实体头注明确「本列不进 DTO/前端，纯服务端去重基础设施」，
 * `AgentSessionDto` 亦未声明该列）。列表/详情此前直接回传 TypeORM 实体，而全局
 * ClassSerializerInterceptor 只裁 `@Exclude()` 字段——`reviewKey` 无该装饰器 ⇒
 * 去重键随会话行明文出网。这里只剥这一列，其余字段逐字保留，既有响应形状不变。
 */
function toSessionReadView(session: AgentSession): SessionReadView {
  const { reviewKey: _reviewKey, ...view } = session;
  // ⚠️ 上面这行剥列**不要**改成黑名单/白名单——它是去重键出网的唯一闸。
  // 下面只**追加**派生字段（不改表、不改既有列形状）。
  return { ...view, ...deriveSessionWaitingState(view) };
}

/**
 * P2：Agent HTTP 面。
 *
 * 权限：**默认全部 ADMIN-only**；GCO §5 的 `approvals/pending` 与 `inbox/counts`
 * 两个只读端点方法级放行普通用户（按会话归属过滤，见 AgentInboxService）。
 * 切片 C（ADR-054 一期）再放行本人会话的 detail/steer/审批处置（grant/deny/
 * phrase），归属口径与 pending 同源（createdBy），非本人同形 404，见
 * runtime/agent-session-ownership.ts；列表/导出/恢复/管理面仍 ADMIN-only。
 * 理由与既有 ai 模块（N11/R11）一致——AI 配置面
 * 能改出站目标、能烧配额；Agent 更进一步，它能**改系统状态**（P3 之后）。
 * 一个能自主操作生产系统的入口，绝不能对普通用户开放。
 * 全局 RolesGuard 读 `@Roles` 元数据，无需额外 @UseGuards。
 */
@ApiTags("Agent")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("agent")
export class AgentController {
  private readonly logger = new Logger(AgentController.name);

  constructor(
    private readonly sessions: AgentSessionService,
    private readonly budget: AgentBudgetService,
    private readonly approvals: AgentApprovalsService,
    @InjectQueue(AGENT_QUEUE_NAME) private readonly queue: Queue<AgentJobData>,
    // G4：四眼原则开关（@Optional——既有单测装配缺席时默认不启用）
    @Optional()
    private readonly config?: ConfigService | null,
    /**
     * R202：积压对账服务。
     *
     * ⚠️ **放在最后且 `@Optional`**：既有 5 个测试文件用**定位参数**装配本 controller
     * （`new AgentController(a, b, c, …)`）⇒ 插在中间会让它们全部错位（实测 13 条用例红）。
     * 生产里 Nest **一定**注入它（是 provider）⇒ 只有测试可能缺席。
     */
    @Optional()
    private readonly backlog?: AgentBacklogService | null,
    /**
     * R205：队列停摆观测服务。
     *
     * ⚠️ **同样放在最后且 `@Optional`**：既有测试文件用**定位参数**装配本 controller
     * （R202 教训：插在中间会让 5 个文件全部错位 ⇒ 13 条用例红）。
     */
    @Optional()
    private readonly queueStall?: AgentQueueStallService | null,
    /**
     * R207：队列空转观测服务。
     *
     * ⚠️ **同样放在最后且 `@Optional`**：既有测试文件用**定位参数**装配本 controller
     * （R202/R205 两次教训：插在中间会让既有文件全部错位）。
     */
    @Optional()
    private readonly queueIdle?: AgentQueueIdleService | null,
    /**
     * R278：待办收件箱的服务端聚合。
     *
     * ⚠️ **同样放在最后且 `@Optional`**（R202/R205/R207 三次教训）：既有 spec 用
     * 定位参数装配本 controller，插在中间会让它们全部错位。缺席 ⇒ 路由显式抛
     * `DEPENDENCY_UNAVAILABLE`（503），绝不回 200 空信封。
     */
    @Optional()
    private readonly inbox?: AgentInboxService | null,
    /**
     * R308：以下依赖必须继续追加在末尾且 `@Optional`。
     * R202/R205/R207/R278 已有 5 次教训：既有 spec 用定位参数装配本 controller，
     * 插在中间会让它们整体错位。生产装配里这些 provider 均存在（AgentModule 已
     * 引入 SystemConfigModule / TaskModule / forFeature(Executor, TelemetryOptin)）；
     * 缺席时相关端点显式 503，绝不回 200 空状态。
     */
    @Optional()
    private readonly systemConfig?: SystemConfigService | null,
    @Optional()
    private readonly telemetryOptin?: TelemetryOptinService | null,
    @Optional()
    private readonly secretsCrypto?: SecretsCryptoService | null,
    @Optional()
    @InjectRepository(Executor)
    private readonly executors?: Repository<Executor> | null,
    @Optional()
    @InjectRepository(TelemetryOptin)
    private readonly optinRows?: Repository<TelemetryOptin> | null,
    /**
     * R325：北极星「被业务确认」显式确认 service。
     *
     * ⚠️ **同样追加在末尾且 `@Optional`**（R202/R205/R207/R278 + R308 教训）：
     * 既有 spec 用定位参数装配本 controller，插在中间会让它们整体错位。
     * 生产装配里 provider 由主 agent 在 AgentModule 统一接线；缺席时端点
     * 显式抛 `DEPENDENCY_UNAVAILABLE`（503），绝不回 200 空信封。
     */
    @Optional()
    private readonly confirmation?: AgentExecutionConfirmationService | null,
    // ADR-045：系统代理发布——granted 的 sop_publish 审批单经 ModuleRef 惰性取
    // ReleaseApprovalService（避免 agent↔workbench 反向 DI 环），缺席只 warn。
    @Optional()
    private readonly moduleRef?: ModuleRef | null,
    /**
     * R327：北极星双口径周报读面。
     *
     * ⚠️ **同样追加在末尾且 `@Optional`**（R202/R205/R207/R278/R308/R325
     * 教训）：既有 spec 用定位参数装配本 controller，插在中间会让它们整体错位。
     * 生产装配里 provider 由 AgentModule 注册；缺席时端点显式 503，绝不回
     * 200 空信封（「读不到」不能伪装成「没有数据」）。
     */
    @Optional()
    private readonly northStarMetrics?: NorthStarMetricsService | null,
    /**
     * N8：steer inbox provider。
     *
     * ⚠️ **同样追加在末尾且 `@Optional`**（R202/R205/R207/R278/R308/R325/R327
     * 教训）：既有 spec 用定位参数装配本 controller，插在中间会让它们整体错位。
     * 生产装配里 provider 由 AgentModule 注册；缺席时端点显式 503，绝不回
     * 200 空信封。
     */
    @Optional()
    private readonly steerInbox?: SteerInboxService | null,
    /**
     * 终态屏障清理口（同 R202/R205 教训，追加末尾 + @Optional）：
     * 生产由 AgentModule 注入；单测缺席时 resume 的状态机语义逐字不变。
     */
    @Optional()
    private readonly eventStream?: AgentEventStreamService | null,
    /**
     * R283-C：running 且**无 live job 租约**时的有界接管（CAS running→pending）。
     *
     * ⚠️ 追加末尾且 `@Optional`（R202/R205/R207/R278/R308/R325/R327/N8 教训）：
     * 既有 spec 用定位参数装配本 controller，插在中间会让它们整体错位。
     * 单测缺席时 resume 对 running 维持既有 409 语义（resumePrecheck 不执行）。
     */
    @Optional()
    private readonly reclaim?: AgentSessionReclaimService | null,
    /**
     * R292：审批策略同步快照读面。
     *
     * ⚠️ **同样追加在末尾且 `@Optional`**（R202/R205/R207/R278/R308/R325/R327/N8
     * 教训）：既有 spec 用定位参数装配本 controller，插在中间会让它们整体错位。
     * 生产装配里 provider 由 AgentModule 注册；缺席时端点显式抛
     * `DEPENDENCY_UNAVAILABLE`（503），绝不回 200 空信封。
     */
    @Optional()
    private readonly policySnapshot?: AgentPolicySnapshotService | null,
    /**
     * R300-A：通用审计写入口（撤销会话级免审授权落 `audit_logs`）。
     *
     * ⚠️ **必须继续追加在构造器末尾且 `@Optional`**（R202/R205/R207/R278/R308/R325/
     * R327/N8/R283-C/R292 多次教训）：既有 20+ spec 用**定位参数**装配本 controller，
     * 插在中间会让它们整体错位。生产里 Nest 由 AgentModule 注入 AuditService；
     * 单测缺席时撤销仍 2xx，只是不写审计（best-effort，审计失败不回滚撤销）。
     */
    @Optional()
    private readonly audit?: AuditService | null,
    /**
     * C10（Wave 32）：队列事实接线层 —— 三个全局队列读端点**按 owner 收窄**，
     * 以及 per-session `GET /agent/sessions/:id/queue`。
     *
     * ⚠️ **继续追加在构造器末尾且 `@Optional`**（R202/R205/R207/R278/R308/R325/
     * R327/N8/R283-C/R292/R300 多次教训）：既有 20+ spec 用**定位参数**装配本
     * controller，插在中间会让它们整体错位。生产由 AgentModule 注册 provider；
     * 缺席时相关端点显式 503，绝不回 200 空信封（「读不到」≠「队列正常」）。
     */
    @Optional()
    private readonly queueFacts?: AgentQueueFactsService | null,
    // Wave 41（r77 B-1/B-3）：会话只读交接协作者（追加在末尾 + @Optional，保持既有定位参数 spec 兼容）。
    @Optional()
    private readonly sessionAssign?: AgentSessionAssignCollaborator | null,
  ) {}

  /**
   * 定时环境巡检开关读面（ADMIN-only，类级 JwtAuthGuard + RolesGuard 已覆盖）。
   *
   * 中台系统配置行优先；缺键/读异常 → 回落 env（AGENT_TRIGGER_CRON_ENABLED）。
   * 与 AgentTriggerService.isCronEnabled() 共用同一 key + parseCronEnabled +
   * fallback 口径，保证「页面看到的」===「cron tick 实际用的」。
   */
  @Get("trigger-config")
  @ApiOperation({ summary: "读取定时环境巡检开关（中台优先 / env 兜底）" })
  @ApiOkResponse({ type: AgentTriggerConfigResponseDto })
  async getTriggerConfig(): Promise<AgentTriggerConfigResponseDto> {
    const cron = "0 5 * * * *";
    const fallback =
      this.config?.get<boolean>(AGENT_TRIGGER_CRON_CONFIG_KEY) !== false;
    if (!this.systemConfig) {
      return { cronEnabled: fallback, source: "environment", cron };
    }
    try {
      const row = await this.systemConfig.findOne(
        AGENT_TRIGGER_CRON_CONFIG_KEY,
      );
      // 有键 → 以 DB 为准（value 非法时 parseCronEnabled 回落 fallback，但 source
      // 仍记 database——键确实存在，便于运维识别「中台写了个坏值」）。
      return {
        cronEnabled: parseCronEnabled(row?.value, fallback),
        source: "database",
        cron,
      };
    } catch {
      // 缺键（CONFIG_ITEM_NOT_FOUND）或读异常 → env 兜底。
      return { cronEnabled: fallback, source: "environment", cron };
    }
  }

  /**
   * R292：审批策略同步快照只读面（ADMIN-only，类级 JwtAuthGuard + RolesGuard
   * 已覆盖；方法级再显式标一次 ADMIN，与 decideApprovalByPhrase 同写法）。
   *
   * 只读投影 R291 的 `AgentPolicySnapshotService.getSnapshot()`：只回布尔/枚举/
   * 指纹，**不回原始 DB 行值与任何密钥**。指纹复用
   * `computeApprovalPolicyFingerprint`，与 boundary / tool-executor / inbox
   * 日志同源——读不到服务时显式 503，绝不回 200 空信封。
   */
  @Get("policy/snapshot")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "读取当前审批策略快照（布尔开关 + 同源策略指纹）",
  })
  @ApiOkResponse({ type: AgentPolicySnapshotResponseDto })
  async getPolicySnapshot(): Promise<AgentPolicySnapshotResponseDto> {
    if (!this.policySnapshot) {
      // ⚠️ 服务缺席 ⇒ 显式报不可用。回空快照会让运维以为「策略默认关闭」，
      // 事实是「读不到」——与 inbox 缺席 503 同一契约（不伪装成好结果）。
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    const snapshot = this.policySnapshot.getSnapshot();
    const fingerprint = computeApprovalPolicyFingerprint({
      ...snapshot.policy,
      executableSourceGate: snapshot.executableSourceGate,
    });
    return {
      policy: { ...snapshot.policy },
      executableSourceGate: snapshot.executableSourceGate,
      source: snapshot.source,
      refreshedAt: snapshot.refreshedAt.toISOString(),
      fingerprint,
      keys: Object.values(AGENT_POLICY_KEYS),
    };
  }

  /** 定时环境巡检开关写面（ADMIN-only）；upsert 内部落历史 + 审计 + 缓存失效。 */
  @Put("trigger-config")
  @ApiOperation({ summary: "设置定时环境巡检开关（写入中台系统配置）" })
  @ApiOkResponse({ type: AgentTriggerConfigUpdateResponseDto })
  async putTriggerConfig(
    @Body() dto: AgentTriggerConfigDto,
    @CurrentUser() user?: AuthUser | null,
    @Req() req?: Request,
  ): Promise<AgentTriggerConfigUpdateResponseDto> {
    if (!this.systemConfig) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    const cronEnabled = dto.cronEnabled === true;
    await this.systemConfig.upsert(
      {
        key: AGENT_TRIGGER_CRON_CONFIG_KEY,
        value: String(cronEnabled), // 'true' | 'false'
        valueType: "boolean",
        description: "定时环境巡检开关",
      },
      {
        userId: user?.id != null ? user.id : undefined, // PK-21：integer 直传
        username: user?.username,
        ipAddress: req?.ip,
      },
    );
    // 缓存失效 + 跨实例广播由 SystemConfigService.upsert 的 finally 保证；
    // 写后本进程立即可见（下个 cron tick 读到新值）。
    return { ok: true, cronEnabled };
  }

  @Get("sessions")
  @ApiOperation({ summary: "列出 Agent 会话（最新在前）" })
  // N-12: 裸分页 {items,total}（与 /sop 同形态，无页元数据）。
  @ApiOkResponse({ type: AgentSessionListResponseDto })
  // R292：具名 @Query 运行期全可选；Swagger 默认推断 required:true，逐个显式标注。
  @ApiQuery({ name: "kind", required: false, type: String })
  @ApiQuery({ name: "status", required: false, type: String })
  @ApiQuery({ name: "page", required: false, type: String })
  @ApiQuery({ name: "stalled", required: false, type: String })
  @ApiQuery({ name: "stalledMinutes", required: false, type: String })
  @ApiQuery({ name: "pageSize", required: false, type: String })
  @ApiQuery({ name: "since", required: false, type: String })
  async list(
    @Query("kind") kind?: AgentSessionKind,
    @Query("status") status?: string,
    @Query("page") page?: string,
    @Query("stalled") stalled?: string,
    @Query("stalledMinutes") stalledMinutes?: string,
    @Query("pageSize") pageSize?: string,
    /**
     * R279：只列 `createdAt >= since` 的会话（ISO-8601），供收件箱的
     * 「Agent 会话失败」小节取窗口内的行数据（`?status=failed&since=<ISO>`）。
     *
     * ⚠️ **缺省 = 不筛 = 旧行为完全不变**：既有调用方（列表页、深链、SOP 兜底）
     * 都不传它，谓词一条不多。非法值/无法解析 ⇒ 同样**不筛**（与 `clampPagination`
     * 的「非法深链安全回落、绝不 400」同一契约），绝不因一个坏 query 让整页 500。
     */
    @Query("since") since?: string,
    // Round16 读面过滤：追加在末尾，既有定位参数装配的 spec 不受影响。
    @CurrentUser() user?: AuthUser | null,
  ) {
    const result = await this.sessions.list({
      kind,
      status: status as never,
      // R199：只有显式传 `1`/`true` 才开启过滤（其余一律**不过滤**，保持旧行为）。
      stalled:
        stalled === "1" || stalled === "true"
          ? {
              minutes: stalledMinutes
                ? parseInt(stalledMinutes, 10)
                : undefined,
            }
          : undefined,
      page: page ? parseInt(page, 10) : undefined,
      pageSize: pageSize ? parseInt(pageSize, 10) : undefined,
      since: parseSinceParam(since),
      viewer: user ?? null,
    });
    return { ...result, items: result.items.map(toSessionReadView) };
  }

  /**
   * R202：**「调度积压」对账**（判据见 `docs/observability/agent-backlog-criterion.md`）。
   *
   * 返回「`pending` 却永远不会被执行」的会话（`queue.add` 失败 / job 已终结）。
   *
   * ## 为什么是**独立端点**而不是给 `list` 加过滤（R386）
   * ① `list` 的**调用计数**是既有多个用例的断言对象 ⇒ 混进「对账」会静默打乱它们
   *    （R198 实测过这个坑：3 个用例从绿变红）；
   * ② 两者的**数据源根本不同**：`list` 查库，本端点要**逐个问队列**（`queue.getJob`）；
   * ③ 本端点是**诊断**语义（对账），不是列表语义 —— 它没有分页、没有 kind 过滤。
   *
   * ⚠️ **`truncated` 字段是防假事实的**：对账有上限（`BACKLOG_PROBE_LIMIT`），
   * 若截断了却不说，运营看到 `count = 3` 会以为「一共就 3 条」，而实际可能有几百条。
   */
  @Get("sessions/backlogged")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "列出「调度积压」的会话（pending 但队列里没有对应 job）；普通用户按归属收窄",
  })
  // R221：补 response schema（此前只有 {"200":{"description":""}}）。
  @ApiOkResponse({ type: AgentBacklogResponseDto })
  async backlogged(
    @CurrentUser() user?: AuthUser | null,
  ): Promise<BacklogResponse> {
    // ⚠️ 服务缺席（只可能发生在测试装配里）⇒ **显式报不可用**，绝不谎报「0 条积压」
    //   （「没读到」渲染成「没有」是本仓主导缺陷类，见 R188–R201）。
    if (!this.backlog || !this.queueFacts) {
      throw new AppError(ErrorCode.AGENT_BACKLOG_CHECK_UNAVAILABLE, {});
    }
    // C10：ADMIN/内部调用逐字沿用 `findBacklogged()` 的现有报告；
    // USER 只拿「自己名下 ∩ 积压集合」，且**不给** `probed`（全局 pending 量）。
    return this.queueFacts.backlogForViewer(user);
  }

  /**
   * R205：**队列停摆**观测。
   *
   * 判据见 `docs/observability/agent-queue-stall-criterion.md`。
   *
   * ⚠️ **`degraded` 字段是防假事实的**：结构性观测量（`active`/`workers`/`paused`）读失败时
   * 我们会返回 `stalled: false`（不因一个计数读失败就断言停摆 —— **误报**代价更大），
   * 但**必须**用 `degraded: true` 告诉调用方「这个判定**不完整**」⇒ 前端据此显示「**未知**」。
   *
   * ⚠️ R211：`degraded` 的语义**收窄**为「可能**误报**」。计数类（`waiting`/`delayed`/
   * `prioritized`）读失败只会让 `pendingJobs` 变小（**更难**判停摆 ⇒ 漏报），记在
   * `degradedCounts` —— 它**不改变结论**，只在已报停摆时补「在排队数可能不止这些」。
   * `workersKnown: false` 表示 `workers === 0` **不是事实**（只是回落值）。
   * 三者的方向差异见判据文档 §3.5。
   */
  @Get("sessions/queue-stall")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "队列是否停摆（有活排队但结构上没人能消费）" })
  // R211：补 response schema —— 此前该端点只有 `{"200":{"description":""}}`，
  // 新增字段在契约面**完全不可见**（前端只能手写类型，且漂移无人发现）。
  @ApiOkResponse({ type: AgentQueueStallResponseDto })
  async inspectQueueStall(
    @CurrentUser() user?: AuthUser | null,
  ): Promise<QueueStallResponse> {
    if (!this.queueStall || !this.queueFacts) {
      // ⚠️ 服务缺席 ⇒ **显式报不可用**，绝不谎报「队列正常」。
      throw new AppError(ErrorCode.AGENT_QUEUE_STALL_CHECK_UNAVAILABLE, {});
    }
    // C10：R211 三个「不完整」位对两种视角**都**必须透出（少一个前端就没法区分
    // 「可能误报」/「可能漏报」/「workers 未知」）；普通用户分支只去掉全局在排队数。
    return this.queueFacts.stallForViewer(user);
  }

  /**
   * R207：**队列空转**观测（worker 在册却不再消费新 job）。
   *
   * 判据见 `docs/observability/agent-queue-idle-criterion.md`。
   *
   * ⚠️ 与 `sessions/queue-stall` **互补**（不是重复）：停摆问「**有没有人**能消费」，
   * 空转问「**有人、却不再消费**」。⇒ 判定顺序上停摆优先，本端点用
   * `suppressedBy: "queue-stall"` 显式声明让位，避免同一现象点亮两个徽标。
   *
   * ⚠️ **`degraded` + `thresholdMs` + `basis` 都是契约的一部分**：
   * ① 读失败时返回 `idleStuck: false` 是**不完整的判定**，不标出来就等于谎报「正常」；
   * ② 只给阈值不给推导依据，下一次调参就会变成改魔法数（R403）。
   */
  @Get("sessions/queue-idle")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "队列是否空转（worker 在册却不再消费新 job）",
  })
  @ApiOkResponse({ type: AgentQueueIdleResponseDto })
  async inspectQueueIdle(
    @CurrentUser() user?: AuthUser | null,
  ): Promise<QueueIdleResponse> {
    if (!this.queueIdle || !this.queueFacts) {
      // ⚠️ 服务缺席 ⇒ **显式报不可用**，绝不谎报「队列在正常消费」。
      throw new AppError(ErrorCode.AGENT_QUEUE_IDLE_CHECK_UNAVAILABLE, {});
    }
    // C10：普通用户分支不看「别人/全队列的 job」属性（waitingCount、最老 job 年龄、
    // 是否重试过）。`thresholdMs` 与 `suppressedBy` 保留：前者是配置推导（不是他人数据），
    // 后者是本格与停摆判据的关系。
    return this.queueFacts.idleForViewer(user);
  }

  @Get("sessions/:id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "获取某个 Agent 会话及其步骤" })
  @ApiOkResponse({ type: AgentSessionDetailResponseDto })
  async detail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: AuthUser | null,
  ) {
    const session = await this.sessions.requireById(id);
    assertAgentSessionAccess(user, session);
    const [steps, toolCalls, children] = await Promise.all([
      this.sessions.listSteps(id),
      this.sessions.listToolCalls(id),
      this.sessions.findChildren(id),
    ]);
    return {
      session: toSessionReadView(session),
      steps,
      toolCalls,
      children: children.map(toSessionReadView),
    };
  }

  /**
   * R68-C3（Wave 32）：**运行中上下文折叠账本**的只读读面。
   *
   * 为什么单开一个端点而不塞进 `detail`：账本写入侧有界（最近 100 行，每行 ~300B），
   * 但详情页每 3 秒轮询一次，把账本塞进去等于把「一个时代性事实」变成「每次刷新都
   * 带上的负载」。这里单独给一个可限长的读面（默认最近 5 条）。
   *
   * 三条边界（与 `compaction` 那条账本同款）：
   *  · **归属**：`requireById` + `assertAgentSessionAccess` —— 不存在与非本人同形
   *    `AGENT_SESSION_NOT_FOUND`，不泄露会话存在性；
   *  · **白名单**：逐列投影（`projectContextFolds`），不整行、不整表出网；
   *  · **有界**：`limit` 默认 5 / 上限 20，非法值安全回落（**不 400**——一个坏 query
   *    不该让整页 500），越界时 `truncated` 如实标出。
   *
   * 失败归因：会话因上下文问题收敛时 `errorMessage` 的行首前缀会投影成
   * `attribution.code`（受控码），客户端读码、不读自由文本。
   */
  @Get("sessions/:id/context-folds")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "读取某会话的运行中上下文折叠账本（只读，最近 N 条）",
  })
  @ApiOkResponse({ type: AgentContextFoldResponseDto })
  // 口径与 dto 的 CONTEXT_FOLD_DEFAULT_LIMIT / CONTEXT_FOLD_MAX_LIMIT 相同。文档串刻意
  // **写死**而不是插值：`scripts/api-i18n/data/openapi-en-map.json` 以中文原文为键，
  // 插值会让映射表每次改常量就漂移出一条「缺英文」。
  @ApiQuery({
    name: "limit",
    required: false,
    type: String,
    description:
      "最多返回最近多少条（默认 5，最大 20；非法或越界一律安全回落，不返回 400）",
  })
  async contextFolds(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query("limit") limit?: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<AgentContextFoldResponseDto> {
    const session = await this.sessions.requireById(id);
    assertAgentSessionAccess(user, session);
    return projectContextFolds(session, limit);
  }

  /**
   * C10（Wave 32）：**per-session** 队列事实 —— 员工最常问的那句「它怎么不动了」。
   *
   * 归属与 `detail` **逐字同口径**（不存在与非本人同形 `AGENT_SESSION_NOT_FOUND`，
   * 不泄露会话存在性）；判定全部复用既有服务（`AgentJobLeaseService.hasLiveJob`、
   * `AgentQueueStallService.inspect`、`AgentQueueIdleService.inspect`），本端点不新造
   * 任何判据。
   *
   * ⚠️ 三态纪律：`degraded: true` 时前端**必须**显示「未知」（既不敢报成因，也不敢
   * 说「正在排队」）；`workersKnown: false` 时「没有 worker」也不是事实。
   */
  @Get("sessions/:id/queue")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "某个会话的队列事实（还有没有 job / 是否积压 / 停摆成因）",
  })
  @ApiOkResponse({ type: AgentSessionQueueFactsResponseDto })
  async sessionQueueFacts(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: AuthUser | null,
  ) {
    if (!this.queueFacts) {
      // ⚠️ 接线层缺席 ⇒ 显式 503，绝不回 200 空信封（「读不到」≠「队列正常」）。
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    return this.queueFacts.sessionFacts(user, id);
  }

  /**
   * 导出会话完整转录（排障/审计用）。
   *
   * 为什么需要：会话视图是分页/聚合的，复盘一次事故时需要**一份**自包含的
   * JSON（会话 + 全部步骤 + 工具调用 + 审批单），便于离线分析或附到工单。
   * 与「导出即包含凭据」无关：工具参数与结果在落库前已脱敏（见 tool-executor）。
   */
  @Get("sessions/:id/export")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "导出 Agent 会话完整转录（JSON）" })
  @ApiOkResponse({
    schema: {
      type: "object",
      properties: {
        exportedAt: { type: "string", format: "date-time" },
        session: { type: "object" },
        steps: { type: "array", items: { type: "object" } },
        toolCalls: { type: "array", items: { type: "object" } },
        approvals: { type: "array", items: { type: "object" } },
      },
    },
  })
  async exportSession(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: AuthUser | null,
  ) {
    const session = await this.sessions.requireById(id);
    assertAgentSessionAccess(user, session, { mode: "read" });
    const [steps, toolCalls, approvals] = await Promise.all([
      this.sessions.listSteps(id),
      this.sessions.listToolCalls(id),
      this.approvals.listForSession(id),
    ]);
    return {
      exportedAt: new Date().toISOString(),
      // R-RL-01 的同一投影：reviewKey 是服务端去重键（实体头注明确「不进 DTO/
      // 前端」），导出是自包含 JSON、同样属于读面——漏在这里会让它随导出出网。
      session: toSessionReadView(session),
      steps,
      toolCalls,
      approvals,
    };
  }

  @Post("sessions")
  @ApiOperation({ summary: "创建一个 Agent 会话并入队执行" })
  // POST 无 @HttpCode → 实际 201。
  @ApiCreatedResponse({ type: AgentSessionCreateResponseDto })
  async create(
    @Body() dto: CreateAgentSessionDto,
    @CurrentUser() user?: { username?: string } | null,
  ) {
    // G4：记录**真实发起人**（审批四眼原则的数据基础）；缺主体时退化为
    // `user:unknown`（策略层按「不可判定」处理）。
    const actor = user?.username ? `user:${user.username}` : "user:unknown";
    const session = await this.sessions.create({
      kind: dto.kind,
      triggerSource: actor,
      createdBy: actor,
      title: dto.title,
      context: dto.context ?? null,
      scope: dto.scope ?? {},
    });

    await this.queue.add(
      "run",
      { sessionId: session.id, reason: "trigger:manual" },
      {
        // 会话 id 作为 jobId：同一会话不会被重复入队（resume 撞车时去重）
        jobId: session.id,
        // 失败不自动重试——重试会重复执行已发生的副作用（见 processor 注释）
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    return { id: session.id, status: session.status };
  }

  /**
   * 手动恢复一个挂起/失败的会话。
   *
   * 用途：审批已通过、澄清已回复、或排查后想让它继续。走与首次运行**同一条**
   * `runtime.run()`（可重入），因此恢复语义与中断前完全一致。
   */
  @Post("sessions/:id/resume")
  @ApiOperation({ summary: "恢复挂起/失败的 Agent 会话" })
  // 终态会话 soft-fail {ok:false,reason}（200）；running 仅在有 live job 时 409（R283-C）。
  @ApiCreatedResponse({ type: AgentSessionResumeResponseDto })
  async resume(@Param("id") id: string) {
    const session = await this.sessions.requireById(id);

    // 已兑现结果的终态不可恢复——重跑等于让状态机倒退，且副作用无法撤销。
    // 需要重跑请新建会话。
    if (session.status === "succeeded" || session.status === "aborted") {
      return {
        ok: false,
        reason: `会话已处于终态（${session.status}），请新建会话重跑`,
      };
    }

    // R283-C：running 不再等于「绝不允许恢复」——有活跃 job 租约才 409；
    // 无 live job（job 已丢失/终止）时 CAS running→pending，继续走既有 resume
    // 入队路径。CAS 0 行（状态已被并发写者改走）返回软失败让前端刷新。
    if (session.status === "running") {
      const precheck = await this.reclaim?.resumePrecheck(session);
      if (precheck) return precheck;
      if (!this.reclaim) throw new AppError("AGENT_SESSION_ALREADY_RUNNING");
    }

    // A1 执行侧闭环（实施轮 #14）：还有 pending 审批单时不允许绕过审批直接
    // 恢复。否则「审批」从门退化成通知——会话在未批准状态下继续推理并重提
    // 同一工具，管理员唯一的出口只剩拒绝。处置单之后再恢复（grant 会自动
    // 入队；deny 后此守卫自然放开，管理员可显式恢复）。
    if (await this.approvals.hasPendingForSession(id)) {
      throw new AppError("AGENT_SESSION_PENDING_APPROVAL", { sessionId: id });
    }

    // GAP-6：「失败可恢复」此前是**静默 no-op**——端点回 ok:true、job 入队、
    // run() 看到 failed（终态）立刻让位，什么都没发生。failed 的语义是
    // 「链路坏了/模型没给出结论」，不是「结果已兑现」，因此显式恢复是合理的；
    // 但必须先把状态重开成 pending（run() 与 markRunning 的 CAS 都排除终态）。
    //
    // budget_exceeded 不接受恢复：预算是创建时快照，且成本闸门（步数/令牌/
    // 工具调用）按会话累计、恢复不会清零——重开必然在下一次闸门立刻再次
    // 触顶。回 ok:false 比给一个假承诺诚实（此前同样静默 no-op）。
    // 注意：墙钟**会**因人工恢复而重开（RT-2），不要把它写进拒绝理由。
    if (session.status === "budget_exceeded") {
      return {
        ok: false,
        reason:
          "会话已触达预算上限（预算是创建时快照，步数/令牌/工具调用按会话累计、恢复不重置），请调大预算并新建会话",
      };
    }
    if (session.status === "failed") {
      // 数据审计 #2：保留期可能已清掉 steps（failed 是终态，>90 天会清）。
      // 此时恢复只会得到「没有过去」的上下文：totalSteps 仍是旧值、模型
      // 重新规划，把已发生的写操作再做一遍。宁可拒绝，也不做半截恢复。
      const steps = await this.sessions.listSteps(id);
      if (Number(session.totalSteps) > 0 && steps.length === 0) {
        return {
          ok: false,
          reason:
            "会话步骤已被保留期清理，无法重建上下文；请新建会话重跑（原会话的结论与台账仍可查看）",
        };
      }
      const reopened = await this.sessions.reopenForResume(id);
      if (!reopened) {
        return {
          ok: false,
          reason: "会话状态已变化或上下文已被清理，请刷新后重试",
        };
      }
      // reopenForResume 的条件写成功 = 新世代。直接清掉事件流侧的终态屏障，
      // 否则终态先到后到达的 running/started 帧会被永久吞掉，前端卡在「终态」
      // 而后台实际已重新开跑。不再传 stepSeq/eventSeq —— 它们不是同一计数器，
      // 传哪一个都会让 epoch 守卫误判成旧世代而拒绝清理。未 reopen / 拒绝路径
      // 不清理。
      this.eventStream?.clearTerminalForResume(id);
    }

    await this.enqueueResume(session, "resume:manual");
    return { ok: true };
  }

  private enqueueResume(
    session: AgentSession,
    reason: "resume:manual" | "resume:approval" | "resume:approval_denied",
  ) {
    const { id: sessionId, totalSteps } = session;
    return this.queue.add(
      "run",
      { sessionId, reason, expectTotalSteps: totalSteps },
      // prettier-ignore
      manualResumeJobOptions(sessionId, totalSteps, session.status === "failed"),
    );
  }

  /** 当前生效的预算（供设置页展示与运维核对）。 */
  @Get("budget")
  @ApiOperation({ summary: "获取生效的 Agent 预算设置" })
  @ApiOkResponse({ type: AgentBudgetResponseDto })
  budgetInfo() {
    return this.budget.resolveBudget();
  }

  // ── A1 审批闭环（实施轮 #12）──────────────────────────────────────
  //
  // grant / deny 是 approvalRequired 工具（update_task / rollback_task_version /
  // upgrade_deployment / stop_deployment / sop_publish）从「声明可审批」变为
  // 「真的可审批」的另一半：申请在 ToolExecutorService.requestApproval 落库，
  // 这里提供人工处置端点，批准后复用既有 resume 链路恢复会话。

  /** 四眼原则的统一抛出口：判定收在纯函数 `isApprovalSelfDecision`。 */
  private assertNoSelfApproval(
    session: AgentSession,
    username: string,
    toolName: string,
    /** 当前登录用户 id：workbench 建单写的是 `user:<id>`，只传 username 会漏判。 */
    userId?: number | string | null,
  ): void {
    if (
      isApprovalSelfDecision({
        createdBy: session.createdBy,
        username,
        userId,
        toolName,
        config: this.config,
      })
    ) {
      throw new AppError("AGENT_APPROVAL_SELF_DENIED");
    }
  }

  /**
   * 审批决定落地后的**共享副作用**（grant / deny / phrase 三条入口共用）。
   *
   * 为什么不放在 `decide` / `decideByPhrase` 里：那两层只负责条件写与事件，
   * 恢复队列与台账 settle 需要会话快照与 controller 的 queue 端口；抽到这里
   * 才能让 phrase 路径与 grant 路径的行为逐字一致（phrase 曾经两步都不做，
   * 会话卡在 waiting_input、台账停在 awaiting_approval）。
   *
   * · granted → 仅当会话（重读后的最新态）挂在 waiting_input 且没有其它
   *   pending 单时入队 `resume:approval`；重读失败沿用处置前快照。
   * · denied  → 按 approvalKey 把 awaiting_approval 台账行条件写成 denied；
   *   **只有真的命中行**（affected > 0）才补 `tool_call_status_changed`。
   *
   * @returns 本次决定是否触发了恢复入队，以及未恢复的具体原因
   *   （写进响应 `resumed` / `resumeReason`）。
   */
  private async applyApprovalDecisionEffects(input: {
    sessionId: string;
    approvalKey: string;
    decision: "granted" | "denied";
    decidedBy: string;
    session: AgentSession;
    feedback?: string;
  }): Promise<DenyResumeResult> {
    const { sessionId, approvalKey, decision, decidedBy, session } = input;
    if (decision === "denied") {
      const settled = await this.sessions.settleToolCallByApprovalId(
        approvalKey,
        "denied",
        AgentApprovalGrantDto.formatDeniedError(
          decidedBy,
          approvalKey,
          input.feedback,
        ),
      );
      // S7-G1：库里没变 ⇒ 事件也不能说变（并发输家不得写出「已拒绝」的事实）。
      if (settled > 0) {
        await this.emitToolCallSettledEvents(
          sessionId,
          approvalKey,
          input.feedback,
        );
      }
      // R288-A：人工拒绝的审计终态回填。ModuleRef 缺席或回填失败都只 warn，
      // 不改变 deny 的既有处置/恢复语义（幂等条件 result_status IS NULL）。
      try {
        const evaluator = this.moduleRef?.get(EmployeeEvaluationService, {
          strict: false,
        });
        await evaluator?.backfillByApprovalKey(approvalKey, "rejected");
      } catch (err: unknown) {
        this.logger.warn(
          `employee audit backfill skipped: approval=${approvalKey} ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
      // W1-S2：deny 后保守自动恢复——仅 waiting_input 且无其它 pending 单时入队，
      // 判定体在独立 collaborator（避免本棘轮文件增长）；异常不再吞成 false，
      // reason 由 decideApproval 透出为 `resumeReason`。
      return await maybeResumeAfterDeny(
        this.sessions,
        this.approvals,
        (s, reason) => this.enqueueResume(s, reason),
        sessionId,
        session,
      );
    }

    // granted：worker 可能先落 pending 单、后 markWaiting；处置时旧快照还是
    // running，而 markWaiting 触发的 wakeup probe 见单仍 pending 会直接 return。
    // 这里在 decide 成功后重读会话，用最新 status/totalSteps 判定并入队。
    let freshSession = session;
    try {
      const reread = await this.sessions.findById(sessionId);
      if (reread) freshSession = reread;
    } catch {
      // 重读异常：沿用处置前快照，不制造新的崩溃面。
    }
    if (
      freshSession.status === "waiting_input" &&
      !(await this.approvals.hasPendingForSession(sessionId))
    ) {
      await this.enqueueResume(freshSession, "resume:approval");
      return { resumed: true };
    }
    return { resumed: false };
  }

  /** 审批单处置的共享体：approve 与 deny 只差 decision 值。 */
  private async decideApproval(
    sessionId: string,
    approvalKey: string,
    decision: "granted" | "denied",
    user: AuthUser,
    /**
     * R295：可选请求体（grant 仅消费 scope，deny 仅消费 feedback；互不串用）。
     */
    body?: AgentApprovalGrantDto,
  ) {
    const session = await this.sessions.requireById(sessionId);
    // 切片 C / Wave 41：USER 仅原发起人可处置审批单（交接接收人仅只读，不可批/拒）。
    assertAgentSessionAccess(user, session, { mode: "write" });
    const approval = await this.approvals.findByKey(approvalKey);
    if (!approval) {
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey });
    }
    // 归属校验：审批单必须属于 URL 里的会话——防止拿 A 会话的审批键去
    // 处置 B 会话（审批单本身不校验调用方会话，谁持 ADMIN 谁可处置）。
    if (approval.sessionId !== session.id) {
      throw new AppError("AGENT_APPROVAL_SESSION_MISMATCH", { sessionId });
    }
    // G4 / ADR-045：四眼判定收口到共享纯函数，grant 与 phrase 同一口径；
    // 只在 granted（放行副作用）时校验，deny 不涉及「批自己的操作」。
    if (decision === "granted") {
      this.assertNoSelfApproval(
        session,
        user.username,
        approval.toolName,
        user.id,
      );
    }
    // 条件写（pending → granted/denied）：并发处置撞上时后到者收 409。
    // R295：仅 granted 才透传派生开关；once 时关闭会话级免审派生。deny 不带第 5 参。
    const row = await this.approvals.decide(
      approvalKey,
      decision,
      user.username,
      undefined,
      decision === "granted"
        ? { deriveSessionGrant: body?.scope !== "once" }
        : undefined,
    );
    if (!row) {
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey });
    }
    // ADR-045：主管批准发布审批单 → 系统代理发布（业务人员/主管都不直接 publish）。
    // 结果审计与重试说明在独立模块：失败只 warn + 落审计，不回滚批准。
    await auditReleaseOutcome(
      this.moduleRef,
      this.logger,
      sessionId,
      approvalKey,
      decision,
      row.toolName,
      user.username,
    );
    // 处置结果的行为按 decision 分流，判定体已抽到共享 helper，phrase 端点
    // 走同一份：granted 仅当 waiting_input 且无其它 pending 才恢复；denied
    // 先 settle 台账 + 发状态事件，再按同一保守判据决定是否自动恢复
    // （旧注释写「denied 不自动恢复」与 helper 实现矛盾，已更正）。
    const effects = await this.applyApprovalDecisionEffects({
      sessionId,
      approvalKey,
      decision,
      decidedBy: user.username,
      session,
      feedback: decision === "denied" ? body?.feedback : undefined,
    });
    return {
      ok: true,
      // prettier-ignore
      approval: { approvalKey: row.approvalKey, status: row.status, decidedBy: row.decidedBy, decidedAt: row.decidedAt },
      resumed: effects.resumed,
      ...(effects.reason ? { resumeReason: effects.reason } : {}),
    };
  }

  /**
   * deny 之后补一条 `tool_call_status_changed`（**旁路**：永不抛出）。
   *
   * ## 为什么这个写入点也**必须**发事件
   *
   * `agent_tool_calls.status` 是**就地覆盖**的（表里没有历史列）。S7-G1 因此把
   * 「每迁移一次就留一条事件」定成纪律——`updateToolCallByToolCallId` 早已照做。
   * 但 deny 走的是**另一条写入路径**：`settleToolCallByApprovalId` 的按
   * `approvalId` 条件 UPDATE，它此前只改库、不发事件。后果不是「少一条日志」：
   * 事件流里这次调用永远停在 `awaiting_approval`，于是同一段历史有两种说法——
   * 投影（按事件）说「【已被拒绝】不得重试」、快照（按台账行）说
   * 「【调用未成功】状态 denied：…」。事件投影与快照重建的双跑对账因此在这一
   * 条路径上永远差一句；切换读路径的那一天，模型看到什么就取决于走哪一条。
   *
   * ## 为什么落点在 `affected > 0` 之后（并发语义）
   *
   * 谓词钉住 `status='awaiting_approval'`：命中 0 行 = 已被别的路径写过
   * （执行完了 / 已被拒过），库里什么都没变 ⇒ 事件也不能说变了。若在 UPDATE
   * 之前（或无论命中与否）落事件，事件流就会多出一次**没有发生**的迁移，而投影
   * 正是拿它指挥模型的下一步。
   *
   * ## 为什么还要一次回读
   *
   * 事件的键是 `toolCallId`（投影按它归属调用），而 `settleToolCallByApprovalId`
   * 的谓词只有 `approvalId`，方法体内没有 `toolCallId` / `toolName` / `tier`。
   * 回读发生在 UPDATE **之后**，因此读到的必然是 settle 之后的当前行（不会把
   * 「还停在 awaiting_approval」的旧值写进事件）；payload 里的 `status` 也取行上
   * 的值，而不是调用侧期望的值——**事件只描述库里真的发生了什么**。
   * 正常一个 `approvalId` 只对应一行（一次审批 = 一次调用）；这里按行循环只是
   * 不为「万一多行」说谎。用的是既有读面 `listToolCalls`（会话级一次 SELECT，
   * deny 是人工低频动作）；刻意不为此在 session service 里加一个新的按
   * `approvalId` 的读方法——那会把这次改动扩散到另一个文件（写入点仍只有一处）。
   *
   * ## 正文为什么**必须**进事件（第六阶段补的缺口 ②）
   *
   * 此前这里只写 `errorMessage: "present"` 这个**存在性哨兵**，正文留在台账行上，
   * 于是「为什么被拒绝」这句话只能靠回读 `agent_tool_calls.errorMessage`。而那一
   * 列是**就地覆盖**的：本行之后若又被别的路径写一次（重放、二次 settle、人工
   * 修正），回读到的就不再是「deny 那一刻」的拒绝文案——偏偏「为什么被拒绝」
   * 正是模型下一步该依据的唯一关键信息（它决定模型是放弃该调用、改走别的工具，
   * 还是又原样重提一次）。**这条信息会随台账行被覆盖而丢失**，只有事件能把它
   * 钉在这次迁移上。
   *
   * 正文的形状与另两个写入点（`recordToolCall` / `updateToolCallByToolCallId`）
   * **逐字段同形**：`payload.body.{result|error}` = `{text, bytes, originalBytes,
   * truncated}`，脱敏走 `agent-session.service.ts` 的 `buildEventBody`（规则本体仍
   * 是 `tools/agent-sanitize.util.ts` 的 `sanitizeString`，本文件不自创规则），
   * 单条 2048B 截断 + `truncated` 标记 + `originalBytes` 记原文长度。读侧的
   * `readBody(payload, "error")` 早就按这个槽位取正文，因此投影**无需改动**。
   *
   * 存在性哨兵 `errorMessage: "present"` 原样保留：投影与守卫脚本都在按它判断
   * 「事件说这里有错误文案」，改语义会连带改读侧。
   *
   * ## 旁路（纪律 2）
   *
   * 读失败 / 写失败只 warn，不改变 deny 的结论——与 `tryAppendEvent` 的
   * 「永不抛出、失败返回 null」同款契约。代价写清楚：事件**可能缺失**，缺的那
   * 一段由投影侧的 `toolCallSettled` 缺口显式承认（而不是假装一致）。
   */
  private async emitToolCallSettledEvents(
    sessionId: string,
    approvalKey: string,
    feedback?: string,
  ): Promise<void> {
    // 实现与旁路纪律已外提到共享模块，供 grant/deny/phrase 三条路径复用。
    await appendToolCallStatusChangedEvent(
      AgentApprovalGrantDto.wrapSettledPort(
        this.sessions,
        approvalKey,
        feedback,
      ),
      this.logger,
      sessionId,
      approvalKey,
    );
  }

  @Post("sessions/:id/approvals/:approvalKey/grant")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "批准 Agent 审批单并恢复会话" })
  @ApiBody({ type: AgentApprovalGrantDto, required: false })
  @ApiOkResponse({
    type: AgentApprovalDecisionResponseDto,
    description: "审批处置结果（含 deny 后自动恢复失败原因）",
  })
  async grantApproval(
    @Param("id") id: string,
    @Param("approvalKey") approvalKey: string,
    @CurrentUser() user: AuthUser,
    @Body() body?: AgentApprovalGrantDto,
  ) {
    return this.decideApproval(id, approvalKey, "granted", user, body);
  }

  @Post("sessions/:id/approvals/:approvalKey/deny")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "拒绝 Agent 审批单" })
  @ApiBody({ type: AgentApprovalGrantDto, required: false })
  @ApiOkResponse({
    type: AgentApprovalDecisionResponseDto,
    description: "审批处置结果（含 deny 后自动恢复失败原因）",
  })
  async denyApproval(
    @Param("id") id: string,
    @Param("approvalKey") approvalKey: string,
    // R349：与 grant 共用可选 body；deny 语义忽略 scope，仅消费可选 feedback。
    @CurrentUser() user: AuthUser,
    @Body() body?: AgentApprovalGrantDto,
  ) {
    return this.decideApproval(id, approvalKey, "denied", user, body);
  }

  /**
   * N17：一句话审批的 HTTP 装配层。语义零重写——短语白名单、reset 拒绝、
   * 策略指纹比对、once 条件写全在 `approvals.decideByPhrase` 里，这里只做
   * 三件事：会话归属校验、取登录用户名、按**当前**策略快照重算指纹。
   *
   * `decidedBy` / `policyFingerprint` 均不接受请求体自报（DTO 里根本没有
   * 这两个字段）——自报身份会冒批，自报旧指纹会绕过策略变更失效。
   */
  @Post("sessions/:id/approvals/:approvalKey/phrase")
  // 切片 C：方法级放行 USER（本人会话，归属校验在方法体内）；显式标注让
  // 放行面在方法元数据上可被守卫与契约检查直接钉住，不靠读类注释推断。
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "用审批短语处置 Agent 审批单（一次性授权）",
    description:
      "短语仅接受 allow / allow once / 允许 / 批准 / deny / 拒绝；处置人取当前登录用户（普通用户仅限本人会话），策略指纹由服务端当前策略快照重算，请求体自报一律忽略。",
  })
  @ApiOkResponse({ type: AgentApprovalDecisionResponseDto })
  async decideApprovalByPhrase(
    @Param("id") id: string,
    @Param("approvalKey") approvalKey: string,
    @Body() dto: ApprovalPhraseDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentApprovalDecisionResponseDto> {
    const session = await this.sessions.requireById(id);
    assertAgentSessionAccess(user, session, { mode: "write" });
    const approval = await this.approvals.findByKey(approvalKey);
    if (!approval) {
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey });
    }
    if (approval.sessionId !== session.id) {
      throw new AppError("AGENT_APPROVAL_SESSION_MISMATCH", { sessionId: id });
    }
    // ADR-045：发布审批单禁用 phrase 路径——phrase 整条曾无自批校验，申请人可
    // 绕过四眼。发布审批只能走 grant 端点（那边由共享 guard 强制四眼）。
    if (approval.toolName === "sop_publish") {
      throw new AppError("VALIDATION_FAILED", {
        detail: "发布审批必须用 grant 端点、不支持短语",
      });
    }
    // G4 补齐：phrase 的 allow 与 grant 的 granted 是同一种放行决定，必须过
    // 同一份四眼判定。解析只用于判定方向（allow 才拦），真正的短语校验与
    // 条件写仍由 `decideByPhrase` 独占，不在这里重写一套语义。
    if (parseApprovalPhrase(dto.phrase)?.kind === "allow") {
      this.assertNoSelfApproval(
        session,
        user.username,
        approval.toolName,
        user.id,
      );
    }

    // 指纹口径与闸门/落库侧同源：走 currentPolicyFingerprintSnapshot() 读 R291
    // DB 策略快照（boundary / tool-executor 落库时用的同一份），不再从 env-only
    // ConfigService 另算一套。快照缺席 ⇒ 显式 503，绝不回退 env 指纹。
    const policyFingerprint = this.currentPolicyFingerprintSnapshot();
    if (policyFingerprint === null) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }

    const row = await this.approvals.decideByPhrase(
      approvalKey,
      dto.phrase,
      user.username,
      policyFingerprint,
    );
    // 与 grant/deny 共用同一份决策副作用：allow → 条件满足时入队恢复；
    // deny → settle 台账 + 补 tool_call_status_changed，再按保守判据自动恢复。
    // 行快照为 null 说明条件写没拿到行，没有任何事实可据此记账，resumed 保持 false。
    let effects: DenyResumeResult = { resumed: false };
    if (row?.status === "granted" || row?.status === "denied") {
      effects = await this.applyApprovalDecisionEffects({
        sessionId: session.id,
        approvalKey,
        decision: row.status,
        decidedBy: user.username,
        session,
      });
    }
    const response = {
      ok: true,
      approval: row
        ? {
            approvalKey: row.approvalKey,
            status: row.status,
            decidedBy: row.decidedBy,
            decidedAt: row.decidedAt,
          }
        : null,
      resumed: effects.resumed,
      ...(effects.reason ? { resumeReason: effects.reason } : {}),
    };
    return response;
  }

  /**
   * C9：会话审批**历史**（只读）。放行 USER（本人会话），ADMIN 全量不变。
   *
   * ## 为什么需要方法级放行
   *
   * 类级 `@Roles(ADMIN)` 此前把普通员工挡在外面：一张单被批准/拒绝后就从待办
   * 消失，「我当时批了什么、范围 once 还是 session、什么时候批的、谁批的」在
   * 员工侧再也查不到——审计可见性在普通用户侧是空的。归属判据**复用**
   * `assertAgentSessionAccess`（与 detail/steer/审批处置、pending 视域同源）：
   * ADMIN 全量；USER 仅 `createdBy` 命中本人；非本人与不存在**同形**
   * `AGENT_SESSION_NOT_FOUND`（不泄露会话存在性）。
   *
   * ## 为什么改成白名单投影（不再是 `...row`）
   *
   * 放行 USER 后，原本只在管理面流动的整行会成为员工侧读面。逐字段取：
   *
   *  · `policyFingerprint` **出域**——它是「批这份授权时所依据策略」的内容摘要
   *    （`sha256`），只对核准面有意义，对员工没有可读信息，属管理面；
   *  · `revokedAt` / `revokedBy` 只属于派生的会话级授权行，而 `listForSession`
   *    本就只列 `scope='once'` 源单（两列恒 NULL）⇒ 不出域；
   *  · `requiredApprovers` / `cosignStatus` 是会签管理面，读面在 approval-center
   *    的专用端点，这里不重复透出；
   *  · `preview` / `argsDigest` **保留**：admin-web 的审批「入参」列
   *    （`pages/AgentSessionsPage.tsx` 的 `ApprovalArgsCell`）依赖它们，且这两列
   *    已通过 `GET /agent/approvals/pending`（同为 USER 可读、同一份「脱敏 +
   *    截断」实现）对会话所有者可见 ⇒ 本投影不新增泄密面；
   *  · `status` / `scope` 原样透出：员工侧「审批历史」要能分清批准 / 拒绝 /
   *    已执行与授权范围（导出文档的 decision/scope 直接取这两列）；
   *  · `expiresAt` / `expiredAt` **下发**（C8）：前者是 `createdAt + AGENT_APPROVAL_TTL_MS`
   *    这个**绝对时刻**（服务端算好），后者只在 `status='expired'` 时给（系统收口
   *    时刻）。客户端只做倒计时展示、**不自己加天数**：口径变更时不会静默算错，
   *    而「这张单还能再等多久」从猜测变成事实。
   */
  @Get("sessions/:id/approvals")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出会话的全部审批单（普通用户仅本人会话）",
    description:
      "返回白名单投影：审批键/状态/范围/工具/理由/预览/摘要/处置人/处置时间/申请时间；不含策略指纹等管理面字段。非本人会话与不存在同形 404。",
  })
  @ApiOkResponse({
    schema: {
      type: "array",
      items: { type: "object", additionalProperties: true },
    },
  })
  async listApprovals(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    const session = await this.sessions.requireById(id);
    assertAgentSessionAccess(user, session);
    const rows = await this.approvals.listForSession(id);
    return rows.map((row) =>
      // C8：expiresAt 由服务端算（= createdAt + 本常量），客户端只展示倒计时、
      // 不自己加天数——口径只有这一处来源，扫 TTL 的 expireStalePending 用的也是它。
      projectApprovalHistoryRow(
        row,
        this.approvals.isSessionGrantEligible(row.toolName),
        AGENT_APPROVAL_TTL_MS,
      ),
    );
  }

  /**
   * R296-A：列出本会话当前**生效**的免审授权（scope=session + granted + 未过期），
   * 只读面；撤销入口见紧邻的 `revokeSessionGrant`（R298-A）。
   *
   * 与 `listApprovals`（`listForSession`，刻意藏掉 `aprs-` 派生行）互补：那条面
   * 回答「谁点了批准」，本条面回答「本会话现在还有哪些同参免审在生效」供核对。
   *
   * 投影是**白名单式**逐字段取（不用 `...row` 再删字段）：`preview`（源单预览串，
   * 可能带原始参数摘要）与 `policyFingerprint`（策略指纹）一律不出域；`status` /
   * `scope` 端点语义已隐含，也不回传。
   *
   * R299-A：每行附两个**派生**状态 `policyState` / `usable`（原始指纹仍不出域）。
   * 当前策略指纹只从快照读一次（快照是同步内存对象；只读一次避免将来语义漂移）。
   * 快照服务缺席 ⇒ 派生 `unknown` / `usable=null`，列表**仍 200**，绝不 503、也不
   * 伪装成 usable——这与 `getPolicySnapshot()` 的 503 契约故意不同：那是快照读面
   * 本身，这是列表附加的一致性状态。
   */
  @Get("sessions/:id/grants")
  @ApiOperation({ summary: "列出会话内生效的免审授权（只读）" })
  @ApiOkResponse({ type: [AgentSessionGrantDto] })
  async listSessionGrants(@Param("id", ParseUuidShapePipe) id: string) {
    await this.sessions.requireById(id);
    const rows = await this.approvals.listActiveSessionGrants(id);
    const current = this.currentPolicyFingerprintSnapshot();
    return rows.map((row) => ({
      approvalKey: row.approvalKey,
      toolName: row.toolName,
      argsDigest: row.argsDigest,
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      reason: row.reason,
      ...classifyGrantPolicyState(row.policyFingerprint, current),
    }));
  }

  /**
   * R298-A：撤销本会话生效中的会话级免审授权（R296 只读面的安全闭环）。
   *
   * 装配层只做四件事：会话存在性、审批单存在性、归属校验、范围校验；条件写与
   * 竞争仲裁全在 `approvals.revokeSessionGrant`，这里不重写撤销语义。
   *
   * 权限沿用类级 `@Roles(ADMIN)`——撤销是改系统状态的写面，不放行普通用户。
   * 不补发 `approval_decided` 事件（理由见 service 方法注释）；已入队 / 在执行体
   * 手里的调用按既有 consume 链路走完，撤销只封住后续同参命中。
   */
  @Post("sessions/:id/grants/:approvalKey/revoke")
  @ApiOperation({
    summary: "撤销会话内生效的免审授权（收回同参免审通行证）",
    description:
      "仅可撤销 scope=session 的生效派生授权（aprs-）；一次性审批单（once）、已撤销 / 已终态的单返回 409。撤销人取当前登录管理员，不接受请求体自报。",
  })
  @ApiBody({ type: AgentSessionGrantRevokeDto, required: false })
  @ApiOkResponse({ type: AgentSessionGrantRevokeResponseDto })
  async revokeSessionGrant(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("approvalKey") approvalKey: string,
    @CurrentUser() user: AuthUser,
    @Body() body?: AgentSessionGrantRevokeDto,
  ): Promise<AgentSessionGrantRevokeResponseDto> {
    const session = await this.sessions.requireById(id);
    const approval = await this.approvals.findByKey(approvalKey);
    if (!approval) {
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey });
    }
    if (approval.sessionId !== session.id) {
      throw new AppError("AGENT_APPROVAL_SESSION_MISMATCH", { sessionId: id });
    }
    if (approval.scope !== "session") {
      // 一次性单（once）不是派生授权：它没有「同参免审」可收回，按既有
      // ALREADY_DECIDED 口径 409，不复用新错误码。
      throw new AppError("AGENT_APPROVAL_ALREADY_DECIDED", {
        approvalKey,
        status: approval.status,
        scope: approval.scope,
        detail: "非会话级授权不可撤销（仅 aprs- 派生行可被收回）",
      });
    }
    const row = await this.approvals.revokeSessionGrant(
      approvalKey,
      user.username,
    );
    if (!row) {
      // 条件写命中后回读仍为空 = 并发方刚删掉该行（理论不可达）；如实 404，
      // 不回 200 空信封。
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey });
    }
    // R307-A：可选撤销原因归一化后只进审计 detail，不回显。
    const reason = normalizeRevokeReason(body?.reason);
    // R300-A / R303：撤销已落库，审计 best-effort（单行 / 批量端点共用）——缺席或写
    // 失败都仍回 2xx，不回滚撤销；404/409 失败路径不会走到这里（前置校验已抛）。
    const auditRecorded = await this.recordGrantRevokeAudit(row, user, reason);
    return {
      ok: true,
      grant: {
        approvalKey: row.approvalKey,
        status: row.status,
        revokedBy: row.revokedBy,
        revokedAt: row.revokedAt,
      },
      auditRecorded,
    };
  }

  /**
   * R303：批量收回本会话内**策略已失效（stale）**的会话级免审授权（一键收口）。
   *
   * 与 `listSessionGrants` 的派生状态同口径：被判 stale 的行，正是下次同参命中会在
   * consume 处被 `policy_changed` 拒的那一类；本端点把它们一次性翻到终态 revoked，
   * 逐行留审计。
   *
   * ## 无法判定 stale 时绝不乱撤
   *
   * 策略快照服务缺席 / 读不到 ⇒ 抛 `DEPENDENCY_UNAVAILABLE`（503）：宁可 503，也不能
   * 把「读不到策略」当成「全部要撤」。service 层对 `current=null` 再兜一层返空。
   *
   * 装配层只做：会话存在性 → 取当前指纹 → 调 service 批量撤销 → 逐行 best-effort 审计。
   * 条件写与竞争仲裁全在 service；不补发 `approval_decided` 事件（理由同单行撤销）。
   *
   * 审计部分失败不回滚撤销：返回 `auditRecorded=false` 并把失败 key 列进
   * `auditFailures`；撤销仍按 `revoked` 清单成功返回。
   */
  @Post("sessions/:id/grants/revoke-stale")
  @ApiOperation({ summary: "批量撤销会话内策略已失效的免审授权" })
  @ApiBody({ type: AgentSessionGrantRevokeStaleRequestDto, required: false })
  @ApiOkResponse({ type: AgentSessionGrantRevokeStaleResponseDto })
  async revokeStaleSessionGrants(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() body?: AgentSessionGrantRevokeStaleRequestDto,
  ): Promise<AgentSessionGrantRevokeStaleResponseDto> {
    await this.sessions.requireById(id);
    // R307-A：同一 reason 随每一行被撤授权落审计（逐行过同一归一化/脱敏口径）。
    const reason = normalizeRevokeReason(body?.reason);
    const current = this.currentPolicyFingerprintSnapshot();
    if (current === null) {
      // 无法判定 stale：显式 503，绝不把「读不到策略」当成「全部要撤」。
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    const { revoked, skipped, truncated } =
      await this.approvals.revokeStaleSessionGrants(id, current, user.username);
    const auditFailures: string[] = [];
    for (const row of revoked) {
      const recorded = await this.recordGrantRevokeAudit(row, user, reason);
      if (!recorded) auditFailures.push(row.approvalKey);
    }
    return {
      revokedCount: revoked.length,
      skippedCount: skipped.length,
      revoked: revoked.map((row) => ({
        approvalKey: row.approvalKey,
        toolName: row.toolName,
        revokedBy: row.revokedBy,
        revokedAt: row.revokedAt,
      })),
      skipped,
      truncated,
      auditRecorded: auditFailures.length === 0,
      auditFailures,
    };
  }

  /**
   * 当前策略指纹（与 `listSessionGrants` 同源同形，抽成 private 供两处共用）：
   * 从策略快照取四项策略值 + `executableSourceGate`，走
   * `computeApprovalPolicyFingerprint`。快照缺席返回 `null`——只读面派生 `unknown`；
   * 写面（批量撤销）收到 `null` 在 service 兜层返空，controller 先按 503 收口。
   */
  private currentPolicyFingerprintSnapshot(): string | null {
    const snapshot = this.policySnapshot?.getSnapshot();
    if (!snapshot) return null;
    return computeApprovalPolicyFingerprint({
      ...snapshot.policy,
      executableSourceGate: snapshot.executableSourceGate,
    });
  }

  /**
   * R300-A / R303：撤销落库后 best-effort 写通用 append-only `audit_logs`。
   *
   * 单行撤销端点与批量撤销端点共用：缺席 audit 服务或写失败都**不抛**——撤销已
   * 生效，审计缺失只记 `logger.error` 留痕（避免「审计静默缺失」无从发现）；调用方
   * 凭返回的 `false` 标注 `auditRecorded`。
   *
   * `detail` 只放脱敏核对字段：`sessionId` / `toolName` / `approvalKey` /
   * `originalDecidedBy` / `revokedBy` / `revokedAt`；不含 `preview` / `argsDigest` /
   * `policyFingerprint` / 原始参数 / 密钥。
   *
   * R307-A：可选 `reason`（已由 `normalizeRevokeReason` 脱敏 + trim 归一化）仅在
   * 非空时写入 `detail.reason`——未填时**键不存在**（不是 `null`），便于历史读面
   * 区分「未填」与「填了空」；reason 不进 logger 文本、不进 `agent_approvals`、
   * 不在响应回显。
   */
  private async recordGrantRevokeAudit(
    row: AgentApproval,
    user: AuthUser,
    reason?: string,
  ): Promise<boolean> {
    try {
      // 缺席 = 生产装配异常：撤销照常生效，但必须在日志里留痕，否则「审计静默缺失」
      // 无从发现。
      if (!this.audit) throw new Error("AuditService unavailable");
      await this.audit.log({
        userId: user.id,
        username: user.username,
        action: AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
        resource: AGENT_SESSION_GRANT_AUDIT_RESOURCE,
        resourceId: row.approvalKey,
        detail: {
          sessionId: row.sessionId,
          toolName: row.toolName,
          approvalKey: row.approvalKey,
          originalDecidedBy: row.decidedBy,
          revokedBy: row.revokedBy,
          revokedAt: row.revokedAt?.toISOString() ?? null,
          ...(reason !== undefined ? { reason } : {}),
        },
        result: "success",
      });
      return true;
    } catch (err) {
      this.logger.error(
        `Agent session grant revoke audited failed: approval=${row.approvalKey} ${String(
          (err as Error)?.message ?? err,
        )}`,
      );
      return false;
    }
  }

  /**
   * R302：会话内「撤销会话级免审授权」历史只读面（ADMIN-only，类级
   * JwtAuthGuard + RolesGuard 已覆盖）。
   *
   * 事实源是 append-only 的 `audit_logs`，**不依赖** `agent_approvals` 行保留期：
   * 审批单终态行被清理 / 收敛后，撤销留痕仍可在此回查。与 `listSessionGrants`
   * （「现在还有哪些免审在生效」）互补：本条面回答「本会话历史上收回过哪些授权」。
   *
   * 装配层只做：会话存在性校验 → 审计服务缺席/读失败显式 503 → 白名单投影。
   * **不**再 `findByKey` 找审批单：读面不需要审批单行，投影字段全部来自审计行。
   *
   * 依赖缺席 ⇒ 显式抛 `DEPENDENCY_UNAVAILABLE`（503），**绝不**回 200 空数组
   * 伪装「无撤销」——读不到 ≠ 没有撤销（与 policy snapshot / inbox 同一契约）。
   * 查询抛错同样转 503，错误原因记 `logger.error` 留痕。
   *
   * `limit` 非法 / 缺省交给 service 钳制（1..50，NaN → 20），controller 只做
   * `parseInt` 与转发，不 400（沿用「非法深链安全回落」既有口径）。
   *
   * 投影严格白名单：不出域 `sessionId` / `username`（除 `revokedBy` 语义）/
   * `ip` / `preview` / `argsDigest` / `policyFingerprint` / 原始参数 / `detail` 整体。
   * R307-A：`reason` 是唯一从 `detail` 摘出的自由文本（写入侧已脱敏，读面**不二次
   * 脱敏**，避免双重改写）；非字符串 / 空串 / 超长脏数据一律回落 `null`，不抛异常。
   */
  @Get("sessions/:id/grant-revocations")
  @ApiOperation({
    summary: "列出会话内撤销会话级免审授权的审计历史（只读）",
  })
  @ApiOkResponse({ type: [AgentSessionGrantRevocationDto] })
  @ApiQuery({ name: "limit", required: false, type: String })
  async listSessionGrantRevocations(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query("limit") limit?: string,
  ): Promise<AgentSessionGrantRevocationDto[]> {
    await this.sessions.requireById(id);
    if (!this.audit) {
      // ⚠️ 服务缺席 ⇒ 显式报不可用。回空数组会让运维以为「本会话从未撤销过」，
      // 事实是「读不到」——不伪装好结果，与 inbox / policy snapshot 同契约。
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    const parsedLimit = limit === undefined ? undefined : parseInt(limit, 10);
    let rows: Awaited<
      ReturnType<AuditService["listAgentSessionGrantRevocations"]>
    >;
    try {
      rows = await this.audit.listAgentSessionGrantRevocations(id, parsedLimit);
    } catch (err) {
      this.logger.error(
        `Agent session grant revocations read failed: session=${id} ${String(
          (err as Error)?.message ?? err,
        )}`,
      );
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    return rows.map((row) => ({
      auditId: row.id,
      approvalKey: row.resourceId ?? row.detail?.approvalKey ?? "",
      toolName: row.detail?.toolName ?? null,
      originalDecidedBy: row.detail?.originalDecidedBy ?? null,
      revokedBy: row.detail?.revokedBy ?? row.username ?? null,
      revokedAt: row.detail?.revokedAt ?? null,
      recordedAt: row.createdAt.toISOString(),
      reason: readRevokeReason(row.detail),
    }));
  }

  /**
   * R278：**跨会话**的待审批单聚合（收件箱「审批单」小节的唯一数据源）。
   *
   * ## 为什么是新端点，而不是给 `sessions/:id/approvals` 加跨会话参数
   *
   * 那条端点的返回是 `AgentApproval[]` 裸数组（既有前端与 3 个用例依赖这个形状）。
   * 收件箱要的是**信封**：`total`（独立计数）/ `truncated` / `degraded` ——
   * 裸数组装不下这三个字段，而缺了它们就是本条产品问题的原始形态
   * （「少报且不说明少报」）。⇒ 新增端点，旧端点一字不改。
   *
   * ## 为什么 `limit` 由这里钳
   *
   * 钳制逻辑是**纯函数**（`clampPendingApprovalLimit`）并且被测过（1..200，默认
   * 100）。controller 只做 `parseInt` 与转发——非法值安全回落，**不 400**
   * （保持「非法深链安全回落」的既有契约）。
   */
  @Get("approvals/pending")
  // GCO §5：方法级放行覆盖类级 ADMIN；只放这两个只读端点，写面全部保持 ADMIN。
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "列出待我审批单（含总数、截断与降级标记）" })
  @ApiOkResponse({ type: AgentPendingApprovalsResponseDto })
  @ApiQuery({ name: "limit", required: false, type: String })
  async listPendingApprovals(
    @Query("limit") limit?: string,
    @CurrentUser() user?: AuthUser,
  ): Promise<AgentPendingApprovalsResponseDto> {
    if (!this.inbox) {
      // ⚠️ 服务缺席 ⇒ 显式报不可用。回 `{items:[], total:0}` 会让运营以为
      // 「没有待办」，而事实是「读不到」——这正是本仓要消灭的那类假事实。
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    const parsedLimit = limit === undefined ? undefined : parseInt(limit, 10);
    return this.inbox.pending({ limit: parsedLimit, viewer: user });
  }

  /**
   * R278：收件箱**计数**的唯一服务端口径（顶栏徽标用）。
   *
   * 一次请求换掉前端的 5 次请求（`/app-deployments/approvals/pending`、
   * `/agent/sessions?status=waiting_input`、`?stalled=1`、`/sessions/backlogged`、
   * `/sessions/queue-stall`）—— 那 5 次共用一个 60/min 的限流桶，是「转圈很久 /
   * 偶发读取失败」的成因。
   *
   * 口径分工（brief §二 D1）：`pendingApprovals` 是**审批单**数，
   * `waitingSessions` 是**会话**数；两者**不可相加**（会话已含审批单）。
   */
  @Get("inbox/counts")
  // GCO §5：同上，仅本只读计数端点方法级放行；其它 Agent 面仍继承类级 ADMIN。
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "收件箱各项计数（读不到时为 null，绝不伪装成 0）" })
  @ApiOkResponse({ type: AgentInboxCountsResponseDto })
  async inboxCounts(
    @CurrentUser() user: AuthUser,
  ): Promise<AgentInboxCountsResponseDto> {
    if (!this.inbox) throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    return this.inbox.counts({ viewer: user });
  }

  // ── R308: TTFV opt-in 授权闭环 ────────────────────────────────
  // 只改授权状态与系统总闸，绝不直接写 funnel_events：埋点写入仍由
  // TelemetryOptinService.isOptedIn 的双闸决定，避免绕过闸门造数据。

  /** 总闸读失败 / 缺键一律 false（与 TelemetryOptinService 同口径）。 */
  private async telemetryGateState(): Promise<boolean> {
    try {
      const row = await this.systemConfig!.findOne(TTFV_SYSTEM_GATE_KEY);
      return row?.value === "true" || row?.value === "1";
    } catch {
      return false;
    }
  }

  /**
   * 目标 install 解析：显式 installId > 设备指纹派生 > 全部已知 executor 指纹。
   *
   * `includeStoredOptIns` 只用于撤销的无参分支：已下线执行器不在 executor 表里，
   * 但授权行仍在，必须一并撤销，否则「关总闸」只是暂时遮住残留授权。
   */
  private async resolveTelemetryInstallIds(
    dto: AgentTelemetryConsentDto,
    includeStoredOptIns: boolean,
  ): Promise<string[]> {
    const ids = new Set<string>();
    if (dto.installId) {
      ids.add(dto.installId);
      return [...ids];
    }

    const fingerprints: string[] = [];
    if (dto.deviceFingerprint) {
      fingerprints.push(dto.deviceFingerprint);
    } else if (this.executors) {
      const rows = await this.executors.find({
        select: { deviceFingerprint: true },
      });
      for (const row of rows) {
        if (row.deviceFingerprint) fingerprints.push(row.deviceFingerprint);
      }
    }

    for (const fingerprint of fingerprints) {
      const derived = this.secretsCrypto!.deriveAnonymousId(
        fingerprint,
        "ttfv-install",
      );
      // 无 SEC_SECRETS_KEY ⇒ 派生不出稳定匿名 id。此时授权毫无意义，
      // 直接 fail-closed，绝不把原始指纹当 installId 落库。
      if (!derived) throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
      ids.add(derived);
    }

    if (includeStoredOptIns) {
      const stored = await this.optinRows!.find({
        where: { optIn: true },
        select: { installId: true },
      });
      for (const row of stored) ids.add(row.installId);
    }
    return [...ids];
  }

  @Post("telemetry/consent")
  @ApiOperation({ summary: "设置 TTFV 授权状态与系统总闸" })
  @ApiCreatedResponse({ type: AgentTelemetryConsentResultDto })
  async setTelemetryConsent(
    @Body() dto: AgentTelemetryConsentDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentTelemetryConsentResultDto> {
    if (
      !this.systemConfig ||
      !this.telemetryOptin ||
      !this.secretsCrypto ||
      !this.executors ||
      !this.optinRows
    ) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }

    // 用户维度只落 HMAC 哈希；原始 username 既不进 telemetry_optin，也不进
    // config_history（HistoryOptions 刻意只带数字 userId）。
    const userIdHash = this.secretsCrypto.deriveAnonymousId(
      user.username,
      "ttfv-user",
    );
    if (!userIdHash) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }

    const installIds = await this.resolveTelemetryInstallIds(
      dto,
      !dto.optIn && !dto.installId && !dto.deviceFingerprint,
    );
    const source = dto.source ?? "admin-ui";
    const gateValue = dto.optIn ? "true" : "false";

    if (dto.optIn) {
      // 先授权再开闸：避免「总闸已开、install 尚未授权」的采集窗口。
      for (const installId of installIds) {
        await this.telemetryOptin.grant(installId, userIdHash, source);
      }
      await this.systemConfig.upsert(
        {
          key: TTFV_SYSTEM_GATE_KEY,
          value: gateValue,
          valueType: "boolean",
          description: "TTFV opt-in system gate",
        },
        { userId: user.id },
      );
    } else {
      // 反向同理：先关闸再撤销，撤销失败也不会留下一个开着的采集口。
      await this.systemConfig.upsert(
        {
          key: TTFV_SYSTEM_GATE_KEY,
          value: gateValue,
          valueType: "boolean",
          description: "TTFV opt-in system gate",
        },
        { userId: user.id },
      );
      for (const installId of installIds) {
        await this.telemetryOptin.revoke(installId);
      }
    }

    return {
      systemEnabled: dto.optIn,
      optedIn: dto.optIn,
      installIds,
      count: installIds.length,
      source,
    };
  }

  @Get("telemetry/status")
  @ApiOperation({ summary: "读取 TTFV 授权状态供管理端展示" })
  @ApiOkResponse({ type: AgentTelemetryStatusDto })
  async telemetryStatus(): Promise<AgentTelemetryStatusDto> {
    if (!this.systemConfig || !this.optinRows) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    const systemEnabled = await this.telemetryGateState();
    const rows = await this.optinRows.find({ order: { optedAt: "DESC" } });
    const optedIn = rows.filter((row) => row.optIn);
    // 已授权 installId 集合：只取 opt_in=true 的行；撤销行（opt_in=false）
    // 不是授权，不能拿它把覆盖率凑成 full。
    const authorizedIds = new Set(optedIn.map((row) => row.installId));
    const iso = (value: Date | null | undefined): string | null =>
      value ? new Date(value).toISOString() : null;

    // ── R329：授权覆盖率可观测性（纯只读，绝不授权、绝不改任何状态）──
    // knownExecutorCount 与 consent 全量路径（resolveTelemetryInstallIds）
    // 取数口径一致：executors 表 select deviceFingerprint 后去重计数。
    // executors 依赖缺席 ⇒ 0，coverage 按下方规则降级（不伪造 full）。
    const fingerprints = new Set<string>();
    if (this.executors) {
      const execRows = await this.executors.find({
        select: { deviceFingerprint: true },
      });
      for (const row of execRows) {
        if (row.deviceFingerprint) fingerprints.add(row.deviceFingerprint);
      }
    }
    const knownExecutorCount = fingerprints.size;

    let coverage: AgentTelemetryStatusDto["coverage"];
    if (!systemEnabled) {
      coverage = "gate_off";
    } else if (knownExecutorCount === 0) {
      // 审计 B2 核心见证：总闸已开但无已知执行器 ⇒ 静默零采集陷阱。
      coverage = "no_executors";
    } else if (!this.secretsCrypto) {
      // 派生依赖缺席：无法比对，fail-closed 降级 partial，绝不报 full。
      this.logger.warn(
        "[R329] telemetry status: secretsCrypto absent, coverage degraded to partial",
      );
      coverage = "partial";
    } else {
      // 与 consent 全量路径同样用 deriveAnonymousId(fp,"ttfv-install") 派生，
      // 只比较 HMAC 匿名 id，绝不把原始指纹/用户名带进响应。
      const derivedIds = new Set<string>();
      let derivationFailed = false;
      for (const fingerprint of fingerprints) {
        const derived = this.secretsCrypto.deriveAnonymousId(
          fingerprint,
          "ttfv-install",
        );
        if (!derived) {
          derivationFailed = true;
          break;
        }
        derivedIds.add(derived);
      }
      if (derivationFailed) {
        // 无 SEC_SECRETS_KEY ⇒ 派生失败：记 warn、降级 partial，不伪造 full。
        this.logger.warn(
          "[R329] telemetry status: installId derivation failed, coverage degraded to partial",
        );
        coverage = "partial";
      } else {
        const allCovered = [...derivedIds].every((id) => authorizedIds.has(id));
        coverage = allCovered ? "full" : "partial";
      }
    }

    return {
      systemEnabled,
      count: optedIn.length,
      latestOptedAt: optedIn.length > 0 ? iso(optedIn[0].optedAt) : null,
      installs: rows.map((row) => ({
        installId: row.installId,
        optIn: row.optIn,
        optedAt: iso(row.optedAt),
        userIdHash: row.userIdHash ?? null,
        source: row.source,
      })),
      knownExecutorCount,
      coverage,
    };
  }

  /**
   * R325（北极星 §6 步骤 1-2）：显式确认某次执行「已被业务确认」。
   *
   * - 幂等：重复调用一律 ok:true 且 emit；去重由下游 listener 的
   *   dedupeKey = confirmed:<execution_id_hash> 保证，业务侧不去重。
   * - 鉴权沿用 controller 级 JwtAuthGuard + ADMIN（不自定义角色）。
   * - 与 telemetry 解耦（§7）：本端点不查 opt-in，未授权也照常确认成功。
   */
  @Post("executions/:execId/confirm")
  @ApiOperation({
    summary: "显式确认执行已被业务确认（北极星 business_confirmed 事件源）",
  })
  @ApiOkResponse({
    description:
      "确认成功（幂等，重复确认同样返回成功并 emit execution.confirmed）",
  })
  async confirmExecution(
    @Param("execId", ParseUuidShapePipe) execId: string,
  ): Promise<{ ok: true; confirmedAt: string }> {
    if (!this.confirmation) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    const result = await this.confirmation.confirm(execId);
    if (!result.ok) {
      throw new AppError(ErrorCode.TASK_EXECUTION_NOT_FOUND, {
        executionId: execId,
      });
    }
    return result;
  }

  /**
   * R327（北极星 §6 步骤 5 的后端一半）：双口径周报读面，供管理端看板消费。
   *
   * - `?as_of=`（ISO-8601，缺省 now）：观测截止参数；非法值由 service 抛 400。
   * - 鉴权沿用 controller 级 JwtAuthGuard + ADMIN，与 telemetry/status 同面；
   *   刻意不落 metrics 模块（那是 @Public + scraper guard 的 Prometheus 抓取面）。
   * - service 缺席 ⇒ 显式 503（不回 200 空信封）；空数据由 service 返回
   *   weeks=[]/totals=0/warnings 仍在，与脚本 buildPayload 逐字对齐。
   */
  @Get("north-star/metrics")
  @ApiOperation({
    summary: "北极星双口径周报（严格 business_confirmed + 代理值，绝不混用）",
  })
  @ApiQuery({
    name: "as_of",
    required: false,
    type: String,
    description: "观测截止 ISO-8601；缺省 now",
  })
  @ApiOkResponse({ type: AgentNorthStarResponseDto })
  async northStarReport(
    @Query("as_of") asOf?: string,
  ): Promise<AgentNorthStarResponseDto> {
    if (!this.northStarMetrics) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    return this.northStarMetrics.report(asOf);
  }

  /**
   * N8：waiting_input 期追加一条 steer 意图。
   *
   * 只写 inbox（本地 Map + 跨副本 Redis list），**不**入队 resume job、**不**
   * 产生 step/LLM 调用——会话仍在等人工审批，模型此刻不在跑。真正注入发生在
   * 运行时的下一个模型步边界（另一个副本的 worker 也能 drain 到）。终态/其它
   * 状态 soft-fail，沿用 `resume` 端点的状态判定写法（200 + ok:false），绝不
   * 复活死意图。
   */
  @Post("sessions/:id/steer")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "向 waiting_input 会话追加 steer 意图（下一轮步边界注入）",
  })
  @ApiCreatedResponse({
    schema: { type: "object", additionalProperties: true },
  })
  async steer(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AgentSteerDto,
    @CurrentUser() user?: AuthUser | null,
  ) {
    if (!this.steerInbox) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    const session = await this.sessions.requireById(id);
    assertAgentSessionAccess(user, session, { mode: "write" });
    if (session.status !== "waiting_input") {
      return {
        ok: false,
        parked: false,
        wake: false,
        reason: `会话不在 waiting_input（${session.status}），steer 未入队`,
      };
    }
    const content = typeof dto?.content === "string" ? dto.content.trim() : "";
    if (!content) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "steer content 不能为空",
      });
    }
    const result = await this.steerInbox.park(
      id,
      content,
      Number(session.totalSteps) || 0,
      session.status,
    );
    return {
      ok: true,
      parked: result.intent !== null,
      wake: result.wake,
      intentId: result.intent?.id ?? null,
    };
  }

  /** Wave 41（r77 B-1/B-3）：交接会话只读归属给指定启用用户（或传 null 清空）。 */
  @Post("sessions/:id/assign")
  @HttpCode(200)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "交接 Agent 会话只读归属（或清空交接人）" })
  @ApiOkResponse({ type: AssignAgentSessionResponseDto })
  async assignSession(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AssignAgentSessionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AssignAgentSessionResponseDto> {
    if (!this.sessionAssign) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    }
    return this.sessionAssign.assign(id, dto, user);
  }
}
