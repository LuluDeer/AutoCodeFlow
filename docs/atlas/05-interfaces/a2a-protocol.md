# A2A 对外协议（最小可行面）
> 所属: docs/atlas/05-interfaces · 最后核对: 2026-12-23 · 对应代码: `apps/admin-api/src/modules/a2a/`（R38 P0-1 / P0-3）

## 一句话定位

外部系统（别人的 agent、CI、业务系统）**拿一张卡就知道怎么调**：取卡 → 派活拿句柄 → 按句柄轮询 → 需要时取消。
对外只有 5 条路由，全部在 `apps/admin-api/src/modules/a2a/`；内部派发沿用既有数字员工链路，**没有**第二套派发/重试/审计引擎（ADR-050 红线）。

## 端点

| 方法 | 路径 | 鉴权 | 作用 |
|---|---|---|---|
| GET | `/api/.well-known/agent-card.json` | **无** | 组织级发现卡（协议版本/端点/认证方案/状态词表/错误语义）；别名 `/api/a2a/agent-card.json` |
| GET | `/api/a2a/agents/:employeeId/card` | `acf_` + `a2a:task:read` | 员工能力卡，只列 **已发布 ∧ 我有 active 授权** 的 `E ∩ G` |
| POST | `/api/a2a/tasks` | `acf_` + `a2a:task:create` | 受理委派，`202 { taskId, state, pollUrl, cancelUrl, createdAt, deduplicated }` |
| GET | `/api/a2a/tasks/:taskId` | `acf_` + `a2a:task:read` | 查状态（O(1) 读，不触发写） |
| POST | `/api/a2a/tasks/:taskId/cancel` | `acf_` + `a2a:task:cancel` | 取消（复用既有会话中止；已终态幂等） |

> ⚠ 全局前缀是 `/api`，所以标准的 `/.well-known/agent-card.json` 目前落在 `/api/.well-known/agent-card.json`。要搬到源站根路径需在 `main.ts` 的 `setGlobalPrefix` 加 `exclude`（共享文件，由 lead 统一处理）。

## 鉴权：沿用 `acf_` API Key，不新增令牌类型

- 凭据仍是 `acf_<64hex>`（AUTH-03）：sha256 查表 + 吊销 + 过期 + **属主失活闸**，全部走既有 `ApiKeysService.authenticate`。
- 判定用的是 `api_keys.scopes` **扩展域词表**（与 `task:trigger` / `task:logs` 同款机制，迁移 1790000000005 建的列）：`a2a:task:create` / `a2a:task:read` / `a2a:task:cancel`。
- **刻意不要求 `manage`**：`manage` 覆盖全部写端点，外部集成方不该凭它顺手拿到「删任务 / 改执行器」的能力。
- 错误可区分：401 `API_KEY_INVALID`（凭据无效）vs 403 `API_KEY_SCOPE_DENIED`（凭据有效、缺能力词）。
- 版本协商：请求头 `A2A-Version`，不在支持集合内 → 400 `A2A_UNSUPPORTED_PROTOCOL_VERSION`（响应带 `supported`）。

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

映射行落在 `a2a_task`（迁移 1790000000249）。

## 复用清单（为什么不是新引擎）

| 能力 | 复用对象 |
|---|---|
| 派一件活 | `EmployeeDeskService.startSession`（员工/版本已发布、active grant、配额闸门、clone、E∩G、会话、线程、入队、审计） |
| 状态机 | `work_item` 冻结状态机 + `WorkItemService.transition` 条件写 |
| 取消 | `AgentEventStreamService.requestAbort`（人面「取消会话」按钮同一个函数） |
| 鉴权 | `ApiKeysService.authenticate` + `api_keys.scopes` 词表 |
| 审计 | `AuditService`（工位/中止路径各自的既有写入点） |

## 明确不做

- **自由聊天式 A2A**（ADR-051 §6 已否决）。
- **让外部 agent 直接调内部 agent 工具**（工具白名单与能力求值是治理核心，不能被协议面绕过）。
- **回调（webhook）投递**：属 P0-2 切片；卡片里 `delivery.webhook=false` + 原因，避免外部等一个永远不来的回调。
- **外部 agent 作为独立身份**（P0-4）：本轮外部调用借 API Key 属主身份，`principalKind` 仍是 `user`。

## 验收级别

单测级（`apps/admin-api/src/modules/a2a/__tests__/`，5 suites）：幂等重放零新增、同键不同体 409、派发失败落 `failure_code`、取消幂等、状态派生真值表、发现卡不泄漏。
真 PG（唯一索引并发仲裁）与真进程（拿卡→建任务→轮询→取消）**尚未**在本切片跑，属 lead 阶段集成范围。
