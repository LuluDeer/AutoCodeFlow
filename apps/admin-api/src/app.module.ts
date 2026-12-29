// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 920 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Module, NestModule, MiddlewareConsumer, Logger } from "@nestjs/common";
import { TraceIdMiddleware } from "./common/middleware/trace-id.middleware";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { BullModule } from "@nestjs/bullmq";
import Redis from "ioredis";
import { ThrottlerModule } from "@nestjs/throttler";
import { ExecutorAwareThrottlerGuard } from "./common/guards/executor-aware-throttler.guard";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { JwtAuthGuard } from "./common/guards/jwt-auth.guard";
import { RolesGuard } from "./common/guards/roles.guard";
// A2-B（DEEP_REVIEW 0ef3bbe §七）：@WriteGuard 的 ownership / project-role 声明
// 由本拦截器运行时强制——拿不出断言证据的写端点直接 500（缺省拒绝）。
import { WriteGuardEnforcementInterceptor } from "./common/guards/write-guard-enforcement.interceptor";
import * as Joi from "joi";
import configuration, {
  buildTypeOrmDataSourceOptions,
  parseJwtExpiresIn,
} from "./config/configuration";
import { getEnvVar } from "./config/env";
import {
  EXECUTOR_PULL_WAIT_DEFAULT_MS,
  EXECUTOR_PULL_WAIT_HARD_CAP_MS,
} from "./common/utils/executor-pull-wait-contract.util";
// R04（2026-11-05）：自检 hermeticity 开关——`SELFTEST_SKIP_ENV_FILE=1` 时不读 `.env`。
// 默认关闭 ⇒ 生产 / CI / compose 行为逐字节不变（详见该文件头注与 PLAYBOOK §7.4）。
import {
  SELFTEST_SKIP_ENV_FILE_KEY,
  shouldSkipEnvFile,
} from "./config/selftest-env";

// ARCH-24: DB_READ_REPLICA_URL 的 Joi schema 抽为命名导出——validationSchema
// 在 ConfigModule.forRoot 闭包内无法反射取出，spec（typeorm-replica.spec.ts）
// 直接 import 同一 schema 对象断言其行为，保证注册面与测试零漂移。
export const DB_READ_REPLICA_URL_SCHEMA = Joi.string()
  .uri({ scheme: ["postgres", "postgresql"] })
  .allow("")
  .optional();

// DB_POOL_SIZE 的 Joi schema 同样抽为命名导出，供 spec 直接 import 同一对象
// 断言（防注册面与测试漂移，先例同 DB_READ_REPLICA_URL_SCHEMA）。
//
// 最小值 2 而不是 1：`SystemConfigService.withAdvisoryLock` 从池中独占 1 条
// 连接持 `pg_advisory_lock`，锁内回调的写还需再借 1 条池连接；pool=1 会在
// 运行时连接池自锁（无 acquire timeout 时永久挂起，默认 5s 下报
// `timeout exceeded when trying to connect`）。fail-fast 优于运行期挂起。
export const DB_POOL_SIZE_SCHEMA = Joi.number()
  .integer()
  .min(2)
  .default(20)
  .messages({
    "number.min":
      "[AutoFlow] DB_POOL_SIZE 必须 ≥ 2：配置注册表的 advisory lock 会独占 1 条数据库连接，锁内写还需 1 条；pool=1 会在运行时连接池自锁（挂起或 5s 超时），故启动即拒绝。",
  });

// R288: node 心跳超时 sweep 的阈值。Joi 只接受 [30s, 1h] 的**显式配置**，与
// node-heartbeat-sweep.service.ts 的 resolveNodeHeartbeatTimeoutMs 同范围；
// Joi 拒绝越界值（fail-fast），是「显式配置语义」的唯一裁决。运行时 resolver
// 的 clamp 仅兜住绕过 ConfigModule 的调用（stand-alone 单测 / 直接构造 service），
// 两者分工见 .env.example 注释。默认 180s 与 resolver 的 DEFAULT 同源。
export const NODE_HEARTBEAT_TIMEOUT_MS_SCHEMA = Joi.number()
  .integer()
  .min(30_000)
  .max(3_600_000)
  .default(180_000);

/**
 * P1.2 优雅停机：BullMQ 根共享 Redis 实例句柄。
 *
 * `BullModule.forRootAsync` 工厂自建 ioredis（唯一目的是挂离线队列只读监控）；
 * BullMQ 把外部传入的实例视为「调用方所有」，Queue/Worker.close() 不会替它
 * quit。实测停机后该实例是唯一仍挂住事件循环的 Redis 连接（status=ready 不
 * 回落 end），其余 DI 自有客户端均已 end；进程因此拖到 15s 兜底强退（exit 1）。
 * 这里把句柄存到模块级变量，由 AppModule 内的停机 provider 在最后一轮
 * `onApplicationShutdown` 统一 quit（Nest 按模块注册逆序触发，AppModule 钩子
 * 晚于各业务模块的 Queue/Worker 关闭，不会在途 job 仍用连接时提前断链）。
 */
let bullRootRedis: Redis | null = null;
import { AuthModule } from "./modules/auth/auth.module";
import { UsersModule } from "./modules/users/users.module";
import { TaskModule } from "./modules/task/task.module";
import { ExecutorModule } from "./modules/executor/executor.module";
import { SchedulerModule } from "./modules/scheduler/scheduler.module";
import { NotificationModule } from "./modules/notification/notification.module";
import { UserNotificationModule } from "./modules/user-notification/user-notification.module";
import { AiModule } from "./modules/ai/ai.module";
// P2（agent-and-deployment）：中台 Agent 运行时
import { AgentModule } from "./modules/agent/agent.module";
import { SopModule } from "./modules/sop/sop.module";
import { MetricsModule } from "./modules/metrics/metrics.module";
import { SystemConfigModule } from "./modules/config/config.module";
import { AuditModule } from "./modules/audit/audit.module";
import { HealthModule } from "./modules/health/health.module";
import { PrivateNetworkPreflightModule } from "./modules/health/private-network-preflight.module";
import { ApplicationModule } from "./modules/application/application.module";
import { ExecutorPackageModule } from "./modules/executor-package/executor-package.module";
import { RegistryModule } from "./modules/registry/registry.module";
import { ArtifactsModule } from "./modules/artifacts/artifacts.module";
// ARCH-21: 进程内领域事件总线（@Global 单例——emit 侧在 task 模块，
// listener 侧在 notification 模块，FEAT-07 出站 webhook 届时直接订阅）。
import { DomainEventModule } from "./common/services/domain-event.module";
// OBS-01: OpenTelemetry 追踪（@Global——埋点在 task/scheduler/executor/
// execution-callback 多处；OTEL_ENABLED=false 时 TracingService 全短路）。
import { TracingModule } from "./common/tracing/tracing.module";
// ARCH-31 §5: cron 维护任务统一 Leader 门禁（@Global——无门禁 @Cron 在
// executor/task/application/artifacts/audit/auth 多模块，经 LeaderGateService
// 只读 isLeader 短路；Redis 不可用时 fail-open，与 scheduler:leader 选举相互独立）。
import { LeaderGateModule } from "./common/leader-gate/leader-gate.module";
import { TaskTemplateModule } from "./modules/task-template/task-template.module";
// FEAT-07: 出站事件订阅（webhook 出站）——消费 DomainEventBus 事件派发签名回调。
import { EventSubscriptionModule } from "./modules/event-subscriptions/event-subscription.module";
// AUTH-01: 多租户 Project（第一批）——projects CRUD + 默认项目种子语义。
import { ProjectsModule } from "./modules/project/projects.module";
// AUTH-03: 限权 API Key（CI/CD 机器认证）——guard 分流消费 ApiKeysService。
import { ApiKeysModule } from "./modules/api-keys/api-keys.module";
// ARCH-25: 任务 runtime 注册表（@Global 描述层，内置 python/node/shell）。
import { RuntimeModule } from "./modules/runtime/runtime.module";
// N7: 最小方案卡预览（GCO 证伪切片）——无 DB、无 LLM 的 ADMIN-only 面。
import { WorkbenchModule } from "./modules/workbench/workbench.module";
// ADR-040 / P1: Capability 注册表（entity + CRUD + 确定性校验）。
import { CapabilityModule } from "./modules/capability/capability.module";
// R38 A2A-P0：Agent Card 发现面 + 入站委派任务句柄（复用既有 Task 派发，不新建引擎）。
import { A2aModule } from "./modules/a2a/a2a.module";
// R38 AUTHZ-P0：应用注册表（client 凭据哈希 + 精确回调白名单 + 撤销终态）。
import { AppClientsModule } from "./modules/app-clients/app-clients.module";
// R39 AUTHZ-P0-2：授权码 + PKCE 同意面 + 不透明令牌 + 撤销（`/api/oauth/*`、`/api/me/authorizations`）。
import { AppAuthorizationsModule } from "./modules/app-authorizations/app-authorizations.module";
// R39 AUTHZ-P0-3：用户级凭据库（加密存储 + 主机白名单 + 终态撤销，`/api/me/credentials`）。
import { UserCredentialsModule } from "./modules/user-credentials/user-credentials.module";
// R39 MARKET-P1-1：能力评价 + 收藏（`/api/capabilities/:key/reviews|favorite`、`/api/me/favorite-capabilities`）。
import { CapabilitySocialModule } from "./modules/capability-social/capability-social.module";
// R38 MARKET-P0-4：能力安装/订阅语义（装到用户/项目/员工，与启停分离）。
import { CapabilityInstallationModule } from "./modules/capability-installation/capability-installation.module";
import { EmployeeGoalModule } from "./modules/employee-goal/employee-goal.module";
import { EmployeeDelegationModule } from "./modules/employee-delegation/employee-delegation.module";
import { KnowledgeBaseModule } from "./modules/knowledge-base/knowledge-base.module";
import { McpClientModule } from "./modules/mcp-client/mcp-client.module";
import { EmployeeDigestModule } from "./modules/employee-digest/employee-digest.module";
import { ApprovalCenterModule } from "./modules/approval-center/approval-center.module";
import { AgentAutonomyModule } from "./modules/agent/autonomy/agent-autonomy.module";
import { CompactionModule } from "./modules/agent/compaction/compaction.module";
import { AgentCheckpointsModule } from "./modules/agent/checkpoints/checkpoints.module";
import { AgentTeamTaskModule } from "./modules/agent/team-task/team-task.module";
import { KillSwitchModule } from "./modules/agent/kill-switch/kill-switch.module";
import { AgentTokenMeterModule } from "./modules/agent/token-meter/token-meter.module";
import { AgentAutoResumeModule } from "./modules/agent/auto-resume/auto-resume.module";
import { AgentSessionQueryModule } from "./modules/agent/session-query/session-query.module";
import { SessionTitleModule } from "./modules/agent/session-title/session-title.module";
import { SessionTelemetryModule } from "./modules/agent/session-telemetry/session-telemetry.module";
import { AgentSessionWorktreeModule } from "./modules/agent/session-worktree/session-worktree.module";
import { AgentSessionReferenceModule } from "./modules/agent/session-reference/session-reference.module";
import { AgentMindMapModule } from "./modules/agent/mind-map/mind-map.module";
import { WorkspaceInstructionsModule } from "./modules/agent/workspace-instructions/workspace-instructions.module";
import { AgentToolPermissionModule } from "./modules/agent/tool-permission/tool-permission.module";
import { AgentDeliverablesModule } from "./modules/agent/deliverables/deliverables.module";
import { AgentSessionGoalModule } from "./modules/agent/session-goal/session-goal.module";
import { AgentSpillModule } from "./modules/agent/spill/spill.module";
import { LiveShareModule } from "./modules/agent/liveshare/liveshare.module";
import { EmployeeWorkScheduleModule } from "./modules/employee/work-schedule/work-schedule.module";
import { AgentHooksModule } from "./modules/agent/hooks/hooks.module";
import { MemoryProvenanceModule } from "./modules/memory/provenance/memory-provenance.module";
import { OncallModule } from "./modules/oncall/oncall.module";
import { ApprovalImModule } from "./modules/approval-im/approval-im.module";
import { SkillRecommendModule } from "./modules/skill-recommend/skill-recommend.module";
import { NotificationPrefsModule } from "./modules/notification-prefs/notification-prefs.module";
import { AgentPlanModule } from "./modules/agent-plan/agent-plan.module";
import { LlmGatewayModule } from "./modules/llm-gateway/llm-gateway.module";
import { ChangeLedgerModule } from "./modules/change-ledger/change-ledger.module";
import { BulkOpsModule } from "./modules/bulk-ops/bulk-ops.module";
import { MemoryGovernanceModule } from "./modules/memory-governance/memory-governance.module";
import { EmployeeDutyModule } from "./modules/employee-duty/employee-duty.module";
import { AssetTransferModule } from "./modules/asset-transfer/asset-transfer.module";
import { RunPresetsModule } from "./modules/run-presets/run-presets.module";
import { MyTodoModule } from "./modules/my-todo/my-todo.module";
import { WorkbenchPinsModule } from "./modules/workbench-pins/workbench-pins.module";
// R43 Wave 6：保留模块（审批委托 / 回答反馈 / 全局搜索 / 知识库文档复审 / 隐私请求）。
// 知识库网页导入挂在既有 KnowledgeBaseModule 内，无需在此新增。
import { ApprovalDelegationModule } from "./modules/approval-delegation/approval-delegation.module";
import { AgentFeedbackModule } from "./modules/agent-feedback/agent-feedback.module";
import { SearchModule } from "./modules/search/search.module";
import { DocReviewModule } from "./modules/doc-review/doc-review.module";
import { PrivacyModule } from "./modules/privacy/privacy.module";
// R44 Wave 7：保留模块（采集定时同步[挂 KnowledgeBaseModule] / 内容护栏 /
// 员工评测 / 合规巡检 / 个人自动化）。
import { GuardrailsModule } from "./modules/guardrails/guardrails.module";
import { AgentEvalsModule } from "./modules/agent-evals/agent-evals.module";
import { ComplianceChecksModule } from "./modules/compliance-checks/compliance-checks.module";
import { PersonalAutomationsModule } from "./modules/personal-automations/personal-automations.module";
import { OperationQualityModule } from "./modules/operation-quality/operation-quality.module";
import { AccessReviewModule } from "./modules/access-review/access-review.module";
import { KbSharesModule } from "./modules/kb-shares/kb-share.module";
import { IncidentPostmortemsModule } from "./modules/incident-postmortems/incident-postmortems.module";
import { DataRetentionModule } from "./modules/data-retention/data-retention.module";
import { CostAttributionModule } from "./modules/cost-attribution/cost-attribution.module";
import { LoopGuardModule } from "./modules/loop-guard/loop-guard.module";
import { ExecutorNetworkPolicyModule } from "./modules/executors/network-policy/executor-network-policy.module";
import { KbRetrievalModule } from "./modules/kb-retrieval/kb-retrieval.module";
import { ScimModule } from "./modules/scim/scim.module";
import { ImIdentityModule } from "./modules/im-identity/im-identity.module";
// N15 / GCO §11: 运行时能力激活审计（独立高频表，不进 audit_logs）。
import { CapabilityActivationModule } from "./modules/capability-activation/capability-activation.module";
// Phase 0 切片 A：数字员工实体与版本发布。
import { EmployeeModule } from "./modules/employee/employee.module";
// P2-B：资源租约与 fencing（独立模块，避免与 employee.module.ts 的并行写冲突）。
import { EmployeeLeaseModule } from "./modules/employee/lease/employee-lease.module";
// P3-C：预算分配与逐层预留（独立模块，避免与 employee.module.ts 的并行写冲突）。
import { EmployeeBudgetModule } from "./modules/employee/budget/employee-budget.module";
// Phase 2：三层配额（user / employee / node；独立模块，避免并行写冲突）。
import { EmployeeQuotaLayerModule } from "./modules/employee/quota-layers/employee-quota-layer.module";
// P1.5：数字员工会话归档（独立模块，直接装配，不动 employee.module.ts）。
import { SessionArchiveModule } from "./modules/employee/session-archive/session-archive.module";
// W43-A：员工人事生命周期（任免/异动时间线 + 复职；独立模块，不动 employee.module.ts）。
import { EmployeeLifecycleModule } from "./modules/employee/lifecycle/lifecycle.module";
// Phase 1 切片 4a/5：节点（设备/工位）与私人记忆——与 employee 同属数字员工域。
import { NodeModule } from "./modules/node/node.module";
import { MemoryModule } from "./modules/memory/memory.module";
// P4-A：显式编排图/边/运行/检查点/trace（独立模块，直接装配，不动既有模块）。
import { OrchestrationModule } from "./modules/orchestration/orchestration.module";
// Wave 44–47：企业治理与数字员工核心能力模块（均独立装配、零循环依赖）。
import { AgentAttachmentsModule } from "./modules/agent/attachments/agent-attachments.module";
import { AgentSessionFoldersModule } from "./modules/agent/session-folders/agent-session-folders.module";
import { PromptSnippetsModule } from "./modules/prompt-snippets/prompt-snippets.module";
import { PresenceModule } from "./modules/presence/presence.module";
import { EvidencePacksModule } from "./modules/evidence-packs/evidence-packs.module";
import { SessionModelPreferenceModule } from "./modules/agent/model-preference";
import { EmployeeEnvBindingsModule } from "./modules/employee/env-bindings/employee-env-bindings.module";
import { InboundTriggersModule } from "./modules/inbound-triggers/inbound-triggers.module";
import { AgentDurableApprovalsModule } from "./modules/agent/durable-approvals";
import { SandboxPolicyModule } from "./modules/sandbox-policy/sandbox-policy.module";
import { AskUserModule } from "./modules/agent/ask-user";
import { AgentDiagnosticsModule } from "./modules/agent/diagnostics/agent-diagnostics.module";
// Wave 48–50：企业级诊断、对比、版本治理、成本/排程/交班/影响面分析独立模块（零循环依赖）。
import { ExecutionDiffModule } from "./modules/task/execution-diff/execution-diff.module";
import { ExecutionTriageModule } from "./modules/task/triage/execution-triage.module";
import { ScheduleAdvisorModule } from "./modules/task/schedule-advisor/schedule-advisor.module";
import { TaskReliabilityModule } from "./modules/task/reliability/task-reliability.module";
import { EmployeePreflightModule } from "./modules/employee/preflight/employee-preflight.module";
import { EmployeeRoiModule } from "./modules/employee/roi/employee-roi.module";
import { AgentSessionSharesModule } from "./modules/agent/session-shares/agent-session-shares.module";
import { AgentSessionBookmarksModule } from "./modules/agent/session-bookmarks/agent-session-bookmarks.module";
import { AgentArenaModule } from "./modules/agent/arena/agent-arena.module";
import { OpsBriefingModule } from "./modules/ops-briefing/ops-briefing.module";
import { SopDiffModule } from "./modules/sop/sop-diff/sop-diff.module";
import { OrchestrationRevisionsModule } from "./modules/orchestration/revisions/orchestration-revisions.module";
import { CredentialImpactModule } from "./modules/user-credentials/impact/credential-impact.module";
import { CostOptimizerModule } from "./modules/cost-attribution/optimizer/cost-optimizer.module";
import { ShiftHandoverModule } from "./modules/shift-handover/shift-handover.module";
import { CompliancePostureModule } from "./modules/evidence-packs/compliance-posture/compliance-posture.module";
import { ExecutorCapacityModule } from "./modules/executor/capacity/executor-capacity.module";
import { GuardrailRedteamModule } from "./modules/guardrails/redteam/guardrail-redteam.module";
// Wave 51–52：企业治理、自进化、运行时运维与工作台能力独立模块（零循环依赖）。
import { MaintenanceWindowsModule } from "./modules/maintenance-windows/maintenance-windows.module";
import { EnvPromotionModule } from "./modules/env-promotion/env-promotion.module";
import { SessionWorkspaceModule } from "./modules/session-workspace/session-workspace.module";
import { DeliveryDiagnosticsModule } from "./modules/delivery-diagnostics/delivery-diagnostics.module";
import { EmployeeEvolutionModule } from "./modules/employee-evolution/employee-evolution.module";
import { PolicyExplainModule } from "./modules/policy-explain/policy-explain.module";
import { AgentFollowupsModule } from "./modules/agent-followups/agent-followups.module";
import { ModelPresetsModule } from "./modules/model-presets/model-presets.module";
import { ChangeImpactModule } from "./modules/change-impact/change-impact.module";
import { RuntimeOpsModule } from "./modules/runtime-ops/runtime-ops.module";
import { SideQuestionModule } from "./modules/agent/side-question/side-question.module";
// Wave 53–54：审批升级、上下文压缩预览、权限规则、主动简报、会话回溯、编排黑板/蓝图/泳道、临时会话、事件总线、影子演练、回放夹具、能力清单与缺口雷达（零循环依赖）。
import { ApprovalEscalationModule } from "./modules/approval-escalation/approval-escalation.module";
import { CompactionPreviewModule } from "./modules/agent/compaction-preview/compaction-preview.module";
import { PermissionRulesModule } from "./modules/permission-rules/permission-rules.module";
import { BriefingSchedulesModule } from "./modules/briefing-schedules/briefing-schedules.module";
import { AgentRewindModule } from "./modules/agent/rewind/agent-rewind.module";
import { OrchestrationBlackboardModule } from "./modules/orchestration/blackboard/orchestration-blackboard.module";
import { OrchestrationBlueprintsModule } from "./modules/orchestration/blueprints";
import { EphemeralSessionModule } from "./modules/agent/ephemeral/ephemeral-session.module";
import { AgentTopicBusModule } from "./modules/agent-topic-bus/agent-topic-bus.module";
import { EmployeeShadowModule } from "./modules/employee-shadow/employee-shadow.module";
import { ReplayFixtureModule } from "./modules/agent/replay-fixtures/replay-fixture.module";
import { SessionManifestModule } from "./modules/agent/manifest";
import { CapabilityGapRadarModule } from "./modules/capability-gap-radar/gap-radar.module";
import { OrchestrationSwimlaneModule } from "./modules/orchestration/swimlane";
// Wave 55：多协议 Anthropic 网关、模型目录自动同步、LLM 灰度影子镜像、计划卡逐步骤决策、
// 条件审批自动放行、SOP 步骤调试、数字员工全链路活动回放、保存视图与步骤标签、能力权限面差值扫描、
// Cron 执行治理、延迟 MCP 工具检索与微压缩、零 I/O 安全分类器、项目/文件夹/会话级联 AI 默认配置（零循环依赖）。
import { AnthropicMessagesModule } from "./modules/llm-gateway/anthropic";
import { CatalogSyncModule } from "./modules/llm-gateway/catalog-sync";
import { LlmShadowModule } from "./modules/llm-gateway/shadow";
import { StepDecisionsModule } from "./modules/agent-plan/step-decisions";
import { ApprovalAutoPolicyModule } from "./modules/approval-auto-policy";
import { SopStepDebugModule } from "./modules/sop/step-debug";
import { EmployeeActivityReplayModule } from "./modules/employee/activity-replay";
import { SavedViewsModule } from "./modules/saved-views";
import { CapabilitySurfaceModule } from "./modules/capability/surface-diff";
import { CronGovernanceModule } from "./modules/scheduler/cron-governance";
import { ToolSearchMicrocompactModule } from "./modules/agent/tool-search-microcompact";
import { SafetyClassifiersModule } from "./modules/agent/safety-classifiers";
import { AiDefaultsCascadeModule } from "./modules/ai-defaults-cascade";
// Wave 56：事件作战室与复盘、自动化 Runbook 套件、出站 Webhook Outbox 与熔断 SLO、
// 知识库新鲜度雷达、多作用域 AI 预算护栏、Prompt Cache 前缀分析、上下文预算置顶、
// 跨任务依赖 DAG 影响半径、数字员工技能矩阵与单点风险、工具调用沙箱演练、
// 多 Provider 故障演练与帕累托前沿（零循环依赖）。
import { IncidentWarRoomModule } from "./modules/incident-war-room";
import { RunbookPacksModule } from "./modules/runbook-packs";
import { WebhookOutboxModule } from "./modules/webhook-outbox";
import { KbWatchModule } from "./modules/kb-watch";
import { QuotaGuardrailsModule } from "./modules/quota-guardrails";
import { PromptCacheAdvisorModule } from "./modules/llm-gateway/prompt-cache-advisor";
import { ContextPinsModule } from "./modules/agent/context-pins";
import { DependencyDagModule } from "./modules/scheduler/dependency-dag";
import { EmployeeSkillMatrixModule } from "./modules/employee/skill-matrix";
import { ToolReplaySandboxModule } from "./modules/agent/tool-replay-sandbox";
import { FallbackSimulatorModule } from "./modules/llm-gateway/fallback-simulator";
// Wave 57：受控虚拟 MCP Hub、多数字员工结构化圆桌会议室、外部问题源自动排查与受控回写、
// 自主目标执行控制器、入站认证邮件（IMAP）触发器、可编程工具调用（PTC）只读沙箱、
// 主动深度记忆召回侧车、知识库多文件批量入库与目录树、Plan-to-Crew 协作派发与探索图注脚（零循环依赖）。
import { McpHubModule } from "./modules/mcp-hub/mcp-hub.module";
import { EmployeeRoundtableModule } from "./modules/employee-roundtable";
import { GroupChatModule } from "./modules/group-chat";
import { EmployeeDeliveryModule } from "./modules/employee-delivery";
import { EmployeeOnboardingModule } from "./modules/employee-onboarding";
import { SourceInvestigationsModule } from "./modules/source-investigations";
import { GoalControllerModule } from "./modules/agent/goal-controller/goal-controller.module";
import { InboundEmailModule } from "./modules/inbound-email";
import { AgentPtcModule } from "./modules/agent/ptc";
import { ActiveMemoryRecallModule } from "./modules/memory/active-recall";
import { KbBatchModule } from "./modules/knowledge-base/batch-upload";
import { PlanCrewMindMapModule } from "./modules/agent/plan-crew-mindmap/plan-crew-mindmap.module";
// Wave 58：IM 作战室防抖与审批卡片、GenAI OTel 追踪、数字员工 24x7 排班与交接简报、
// LLM 凭据池与订阅配额路由、SOP 配方模板、事件驱动自动化规则引擎、
// 出站防火墙与零信任 DLP、记忆结晶器与过期归档、会话执行火焰图剖析器（零循环依赖；
// BE-9 GroundingVerifierModule 已挂入 KbRetrievalModule，BE-11 ConfigDrift 已挂入 HealthModule）。
import { ImWarRoomModule } from "./modules/im-warroom";
import { GenAiOtelModule } from "./modules/metrics/genai-otel/genai-otel.module";
import { ShiftRosterModule } from "./modules/shift-handover/roster";
import { CredentialPoolModule } from "./modules/llm-gateway/credential-pool";
import { SopRecipesModule } from "./modules/sop/recipe-templates";
import { AutomationRulesModule } from "./modules/automation-rules";
import { EgressFirewallModule } from "./modules/guardrails/egress-firewall/egress-firewall.module";
import { MemoryCrystallizerModule } from "./modules/memory-governance/crystallizer/memory-crystallizer.module";
import { SessionProfilerModule } from "./modules/agent/session-profiler";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      envFilePath: ".env",
      // R04（2026-11-05）自检 hermeticity：**只**在自检置位时跳过 `.env` 文件。
      //
      // 为什么必须存在：`apps/admin-api/.env` 在开发态是**符号链接 → 仓库根 `.env`**，
      // 而自检以 cwd=apps/admin-api 起子进程 ⇒ Nest 的 `assignVariablesToProcess`
      // 会把夹具没显式给的键**全部**从开发者 `.env` 注入（实测 147 vs 18 ⇒ 133 键），
      // 把执行器认证打掉（`test:pull-dispatch` ④⑤ 401），于是「本机红、CI 绿」。
      // 开关未设置时取默认 false ⇒ 加载顺序、Joi 校验、load 工厂全部不变。
      ignoreEnvFile: shouldSkipEnvFile(),
      // INFRA-04: Add configuration schema validation
      validationSchema: Joi.object({
        OAUTH_REFRESH_TTL_DAYS: Joi.number()
          .integer()
          .min(1)
          .max(30)
          .default(7),
        A2A_CALLBACK_ALLOW_PRIVATE: Joi.string()
          .valid("true", "false")
          .default("false"),
        EMPLOYEE_TRIGGER_FAILURE_THRESHOLD: Joi.number()
          .integer()
          .min(1)
          .max(20)
          .default(3),
        AI_FALLBACK_COOLDOWN_SECONDS: Joi.number()
          .integer()
          .min(10)
          .max(600)
          .default(60),
        // Application
        NODE_ENV: Joi.string()
          .valid("development", "production", "test")
          .default("development"),
        PORT: Joi.number().port().default(3105),
        LOG_LEVEL: Joi.string()
          .valid("error", "warn", "info", "debug", "verbose")
          .default("info"),
        // INCIDENT-2026-10-28（P0-2）：stdout/stderr 异步化开关。
        //
        // 生产用 `nohup ... &>> log` 时 fd 指向普通文件，Node 对普通文件的
        // process.stdout 是 SyncWriteStream（同步写）——盘一卡就把主线程钉住
        // （10-28 冻结约 40s，打穿 30s Leader 租约）。
        // 默认 true（异步 + 有界丢弃）；false 恢复旧的同步写行为，用于排查
        // 「日志本身丢太多」的现场。
        //
        // 注意：实际读取发生在 main.ts 的**模块求值期**（经 getEnvVar，早于
        // ConfigModule 生命周期），此处注册是为了让非法取值在启动时可见，
        // 并让配置面可发现（ARCH-27）。
        LOG_ASYNC_STDOUT: Joi.string().valid("true", "false").default("true"),
        // ARCH-27: 此前 configuration.ts 读取但未注册（审计缺口）。
        APP_PROTOCOL: Joi.string().default("http"),
        DB_POOL_SIZE: DB_POOL_SIZE_SCHEMA,
        // ARCH-27: executor 心跳参数此前未注册（审计缺口）。
        EXECUTOR_HEARTBEAT_INTERVAL: Joi.number()
          .integer()
          .min(1000)
          .default(30000),
        EXECUTOR_HEARTBEAT_TIMEOUT_MULTIPLIER: Joi.number()
          .integer()
          .min(1)
          .default(3),
        // EXE-VER-1: 执行器最低版本门禁（可选，空=关闭，零行为变化）。
        // 点分数字 1~4 段；configuration.ts executor.minVersion 消费。
        EXECUTOR_MIN_VERSION: Joi.string()
          .allow("")
          .optional()
          .pattern(/^\d{1,9}(\.\d{1,9}){0,3}$/),
        // ARCH-32: pull 派发长轮询参数（configuration.ts executor 节消费）。
        // wait 上限 55s —— 须低于反代/网关通用 60s 读超时（SSE 专用位置除外）。
        // R17/task-67：默认值与硬帽取自 executor-pull-wait-contract.util 的
        // 唯一来源，避免 Joi/configuration/controller 三处字面量各自漂移。
        EXECUTOR_PULL_WAIT_MS: Joi.number()
          .integer()
          .min(0)
          .max(EXECUTOR_PULL_WAIT_HARD_CAP_MS)
          .default(EXECUTOR_PULL_WAIT_DEFAULT_MS),
        EXECUTOR_PULL_TTL_MS: Joi.number().integer().min(1000).default(900000),
        // ARCH-33（ADR-016）：控制面命令队列的载荷过期阈值
        // （configuration.ts executor.cmdTtlMs 消费）。默认 30min，**长于**
        // 任务载荷 TTL——丢任务有 stale sweep 兜底，丢控制命令没有任何兜底。
        EXECUTOR_CMD_TTL_MS: Joi.number().integer().min(1000).default(1800000),
        // F-07（本轮审计）: 调度候选执行器池上限（configuration.ts
        // executor.candidatePoolSize 消费，selectLeastLoaded / dispatch 的
        // take 截断）。默认 500 与既有硬编码一致。
        EXECUTOR_CANDIDATE_POOL_SIZE: Joi.number()
          .integer()
          .min(1)
          .default(500),
        // ARCH-35 P1（生产事故 2026-09-23）：部署归属偏好开关
        // （configuration.ts executor.preferDeployedExecutor 消费）。默认
        // true（修主因）；置 "false" 一行回滚到「不看部署、纯负载择优」。
        EXECUTOR_PREFER_DEPLOYED: Joi.string()
          .valid("true", "false")
          .default("true"),

        // Database
        DB_HOST: Joi.string().hostname().default("localhost"),
        DB_PORT: Joi.number().port().default(5432),
        DB_USERNAME: Joi.string().default("postgres"),
        DB_PASSWORD: Joi.string().min(1).required(),
        DB_DATABASE: Joi.string().default("autocodeflow"),
        // ARCH-006: explicit schema-synchronize switch (default false).
        // In production a value of "true" fails fast in configuration.ts.
        DB_SYNCHRONIZE: Joi.string().valid("true", "false").default("false"),
        // ARCH-24: 可选只读副本连接串（postgres:// 或 postgresql://）。
        // scheme 锁定防误配 http(s)/mysql 等；留空（默认）= 读写分离关闭，
        // TypeORM 保持单连接形态；配置后 SELECT 读面经驱动内建路由走
        // slaves，写面/事务/迁移恒走 master。形态构造见 configuration.ts
        // 的 buildTypeOrmDataSourceOptions；schema 本体抽到
        // DB_READ_REPLICA_URL_SCHEMA（供 spec 直接复用，防漂移）。
        DB_READ_REPLICA_URL: DB_READ_REPLICA_URL_SCHEMA,
        // PERF-1（慢查询日志）：超过该毫秒数的语句由 TypeORM 记 warn
        // （configuration.ts database.slowQueryMs → buildTypeOrmDataSourceOptions
        // 的 maxQueryExecutionTime）。默认 1000ms（只捞真正值得看的慢查询）；
        // 0 = 关闭。上限 10 分钟——再大的阈值等于静默关闭，没有配置价值。
        DB_SLOW_QUERY_MS: Joi.number()
          .integer()
          .min(0)
          .max(600000)
          .default(1000),
        // R288: node 心跳超时 sweep 阈值（见 NODE_HEARTBEAT_TIMEOUT_MS_SCHEMA）
        NODE_HEARTBEAT_TIMEOUT_MS: NODE_HEARTBEAT_TIMEOUT_MS_SCHEMA,

        // Redis
        REDIS_HOST: Joi.string().hostname().default("localhost"),
        REDIS_PORT: Joi.number().port().default(6379),
        REDIS_PASSWORD: Joi.string().allow("").optional(),
        // ARCH-005: enable TLS transport for ioredis/BullMQ connections
        REDIS_TLS: Joi.string().valid("true", "false").default("false"),
        REDIS_TLS_REJECT_UNAUTHORIZED: Joi.string()
          .valid("true", "false")
          .default("true"),

        // JWT
        JWT_SECRET: Joi.string().min(32).required(),
        JWT_REFRESH_SECRET: Joi.string().min(32).required(),
        // SEC-01: access token TTL —— 格式（s/m/h/d 后缀）+ ≤24h（1d）上限。
        // 生产环境非法 / 超限在 configuration.ts 顶层 fail-fast；此处 Joi 同口径拦截。
        JWT_EXPIRES_IN: Joi.string()
          .regex(/^\d+(s|m|h|d)$/, "ms 风格时长（如 15m/1h/1d）")
          .custom((value, helpers) => {
            try {
              parseJwtExpiresIn(value);
              return value;
            } catch (err) {
              return helpers.error("any.invalid", {
                message: (err as Error).message,
              });
            }
          })
          .default("15m"),

        // Executor
        EXECUTOR_SECRET: Joi.string().min(16).required(),
        EXECUTOR_SHARED_TOKEN: Joi.string().min(16).optional().allow(""),
        // N23: optional dedicated HMAC secret for per-execution callback
        // tokens; falls back to the executor shared token when unset or empty.
        EXECUTION_CALLBACK_SECRET: Joi.string().min(16).optional().allow(""),

        // CORS — ARCH-001: explicit origin whitelist (comma separated).
        // Empty in development = only http://localhost:* / http://127.0.0.1:*
        // are allowed at runtime; production requires an explicit whitelist
        // (fail-fast enforced in configuration.ts).
        CORS_ALLOWED_ORIGINS: Joi.string().allow("").optional(),
        // Legacy variable kept as fallback for CORS_ALLOWED_ORIGINS
        CORS_ORIGINS: Joi.string().allow("").optional(),

        // ARCH-004: global rate-limit overrides (defaults in configuration.ts)
        THROTTLE_LIMIT: Joi.number().integer().min(1).default(60),
        THROTTLE_TTL: Joi.number().integer().min(1000).default(60000),

        // SEC-09: 限流分域三处登记之二（configuration.ts throttle 节 +
        // .env.example；装饰器求值期消费点 src/config/throttle-profiles.ts 为
        // ARCH-27 显式豁免）。
        // THROTTLE_ENABLED=false → ThrottlerModule 顶层 skipIf 全域旁路
        // （灰度/排障逃生门，运行期 ConfigService 读取；默认 true 生效）。
        THROTTLE_ENABLED: Joi.string().valid("true", "false").default("true"),
        // 严格档：auth 敏写面（refresh/totp*），默认 10 次/60s（防爆破，
        // 与 account lockout 互补；login 保留 LOGIN_THROTTLE_LIMIT 契约）。
        THROTTLE_AUTH_LIMIT: Joi.number().integer().min(1).default(10),
        THROTTLE_AUTH_TTL: Joi.number().integer().min(1000).default(60000),
        // 中档：触发/执行干预写面（trigger/kill/rollback/deploy/审批等），
        // 默认 30 次/60s。
        THROTTLE_OPS_LIMIT: Joi.number().integer().min(1).default(30),
        THROTTLE_OPS_TTL: Joi.number().integer().min(1000).default(60000),

        // FEAT-21: 任务 webhook 触发端独立档（与 config/throttle-profiles.ts
        // WEBHOOK_THROTTLE 同值双轨——ARCH-27 豁免下的文档化注册）。
        THROTTLE_WEBHOOK_LIMIT: Joi.number().integer().min(1).default(60),
        THROTTLE_WEBHOOK_TTL: Joi.number().integer().min(1000).default(60000),

        // PULL-THROTTLE（2026-12-01）：pull 路由机器面独立档（与
        // executor.controller.ts 的 EXECUTOR_PULL_THROTTLE 同值双轨——ARCH-27
        // 豁免下的文档化注册）。默认 600 的推导：max_concurrent_tasks(10) ×
        // 60 / 最短任务秒数(1)；pull 循环删掉固定 sleep(1) 后请求速率正比于
        // 任务完成速率，全局默认 60/min 会把高峰期打成 429 并让吞吐回落。
        // NAT/同出口多执行器不共享本档（桶键是 executor:{address}，B-2），
        // 仅**不带** x-executor-address 的旧执行器退回 IP 桶时需按台数上调。
        EXECUTOR_PULL_THROTTLE_LIMIT: Joi.number()
          .integer()
          .min(1)
          .default(600),
        EXECUTOR_PULL_THROTTLE_TTL: Joi.number()
          .integer()
          .min(1000)
          .default(60000),

        // F-6: opt-in — set true ONLY behind a trusted reverse proxy that
        // overwrites X-Forwarded-For. Default false keeps req.ip equal to the
        // socket address so the throttler tracker cannot be spoofed via XFF.
        TRUST_PROXY: Joi.string().valid("true", "false").default("false"),

        // F-3: executor-target SSRF policy. Default false blocks loopback /
        // link-local / metadata targets for executor-bound outbound calls while
        // still allowing private LAN ranges (docker-compose internal network,
        // 10.x / 172.16-31.x / 192.168.x) required by the standard topology.
        // true additionally allows loopback (same-host dev deployments).
        EXECUTOR_ALLOW_PRIVATE_NETWORK: Joi.string()
          .valid("true", "false")
          .default("false"),

        // SSE log-stream concurrency caps (per-process, defaults in configuration.ts)
        SSE_MAX_STREAMS_PER_EXECUTION: Joi.number().integer().min(1).default(4),
        SSE_MAX_STREAMS_GLOBAL: Joi.number().integer().min(1).default(64),

        // R-12（DEEP_REVIEW 0ef3bbe）: metricsStream / executionsStream 节此前在
        // configuration.ts 读取但未在 Joi 注册（ARCH-27 审计缺口）——env 名 typo 时
        // 静默回退默认值，无法从日志发现拼写错误。默认值与 configuration.ts 既有
        // 回退逐字节一致（maxGlobal 32 / interval 3000ms / metrics idlePing 15000ms
        // / executions idlePing 30000ms）。
        METRICS_STREAM_MAX_GLOBAL: Joi.number().integer().min(1).default(32),
        METRICS_STREAM_INTERVAL_MS: Joi.number().integer().min(1).default(3000),
        METRICS_STREAM_IDLE_PING_MS: Joi.number()
          .integer()
          .min(1)
          .default(15000),
        EXECUTIONS_STREAM_IDLE_PING_MS: Joi.number()
          .integer()
          .min(1)
          .default(30000),

        // AI (optional)
        AI_PROVIDER: Joi.string()
          .valid("disabled", "openai", "ollama", "qwen")
          .default("disabled"),
        OPENAI_API_KEY: Joi.string().allow("").optional(),
        OPENAI_MODEL: Joi.string().default("gpt-4o-mini"),
        // F-6（审计）: openai 分支 max_tokens 可配（configuration.ts
        // ai.openaiMaxTokens 消费；DB 系统配置可进一步覆盖）。默认 500 与
        // 旧硬编码一致（失败日志分析的省成本档），零行为漂移。
        OPENAI_MAX_TOKENS: Joi.number().integer().min(1).default(500),
        OLLAMA_HOST: Joi.string().uri().default("http://localhost:11434"),
        OLLAMA_MODEL: Joi.string().default("llama3"),
        // P1（agent-and-deployment）: Qwen / DashScope 多模态。
        // 走 DashScope 的 OpenAI 兼容端点，故复用 openai 分支的请求骨架
        // （axios + Bearer + SSRF pin + maxRedirects:0）。
        // 全部可选——provider != qwen 时这些键不生效，存量部署零变化。
        QWEN_API_KEY: Joi.string().allow("").optional(),
        QWEN_BASE_URL: Joi.string()
          .uri()
          .default("https://dashscope.aliyuncs.com/compatible-mode/v1"),
        QWEN_MODEL: Joi.string().default("qwen-vl-max"),
        // 多模态输出上限：**独立于** openai 分支的 max_tokens（默认 500，
        // OPENAI_MAX_TOKENS 可调；那个是给失败日志分析用的省成本档，多模态
        // 推理 500 远不够）。
        QWEN_MAX_TOKENS: Joi.number().integer().min(1).default(4096),
        // 视频理解延迟显著高于纯文本（上传 + 推理数十秒），故超时默认 2 分钟。
        QWEN_TIMEOUT_MS: Joi.number().integer().min(1000).default(120000),

        // P2（agent-and-deployment）: Agent 预算闸门。
        // 保守默认——Agent 是唯一会主动烧令牌 + 改生产状态的组件，
        // 宁可它慢/少做，也不可失控（设计文档 02 §5.3）。
        // 全部可选：不配置即用 DEFAULT_BUDGET，存量部署零变化。
        AGENT_BUDGET_MAX_STEPS: Joi.number().integer().min(1).default(20),
        AGENT_BUDGET_MAX_TOKENS: Joi.number().integer().min(1).default(200000),
        AGENT_BUDGET_WALL_CLOCK_MS: Joi.number()
          .integer()
          .min(1000)
          .default(1800000),
        AGENT_BUDGET_MAX_TOOL_CALLS: Joi.number().integer().min(1).default(50),

        // 推理质量轮：上下文窗口（设计文档 02 §4.3 滑动窗口的可调面）。
        // 与预算**不同语义**：预算是会话快照（审计要回答「当时允许多少」），
        // 窗口每轮实时解析——调小即刻生效，不追溯影响在跑的会话。
        // 下限 1：0 会让每轮只剩 system 消息，等于把会话失忆当"省成本"。
        AGENT_CONTEXT_MAX_TOKENS: Joi.number().integer().min(1).default(24000),
        AGENT_CONTEXT_MIN_RECENT_MESSAGES: Joi.number()
          .integer()
          .min(1)
          .default(12),

        // P4（agent-and-deployment）: Agent 触发器。
        // 全部可选，默认「启用 + 5 分钟窗口 + 阈值 3」——保守起步。
        AGENT_TRIGGER_ENABLED: Joi.string()
          .valid("true", "false")
          .default("true"),
        // 定时巡检（cron 型）单独开关——有些部署只要事件触发，不要周期性消耗。
        AGENT_TRIGGER_CRON_ENABLED: Joi.string()
          .valid("true", "false")
          .default("true"),
        AGENT_TRIGGER_WINDOW_MS: Joi.number()
          .integer()
          .min(1000)
          .default(300000),
        AGENT_TRIGGER_THRESHOLD: Joi.number().integer().min(1).default(3),

        // P4（agent-and-deployment）: Agent 会话通知开关。默认开——
        // 「静默会话不通知」的策略在服务内，渠道未配置时各渠道自行跳过。
        AGENT_NOTIFY_ENABLED: Joi.string()
          .valid("true", "false")
          .default("true"),

        // P5/P6（agent-and-deployment）: 协作面随 poll 下发的 SOP 策略
        // （设计文档 11 §3.1）。执行器侧 P7 做 min(本地, 中台) 合并。
        // R213：Agent 观测调用的超时上界（判据 docs/observability/observation-timeout-criterion.md §3.1）。
        // 默认 5000ms = connectTimeout(10000) 的一半；0 ⇒ 不设超时（不推荐：Redis 卡住时端点会挂死）。
        AGENT_OBSERVATION_TIMEOUT_MS: Joi.number()
          .integer()
          .min(0)
          .default(5000),
        AGENT_SOP_POLICY: Joi.string().default("standard"),
        AGENT_SOP_POLICY_ALLOWED: Joi.string().default("minimal,standard"),
        // P6 超时治理（11 §6）：领取 30min / 进度心跳 10min（建议值）。
        SOP_ASSIGNMENT_CLAIM_TTL_MS: Joi.number()
          .integer()
          .min(60000)
          .default(1800000),
        SOP_ASSIGNMENT_PROGRESS_TTL_MS: Joi.number()
          .integer()
          .min(60000)
          .default(600000),
        // 澄清复核兜底（收敛性切片）：复核会话超此时长仍未答复 → escalated
        SOP_CLARIFICATION_REVIEW_TTL_MS: Joi.number()
          .integer()
          .min(60000)
          .default(1800000),
        // Agent 媒体（截图/录屏）保留天数（P7b 残差补齐，默认 7 天）
        AGENT_MEDIA_RETENTION_DAYS: Joi.number().integer().min(1).default(7),

        // AUTH-04: OIDC SSO（授权码模式）。全部可选——OIDC_ENABLED=false 时
        // 其余键不生效，存量部署零变化。
        OIDC_ENABLED: Joi.string().valid("true", "false").default("false"),
        OIDC_ISSUER: Joi.string().uri().allow("").optional(),
        OIDC_CLIENT_ID: Joi.string().allow("").optional(),
        OIDC_CLIENT_SECRET: Joi.string().allow("").optional(),
        OIDC_REDIRECT_URI: Joi.string().uri().allow("").optional(),
        OIDC_SCOPES: Joi.string().allow("").optional(),
        OIDC_USERNAME_CLAIM: Joi.string().allow("").optional(),
        OIDC_GROUPS_CLAIM: Joi.string().allow("").optional(),
        OIDC_ADMIN_GROUPS: Joi.string().allow("").optional(),
        OIDC_AUTO_PROVISION: Joi.string()
          .valid("true", "false")
          .default("false"),
        OIDC_WEB_REDIRECT_URL: Joi.string().uri().allow("").optional(),
        OIDC_ALLOW_PRIVATE_NETWORK: Joi.string()
          .valid("true", "false")
          .default("false"),
        // R17: 通知渠道（webhook 类五渠道共用）私网豁免，语义同上
        NOTIF_ALLOW_PRIVATE_NETWORK: Joi.string()
          .valid("true", "false")
          .default("false"),
        // ARCH-31（2026-09-13）: AI 出站私网豁免。默认 false = 既有 SSRF 姿态
        // 零变化（assertSafeHttpUrl 拒一切非 public，本地 Ollama 的默认
        // localhost:11434 也被拒）；true 放行 loopback/restricted/private-lan
        // （同机自建 Ollama / Tailscale 端点），link-local 云元数据仍恒拒。
        // AI 配置面为 ADMIN-only，信任边界与 executor 开关一致。
        // 视频转 SOP（推理质量轮）：直链签名与对 provider 可达的 base。
        // 均为可选——不配置时该功能如实不可用，其它 AI 能力不受影响。
        AI_MEDIA_BASE_URL: Joi.string().allow("").optional(),
        AI_MEDIA_URL_SECRET: Joi.string().allow("").optional(),
        AI_MEDIA_URL_TTL_MS: Joi.number().integer().min(60000).default(3600000),
        // 保留期（推理质量轮）：媒体默认 7 天（与执行器媒体一致）、会话 30 天
        AI_MEDIA_RETENTION_DAYS: Joi.number().integer().min(1).default(7),
        AI_SESSION_RETENTION_DAYS: Joi.number().integer().min(1).default(30),
        AI_ALLOW_PRIVATE_NETWORK: Joi.string()
          .valid("true", "false")
          .default("false"),
        // ARCH-31（2026-09-13）: 事件订阅 webhook 私网豁免。默认 false = 既有
        // 姿态零变化；true 放行 loopback/restricted/private-lan（内网接收端，
        // 如多实例重复投递自检的 loopback 接收器）。注意：事件订阅普通用户
        // 可建——开启即信任所有登录用户可让平台向内网 endpoint 发 HTTP
        // （签名 webhook），生产环境默认关闭。
        EVENT_WEBHOOK_ALLOW_PRIVATE_NETWORK: Joi.string()
          .valid("true", "false")
          .default("false"),

        // Email (optional)
        EMAIL_HOST: Joi.string().allow("").optional(),
        EMAIL_PORT: Joi.number().port().default(465),
        EMAIL_SECURE: Joi.string().valid("true", "false").default("true"),
        EMAIL_USER: Joi.string().allow("").optional(),
        EMAIL_PASS: Joi.string().allow("").optional(),
        EMAIL_FROM: Joi.string().email().allow("").optional(),
        EMAIL_TO: Joi.string().email().allow("").optional(),

        // Notification webhooks (optional)
        WECOM_WEBHOOK: Joi.string().uri().allow("").optional(),
        DINGTALK_WEBHOOK: Joi.string().uri().allow("").optional(),
        SLACK_WEBHOOK: Joi.string().uri().allow("").optional(),
        // NF-05: 飞书自定义机器人（可选；secret 为加签密钥，非 URL 类不加 uri 校验）
        FEISHU_WEBHOOK: Joi.string().uri().allow("").optional(),
        FEISHU_SECRET: Joi.string().allow("").optional(),
        // ARCH-31: 跨实例共享状态读穿刷新周期（ms）——渠道配置 / 通知静默。
        // 下限 1000ms（服务内另有兜底回落），缺省 15000。
        CHANNEL_CONFIG_REFRESH_MS: Joi.number()
          .integer()
          .min(1000)
          .default(15000),
        SILENCE_REFRESH_MS: Joi.number().integer().min(1000).default(15000),

        // R7: Prometheus exposition endpoint (GET /api/metrics) switches.
        // Defaults true; semantics in configuration.ts (metrics.prometheus).
        METRICS_PROMETHEUS_ENABLED: Joi.string()
          .valid("true", "false")
          .default("true"),
        METRICS_PROMETHEUS_DEFAULT_METRICS_ENABLED: Joi.string()
          .valid("true", "false")
          .default("true"),

        // P2: stale sweep retry-budget re-enqueue switch (default true;
        // "false" restores the old FAILED-only recovery). Semantics in
        // configuration.ts (scheduler.staleRecoveryRetryEnabled).
        STALE_RECOVERY_RETRY_ENABLED: Joi.string()
          .valid("true", "false")
          .default("true"),

        // F-1（HA 审计）: 注册指纹对账周期——reload tick 每 N 轮做一次 DB
        // 触发配置 vs 本地注册表的指纹比对，漂移任务重排（LB 把任务写请求
        // 打到 follower 时 Leader 的旧表达式定时器由对账自愈）。
        // configuration.ts scheduler.reconcileEvery 消费；默认 5。
        SCHEDULER_RECONCILE_EVERY: Joi.number().integer().min(1).default(5),

        // S5: optional Verdaccio service account for the admin-api registry
        // proxy (npm package listing against registry-npm, which requires
        // $authenticated access for every pattern). All optional — unset
        // keeps the previous anonymous behavior (empty list on 401).
        NPM_REGISTRY_TOKEN: Joi.string().allow("").optional(),
        NPM_REGISTRY_USER: Joi.string().allow("").optional(),
        NPM_REGISTRY_PASS: Joi.string().allow("").optional(),
        // R-12（DEEP_REVIEW 0ef3bbe）: Verdaccio registry 基址。此前
        // registry.controller 经 config.get("NPM_REGISTRY_URL") 裸读（注释失实
        // 声称已在 Joi 注册）。现注册并映射到 registry.npm.url；空由 configuration
        // 回退 http://localhost:4873（旧 controller 回退行为不变）。
        NPM_REGISTRY_URL: Joi.string().uri().allow("").optional(),
        // R-12（DEEP_REVIEW 0ef3bbe）: 执行器可回连的 Admin API 对外基址
        // （app.adminApiUrl 消费：getInstallCmd / package push）。此前两个消费点经
        // configService.get("ADMIN_API_URL") 裸读绕过配置中心，typo 静默取空 →
        // 运行时 503。空 = 未配置（运行时端点 fail-fast 503，行为不变）；一旦配置
        // 须为合法 http(s) URL，否则启动即拒绝。
        ADMIN_API_URL: Joi.string().uri().allow("").optional(),

        // ARCH-27（配置中心收口）: 此前存在读取点但未在 Joi 注册的 env，
        // 审计后补齐（默认值与 configuration.ts 既有回退保持一致）。
        // N16: login 路由限流上限（auth.controller @Throttle 装饰器求值期
        // 读取，W-22 模式 —— 见 auth.controller.ts / src/config/env.ts）。
        LOGIN_THROTTLE_LIMIT: Joi.number().integer().min(1).default(20),
        // OPS-07: 全局请求超时（timeout.interceptor 经 ConfigService 读取
        // app.requestTimeoutMs）。
        REQUEST_TIMEOUT_MS: Joi.number().integer().min(1).default(30000),
        // APP-002: executor 拉取 packageUrl 的对外基础 URL（application
        // controller fail-fast 校验；空表示未配置，运行时报 500 提示）。
        API_BASE_URL: Joi.string().uri().allow("").optional(),
        // DB-002: 执行日志保留天数（logRetention.days；非数字会被 Joi 拒绝
        // 并 fail-fast，取代旧运行时回退）。
        LOG_RETENTION_DAYS: Joi.number().integer().min(1).default(30),
        // ARCH-22: execution_log_lines 分区清理路径开关（logPartition.enabled
        // 节；默认 true——分区库走 DETACH PARTITION + 每日预建；false 回退
        // legacy 分批 DELETE）。
        LOG_PARTITION_ENABLED: Joi.string()
          .valid("true", "false")
          .default("true"),
        // FEAT-19: 出站 webhook 跨进程 outbox 开关（eventOutbox.enabled 节；
        // 默认 true——派发入口同步落 event_outbox + 周期扫描补投，
        // at-least-once；false 回退纯进程内派发）。
        EVENT_OUTBOX_ENABLED: Joi.string()
          .valid("true", "false")
          .default("true"),
        // E-02（D-33 / D-34）：执行日志读面归属口径。**功能开关**，非法值
        // 直接拒绝启动（与 SUNSET 的「解析失败按未配置」姿态刻意不同）：
        // 档位拼错若被静默回落成 compat，运维会以为已收紧而实际没有。
        //   · compat（默认）= 保持现状放行（跨主体读取埋点 + warn）；
        //   · owner = 仅 ADMIN / 任务属主 / 项目 editor+ 可读。
        TASK_LOG_READ_SCOPE: Joi.string()
          .valid("compat", "owner")
          .default("compat"),
        // E-02：compat 档的 SUNSET 截止（ISO 日期/日期时间）。**治理提醒**，
        // 不是功能开关——故只校验「是字符串」，非法值由
        // configuration.ts 的 parseTaskLogReadSunset 按未配置处理并 warn，
        // 绝不因此阻断启动（手滑日期不该让控制面起不来）。
        TASK_LOG_READ_SCOPE_SUNSET: Joi.string().allow("").optional(),
        // users.service admin 种子账号（initialAdmin 节；密码缺省 = 跳过 seed）。
        INITIAL_ADMIN_PASSWORD: Joi.string().allow("").optional(),
        INITIAL_ADMIN_EMAIL: Joi.string().default("admin@autoflow.local"),

        // ARCH-27: logStorage 节（S3 外置日志）此前未注册（审计缺口）；
        // 全部可选，默认与 configuration.ts 回退一致。
        LOG_STORAGE_DRIVER: Joi.string().valid("db", "s3").default("db"),
        LOG_STORAGE_BUCKET: Joi.string().default("autoflow-logs"),
        LOG_STORAGE_ENDPOINT: Joi.string().allow("").optional(),

        // SEC-04: 任务级 secrets 落库加密 key（secrets.key 节）。
        // 生产环境必填（configuration.ts 顶层 fail-fast）；非生产保持可选，
        // 缺省时走既有降级路径（明文 + 每进程 warn，见 secret-crypto.util.service.ts）。
        SEC_SECRETS_KEY: Joi.string()
          .allow("")
          .custom((value, helpers) => {
            if (getEnvVar("NODE_ENV") === "production" && !value) {
              return helpers.error("any.required", {
                message:
                  "生产环境必须设置 SEC_SECRETS_KEY（openssl rand -hex 32）",
              });
            }
            return value;
          })
          .optional(),

        // OBS-02: Alertmanager webhook 入站 HMAC secret（alert.webhookSecret
        // 节）。可选——未配置时 POST /api/alerts/webhook 返回 503（安全缺省，
        // 端点禁用），配置后才能接收告警外发。
        ALERT_WEBHOOK_SECRET: Joi.string().allow("").optional(),
        LOG_STORAGE_ACCESS_KEY: Joi.string().allow("").optional(),
        LOG_STORAGE_SECRET_KEY: Joi.string().allow("").optional(),
        LOG_STORAGE_USE_SSL: Joi.string()
          .valid("true", "false")
          .default("false"),
        LOG_STORAGE_REGION: Joi.string().allow("").optional(),

        // SEC-05: 上传面 zip bomb 防护阈值（zipGuard 节）。四项上限均可
        // 调整；缺省即安全值（比率 100 / 条目 10000 / 单文件 1 GiB /
        // 总量 2 GiB / 嵌套探测 1 层）。
        ZIP_MAX_RATIO: Joi.number().integer().min(1).default(100),
        ZIP_MAX_ENTRIES: Joi.number().integer().min(1).default(10000),
        ZIP_MAX_FILE_BYTES: Joi.number()
          .integer()
          .min(1)
          .default(1024 * 1024 * 1024),
        ZIP_MAX_TOTAL_BYTES: Joi.number()
          .integer()
          .min(1)
          .default(2 * 1024 * 1024 * 1024),
        ZIP_MAX_NESTING_DEPTH: Joi.number().integer().min(0).default(1),

        // SEC-05: 可选 clamd 病毒扫描钩子（clamd 节）。默认 false——零影响；
        // true 时上传包流式 INSTREAM 送扫，fail-closed（扫描不可达拒绝包）。
        CLAMD_ENABLED: Joi.string().valid("true", "false").default("false"),
        CLAMD_HOST: Joi.string().hostname().default("127.0.0.1"),
        CLAMD_PORT: Joi.number().port().default(3310),
        CLAMD_TIMEOUT_MS: Joi.number().integer().min(1).default(10000),

        // OBS-01 / F3: OpenTelemetry 分布式追踪开关（tracing.enabled 节）。
        // 默认 false——零开销零行为变化（span 生成短路）；true 时 traceId
        // 贯穿 + W3C traceparent 透传。R34 F3b：仅再配
        // OTEL_EXPORTER_OTLP_ENDPOINT 才懒加载 SDK 并 OTLP/HTTP 外发。
        OTEL_ENABLED: Joi.string().valid("true", "false").default("false"),
        OTEL_EXPORTER_OTLP_ENDPOINT: Joi.string().allow("").default(""),
        OTEL_TRACES_SAMPLER: Joi.string()
          .allow("")
          .default("parentbased_always_on"),
        OTEL_TRACES_SAMPLER_ARG: Joi.string().allow("").default(""),
        // R35 platform-otlp-options：OTLP exporter 生产化配置。默认空 =
        // R34 行为（无 header/压缩/自定义超时）。headers 的值是秘密：
        // 只透传 exporter，绝不打印；COMPRESSION 故意不 .valid()——未知值
        // 由 runtime fail-safe 告警后按 none 处理，不能让 telemetry 配置
        // 把控制面启动弄挂。TIMEOUT 两项由配置层 parse，非法值忽略回落
        // SDK/runtime 默认。
        OTEL_EXPORTER_OTLP_HEADERS: Joi.string().allow("").default(""),
        OTEL_EXPORTER_OTLP_COMPRESSION: Joi.string().allow("").default(""),
        OTEL_EXPORTER_OTLP_TIMEOUT_MS: Joi.string().allow("").default(""),
        OTEL_SHUTDOWN_TIMEOUT_MS: Joi.string().allow("").default(""),
        // R36 platform-otlp-tls：OTLP/HTTPS TLS/mTLS 文件路径（PEM）。只校验
        // 字符串；读文件/成对校验在 runtime，坏材料告警并 fail-safe，不让
        // telemetry 配置把控制面启动弄挂。空 = R35 行为。
        OTEL_EXPORTER_OTLP_CERTIFICATE: Joi.string().allow("").default(""),
        OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE: Joi.string()
          .allow("")
          .default(""),
        OTEL_EXPORTER_OTLP_CLIENT_KEY: Joi.string().allow("").default(""),

        // WIKI-OPT-1: 健康检查判定阈值与全量响应缓存（configuration.ts
        // health 节，health.service 构造器经 ConfigService 读取）。队列积压
        // 三项阈值默认与原硬编码一致（failed>100 / delayed>500 /
        // waiting>1000 → degraded）；执行器在线比例下限默认 0.5（0~1）；
        // 缓存 TTL 默认 0 = 关闭（getFullHealth 行为与未缓存完全一致）。
        HEALTH_QUEUE_FAILED_MAX: Joi.number().integer().min(1).default(100),
        HEALTH_QUEUE_DELAYED_MAX: Joi.number().integer().min(1).default(500),
        HEALTH_QUEUE_WAITING_MAX: Joi.number().integer().min(1).default(1000),
        HEALTH_EXECUTOR_ONLINE_RATIO_MIN: Joi.number()
          .min(0)
          .max(1)
          .default(0.5),
        HEALTH_CACHE_TTL_MS: Joi.number().integer().min(0).default(0),

        // PERF-2（SystemConfig 读缓存）：configuration.ts systemConfig.cacheTtlMs
        // → config.service.ts 的进程内短 TTL 缓存窗口。默认 1000ms（一秒内合并
        // 重复读；写入侧恒失效本地缓存，故同进程改完立即可见）；0 = 关闭。
        // 上限 60000——再长的窗口会让「改了配置但没生效」成为难查的运维事故。
        SYSTEM_CONFIG_CACHE_TTL_MS: Joi.number()
          .integer()
          .min(0)
          .max(60000)
          .default(1000),

        // R04（2026-11-05）：自检 hermeticity 开关（只在自检里为 "1"）。
        // 注册进 schema 的理由同其它 key：非法取值在启动时可见，且配置面可发现。
        [SELFTEST_SKIP_ENV_FILE_KEY]: Joi.string().valid("0", "1").default("0"),
      }),
      // Only validate in production and test environments
      // @nestjs/config 12 迁移到 Standard Schema：对 joi schema 包内默认即
      // allowUnknown=true、abortEarly=false（此前需在这里显式声明），语义不变，
      // 无需再传 validationOptions。
    }),

    // ARCH-004: global rate limit — tightened default (60 req/min, was 100)
    // and overridable via THROTTLE_LIMIT / THROTTLE_TTL. Sensitive routes keep
    // their own stricter @Throttle (e.g. auth login via LOGIN_THROTTLE_LIMIT).
    // SEC-09: 分域档位由各路由自己的 @Throttle({ default: ... }) 覆盖（严格档
    // = auth refresh/totp*，中档 = trigger/kill/rollback/deploy 等干预写面，
    // SSE 建连 @SkipThrottle 豁免——分域矩阵见 src/config/throttle-profiles.ts
    // 头注）。顶层 skipIf = THROTTLE_ENABLED=false 全局旁路逃生门（运行期
    // ConfigService 读取，每次 canActivate 重新求值，无需重启即生效于新请求）。
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (cfg: ConfigService) => ({
        skipIf: () => cfg.get<boolean>("throttle.enabled") === false,
        throttlers: [
          {
            ttl: cfg.get<number>("throttle.ttl"),
            limit: cfg.get<number>("throttle.limit"),
          },
        ],
      }),
    }),

    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      // ARCH-24: DataSource 配置构造收口到 configuration.ts 的
      // buildTypeOrmDataSourceOptions（纯函数，含读写分离开关：
      // DB_READ_REPLICA_URL 为空 = 旧版单连接形态；非空 = replication
      // { master, slaves } 形态，SELECT 读面走 slaves，写面/迁移恒走
      // master——路由语义与形态细节见该函数头注与 docs/deployment.md）。
      // synchronize：configuration.ts 已按 DB_SYNCHRONIZE/NODE_ENV 收口
      // （production fail-fast false），此处透传。
      useFactory: (cfg: ConfigService) => {
        const options = buildTypeOrmDataSourceOptions({
          database: {
            host: cfg.get("database.host"),
            port: cfg.get<number>("database.port"),
            username: cfg.get("database.username"),
            password: cfg.get("database.password"),
            database: cfg.get("database.database"),
            poolSize: cfg.get<number>("database.poolSize"),
            readReplicaUrl: cfg.get("database.readReplicaUrl"),
            // PERF-1: 慢查询阈值透传（0/非法值在 builder 内归一化为关闭）。
            slowQueryMs: cfg.get<number>("database.slowQueryMs"),
          },
          app: { nodeEnv: cfg.get("app.nodeEnv") },
        });
        // ARCH-006: explicit DB_SYNCHRONIZE switch (default false) instead of
        // inferring from NODE_ENV; production additionally forces/fails-fast
        // false in configuration.ts regardless of the env value.
        return {
          ...options,
          synchronize: cfg.get<boolean>("database.synchronize"),
        };
      },
      inject: [ConfigService],
    }),

    BullModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (cfg: ConfigService) => {
        // PERF-03 / BullMQ: maxRetriesPerRequest:null + enableOfflineQueue:true
        // are required by BullMQ and intentionally kept. We construct the ioredis
        // client ourselves (rather than handing BullMQ a plain options object)
        // ONLY to attach read-only offline-queue monitoring: while Redis is
        // unreachable, commands are buffered in ioredis' offline queue; a long
        // outage under high enqueue volume can grow that queue without bound and
        // OOM the process. This neither disables the offline queue nor changes
        // reconnect semantics — it only makes the buffering observable.
        const redisLogger = new Logger("BullMQ-Redis");
        const redis = new Redis({
          host: cfg.get("redis.host"),
          port: cfg.get<number>("redis.port"),
          password: cfg.get("redis.password"),
          db: cfg.get<number>("redis.db", 0),
          // ARCH-005: REDIS_TLS=true → all ioredis/BullMQ connections use TLS.
          // Certificate verification follows REDIS_TLS_REJECT_UNAUTHORIZED
          // (default true; set false only for self-signed-cert environments).
          ...(cfg.get("redis.tls") === true
            ? {
                tls: {
                  rejectUnauthorized:
                    cfg.get("redis.tlsRejectUnauthorized") !== false,
                },
              }
            : {}),
          // PERF-03: Redis connection pool optimization
          enableOfflineQueue: true, // Queue commands when offline
          connectTimeout: 10000, // 10 seconds connection timeout
          lazyConnect: false, // Connect immediately on startup
          keepAlive: 10000, // Keep-alive interval (10 seconds)
          family: 4, // IPv4
          // (maxRedirections only applies to Redis Cluster; this deployment
          // uses a standalone instance, so it is intentionally omitted.)
          maxRetriesPerRequest: null,
          // 第四轮审计（A4）: 重连策略**永不放弃**——旧实现 times>10 返回 null
          // （ioredis 语义 = 停止重连、进入 end 终态），Redis 短暂重启/网络抖动
          // 超过 ~55s（10 次退避累计）后 BullMQ 连接永久断死，队列静默停摆且
          // 不会自愈（maxRetriesPerRequest:null 只保证请求挂起而非断连）。现恒
          // 返回退避值（指数增长、封顶 3s），与 redis-lock.service.ts:44 的
          // retryStrategy 语义对齐：Redis 恢复可达后连接自动重放并冲刷离线队列。
          retryStrategy: (times: number) => Math.min(times * 100, 3000),
        });
        // P1.2：登记根连接句柄，供停机 provider 统一 quit（见模块级注释）。
        bullRootRedis = redis;

        // Observable offline windows: warn when we drop offline, log recovery.
        redis.on("status", (status: string) => {
          if (
            status === "reconnecting" ||
            status === "close" ||
            status === "end"
          ) {
            redisLogger.warn(
              `Redis connection state="${status}"; BullMQ commands are buffered in the offline queue (enableOfflineQueue=true).`,
            );
          } else if (status === "ready") {
            redisLogger.log(
              "Redis connection restored (ready); buffered offline-queue commands have been flushed.",
            );
          }
        });
        // Lightweight depth sample while offline (every 30s). Read-only; the
        // internal queue property is best-effort across ioredis versions and
        // must never throw.
        const offlineMonitor = setInterval(() => {
          if (redis.status !== "ready") {
            const depth = (redis as unknown as { offlineQueue?: unknown[] })
              .offlineQueue?.length;
            if (depth && depth > 0) {
              redisLogger.warn(
                `Redis offline queue depth=${depth} (commands buffered while unreachable — risk of OOM on a long outage).`,
              );
            }
          }
        }, 30_000);
        // Don't let this monitor keep the process alive on its own.
        offlineMonitor.unref?.();

        return {
          connection: redis,
          // OPS-P1: 终态 job 保留策略——cron/fixed_rate 任务每 tick 入队一个
          // job，无保留策略时 completed/failed 集合在 Redis 无界增长。
          // completed 保留 1h（滚动窗口 1000 条上限）供排障；failed 保留 24h
          //（5000 条上限）便于回溯失败。BullMQ 合并语义为
          // {...defaultJobOptions, ...perJobOpts}（per-job 覆盖 default）：
          // 本仓库全部 4 处 add()（task.service trigger/rollback、
          // scheduler.enqueue、executor restart retry）只设 attempts/backoff/
          // priority，不携带 removeOn*，不存在反向覆盖。
          defaultJobOptions: {
            removeOnComplete: { age: 3600, count: 1000 },
            removeOnFail: { age: 86400, count: 5000 },
          },
        };
      },
      inject: [ConfigService],
    }),

    AuthModule,
    UsersModule,
    // 路由优先级：静态路由（executions/compare、schedule-advisor/heatmap、triage）
    // 必须在 TaskModule（含 GET /tasks/:id 与 /tasks/executions/:execId）之前注册。
    ExecutionDiffModule,
    ExecutionTriageModule,
    ScheduleAdvisorModule,
    TaskReliabilityModule,
    TaskModule,
    // 路由优先级：GET /executors/capacity/health 必须在 ExecutorModule（含 GET /:id）之前注册。
    ExecutorCapacityModule,
    ExecutorModule,
    SchedulerModule,
    NotificationModule,
    AiModule,
    // P2: 单向依赖——AgentModule 依赖其他业务模块，但不被任何业务模块依赖
    // （Agent 失败绝不影响调度/执行主链，见 agent.module.ts 头注）。
    AgentModule,
    // P5/P6: SOP 协议——与 agent 模块是装配期 forwardRef（澄清起会话 ↔
    // 工具体绑定），管理面 ADMIN-only、协作面执行器 token（见 sop.module.ts）。
    SopModule,
    MetricsModule,
    SystemConfigModule,
    AuditModule,
    HealthModule,
    PrivateNetworkPreflightModule,
    ApplicationModule,
    ExecutorPackageModule,
    RegistryModule,
    ArtifactsModule,
    DomainEventModule,
    TracingModule,
    LeaderGateModule,
    TaskTemplateModule,
    EventSubscriptionModule,
    ApiKeysModule,
    ProjectsModule,
    RuntimeModule,
    WorkbenchModule,
    // 路由优先级：静态路由 /capabilities/surface/* 必须在 CapabilityModule（含 /capabilities/:id）之前注册。
    CapabilitySurfaceModule,
    CapabilityModule,
    A2aModule,
    AppClientsModule,
    AppAuthorizationsModule,
    UserCredentialsModule,
    CapabilitySocialModule,
    CapabilityInstallationModule,
    ImIdentityModule,
    CapabilityActivationModule,
    // 路由优先级：POST /employees/:employeeId/preflight、GET /employees/analytics/roi-scorecard 与 GET /employees/skill-matrix 先于 EmployeeModule 注册。
    EmployeePreflightModule,
    EmployeeRoiModule,
    EmployeeSkillMatrixModule,
    EmployeeModule,
    EmployeeLeaseModule,
    EmployeeBudgetModule,
    EmployeeQuotaLayerModule,
    SessionArchiveModule,
    EmployeeLifecycleModule,
    UserNotificationModule,
    NodeModule,
    MemoryModule,
    OrchestrationModule,
    EmployeeGoalModule,
    EmployeeDelegationModule,
    KnowledgeBaseModule,
    McpClientModule,
    EmployeeDigestModule,
    ApprovalCenterModule,
    AgentAutonomyModule,
    CompactionModule,
    AgentCheckpointsModule,
    AgentTeamTaskModule,
    KillSwitchModule,
    AgentTokenMeterModule,
    AgentAutoResumeModule,
    AgentSessionQueryModule,
    SessionTitleModule,
    SessionTelemetryModule,
    AgentSessionWorktreeModule,
    AgentSessionReferenceModule,
    AgentMindMapModule,
    WorkspaceInstructionsModule,
    AgentToolPermissionModule,
    AgentDeliverablesModule,
    AgentSessionGoalModule,
    AgentSpillModule,
    LiveShareModule,
    EmployeeWorkScheduleModule,
    AgentHooksModule,
    MemoryProvenanceModule,
    OncallModule,
    ApprovalImModule,
    SkillRecommendModule,
    NotificationPrefsModule,
    AgentPlanModule,
    LlmGatewayModule,
    ChangeLedgerModule,
    BulkOpsModule,
    MemoryGovernanceModule,
    EmployeeDutyModule,
    AssetTransferModule,
    RunPresetsModule,
    MyTodoModule,
    WorkbenchPinsModule,
    ApprovalDelegationModule,
    AgentFeedbackModule,
    SearchModule,
    DocReviewModule,
    PrivacyModule,
    GuardrailsModule,
    AgentEvalsModule,
    ComplianceChecksModule,
    PersonalAutomationsModule,
    OperationQualityModule,
    AccessReviewModule,
    KbSharesModule,
    IncidentPostmortemsModule,
    DataRetentionModule,
    CostAttributionModule,
    LoopGuardModule,
    ExecutorNetworkPolicyModule,
    KbRetrievalModule,
    ScimModule,
    AgentAttachmentsModule,
    AgentSessionFoldersModule,
    PromptSnippetsModule,
    PresenceModule,
    // 路由优先级：GET /evidence-packs/compliance-posture 必须在 EvidencePacksModule（含 GET /:id）之前注册。
    CompliancePostureModule,
    EvidencePacksModule,
    SessionModelPreferenceModule,
    EmployeeEnvBindingsModule,
    InboundTriggersModule,
    AgentDurableApprovalsModule,
    SandboxPolicyModule,
    AskUserModule,
    AgentDiagnosticsModule,
    AgentSessionSharesModule,
    AgentSessionBookmarksModule,
    AgentArenaModule,
    OpsBriefingModule,
    SopDiffModule,
    OrchestrationRevisionsModule,
    CredentialImpactModule,
    CostOptimizerModule,
    ShiftHandoverModule,
    GuardrailRedteamModule,
    MaintenanceWindowsModule,
    EnvPromotionModule,
    SessionWorkspaceModule,
    DeliveryDiagnosticsModule,
    EmployeeEvolutionModule,
    PolicyExplainModule,
    AgentFollowupsModule,
    ModelPresetsModule,
    ChangeImpactModule,
    RuntimeOpsModule,
    SideQuestionModule,
    // Wave 53
    ApprovalEscalationModule,
    CompactionPreviewModule,
    PermissionRulesModule,
    BriefingSchedulesModule,
    AgentRewindModule,
    OrchestrationBlackboardModule,
    // Wave 54
    OrchestrationBlueprintsModule,
    EphemeralSessionModule,
    AgentTopicBusModule,
    EmployeeShadowModule,
    ReplayFixtureModule,
    SessionManifestModule,
    CapabilityGapRadarModule,
    OrchestrationSwimlaneModule,
    // Wave 55（CapabilitySurfaceModule 已在 CapabilityModule 前注册以保障 /capabilities/surface/* 路由优先级）
    AnthropicMessagesModule,
    CatalogSyncModule,
    LlmShadowModule,
    StepDecisionsModule,
    ApprovalAutoPolicyModule,
    SopStepDebugModule,
    EmployeeActivityReplayModule,
    SavedViewsModule,
    CronGovernanceModule,
    ToolSearchMicrocompactModule,
    SafetyClassifiersModule,
    AiDefaultsCascadeModule,
    // Wave 56（EmployeeSkillMatrixModule 已在 EmployeeModule 前注册以保障 /employees/skill-matrix 路由优先级）
    IncidentWarRoomModule,
    RunbookPacksModule,
    WebhookOutboxModule,
    KbWatchModule,
    QuotaGuardrailsModule,
    PromptCacheAdvisorModule,
    ContextPinsModule,
    DependencyDagModule,
    ToolReplaySandboxModule,
    FallbackSimulatorModule,
    // Wave 57（BE-7/BE-8/BE-9 已分别挂入 AiModule / HealthModule / RuntimeOpsModule）
    McpHubModule,
    EmployeeRoundtableModule,
    GroupChatModule,
    EmployeeDeliveryModule,
    EmployeeOnboardingModule,
    SourceInvestigationsModule,
    GoalControllerModule,
    InboundEmailModule,
    AgentPtcModule,
    ActiveMemoryRecallModule,
    KbBatchModule,
    PlanCrewMindMapModule,
    // Wave 58（BE-9 已挂入 KbRetrievalModule；BE-11 已挂入 HealthModule）
    ImWarRoomModule,
    GenAiOtelModule,
    ShiftRosterModule,
    CredentialPoolModule,
    SopRecipesModule,
    AutomationRulesModule,
    EgressFirewallModule,
    MemoryCrystallizerModule,
    SessionProfilerModule,
  ],
  providers: [
    // A-02: apply ThrottlerGuard globally
    // B-2: 全局节流换成 ExecutorAwareThrottlerGuard——回调限流按
    // x-executor-address 头做执行器维度计数（多执行器共享出口 IP 时不再按 IP
    // 叠加误杀），其余请求回退 IP 键（行为不变）。
    { provide: APP_GUARD, useClass: ExecutorAwareThrottlerGuard },
    // A-03: apply JwtAuthGuard globally — use @Public() decorator to opt-out
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // R4 F-1: apply RolesGuard globally (after JwtAuthGuard so req.user is
    // populated). Routes without @Roles metadata stay available to any
    // authenticated user; @Public() routes carry no @Roles metadata and are
    // therefore unaffected. Enforcement is opt-in per route via @Roles(...).
    { provide: APP_GUARD, useClass: RolesGuard },
    // A2-B: 写面授权**缺省拒绝**——本拦截器不依赖任何人记得在 service 里调
    // assertCanWrite；调了会落证，没落证的 ownership/project-role 写端点一律 500。
    { provide: APP_INTERCEPTOR, useClass: WriteGuardEnforcementInterceptor },
    // P1.2：关闭 BullMQ 根共享 Redis 实例（见模块级 `bullRootRedis` 注释）。
    // 这里只做 best-effort quit；quit 竞态（已在重连 / 已 end）时 disconnect 兜底，
    // 避免外部实例的句柄与内部定时器泄漏、拖住进程自然退出。
    {
      provide: "BULL_ROOT_REDIS_SHUTDOWN",
      useFactory: () => ({
        async onApplicationShutdown(): Promise<void> {
          const client = bullRootRedis;
          bullRootRedis = null;
          if (!client) return;
          try {
            await client.quit();
          } catch {
            client.disconnect();
          }
        },
      }),
    },
  ],
})
export class AppModule implements NestModule {
  // OPS-03: apply Trace ID middleware to every route
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TraceIdMiddleware).forRoutes("*");
  }
}
