// ALLOW: Wave 44–58 功能与测试集中本文件（onModuleInit@L378 函数体 330 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  Module,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
  forwardRef,
} from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { TypeOrmModule } from "@nestjs/typeorm";
import { ConfigModule } from "@nestjs/config";
import { BullModule, InjectQueue } from "@nestjs/bullmq";
// R305：TelemetryOptinService 的总闸读 SystemConfigService（DB 动态开关，非 env）。
// SystemConfigModule 只依赖 TypeOrmModule，与 AgentModule 无循环依赖。
import { SystemConfigModule } from "../config/config.module";
// R300-A：撤销会话级免审授权写通用 append-only `audit_logs`。只取 `AuditService`；
// AuditModule 只依赖 TypeOrm/Config/LeaderGate，不回指 AgentModule ⇒ 无环。
import { AuditModule } from "../audit/audit.module";
import type { Queue } from "bullmq";

import { AgentSession } from "./entities/agent-session.entity";
import { AgentStep } from "./entities/agent-step.entity";
import { AgentToolCall } from "./entities/agent-tool-call.entity";
import { AgentApproval } from "./entities/agent-approval.entity";
// S7-G1：取证型事件日志。写入口走 `sessions.manager`（无需仓储），这里登记是为了
// `AgentSessionRetentionService` 的 `@InjectRepository(AgentEvent)` 能解析——
// 不登记时 `@Optional()` 会把它降级成 undefined，保留期清理就**静默不执行**
// （一张永不清理的新表），这比抛装配错误危险得多。
import { AgentEvent } from "./entities/agent-event.entity";
// W40-1（r76 X-22）：工具调用**状态迁移**台账（append-only）。读面 provider 需要
// `@InjectRepository(AgentToolCallEvent)`，故必须在这里登记。
import { AgentToolCallEvent } from "./entities/agent-tool-call-event.entity";
import { FunnelEvent } from "./entities/funnel-event.entity";
// R305：opt-in 授权闸门的状态载体（默认不采集；双闸判定见 TelemetryOptinService）。
import { TelemetryOptin } from "./entities/telemetry-optin.entity";
// R307：task_first_success listener 按 executionId 回查执行行→执行器指纹。
import { TaskExecution } from "../task/entities/task-execution.entity";
import { Executor } from "../executor/entities/executor.entity";
import { AgentSessionService } from "./runtime/agent-session.service";
import { AgentSessionAssignCollaborator } from "./runtime/agent-session-assign.collaborator";
// W40-6：模型步成本的查价口（只读 model_prices，写入时算）。
import { AgentStepCostService } from "./runtime/agent-step-cost.service";
import { AgentBacklogService } from "./runtime/agent-backlog.service";
import { AgentBacklogAutoReenqueueService } from "./runtime/agent-backlog-auto-reenqueue.service";
import { AgentApprovalWakeupService } from "./runtime/agent-approval-wakeup.service";
import { AgentBacklogReenqueueClaim } from "./runtime/agent-backlog-reenqueue-claim";
import { AgentJobLeaseService } from "./runtime/agent-job-lease.service";
import { AgentSessionReclaimService } from "./runtime/agent-session-reclaim.service";
import { AgentOrphanedRunningSweepService } from "./runtime/agent-orphaned-running-sweep.service";
import { AgentQueueStallService } from "./runtime/agent-queue-stall.service";
import { AgentQueueIdleService } from "./runtime/agent-queue-idle.service";
// C10（Wave 32）：队列事实接线层（三读端点按 owner 收窄 + per-session `/queue`）。
// 只读、不写任何状态；判定全部委托上面三个既有服务（不新造判据）。
import { AgentQueueFactsService } from "./runtime/agent-queue-facts.service";
import { AgentApprovalsService } from "./runtime/agent-approvals.service";
// W40-1：工具调用状态迁移时间线（只读 provider；写入侧是纯函数，不经 DI 注入——
// `agent-session.service.ts` 的构造器参数已在 size-caps 棘轮上顶格）。
import { AgentToolCallTimelineService } from "./runtime/agent-tool-call-timeline.service";
import { AgentBudgetService } from "./runtime/agent-budget.service";
import {
  AgentRuntimeService,
  AUTO_RESUME_WAITING_FOR,
} from "./runtime/agent-runtime.service";
import { DeferredSettleOutbox } from "./runtime/deferred-settle-outbox.service";
import {
  AgentProcessor,
  AGENT_QUEUE_NAME,
  type AgentJobData,
} from "./runtime/agent.processor";
import { AgentNotifyService } from "./runtime/agent-notify.service";
import { FunnelEventsService } from "./runtime/funnel-events.service";
import { FunnelSuccessListener } from "./runtime/funnel-success.listener";
// R318：首次触发执行（COMPLETED + FAILED，排除 synthetic）→ task_first_attempted。
import { FunnelAttemptListener } from "./runtime/funnel-attempt.listener";
import { FunnelInstallListener } from "./runtime/funnel-install.listener";
// R325（北极星「被业务确认」）：显式确认端点 service + business_confirmed 漏斗 listener。
import { AgentExecutionConfirmationService } from "./runtime/agent-execution-confirmation.service";
import { FunnelConfirmationListener } from "./runtime/funnel-confirmation.listener";
// R327：北极星双口径周报读面（注入 DataSource，两条原生 SQL 只读对账）。
import { NorthStarMetricsService } from "./runtime/north-star-metrics.service";
import { FunnelEventsRetentionService } from "./runtime/funnel-events-retention.service";
import { TelemetryOptinService } from "./runtime/telemetry-optin.service";
import {
  autoResumeJobId,
  autoResumeJobOptions,
  manualResumeJobOptions,
} from "./runtime/agent-job-options";
import { AgentController } from "./agent.controller";
import { AgentInteractionController } from "./agent-interaction.controller";
import { AgentGrantInventoryController } from "./agent-grant-inventory.controller";
import { AgentGrantInventoryService } from "./runtime/agent-grant-inventory.service";
import { AgentEventStreamService } from "./runtime/agent-event-stream.service";
import { AgentDoomLoopGuard } from "./runtime/agent-doom-loop.guard";
import { AgentSessionRetentionService } from "./agent-session-retention.service";
// R278：待办收件箱的服务端聚合（S1，独立 provider）。
import { AgentInboxService } from "./runtime/agent-inbox.service";
// N8：steer inbox（进程内 provider；runtime/controller 同注入一个实例）。
import { SteerInboxService } from "./runtime/steer-inbox.service";
import { AgentBoundaryService } from "./boundary/agent-boundary.service";
import { AgentPolicySnapshotService } from "./boundary/agent-policy-snapshot.service";
import { ToolExecutorService } from "./tools/tool-executor.service";
import { AgentApiClient } from "./tools/agent-api.client";
import { ToolBinderService } from "./tools/tool-binder.service";
// R287-A：employee_run 工具门禁的求值服务（只作 ModuleRef 解析 token，
// 不 import EmployeeModule，保持 AgentModule 不被业务模块依赖的单向性）。
import { EmployeeEvaluationService } from "../employee/evaluation/employee-evaluation.service";
// R288-C：private 记忆上下文端口（ModuleRef 惰性解析，缺席即零注入）。
import { setPrivateMemoryContextPorts } from "../memory/private-memory-context";
import { MemoryService } from "../memory/memory.service";
import { UsersService } from "../users/users.service";
import { AiModule } from "../ai/ai.module";
import { SecretsCryptoModule } from "../../common/secrets/secrets-crypto.module";
import { TaskModule } from "../task/task.module";
import { TaskTemplateModule } from "../task-template/task-template.module";
import { ExecutorModule } from "../executor/executor.module";
import { ApplicationModule } from "../application/application.module";
import { SchedulerModule } from "../scheduler/scheduler.module";
import { NotificationModule } from "../notification/notification.module";
import {
  SOP_CLARIFY_PORT,
  type SopClarifyPort,
} from "./tools/sop-clarify.port";
import { AgentTriggerService } from "./trigger/agent-trigger.service";
import { AgentEventAggregator } from "./trigger/agent-event-aggregator.service";
// R40-W2：入站 MCP 客户端模块（导出 McpClientService；单向依赖——本模块 import
// 它，它不回指本模块）。桥接 handler 经 ModuleRef 惰性解析。
import { McpClientModule } from "../mcp-client/mcp-client.module";

/**
 * P3（agent-and-deployment）：中台 Agent 运行时 + 工具集 + 边界闸门。
 *
 * ## 单向依赖（结构性保证「Agent 失败绝不影响主链」）
 * 本模块**依赖** ai/task/executor/application，但**不被任何业务模块依赖**。
 * 因此 Agent 崩溃、卡死、烧穿预算，都不可能回灌到调度/执行主链——这是
 * 设计文档 02 §2.1 的纪律，也是既有 `ai` 模块 fail-open 姿态的延续。
 *
 * 依赖里用 `forwardRef` 的原因：task/application 模块在装配期也需要
 * 引用彼此的 service（项目既有模式），循环引用由 Nest 的 forwardRef 化解。
 * 注意这里的环是**装配期**的，不是运行期调用链——Agent 仍然只被
 * 本模块的 controller/processor 触发。
 *
 * ## 独立队列（资源隔离）
 * `agent-jobs` 与 `task-queue` 分开，并发固定 2（见 processor）。
 */
import { AuditService } from "../audit/audit.service";
import { GuardrailsService } from "../guardrails/guardrails.service";
// Wave 33 · C10：入站内容护栏端口（纯函数 + setter 注入，不 import 服务类）。
import { setInboundScreenDeps } from "../guardrails/inbound-screen";
// Wave 33 · C09：能力调用闸的工厂与端口（capabilities 经 ModuleRef 惰性解析）。
import { CapabilityService } from "../capability/capability.service";
import {
  createCapabilityCallGate,
  setCapabilityCallGate,
} from "../capability/capability-call-gate";
// Wave 44–47：工具权限、出站护栏、会话导出、受控检索、蒸馏、运行时扩展端口。
import { AgentToolPermissionModule } from "./tool-permission/tool-permission.module";
import { ToolPolicyGateCollaborator } from "./boundary/tool-policy-gate.collaborator";
import { OutboundGuardrailService } from "../guardrails/outbound-guardrail.service";
import { setOutboundGuardrailPort } from "./runtime/agent-outbound-guardrail.helper";
import {
  AgentSessionExportController,
  AgentSessionExportService,
} from "./session-export";
import { WebSearchModule } from "./web-search/web-search.module";
import {
  SessionCrystallizeController,
  SessionCrystallizeService,
} from "./crystallize";
import { AgentKillSwitchService } from "./kill-switch/agent-kill-switch.service";
import { AgentCompactionService } from "./compaction/agent-compaction.service";
import { AgentSpillService } from "./spill/spill.service";
import { AgentSessionGoalService } from "./session-goal/session-goal.service";
import { AgentHooksService } from "./hooks/agent-hooks.service";
import { AgentDurableApprovalsService } from "./durable-approvals/agent-durable-approvals.service";
import { SessionModelPreferenceService } from "./model-preference/session-model-preference.service";
import { EmployeeEnvBindingsService } from "../employee/env-bindings/employee-env-bindings.service";
// R16：员工会话 typed 身份块（只读投影；与 env 摘要共用同一装配端口对象）。
import { EmployeeIdentityBlockService } from "../employee/identity/employee-identity-block.service";
import { InboundTriggerDispatchBridge } from "../inbound-triggers/inbound-trigger-dispatch.bridge";
import { InboundTriggersService } from "../inbound-triggers/inbound-triggers.service";
import { ChannelInboundRouterService } from "../im-identity/channel-inbound-router.service";

@Module({
  imports: [
    ConfigModule,
    SystemConfigModule,
    TypeOrmModule.forFeature([
      AgentSession,
      AgentStep,
      AgentToolCall,
      AgentApproval,
      AgentEvent,
      AgentToolCallEvent,
      FunnelEvent,
      TelemetryOptin,
      // R307：listener 回查用的执行行 / 执行器（只读；不改 exports）。
      TaskExecution,
      Executor,
    ]),
    BullModule.registerQueue({ name: AGENT_QUEUE_NAME }),
    AiModule,
    // ARCH-02：secrets 加密服务由 SecretsCryptoModule 显式提供（不再经
    // TaskModule export 间接取单例）。
    SecretsCryptoModule,
    forwardRef(() => TaskModule),
    // P6 补齐：create_task_from_template 的执行体（TaskTemplateService）
    TaskTemplateModule,
    forwardRef(() => ExecutorModule),
    forwardRef(() => ApplicationModule),
    // P4: leader 门禁复用 SchedulerService（不另造选举）；通知渠道用于
    // 审批请求与升级通知。
    forwardRef(() => SchedulerModule),
    NotificationModule,
    // ARCH-03：AgentModule 不 import SopModule（保持单向依赖纪律）；SOP 端口经
    // 下方 ModuleRef 惰性解析适配器提供，工具层只见 SOP_CLARIFY_PORT。
    // R300-A：只取 AuditService（无环，见顶部 import 注释）；审计写入失败不影响撤销结果。
    AuditModule,
    // R40-W2：入站 MCP 客户端（list_mcp_tools / call_mcp_tool 桥接执行体）。
    McpClientModule,
    AgentToolPermissionModule,
    WebSearchModule,
  ],
  controllers: [
    AgentController,
    AgentInteractionController,
    AgentGrantInventoryController,
    AgentSessionExportController,
    SessionCrystallizeController,
  ],
  providers: [
    AgentSessionService,
    // Wave 41（r77 B-1/B-3）：会话只读交接协作者（不撑大 AgentSessionService / AgentController）。
    AgentSessionAssignCollaborator,
    // W40-6 / X-23：步骤成本查价口（只读 model_prices；失败即 NULL，不阻断写入）。
    AgentStepCostService,
    // R202：与队列「对账」（积压判据的接线层）。独立 provider ——
    // 会话侧服务里需要 `@InjectQueue` 的都独立成 provider（session service 刻意不依赖队列）。
    AgentBacklogService,
    // R283-C：活跃 worker 租约判据 + running 会话的有界接管/孤儿清扫。
    // 同样独立于 session service（它刻意不依赖队列，且在 size-caps 基线顶格）。
    AgentJobLeaseService,
    AgentSessionReclaimService,
    AgentOrphanedRunningSweepService,
    // R216：「积压」的**自动补入队**（唯一一条自动处置的判据 —— 因为不补它就永远不会跑）。
    // 额度领取外提成协作者：`agent-session.service.ts` 已在 size-caps 基线上顶格。
    AgentBacklogReenqueueClaim,
    AgentBacklogAutoReenqueueService,
    // R296：审批 granted 丢失唤醒的尾钩补偿（独立 provider；session 不注入它，反向注册避免 DI 成环）。
    AgentApprovalWakeupService,
    // R205：队列「停摆」观测（结构性信号：worker 注册表 / 队列是否被暂停）。
    AgentQueueStallService,
    // R207：队列「空转」观测（worker 在册却不再消费 —— 停摆判据的互补格）。
    // 与 stall 服务并列注册：两者读同一队列、但问的是不同问题（R399 互补纪律）。
    AgentQueueIdleService,
    // C10：把上面三个判据按「员工可读」的视角收窄（owner 过滤 + per-session 事实）。
    AgentQueueFactsService,
    AgentApprovalsService,
    AgentToolCallTimelineService,
    // R309：全局会话级免审授权只读盘点（GET /agent/grants；独立 provider，不碰顶格 controller）。
    AgentGrantInventoryService,
    AgentBudgetService,
    AgentRuntimeService,
    // r272：settle 持久标记的 Redis outbox（runtime 入列 / session 第四段 sweep 消费）。
    DeferredSettleOutbox,
    AgentProcessor,
    // P3：边界闸门 + 工具执行器 + 执行体客户端 + 只读工具绑定
    AgentBoundaryService,
    ToolPolicyGateCollaborator,
    AgentSessionExportService,
    SessionCrystallizeService,
    // R291：DB/_env 同步策略快照（首帧 fail-closed，失效广播 + 30s 兜底）
    AgentPolicySnapshotService,
    ToolExecutorService,
    AgentApiClient,
    ToolBinderService,
    // ARCH-03：SOP 端口适配器。AgentModule 不 import SopModule，经 ModuleRef
    // 惰性解析根容器里 SopModule 导出的 SOP_CLARIFY_PORT 实现；工具层只见端口。
    {
      provide: SOP_CLARIFY_PORT,
      inject: [ModuleRef],
      useFactory: (moduleRef: ModuleRef): SopClarifyPort => {
        const resolve = () =>
          moduleRef.get<SopClarifyPort>(SOP_CLARIFY_PORT, { strict: false });
        return {
          list: (options) => resolve().list(options),
          getSop: (id) => resolve().getSop(id),
          getBySlug: (slug) => resolve().getBySlug(slug),
          draft: (input) => resolve().draft(input),
          publish: (input) => resolve().publish(input),
          assign: (input) => resolve().assign(input),
          replyClarification: (input) => resolve().replyClarification(input),
          getClarificationScopeInfo: (clarificationId) =>
            resolve().getClarificationScopeInfo(clarificationId),
        };
      },
    },
    // P4：事件聚合器 + 触发器（定时 + 事件）+ 会话通知（§7.2）
    AgentEventAggregator,
    AgentTriggerService,
    AgentNotifyService,
    // B-10：会话域 retention（终态 steps 90 天、tool_calls 按 tier 保留）
    AgentSessionRetentionService,
    // R278：待办收件箱的服务端聚合（一次 find + 一次 count + 一次 In 批量取标题）。
    // 独立 provider：agent-approvals.service.ts / agent-session.service.ts 都在
    // size-caps 的「逐文件只减不增」基线上，就地新增必然破顶。
    AgentInboxService,
    // N8：waiting_input 期 steer 意图的进程内 inbox（独立 provider，无 DB/队列依赖）。
    SteerInboxService,
    // W1-S2：实时事件流（Redis Pub/Sub + agent_events 重放 + SSE）。类 token
    // 注册并导出，workbench 侧通过 ModuleRef.get(AgentEventStreamService) 解析。
    AgentEventStreamService,
    // W1-S2：连续重复工具调用守卫（纯状态；runtime/controller 共享同一实例）。
    AgentDoomLoopGuard,
    // R302：TTFV 阶段2 的 append-only 漏斗事件写入口（独立 provider，不碰顶格文件）。
    FunnelEventsService,
    // R303：90 天滚动清理（TTFV §3.2；独立 provider，不改写入口/实体）。
    FunnelEventsRetentionService,
    // R305：授权闸门（系统总闸 + install 级 opt_in 双闸；独立 provider）。
    TelemetryOptinService,
    // R307：SUCCESS 终态 → task_first_success 漏斗事件（副作用 listener）。
    FunnelSuccessListener,
    // R318：首次触发执行（success/failed 双终态，排除 synthetic）
    // → task_first_attempted（24h 激活率精确分子）。
    FunnelAttemptListener,
    // R309：首次注册 → install_completed 漏斗事件（副作用 listener）。
    FunnelInstallListener,
    // R325：显式确认端点 → execution.confirmed → business_confirmed 漏斗事件。
    AgentExecutionConfirmationService,
    FunnelConfirmationListener,
    // R327：双口径周报读面（GET /agent/north-star/metrics）。
    NorthStarMetricsService,
  ],
  exports: [
    AgentSessionService,
    AgentRuntimeService,
    AgentBudgetService,
    AgentBoundaryService,
    AgentApiClient,
    // W1-S2：workbench / 实时交互面消费（ModuleRef 惰性代理按类 token 解析）。
    AgentEventStreamService,
    // R40 统一审批中心：批量决策须经底层 grant/deny（保留 CAS / once 派生 / 事件）。
    AgentApprovalsService,
    AgentApprovalWakeupService,
  ],
})
export class AgentModule implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentModule.name);

  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly runtime: AgentRuntimeService,
    private readonly executor: ToolExecutorService,
    private readonly approvals: AgentApprovalsService,
    private readonly api: AgentApiClient,
    // R296：把 wakeup.probe 反向注册给 session（两端都由本模块注入，无环）。
    private readonly sessions: AgentSessionService,
    private readonly wakeup: AgentApprovalWakeupService,
    // GAP-3：LLM 瞬态耗尽的自动续跑出队口（agent-jobs delayed job）。
    @InjectQueue(AGENT_QUEUE_NAME)
    private readonly agentQueue: Queue<AgentJobData>,
    // N8：runtime 只持有 drain 口；装配在 onModuleInit，缺席即 fail-open（同 toolExecutor）。
    private readonly steerInboxes: SteerInboxService,
    // W1-S2：实时事件流（装配入队口/审批查口，避免它直接依赖 BullMQ/审批服务）。
    private readonly eventStream: AgentEventStreamService,
    private readonly doomLoop: AgentDoomLoopGuard,
    // r272：同一 outbox 实例双向装配（runtime 生产 / session sweep 消费）。
    private readonly deferredSettleOutbox: DeferredSettleOutbox,
  ) {}

  /**
   * 装配工具执行器。
   *
   * 为什么在 onModuleInit 而不是构造期：`AgentRuntimeService` 持有的是
   * **接口**（`AgentToolExecutor`），模块加载完成后再注入具体实现，避免
   * 「循环服务的构造期引用」这类问题（工具执行器依赖 session service，
   * 而 session service 与 runtime 同层）。
   *
   * 这个装配点也是 P2 设计「循环与工具用接口切开」的兑现处：接工具集
   **不需要改动循环逻辑**。
   */
  onModuleInit(): void {
    // R291：同步策略快照挂到 boundary（setter，不改构造器）；预热异步、首帧 fail-closed。
    this.moduleRef
      .get(AgentBoundaryService, { strict: false })
      .attachPolicySnapshot(
        this.moduleRef.get(AgentPolicySnapshotService, { strict: false }),
      );
    // R291-C：收件箱 stalled 指纹与执行体同源（boundary 的同步策略快照 reader）。
    this.moduleRef
      .get(AgentInboxService, { strict: false })
      .attachPolicyReader(
        this.moduleRef.get(AgentBoundaryService, { strict: false }),
      );
    // R296：markWaiting 命中后回读补偿入队。端口反向注册——session 服务既不
    // 注入 wakeup 也不注入 queue；wakeup 注入 session 但不认识本模块 ⇒ DI 无环。
    this.sessions.attachApprovalWakeupProbe(
      this.wakeup.probe.bind(this.wakeup),
    );
    this.runtime.setToolExecutor(this.executor);
    // R288-C：private 记忆上下文端口。ModuleRef 惰性解析；缺席即零注入（fail-closed）。
    let memoryService: MemoryService | null = null;
    let usersService: UsersService | null = null;
    try {
      memoryService =
        this.moduleRef.get(MemoryService, { strict: false }) ?? null;
      usersService =
        this.moduleRef.get(UsersService, { strict: false }) ?? null;
    } catch (err: unknown) {
      this.logger.warn(
        `private memory context ports unavailable (fail-closed): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    if (memoryService && usersService) {
      const memory = memoryService;
      const users = usersService;
      setPrivateMemoryContextPorts({
        listPrivate: (employeeId, ownerUserId, page, pageSize) =>
          memory.listPrivate(employeeId, ownerUserId, page, pageSize),
        // R356：团队记忆段只消费 listTeam 的 scope='team' 结果；isAdmin=false
        // 让 active grant 校验始终生效，无权限时由上下文层 fail-closed 吞掉。
        listTeam: (employeeId, ownerUserId, page, pageSize) =>
          memory.listTeam(employeeId, ownerUserId, false, page, pageSize),
        // C06：岗位记忆段（scope='role'）。role 行没有属主列，可见性完全由
        // 「该员工的有效授权」决定，所以 isAdmin 固定 false——这里的调用方是
        // 运行期会话，不是管理员面板，不能借 ADMIN 旁路读别人的岗位记忆。
        listRole: (employeeId, ownerUserId, page, pageSize) =>
          memory.listRole(employeeId, ownerUserId, false, page, pageSize),
        // C06：任务记忆段（scope='task' + 线程归属 + TTL 未过期）。不传 taskId
        // 即「该用户在该员工下的全部未过期任务记忆」；线程谓词与 TTL 谓词都在
        // listTasks 的 SQL 里，上下文层不做二次过滤。
        listTask: (employeeId, ownerUserId, page, pageSize, taskId) =>
          memory.listTasks(employeeId, ownerUserId, page, pageSize, taskId),
        // R290：workbench 会话的 createdBy 是服务端写入的 `user:<数字id>`，
        // agent 会话则是 `user:<username>`。两者都只认服务端主体；数字 id 必须
        // 校验存在且 isActive（findIdentitiesByIds 不抛，查不到返回空 Map）。
        resolveOwnerUserId: async (owner) => {
          if (/^\d+$/.test(owner)) {
            const id = Number(owner);
            if (!Number.isSafeInteger(id) || id <= 0) return null;
            const found = (await users.findIdentitiesByIds([id])).get(id);
            return found && found.isActive ? found.id : null;
          }
          const user = await users.findByUsername(owner);
          return user && user.isActive ? user.id : null;
        },
        onError: (message) => this.logger.warn(message),
      });
    } else {
      setPrivateMemoryContextPorts(null);
    }
    // R287-A：employee_run 副作用工具门禁的求值服务注入（setter，非构造器）。
    // EmployeeModule 在 AppModule 装配但 AgentModule 刻意不 import 它；经
    // ModuleRef 惰性解析。解析失败只 warn 不抛（保持模块启动稳定），executor
    // 侧拿到 null 后对所有 employee_run 非只读工具 fail-closed 拒绝。
    let employeeEvaluator: EmployeeEvaluationService | null = null;
    try {
      employeeEvaluator =
        this.moduleRef.get(EmployeeEvaluationService, { strict: false }) ??
        null;
    } catch (err: unknown) {
      this.logger.warn(
        `EmployeeEvaluationService 解析失败（employee_run 工具门禁将 fail-closed）: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    if (employeeEvaluator) {
      this.executor.setEmployeeEvaluator(employeeEvaluator);
      // R288-A：审批 expired 终态回填端口（与门禁求值同一实例）。
      this.sessions.attachAuditResultBackfill(employeeEvaluator);
    } else {
      this.logger.warn(
        "EmployeeEvaluationService 未装配——employee_run 非只读工具将被门禁拒绝",
      );
    }
    // R44-W8：内容护栏端口经 ModuleRef 惰性解析（GuardrailsModule 不 import
    // AgentModule，无环）；缺席或抛错即 fail-open，runtime 逐字回退既有脱敏行为。
    try {
      const guardrails = this.moduleRef.get(GuardrailsService, {
        strict: false,
      });
      this.runtime.setGuardrails({
        evaluateText: (direction, text) =>
          guardrails.evaluateText(direction, text),
      });
      // Wave 33 · C10：入站内容护栏（用户这一轮进模型之前的一判断）。
      //
      // 与 setGuardrails 同一个实例、同一份策略：两条路的差别只在方向
      // （inbound=用户输入，output=工具结果回模型）。放行条件由
      // inbound-screen.ts 决定（未装配 ⇒ 放行；求值抛错 ⇒ fail-open +
      // degraded + warn；只有 block 才阻断），所以这里不需要 try/catch。
      //
      // audit 取不到也不影响阻断：审计失败只 warn + auditFailures++。
      setInboundScreenDeps({
        guardrails: {
          evaluateText: (direction, text) =>
            guardrails.evaluateText(direction, text),
        },
        audit: (() => {
          try {
            return this.moduleRef.get(AuditService, { strict: false });
          } catch {
            return null;
          }
        })(),
        warn: (message) => this.logger.warn(message),
      });
      // R46-W9-4：护栏脱敏/阻断信号入 append-only 审计（只含策略标签与计数，
      // 不含原文/excerpt）；AuditService 为 @Global，缺席即 fail-open。
      try {
        this.runtime.setAuditPort(
          this.moduleRef.get(AuditService, { strict: false }),
        );
      } catch (err: unknown) {
        this.logger.warn(
          `AuditService 未装配（guardrail 审计 fail-open）: ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }
    } catch (err: unknown) {
      this.logger.warn(
        `GuardrailsService 未装配（agent runtime 护栏 fail-open）: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    // ── Wave 33 · C09：能力调用闸 ──────────────────────────────────
    //
    // 接在 executor.execute() 的最前面（见 tool-executor.service.ts 的
    // "能力调用闸" 段）。能力源经 ModuleRef 惰性解析：CapabilityModule 在
    // AppModule 装配，AgentModule 不 import 它（与 GuardrailsService 同姿态）。
    //
    // failOpenOnError 刻意置 true：这道闸读的是"有没有配置"，不是授权证据。
    // 读不到能力表就不收紧——与 boundary 闸门"策略不可读即 fail-closed"判据
    // 不同源，绝不能混用（那边守的是副作用，这边守的是能力目录）。
    //
    // 解析失败 ⇒ 不装配（端口缺席 ⇒ check 恒 allow）⇒ 行为逐字回退到改造前。
    try {
      const capabilities = this.moduleRef.get(CapabilityService, {
        strict: false,
      });
      setCapabilityCallGate(
        createCapabilityCallGate({
          capabilities,
          options: {
            failOpenOnError: true,
            defaultMode: "write",
            onDecision: (decision) => {
              if (decision.verdict === "deny") {
                this.logger.warn(
                  `能力调用闸拒绝 tool=${decision.toolName} capability=${decision.capabilityKey ?? "-"}: ${decision.reason}`,
                );
              }
            },
          },
        }),
      );
    } catch (err: unknown) {
      setCapabilityCallGate(null);
      this.logger.warn(
        `CapabilityService 未装配（能力调用闸不生效，行为回退到改造前）: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    this.runtime.setEventStream(this.eventStream);
    this.runtime.setDoomLoopGuard(this.doomLoop);
    // TOOLS-02：重放文案要知道审批单真实状态（已批准 → 提示重提执行）。
    this.runtime.setApprovals(this.approvals);
    // N8：同一个进程内 inbox 实例同时供 controller.park 与 runtime.drain。
    this.runtime.setSteerInbox(this.steerInboxes);
    // r272：settle 持久标记 outbox——runtime 在 guarded/replay 入列，
    // session 的第四段 sweep 从同一实例 drain 收敛；缺席即 fail-open。
    this.runtime.setDeferredSettleOutbox(this.deferredSettleOutbox);
    this.sessions.attachDeferredSettleOutbox(this.deferredSettleOutbox);
    // W40-6 / X-23：步骤成本的查价口（runtime 只认「一次查价」的签名）。
    // 装配在 onModuleInit 同 toolExecutor/enqueueLlmResume；resolve 自身永不抛出。
    // 解析失败 ⇒ 端口留空 ⇒ costMicroUsd 恒 NULL（读面「未记录」），绝不因为
    // 「价目查不了」让整个模块起不来。
    try {
      const stepCost = this.moduleRef.get(AgentStepCostService, {
        strict: false,
      });
      // 形状校验：拿到的不是查价口（替身/错装配）就当场留空，绝不让一个
      // 「没有 resolve」的对象在写步时抛进主链。
      if (typeof stepCost?.resolve !== "function") {
        throw new Error("AgentStepCostService.resolve 不可用");
      }
      this.runtime.stepCostResolver = (input) => stepCost.resolve(input);
    } catch (err: unknown) {
      this.runtime.stepCostResolver = null;
      this.logger.warn(
        `AgentStepCostService 未装配（步骤成本记 NULL，读面显示「未记录」）: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    // GAP-3：LLM 瞬态耗尽的自动续跑出队口——agent-jobs delayed job（60s）。
    //
    // jobId 固定为「会话 id + 用途」：同一会话重复收敛（重试耗尽与并发判定
    // 撞车）只留一个补跑 job。`removeOnComplete: true` 是必须的——补跑 job
    // 成功后若不删，固定 jobId 会永久命中已完成的旧 job，后续任何补跑都
    // 静默变成 no-op（BullMQ 的 jobId 去重不分状态）。
    //
    // setToolExecutor 同款 onModuleInit 装配：runtime 只认「能延迟入队的
    // 通道」接口，不依赖具体队列实现（单测零装配即保持旧行为）。
    const queue = this.agentQueue;
    this.runtime.enqueueLlmResume = async (
      sessionId: string,
      delayMs: number,
    ) => {
      try {
        // jobId/选项走纯函数（agent-job-options.ts）：BullMQ 拒绝含单个冒号
        // 的自定义 id，这条规则必须在单测里钉住，而不是靠「恰好 3 段」。
        await queue.add(
          "run",
          {
            sessionId,
            reason: "resume:llm-transient",
            expectWaitingFor: AUTO_RESUME_WAITING_FOR,
          },
          {
            jobId: autoResumeJobId(sessionId),
            ...autoResumeJobOptions(delayMs),
          },
        );
        return true;
      } catch (err) {
        this.logger.warn(
          `Agent llm-resume enqueue failed (session=${sessionId}): ${err instanceof Error ? err.message : String(err)}`,
        );
        return false;
      }
    };
    // W1-S2：消息续跑复用同一条 agent-jobs 队列（与手动 resume 同 job 去重口径）。
    this.eventStream.enqueueResume = async (
      sessionId: string,
      stepSeq: number,
      mode: "followup" | "steer",
    ) => {
      await queue.add(
        "run",
        {
          sessionId,
          reason: `resume:message:${mode}`,
          expectTotalSteps: stepSeq,
        },
        {
          ...manualResumeJobOptions(sessionId, stepSeq, false),
        },
      );
    };
    // W1-S2：有未处置审批单时消息走 steer，不自动恢复（与 manual resume 同闸门）。
    this.eventStream.hasPendingApprovals = (sessionId: string) =>
      this.approvals.hasPendingForSession(sessionId);
    // Wave 44–47：惰性装配工具权限闸、出站护栏、急停闸、压缩、溢写、目标准入、Hooks、持久化审批与会话模型偏好。
    const tryGet = <T>(token: new (...args: never[]) => T): T | null => {
      try {
        return this.moduleRef.get(token, { strict: false }) ?? null;
      } catch {
        return null;
      }
    };
    this.executor.setToolPolicyGate?.(tryGet(ToolPolicyGateCollaborator));
    const outboundGuard = tryGet(OutboundGuardrailService);
    if (outboundGuard) setOutboundGuardrailPort(outboundGuard);
    const ks = tryGet(AgentKillSwitchService);
    if (ks) this.runtime.setKillSwitch?.(ks);
    const compaction = tryGet(AgentCompactionService);
    if (compaction) this.runtime.setCompactionService?.(compaction);
    const spill = tryGet(AgentSpillService);
    if (spill) this.executor.setSpillService?.(spill);
    const sessionGoal = tryGet(AgentSessionGoalService);
    if (typeof sessionGoal?.checkRoundAdmissionSafe === "function") {
      this.runtime.setSessionGoalChecker?.((sid) =>
        sessionGoal.checkRoundAdmissionSafe(sid),
      );
    }
    const agentHooks = tryGet(AgentHooksService);
    if (typeof agentHooks?.runHooks === "function") {
      this.executor.setLifecycleHooks?.(agentHooks);
      this.runtime.setLifecycleHooks?.(agentHooks);
    }
    const durableApprovals = tryGet(AgentDurableApprovalsService);
    if (durableApprovals) this.executor.setDurableApprovals?.(durableApprovals);
    const modelPrefs = tryGet(SessionModelPreferenceService);
    if (typeof modelPrefs?.resolveEffectiveModelForSession === "function") {
      this.runtime.sessionModelResolver = (sid, req) =>
        modelPrefs.resolveEffectiveModelForSession(sid, req);
    }
    // BUG-BE-14：装配数字员工受控环境变量摘要解析端口（仅暴露键名与脱敏状态，不读明文密钥）。
    // R16：同一端口对象同时承载员工 typed 身份块（resolveIdentityBlockForPrompt）；
    // 身份块在受控配置键摘要之前注入，属于不可变身份投影，读侧按 owner 过滤。
    const envBindings = tryGet(EmployeeEnvBindingsService);
    const identityBlock = tryGet(EmployeeIdentityBlockService);
    if (
      identityBlock &&
      typeof identityBlock.resolveIdentityBlockForPrompt === "function"
    ) {
      this.runtime.setEmployeeEnvSummaryResolver?.({
        resolveSafeSummaryForPrompt: async (employeeId: string) =>
          typeof envBindings?.resolveSafeSummaryForPrompt === "function"
            ? envBindings.resolveSafeSummaryForPrompt(employeeId)
            : null,
        resolveIdentityBlockForPrompt: (employeeId, ctx) =>
          identityBlock.resolveIdentityBlockForPrompt(employeeId, ctx),
      });
    } else if (typeof envBindings?.resolveSafeSummaryForPrompt === "function") {
      this.runtime.setEmployeeEnvSummaryResolver?.(envBindings);
    }
    // BUG-BE-07/08：统一派发桥接器同时接入签名入站 Webhook 触发器与 IM 双向员工对话路由。
    const dispatchBridge = InboundTriggerDispatchBridge.fromDeps({
      moduleRef: this.moduleRef,
      sessions: this.sessions,
      eventStream: this.eventStream,
    });
    const inboundTriggers = tryGet(InboundTriggersService);
    if (typeof inboundTriggers?.setDispatchPort === "function") {
      inboundTriggers.setDispatchPort(dispatchBridge);
    }
    const channelInboundRouter = tryGet(ChannelInboundRouterService);
    if (typeof channelInboundRouter?.setDispatchPort === "function") {
      channelInboundRouter.setDispatchPort(dispatchBridge);
    }
    this.logger.log(
      `Agent tool executor wired. Implemented tools: ${this.api.implementedTools().length}`,
    );
  }

  /**
   * BUG-BE-16：模块销毁时清理全部模块级全局端口指针，避免测试/重载跨实例泄漏旧引用。
   */
  onModuleDestroy(): void {
    setOutboundGuardrailPort(null);
    setPrivateMemoryContextPorts(null);
    setInboundScreenDeps(null);
    setCapabilityCallGate(null);
  }
}
