# ADR-048: 执行触发来源与执行谱系（Trigger Provenance & Execution Lineage）

状态：Accepted（设计已定；S0 实施中）
- 日期：2026-12-12

## 动机（背景与判据来源）

调度中台现在至少有六种入口会创建一次执行：人在中台点「执行」、CLI、MCP/Agent 工具、任务 Webhook、Cron/周期调度、依赖扇出/回滚重放。它们最终都落到同一张 `task_executions`，但执行行只有一个自由 varchar 的 `triggerType`（`apps/admin-api/src/modules/task/entities/task-execution.entity.ts:525`），而且这个字段被两套语义混用：任务的调度方式（cron / fixed_rate / api / manual）与执行的产生方式（manual / dependency / rollback / webhook / agent）。

具体问题：

1. **外部 Agent 触发与人工触发不可分**。内部 tool binder 触发时显式传 `triggerTypeOverride="agent"`（`apps/admin-api/src/modules/agent/tools/tool-binder.service.ts:489`），但 MCP / CLI 走 REST `POST /tasks/:id/trigger`，服务默认落 `"manual"`（`apps/admin-api/src/modules/task/task.service.ts:3454`）。所以「业务开发 agent 用人的接口」这条路径，在执行列表里看起来就是人点的。
2. **审计与执行行脱节**。控制器对 API Key 主体确实写了 `task.trigger_api` 审计（`apps/admin-api/src/modules/task/task.controller.ts:1038`），但这条审计只回答「发生过一次机器触发」，无法从执行行反查「是哪个 key / 哪个 agent 会话 / 代表谁」。
3. **因果链丢失**。A Agent 触发任务，任务回调再触发 B Agent，B 又触发下游任务——只记单行 `triggerType` 时，排障只能靠时间戳猜。
4. **Agent 读面缺「等待」原语**。现有 MCP 执行面已有 `list_executions / get_execution / get_execution_logs`，日志支持 `fromLine` 游标与 SSE；但 Agent 只能高频轮询，且没有稳定的 progress/phase 读面。

因此这是一个**可观测性与治理契约**问题，不是传输通道问题。新增一条「Agent 专用触发通道」会让校验、blockStrategy、互斥组、fire-point 消耗、配额与审计出现第二套实现，且仍然解决不了因果链。

## 决策（方案）

### 1. 不新增触发通道；接口路径与请求体不变（TP-01）

`POST /api/tasks/:id/trigger`、`POST /api/webhooks/tasks/:taskId`、调度器与依赖扇出继续使用现有入口。来源标记由服务端从**认证凭证与调用上下文**推导，不从请求体读取。

### 2. 执行行新增四列作为事实源（TP-02）

| 列 | 类型 | 语义 |
|---|---|---|
| `trigger_source` | varchar(16) NULL，索引 | `human` / `agent` / `schedule` / `webhook` / `dependency` / `system` |
| `trigger_context` | jsonb NULL | `{ actorType, actorId, actorLabel, principalId, apiKeyId, agentSessionId, client }` |
| `correlation_id` | uuid NULL，索引 | 一次业务请求贯穿多次触发；无上游时由服务端生成 |
| `parent_execution_id` | uuid NULL，索引 | 直接因果父执行；无父为 NULL |

`triggerType` 保留，作为**兼容粗分类**；新字段是事实源。存量行允许 NULL，读面按 `triggerType` 回退，不做 backfill。

### 3. 来源推导规则（TP-03）

| 凭证 / 上下文 | `trigger_source` | `actorType` | `actorId` | `principalId` |
|---|---|---|---|---|
| JWT 用户 | `human` | `user` | `user.id` | `user.id` |
| API Key（`ApiKeyUser`） | `agent` | `api_key` | `apiKeyId` | `userId`（key 的属主） |
| 任务 Webhook | `webhook` | `system` | `webhook:<taskId>` | NULL |
| 调度器 Cron/周期 | `schedule` | `system` | `scheduler` | NULL |
| 依赖扇出 | `dependency` | `system` | `dependency:<parentExecutionId>` | NULL |
| 内部 tool binder | `agent` | `agent_session` | `ctx.sessionId` | `ctx.actor?.id ?? NULL` |

`client` 是展示用标签（`web` / `cli` / `mcp` / `desktop` / `internal`），可由可选请求头 `X-ACF-Client` 补充，但**不能影响身份判定**。

API Key 触发时，兼容地把 `triggerType` 也写为 `"agent"`；这样现有执行列表的「触发方式」筛选立刻可用，不需要等前端升级。

### 4. 身份纪律：Agent 必须使用独立 API Key（TP-04）

禁止 Agent 复用人的 JWT。API Key 的 `name` 即 Agent 名（如 `ops-agent`），展示为 `actorLabel`；`apiKeyId` 进审计。API Key 仍使用既有 `task:trigger` / `task:logs` 窄 scope（`apps/admin-api/src/modules/api-keys/entities/api-key.entity.ts`），不新增 token 类型。

### 5. 因果链（TP-05）

- 首次触发无上游时生成 `correlation_id`；响应与 MCP 工具返回值都带 `correlationId`。
- 由已存在执行派生的触发（依赖扇出、Agent 读取执行后重试）必须带 `parent_execution_id`，并继承父的 `correlation_id`。
- 链深上限 5 层；超过时拒绝并返回稳定错误码，防止自触发死循环。
- 同一 `correlation_id + dedupe_key` 的重复触发按现有 `Idempotency-Key` 语义合并。

### 6. Agent 读面：扩展既有 `get_execution`，不新增工具（TP-06）

**不新增 MCP 工具**，避免工具面扩容带来的文档与守卫连锁。给现有 `get_execution` 增加三个可选参数（向后兼容）：

| 参数 | 类型 | 语义 |
|---|---|---|
| `waitSeconds` | 0–60，默认 0 | 0 = 立即返回；>0 = 服务端 long-poll 直到终态或超时 |
| `fromLine` | int，默认 0 | 只返回该行号之后的增量日志 |
| `includeProgress` | boolean，默认 false | 返回 `progress`：`status / phase / elapsedMs / logLineCount / nextFromLine`，不伪造百分比 |

超时返回 `timedOut=true + retryAfterMs`，Agent 自行决定是否继续。日志仍走 `GET /tasks/executions/:execId/logs?fromLine&limit` 与 SSE；`nextCursor` 是唯一游标，不按 `lines.length` 推算。

### 7. 兼容与失败姿态（TP-07）

- 迁移只加列、不删列、不改既有默认；`down()` 可逆。
- `trigger_context` 写入失败不得阻断触发主链：记 warn，主行仍落库，来源回退 `system`。
- `correlation_id` 头非法（非 UUID）→ 400；缺省 → 服务端生成。

## 影响面（后果与代价）

- 迁移：`task_executions` 加四列 + 两个索引；无数据回填。
- DTO：执行详情/列表响应新增 `triggerSource / triggerContext / correlationId / parentExecutionId`；旧客户端忽略新字段，行为不变。
- 审计：`task.trigger_api` 保留，新增执行行可反查；不重写历史审计。
- UI：执行列表「触发方式」在 API Key 触发时从 `manual` 变 `agent`；执行详情新增「触发来源」区。
- MCP：`get_execution` 增三个可选参数，不新增工具、不改工具数量；既有调用方零影响。
- 代价：`triggerType` 与新字段并存一段时间；读面需按「新字段优先、旧字段回退」实现。该代价可接受，避免一次性重命名全仓。

## 回滚

- 代码回滚：忽略新列即可，旧逻辑只读 `triggerType`。
- 迁移回滚：`down()` 删除两索引与四列；不影响其他表。
- 数据回滚：新列均为 NULL 可空，不删除任何既有执行数据。

## 分步计划

| 步 | 内容 | 验收 |
|---|---|---|
| S0-a | 迁移 + 实体 + `TaskService.trigger` 接收 `TriggerContext` + 控制器/Webhook/调度器/依赖/工具绑定接线 | 真 PG：五类来源各一条执行行，字段正确 |
| S0-b | 执行 DTO 与审计读面 | 单测 + 真栈：旧客户端响应兼容 |
| S0-c | MCP `get_execution` 增加 `waitSeconds / fromLine / includeProgress` | MCP 单测 + 真实执行长轮询 |
| S0-d | 中台执行列表/详情来源展示与筛选 | 浏览器真机 1440/1024 亮暗 |

## 明确不做

- 不新增 `/api/agent/trigger` 之类的独立通道。
- 不新增 Agent 专用 token 类型；复用 API Key 窄 scope。
- 不用客户端传入的 `X-ACF-Trigger-Source` 决定身份（只接受非权威的 `X-ACF-Client` 展示标签）。
- 不伪造执行百分比；没有脚本上报就不显示 `percent`。
- 不重写 `triggerType` 历史值，不做全量 backfill。
- 不在本 ADR 解决数字员工的 `employee_run` 触发归属；员工侧由 P1 任务书承接。

## 可验证约束

1. 同一任务分别由 JWT、API Key、Webhook、Cron、依赖扇出触发，五条执行行的 `trigger_source` 分别为 `human/agent/webhook/schedule/dependency`。
2. API Key 触发时 `triggerType='agent'`、`trigger_context.apiKeyId` 非空、`principalId` 为 key 属主。
3. 依赖扇出的子执行 `parent_execution_id` 指向父执行、`correlation_id` 与父一致。
4. 链深 6 层被拒绝，错误码稳定且可读。
5. `get_execution(waitSeconds=20)` 在 20s 内返回终态或 `timedOut=true + retryAfterMs`，且不重复返回已读日志行。
6. 旧客户端不传新字段时，触发与查询行为逐字节不变。

## 关联

- 计划项：`docs/plan/employee-clone-p1-tasks.md` §3.0（S0 契约切片）
- 相关 ADR：[ADR-019 中台 Agent 运行时](adr-019-center-agent-runtime.md)（预算闸门与隔离）、[ADR-020 工具分级与边界](adr-020-agent-boundary-model.md)（工具写入边界）、[ADR-040 Capability 合并规则](adr-040-capability-and-merge-rules.md)
- 上游设计：[数字员工组织模型 v1](../plan/digital-employee-org-model-v1.md) §9（审计归因链）、[数字员工专项规划](../plan/digital-employee-program.md) D-01/D-27
