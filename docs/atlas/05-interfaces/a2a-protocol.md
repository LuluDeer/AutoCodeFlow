# A2A 对外协议（发现卡 / 任务句柄 / Webhook 回调）
> 所属: docs/atlas/05-interfaces · 最后核对: 2026-12-28 · 对应代码: apps/admin-api/src/modules/a2a/、apps/admin-web/src/pages/a2a-callbacks/A2aCallbacksPage.tsx

## 一句话定位

外部系统（别人的 agent、CI、业务系统）**拿一张卡就知道怎么调**：取卡 → 派活拿句柄（可选附带出站 Webhook 回调）→ 按句柄轮询或接收回调通知 → 需要时取消。
协议面与回调管理面全部位于 `apps/admin-api/src/modules/a2a/`；内部派发沿用既有数字员工链路，**没有**第二套派发/重试/审计引擎（ADR-050 红线）。

## 端点

### 协议调用面（`a2a-discovery.controller.ts` / `a2a-task.controller.ts`）

| 方法 | 路径 | 鉴权 | 作用 |
|---|---|---|---|
| GET | `/api/.well-known/agent-card.json` | **无** | 组织级发现卡（协议版本/端点/认证方案/状态词表/错误语义）；别名 `/api/a2a/agent-card.json` |
| GET | `/api/a2a/agents/:employeeId/card` | `acf_` + `a2a:task:read` | 员工能力卡，只列 **已发布 ∧ 我有 active 授权** 的 `E ∩ G` |
| POST | `/api/a2a/tasks` | `acf_` + `a2a:task:create` | 受理委派，`202 { taskId, state, pollUrl, cancelUrl, createdAt, deduplicated }`；支持可选 `callbackUrl` / `callbackSecret` 在创建时登记出站回调 |
| GET | `/api/a2a/tasks/:taskId` | `acf_` + `a2a:task:read` | 查状态（O(1) 读，不触发写） |
| POST | `/api/a2a/tasks/:taskId/cancel` | `acf_` + `a2a:task:cancel` | 取消（复用既有会话中止；已终态幂等） |

### Webhook 回调管理面（`a2a-callback.controller.ts` / `a2a-callback.service.ts`）

| 方法 | 路径 | 鉴权 | 作用 |
|---|---|---|---|
| GET | `/api/a2a-callbacks` | JWT + `@Roles(ADMIN)` | 分页查询任务回调配置（脱敏，永不下发 `secret`） |
| POST | `/api/a2a-callbacks` | JWT + `@Roles(ADMIN)` | 为指定任务绑定回调 URL/事件（`secret` 明文仅创建响应一次性返回） |
| GET | `/api/a2a-callbacks/deliveries` | JWT + `@Roles(ADMIN)` | 分页查询回调投递账本（可按 `taskId` / `status` 过滤） |
| POST | `/api/a2a-callbacks/deliveries/:id/redeliver` | JWT + `@Roles(ADMIN)` | 手动重投一条投递账本记录（重置 `pending` 并异步重发） |
| POST | `/api/a2a-callbacks/test` | JWT + `@Roles(ADMIN)` | 向目标 URL 发一条 `test.ping` 连通性测试（不落账本） |

管理台前端入口：`apps/admin-web/src/pages/a2a-callbacks/A2aCallbacksPage.tsx`（路由 `/a2a-callbacks`），支持查看回调配置、投递账本、连通性测试与一键重投。

> ⚠ 全局前缀是 `/api`，所以标准的 `/.well-known/agent-card.json` 目前落在 `/api/.well-known/agent-card.json`。另：`a2a-card.service.ts` 组织发现卡里的静态元数据字段 `delivery.webhook` 现仍保守声明为 `false`（以轮询为通用基线），实际 Webhook 回调投递已由 `a2a-callback.service.ts` 与 `/api/a2a-callbacks` 完整落地。

## 鉴权与调用主体：沿用 `acf_` API Key + `principalKind` / `agentRef`

- 凭据仍是 `acf_<64hex>`（AUTH-03）：sha256 查表 + 吊销 + 过期 + **属主失活闸**，全部走既有 `ApiKeysService.authenticate`。
- 判定用的是 `api_keys.scopes` **扩展域词表**（与 `task:trigger` / `task:logs` 同款机制，迁移 `1790000000005` 建的列）：`a2a:task:create` / `a2a:task:read` / `a2a:task:cancel`。
- **调用方主体类别（已落地）**：`api_keys` 已支持 `principalKind`（`user` / `system` / `agent`）与 `agentRef`（外部集成方标识，仅 `principalKind=agent` 非空，`user`/`system` 为 `null`），由 `apps/admin-api/src/modules/a2a/a2a-auth.util.ts` 解析并挂入 `A2aPrincipal` 贯穿审计与任务归因；授权交集仍沿用 key 属主 `userId`，不引入绕过既有权限体系的第四档越权身份。
- **刻意不要求 `manage`**：`manage` 覆盖全部写端点，外部集成方不该凭它顺手拿到「删任务 / 改执行器」的能力。
- 错误可区分：401 `API_KEY_INVALID`（凭据无效）vs 403 `API_KEY_SCOPE_DENIED`（凭据有效、缺能力词）。
- 版本协商：请求头 `A2A-Version`，不在支持集合内 → 400 `A2A_UNSUPPORTED_PROTOCOL_VERSION`（响应带 `supported`）。

## Webhook 回调安全与投递机制（已落地）

- **登记入口**：既可在 `POST /api/a2a/tasks` 传入 `callbackUrl`（可选 `callbackSecret`，best-effort 登记不阻断任务受理），也可由管理员经 `POST /api/a2a-callbacks` 事后绑定。
- **签名头**：每次出站请求带 `X-ACF-Task-Id`、`X-ACF-Event`、`X-ACF-Timestamp`、`X-ACF-Signature`（`sha256=` + `HMAC-SHA256(secret, "<timestamp>.<rawBody>")`）。
- **防 SSRF 与网络隔离**：`maxRedirects: 0` + DNS pin 防重绑定；云元数据恒拒，私网/回环默认拒绝（仅显式设置 `A2A_CALLBACK_ALLOW_PRIVATE=true` 才放行私网目标）。
- **重试与账本**：投递状态持久化在 `A2aCallbackDelivery`，失败按指数退避重试直至上限转终态，支持管理台与 API 手动 `/deliveries/:id/redeliver`。

## 状态词表（不压扁成三态）

`created / assigned / running / blocked / escalated / done / failed / cancelled` —— 直接沿用 `work_item` 的八态。

- **`escalated` 不是错误**：红档任务必须人批（ADR-051 §4/§6），外部会看到「停住等人」+ `stateReason=waiting_human_approval`，此时**不要**当超时重试（会造成重复派工）。
- 对外终态 = `done` / `failed` / `cancelled`（`terminal=true` 后停止轮询）。`failed` 对外即结论：本实例不会自愈重试，重试须由调用方以**新幂等键**发起。
- 状态是**派生**的：`work_item.state` + `agent_session.status` 唯一确定，句柄表里**没有** state 列（避免两处状态漂移）。

## 幂等（§5.3）

- `POST /api/a2a/tasks` 必带 `idempotencyKey`。同一 API Key + 同一键 ⇒ **只有一条任务**，重放返回同 `taskId` + `deduplicated:true`、零新增行。
- 同键**不同体** ⇒ `409 A2A_IDEMPOTENCY_CONFLICT`（判据是语义指纹 sha256，不是原始报文比对）。
- 并发由两个既有唯一索引各管一段：`uq_work_item_employee_dedupe`（工作项）+ `uq_a2a_task_caller_idempotency`（句柄），不引入分布式事务。

## 句柄与内部事实的映射

`GET /api/a2a/tasks/:id` 的 `internal` 段给出：

| 字段 | 含义 |
|---|---|
| `workItemId` | `work_item.id`（业务事实 + 冻结状态机） |
| `agentSessionId` | `agent_session.id`（实际执行，`kind=employee_chat`） |
| `agentThreadId` | `agent_thread.id`（会话锚点/能力快照） |
| `correlationId` | ADR-048 触发谱系 id（一次外部委派 = 一条新谱系起点） |

映射行落在 `a2a_task`（迁移 `1790000000249`）。

## 复用清单（为什么不是新引擎）

| 能力 | 复用对象 |
|---|---|
| 派一件活 | `EmployeeDeskService.startSession`（员工/版本已发布、active grant、配额闸门、clone、E∩G、会话、线程、入队、审计） |
| 状态机 | `work_item` 冻结状态机 + `WorkItemService.transition` 条件写 |
| 取消 | `AgentEventStreamService.requestAbort`（人面「取消会话」按钮同一个函数） |
| 鉴权 | `ApiKeysService.authenticate` + `api_keys.scopes` 词表 + `principalKind`/`agentRef` |
| 审计 | `AuditService`（工位/中止/回调路径各自的既有写入点） |

## 明确不做

- **自由聊天式 A2A**（ADR-051 §6 已否决）。
- **让外部 agent 直接调内部 agent 工具**（工具白名单与能力求值是治理核心，不能被协议面绕过）。
- **免认证或跨属主越权调用**：即使 `principalKind=agent` 并带有 `agentRef`，权限边界仍严格锚定 API Key 属主的授权集合。

## 验收级别

单测级（`apps/admin-api/src/modules/a2a/__tests__/`，含任务受理/幂等/状态派生/发现卡/回调服务与装配 spec）：覆盖幂等重放零新增、同键不同体 409、派发失败落 `failure_code`、取消幂等、状态派生真值表、回调签名/SSRF 拦截/退避重投及 `principalKind`/`agentRef` 解析。真 PG 并发唯一索引与真进程端到端由集成 e2e 回归承担。
