# 数据层总览（03-data）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: apps/admin-api/src/data-source.ts · apps/admin-api/src/modules/*/entities/

## 一句话定位

AutoCodeFlow 的持久层是 **PostgreSQL + TypeORM 0.3**：50 个实体分散在 admin-api 各模块（`apps/admin-api/src/modules/*/entities/*.entity.ts`，两个例外在模块根），schema 全部由 `apps/admin-api/src/migrations/` 演进，迁移数以 `node scripts/check-migrations.mjs` 为准（当前 **202** 个）。`synchronize` 恒关闭；Redis 仅承载 BullMQ 队列与缓存，不在本文档范围。

## 近期迁移演进

按时间倒序取最近几个；完整定义与 down 逻辑见 `apps/admin-api/src/migrations/`。

| 迁移 | 内容 |
|---|---|
| `1790000000205-FixOfficialLogCleanupRealpath` | 官方 `log_cleanup` 模板的路径归一修复（macOS `/var` → `/private/var` 下删除判定恒 false）；data-only，无 DDL |
| `1790000000204-AddAppDeploymentExecutorIndex` | `app_deployments ("executorId", "applicationId")` 复合索引，修复非管理员列表可见性整表扫 |
| `1790000000203-AddAuditUsernameTrigramIndex` | `audit_logs.username` 的 `gin_trgm_ops` 索引，让自由文本 `ILIKE '%x%'` 走索引 |
| `1790000000202-AddBroadcastTargetIds` | 执行行新增 `broadcastTargetIds`，承载广播扇出目标集合；可空、零回填 |
| `1790000000201-AddExecutionListIndexes` | `task_executions ("taskId","startTime")` + `tasks` 的 `gin_trgm_ops` 索引 |
| `1790000000200-CreateExecutorUserBindings` | `executor_user_bindings` 执行器-用户多对多绑定 |

## 数据库与连接配置（以代码为准）

**CLI 迁移路径**（`src/data-source.ts`，`npm run migration:*` 均走它）：

| 配置项 | 环境变量 | 默认值 |
|---|---|---|
| host | `DB_HOST` | `localhost` |
| port | `DB_PORT` | `5432` |
| username | `DB_USERNAME` | `autoflow` |
| password | `DB_PASSWORD` | （空） |
| database | `DB_DATABASE` | `autoflow` |
| 日志级别 | `NODE_ENV` | 非 production 打印 query+error |

实体 glob：`src/modules/**/*.entity{.ts,.js}`（覆盖模块根直放的 `project/project.entity.ts` 与 `executor-package/executor-package.entity.ts`）；迁移 glob：`src/migrations/*{.ts,.js}`；`synchronize: false`。

**运行面**（`app.module.ts` → `buildTypeOrmDataSourceOptions()`，`src/config/configuration.ts`）：`migrationsRun: NODE_ENV !== "development"`（非 dev 启动自动跑迁移）；`synchronize` 由显式开关 `DB_SYNCHRONIZE` 收口（默认关）；`DB_READ_REPLICA_URL` 非空时启用读写分离（SELECT 走 replica，迁移恒走 master）。运行时依赖还有 Redis/BullMQ（队列，见 [admin-api README](../01-apps/admin-api/README.md)）与 MinIO/S3（产物与日志对象，见 [execution-log-line](entities/execution-log-line.md)）。

## 实体索引（全部 50 个，均有详解）

每个表一份文档：表名 / 字段表（类型与约束取自源码装饰器）/ 索引 / 关系 / 相关实体。

### 任务执行域（task / task-template / artifacts）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `execution_artifacts` | ExecutionArtifactRow | artifacts | `modules/artifacts/entities/execution-artifact.entity.ts` | [execution-artifact-row](entities/execution-artifact-row.md) |
| `execution_finalizations` | ExecutionFinalization | task | `modules/task/entities/execution-finalization.entity.ts` | [execution-finalization](entities/execution-finalization.md) |
| `execution_log_lines` | ExecutionLogLine | task | `modules/task/entities/execution-log-line.entity.ts` | [execution-log-line](entities/execution-log-line.md) |
| `task_executions` | TaskExecution | task | `modules/task/entities/task-execution.entity.ts` | [task-execution](entities/task-execution.md) |
| `task_templates` | TaskTemplate | task-template | `modules/task-template/entities/task-template.entity.ts` | [task-template](entities/task-template.md) |
| `task_versions` | TaskVersion | task | `modules/task/entities/task-version.entity.ts` | [task-version](entities/task-version.md) |
| `tasks` | Task | task | `modules/task/entities/task.entity.ts` | [task](entities/task.md) |

### 执行器域（executor / executor-package）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `executor_app_versions` | ExecutorAppVersion | executor | `modules/executor/entities/executor-app-version.entity.ts` | [executor-app-version](entities/executor-app-version.md) |
| `executor_metrics_history` | ExecutorMetricsHistory | executor | `modules/executor/entities/executor-metrics-history.entity.ts` | [executor-metrics-history](entities/executor-metrics-history.md) |
| `executor_packages` | ExecutorPackage | executor-package | `modules/executor-package/executor-package.entity.ts` | [executor-package](entities/executor-package.md) |
| `executor_user_bindings` | ExecutorUserBinding | executor | `modules/executor/entities/executor-user-binding.entity.ts` | [executor-user-binding](entities/executor-user-binding.md) |
| `executors` | Executor | executor | `modules/executor/entities/executor.entity.ts` | [executor](entities/executor.md) |

### 统计与审计（metrics / audit）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `audit_logs` | AuditLog | audit | `modules/audit/entities/audit-log.entity.ts` | [audit-log](entities/audit-log.md) |
| `execution_reports` | ExecutionReport | metrics | `modules/metrics/entities/execution-report.entity.ts` | [execution-report](entities/execution-report.md) |

### 应用与部署域（application）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `app_deployment_events` | AppDeploymentEvent | application | `modules/application/entities/app-deployment-event.entity.ts` | [app-deployment-event](entities/app-deployment-event.md) |
| `app_deployments` | AppDeployment | application | `modules/application/entities/app-deployment.entity.ts` | [app-deployment](entities/app-deployment.md) |
| `application_versions` | ApplicationVersion | application | `modules/application/entities/application-version.entity.ts` | [application-version](entities/application-version.md) |
| `applications` | Application | application | `modules/application/entities/application.entity.ts` | [application](entities/application.md) |
| `mutex_groups` | MutexGroup | application | `modules/application/entities/mutex-group.entity.ts` | [mutex-group](entities/mutex-group.md) |
| `webhook_deliveries` | WebhookDelivery | application | `modules/application/entities/webhook-delivery.entity.ts` | [webhook-delivery](entities/webhook-delivery.md) |

### 认证与身份域（users / auth / api-keys）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `api_keys` | ApiKey | api-keys | `modules/api-keys/entities/api-key.entity.ts` | [api-key](entities/api-key.md) |
| `app_clients` | AppClient | app-clients | `modules/app-clients/entities/app-client.entity.ts` | [app-client](entities/app-client.md) |
| `refresh_tokens` | RefreshToken | auth | `modules/auth/entities/refresh-token.entity.ts` | [refresh-token](entities/refresh-token.md) |
| `users` | User | users | `modules/users/entities/user.entity.ts` | [user](entities/user.md) |

### 配置与通知域（config / notification）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `config_history` | ConfigHistory | config | `modules/config/entities/config-history.entity.ts` | [config-history](entities/config-history.md) |
| `notification_channel_configs` | NotificationChannelConfig | notification | `modules/notification/entities/notification-channel-config.entity.ts` | [notification-channel-config](entities/notification-channel-config.md) |
| `notification_silences` | NotificationSilence | notification | `modules/notification/entities/notification-silence.entity.ts` | [notification-silence](entities/notification-silence.md) |
| `system_configs` | SystemConfig | config | `modules/config/entities/system-config.entity.ts` | [system-config](entities/system-config.md) |

### 事件与项目域（event-subscriptions / project）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `event_outbox` | EventOutbox | event-subscriptions | `modules/event-subscriptions/entities/event-outbox.entity.ts` | [event-outbox](entities/event-outbox.md) |
| `event_outbox_dead_letters` | EventOutboxDeadLetter | event-subscriptions | `modules/event-subscriptions/entities/event-outbox-dead-letter.entity.ts` | [event-outbox-dead-letter](entities/event-outbox-dead-letter.md) |
| `event_subscription_dead_letters` | EventSubscriptionDeadLetter | event-subscriptions | `modules/event-subscriptions/entities/event-subscription-dead-letter.entity.ts` | [event-subscription-dead-letter](entities/event-subscription-dead-letter.md) |
| `event_subscriptions` | EventSubscription | event-subscriptions | `modules/event-subscriptions/entities/event-subscription.entity.ts` | [event-subscription](entities/event-subscription.md) |
| `project_members` | ProjectMember | project | `modules/project/entities/project-member.entity.ts` | [project-member](entities/project-member.md) |
| `projects` | Project | project | `modules/project/project.entity.ts` | [project](entities/project.md) |

### Agent 与会话域（agent）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `agent_approvals` | AgentApproval | agent | `modules/agent/entities/agent-approval.entity.ts` | [agent-approval](entities/agent-approval.md) |
| `agent_events` | AgentEvent | agent | `modules/agent/entities/agent-event.entity.ts` | [agent-event](entities/agent-event.md) |
| `agent_sessions` | AgentSession | agent | `modules/agent/entities/agent-session.entity.ts` | [agent-session](entities/agent-session.md) |
| `agent_steps` | AgentStep | agent | `modules/agent/entities/agent-step.entity.ts` | [agent-step](entities/agent-step.md) |
| `agent_tool_calls` | AgentToolCall | agent | `modules/agent/entities/agent-tool-call.entity.ts` | [agent-tool-call](entities/agent-tool-call.md) |
| `funnel_events` | FunnelEvent | agent | `modules/agent/entities/funnel-event.entity.ts` | [funnel-event](entities/funnel-event.md) |
| `telemetry_optin` | TelemetryOptin | agent | `modules/agent/entities/telemetry-optin.entity.ts` | [telemetry-optin](entities/telemetry-optin.md) |

### SOP 与能力域（sop / capability / capability-activation）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `agent_media` | AgentMedia | sop | `modules/sop/entities/agent-media.entity.ts` | [agent-media](entities/agent-media.md) |
| `capabilities` | Capability | capability | `modules/capability/entities/capability.entity.ts` | [capability](entities/capability.md) |
| `capability_activation_log` | CapabilityActivationLog | capability-activation | `modules/capability-activation/entities/activation-log.entity.ts` | [capability-activation-log](entities/capability-activation-log.md) |
| `sop_assignments` | SopAssignment | sop | `modules/sop/entities/sop-assignment.entity.ts` | [sop-assignment](entities/sop-assignment.md) |
| `sop_clarifications` | SopClarification | sop | `modules/sop/entities/sop-clarification.entity.ts` | [sop-clarification](entities/sop-clarification.md) |
| `sop_versions` | SopVersion | sop | `modules/sop/entities/sop-version.entity.ts` | [sop-version](entities/sop-version.md) |
| `sops` | Sop | sop | `modules/sop/entities/sop.entity.ts` | [sop](entities/sop.md) |

### AI 编排域（ai）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `ai_media` | AiMedia | ai | `modules/ai/entities/ai-media.entity.ts` | [ai-media](entities/ai-media.md) |
| `ai_sop_sessions` | AiSopSession | ai | `modules/ai/entities/ai-sop-session.entity.ts` | [ai-sop-session](entities/ai-sop-session.md) |

### 身份与遥测（im-identity）

| 表名 | 实体类 | 模块 | 实体文件 | 文档 |
|---|---|---|---|---|
| `im_identities` | ImIdentity | im-identity | `modules/im-identity/entities/im-identity.entity.ts` | [im-identity](entities/im-identity.md) |

## 实体关系总览（ASCII 简图，只画核心关系）

```text
users ─────────────┐ (弱引用 userId)
                   ▼
projects ◄─projectId─ [tasks] [executors] [executor_packages]   (FK ON DELETE SET NULL)
applications ◄─applicationId─ [tasks]      (ManyToOne SET NULL, 无 DB FK)
                   │
        ┌──────────┼──────────────────┐
        │ FK CASCADE                  │ (无 FK, 仅索引)
        ▼                             ▼
  [task_executions]            [task_versions]
        │ executionId (无 FK)
        ▼
  [execution_log_lines] (按日分区)
        ▲ 聚合
  [execution_reports]（按日一行, triggerDay 唯一）

[task_templates] ──实例化(应用层)──► tasks            （无 FK）
[executors] ◄─address 字符串─ [executor_metrics_history]（无 FK）
[tasks].executorId ──pinning──► executors            （故意无 FK）
[audit_logs] 独立 append-only，仅弱引用 userId
```

完整核心域详解（FK/索引/坑）见 [er-core.md](er-core.md)。

## 迁移机制

见 [migrations.md](migrations.md)：命名规范（13 位时间戳 + 类名后缀一致）、执行命令（`npm run migration:run|revert|generate -d src/data-source.ts`）、`migrations.spec.ts` 守护（无重复 timestamp/严格递增/幂等抽查）、迁移的分期节点（数量以 `ls` 为准）、加迁移的标准动作。

## 阅读路线

- 改某张表前：先读本页定位实体 → 读对应 `entities/*.md`（字段/索引/写入方/改动场景）→ 配合 [admin-api 模块文档](../01-apps/admin-api/README.md)（业务行为）→ 需要时序细节看 [04-flows](../04-flows/task-lifecycle.md)。
- 加字段/加表的标准动作：[migrations.md](migrations.md)「常见改动场景」。
