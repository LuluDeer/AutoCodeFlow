# FunnelEvent 实体（`funnel_events` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/agent/entities/funnel-event.entity.ts`

## 所属模块与源文件

- 模块：agent（`apps/admin-api/src/modules/agent/entities/`）
- 源文件：`apps/admin-api/src/modules/agent/entities/funnel-event.entity.ts`

## 表名

`funnel_events`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | 代理主键 |
| `installId` | varchar(128) | — | 安装维度身份 |
| `eventName` | varchar(64) | — | 事件名闭集由写入侧收口 |
| `name` | inferred | — | 任务 id 的哈希 |
| `name` | inferred | — | 执行 id 的哈希 |
| `ts` | timestamptz | — | 事件发生时刻 |
| `dedupeKey` | varchar(255) | — | 幂等身份 |
| `createdAt` | timestamptz | — | 入库时刻 |
| `taskIdHash` / `executionIdHash` | varchar(64) | nullable | 任务 / 执行 id 的哈希；可空 = 该事件没有这个维度（漏斗事件只留哈希，不留原始 id） |
## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-approval](agent-approval.md) · [agent-event](agent-event.md) · [agent-session](agent-session.md) · [agent-step](agent-step.md) · [agent-tool-call](agent-tool-call.md) · [telemetry-optin](telemetry-optin.md)
