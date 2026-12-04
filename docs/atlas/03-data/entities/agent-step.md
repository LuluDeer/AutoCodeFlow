# AgentStep 实体（`agent_steps` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/agent/entities/agent-step.entity.ts`

## 所属模块与源文件

- 模块：agent（`apps/admin-api/src/modules/agent/entities/`）
- 源文件：`apps/admin-api/src/modules/agent/entities/agent-step.entity.ts`

## 表名

`agent_steps`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `sessionId` | uuid | — | — |
| `seq` | int | — | 会话内序号（从 1 开始） |
| `role` | varchar(16) | — | — |
| `content` | text | nullable | 消息正文 |
| `reasoning` | text | nullable | 模型的思考过程（若 provider 返回 reasoning_content） |
| `toolCallsJson` | jsonb | nullable | 本步请求的工具调用（可能多个） |
| `toolCallId` | varchar(128) | nullable | role=tool 时，关联回请求它的 tool_call.id（LLM 协议要求） |
| `tokensIn` | int | default 0 | — |
| `tokensOut` | int | default 0 | — |
| `latencyMs` | int | default 0 | — |
| `provider` | varchar(32) | nullable | 实际路由到的 provider / model |
| `model` | varchar(64) | nullable | — |
| `summary` | text | nullable | 上下文压缩后留下的阶段性小结（P2 §4.3） |
| `createdAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_agent_steps_sessionId_seq`
- `idx_agent_steps_createdAt`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-approval](agent-approval.md) · [agent-event](agent-event.md) · [agent-session](agent-session.md) · [agent-tool-call](agent-tool-call.md) · [funnel-event](funnel-event.md) · [telemetry-optin](telemetry-optin.md)
