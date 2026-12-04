# AgentEvent 实体（`agent_events` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/agent/entities/agent-event.entity.ts`

## 所属模块与源文件

- 模块：agent（`apps/admin-api/src/modules/agent/entities/`）
- 源文件：`apps/admin-api/src/modules/agent/entities/agent-event.entity.ts`

## 表名

`agent_events`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | 代理主键（uuid） |
| `sessionId` | uuid | — | 归属会话（FK → agent_sessions，ON DELETE CASCADE，见迁移 1790000000089） |
| `seq` | int | — | 会话内**单调递增**序号（从 1 开始，无空洞） |
| `causedBySeq` | int | nullable | **因果边**：引起本条事件的那条事件的 `seq`（同一会话内，且必然更小） |
| `kind` | varchar(32) | — | 事件类型（闭集，见 `AGENT_EVENT_KINDS`） |
| `createdAt` | timestamptz | — | — |
| `payload` | jsonb | default `{}`，NOT NULL | 事件体，**含正文**（`payload.body`）：五种正文槽位各自有界、已脱敏、超限带截断标记。`body` 是后加字段——此前的历史事件确实没记正文，**不补不伪造**；读侧判据是「有没有 body」，不是「该不该有」 |
## 索引与约束

类级 `@Index`（以源码为准）：

- `uq_agent_events_sessionId_seq`
- `idx_agent_events_createdAt`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-approval](agent-approval.md) · [agent-session](agent-session.md) · [agent-step](agent-step.md) · [agent-tool-call](agent-tool-call.md) · [funnel-event](funnel-event.md) · [telemetry-optin](telemetry-optin.md)
