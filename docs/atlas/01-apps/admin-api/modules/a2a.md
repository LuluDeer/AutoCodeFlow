# a2a 模块 — 对外 Agent 协作面（Agent Card 发现 + 入站委派任务句柄）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/a2a

## 职责

P0-1 / P0-3（`docs/plan/r38/gap-a2a-collab.md` §4）：把「别人家的 agent 能发现我们、能派一件活进来、能查进度、能取消」
做成一条**对外契约**，而不是只靠人读文档。

- **发现面**：`GET /api/.well-known/agent-card.json`（公开常量，无 DB 读）与别名 `GET /api/a2a/agent-card.json`；
  另有人级 `GET /api/a2a/agents/:employeeId/card` 输出单个员工的能力卡。
- **委派面**：`POST /api/a2a/tasks`（202 + 句柄）、`GET /api/a2a/tasks/:taskId`、`POST /api/a2a/tasks/:taskId/cancel`。

## 红线：不新建第二套引擎（ADR-050）

| 需要的能力 | 复用的既有实现 |
|---|---|
| 派一件活 | `EmployeeDeskService.startSession`（员工/版本 published、active grant、配额闸门、clone、E∩G 收敛、建 `agent_session`、落 `agent_thread`、入队、审计） |
| 任务状态 | `work_item` 冻结状态机 + `WorkItemService.transition`（条件写） |
| 取消 | `AgentEventStreamService.requestAbort`（与人面取消按钮同一函数） |
| 鉴权 | `ApiKeysService.authenticate` + `api_keys.scopes` 词表（新增 `a2a:task:create` / `a2a:task:read` / `a2a:task:cancel`） |
| 谱系 | `correlation_id`（ADR-048） |

`a2a_task` 表只是**映射行**（句柄 ↔ work_item / agent_session / agent_thread / correlation_id），
**没有 state 列**——对外状态读时由源实体派生，避免两处漂移。

## 目录结构与关键文件

```text
modules/a2a/
├── a2a.module.ts                接线（import EmployeeModule / AgentModule / UsersModule）
├── a2a-discovery.controller.ts  Agent Card 两条发现路由（公开）
├── a2a-task.controller.ts       委派三条路由（@Public + token scope + A2aAuthGuard）
├── a2a-auth.guard.ts            四段判定：形态 → 有效性 → 能力词 → 版本（缺词 fail-closed）
├── a2a-auth.util.ts             纯函数：scope 词与令牌形态判定
├── a2a-card.service.ts          发现卡与员工能力卡（能力卡只列 E∩G 的 Capability.key + label）
├── a2a-employee-access.service.ts  「我能给这个员工派活吗」唯一判据（卡片与派活共用）
├── a2a-task.service.ts          受理/幂等/句柄/状态派生/取消
├── a2a-idempotency.util.ts      规范化指纹与 dedupe 派生
├── a2a-state.util.ts            八态派生（纯函数）
├── a2a.constants.ts             协议版本与操作名单一真值源
├── dto/a2a-task.dto.ts          请求/响应契约
└── entities/a2a-task.entity.ts  a2a_task 实体 + uq_a2a_task_caller_idempotency
```

## 对外语义

- 协议版本走 `A2A-Version` 头；不认识 → 400 `A2A_UNSUPPORTED_PROTOCOL_VERSION` 并在响应里回 `supported`。
- 幂等：同 API Key + 同 `idempotencyKey` + 同体 → 重放（不新建任务）；同键不同体 → 409 `A2A_IDEMPOTENCY_CONFLICT`。
- 八态词表对外稳定；`failed` 即终态，不自愈重试（重试须新幂等键）。
- 诚实声明：当前 `delivery.webhook=false`（P0-2 未做），不承诺会来的回调。

## 明确不做（本切片）

- 出站 webhook 投递（P0-2）。
- 把 API Key 升为「调用方 agent 身份」（P0-4）：现在借 Key 属主身份 `principalKind=user`。
- 双向自由聊天（ADR-051 §6 硬红线）。

## 验收边界

本模块已过单测（七套 spec）；真 PG 上的 `uq_a2a_task_caller_idempotency` 并发仲裁、真进程「拿卡 → 建任务 → 轮询 → 取消」
与浏览器路径**未跑**，属阶段集成待办。
