# AgentToolCall 实体（`agent_tool_calls` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/agent/entities/agent-tool-call.entity.ts`

## 所属模块与源文件

- 模块：agent（`apps/admin-api/src/modules/agent/entities/`）
- 源文件：`apps/admin-api/src/modules/agent/entities/agent-tool-call.entity.ts`

## 表名

`agent_tool_calls`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `sessionId` | uuid | — | — |
| `stepId` | uuid | nullable | 发起本调用的 step（同一 step 可含多个 tool_calls） |
| `toolCallId` | varchar(128) | nullable | 模型给的 tool_call id（`tool_calls[].id`） |
| `toolName` | varchar(64) | — | — |
| `tier` | varchar(16) | — | — |
| `argsJson` | jsonb | nullable | 调用参数——**已脱敏** |
| `resultJson` | jsonb | nullable | 结果——**截断存储** |
| `resultTruncated` | boolean | default false | 结果是否被截断（供 UI 提示「该结果只保留了首尾摘要」） |
| `status` | varchar(24) | default "ok" | — |
| `errorMessage` | text | nullable | denied/circuit_open 的拒绝理由 |
| `approvalId` | varchar(128) | nullable | 新调用关联 agent_approvals.approvalKey（非主键） |
| `durationMs` | int | default 0 | — |
| `stateChangedAt` | timestamptz | nullable | 本行 `status` **最后一次变更**的时刻（迁移 083，C2） |
| `createdAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_agent_tool_calls_toolName_createdAt`
- `idx_agent_tool_calls_sessionId`
- `idx_agent_tool_calls_tier_createdAt`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-approval](agent-approval.md) · [agent-event](agent-event.md) · [agent-session](agent-session.md) · [agent-step](agent-step.md) · [funnel-event](funnel-event.md) · [telemetry-optin](telemetry-optin.md)
