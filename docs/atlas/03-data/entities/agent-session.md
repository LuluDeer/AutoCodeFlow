# AgentSession 实体（`agent_sessions` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/agent/entities/agent-session.entity.ts`

## 所属模块与源文件

- 模块：agent（`apps/admin-api/src/modules/agent/entities/`）
- 源文件：`apps/admin-api/src/modules/agent/entities/agent-session.entity.ts`

## 表名

`agent_sessions`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `createdBy` | varchar(64) | nullable | 发起人（`user:<username>` / `system:<cron\|event>`） |
| `kind` | varchar(32) | — | — |
| `status` | varchar(32) | default "pending" | — |
| `title` | varchar(255) | nullable | 人可读标题，用于列表展示（如「executor-03 离线排查」） |
| `triggerSource` | varchar(128) | — | 触发来源：`cron` / `event:<name>` / `user:<id>` / `agent:<sessionId>` |
| `parentSessionId` | uuid | nullable | 子会话指回父会话（P6 澄清链） |
| `contextJson` | jsonb | nullable | 会话上下文：目标、涉及的应用/任务/执行器 id、SOP 引用、作用域约束 |
| `scopeJson` | jsonb | nullable | 作用域约束（设计文档 03 §5.3）：本会话允许操作哪些 application / executor / project |
| `budgetJson` | jsonb | nullable | 创建时的预算快照 |
| `resultJson` | jsonb | nullable | 终态结论（结构化）：Agent 给出的结论、产出的资源 id 等 |
| `summary` | text | nullable | 给通知渠道的一句话摘要（「有事才说话」——无结论的会话不通知） |
| `errorMessage` | text | nullable | 失败/中止原因（含 budget_exceeded 的具体超限项） |
| `totalSteps` | int | default 0 | 累计用量（每步累加，供预算闸门与成本看板读取） |
| `totalTokensIn` | int | default 0 | — |
| `totalTokensOut` | int | default 0 | — |
| `totalToolCalls` | int | default 0 | — |
| `autoResumeCount` | int | default 0 | GAP-3：自动续跑次数（LLM 瞬态耗尽后的 delayed job 补跑） |
| `backlogReenqueueCount` | int | nullable / default 0 | R216：**自动补入队**次数（「积压」会话的自动修复） |
| `contextFoldStreak` | int | default 0 | S2-A2：连续「折了但不收敛」的轮数（0 = 无历史） |
| `contextFoldLedger` | jsonb | nullable | S2-A2：折叠账本（最近若干轮的派生记录，`AgentContextFoldLedgerEntry[]`） |
| `waitingFor` | varchar(255) | nullable | 等待外部输入时的说明（waiting_input 状态下给用户看「在等什么」） |
| `startedAt` | timestamptz | nullable | — |
| `finishedAt` | timestamptz | nullable | — |
| `createdAt` | timestamptz | — | — |
| `updatedAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_agent_sessions_status_createdAt`
- `idx_agent_sessions_kind_createdAt`
- `idx_agent_sessions_parentSessionId`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-approval](agent-approval.md) · [agent-event](agent-event.md) · [agent-step](agent-step.md) · [agent-tool-call](agent-tool-call.md) · [funnel-event](funnel-event.md) · [telemetry-optin](telemetry-optin.md)
