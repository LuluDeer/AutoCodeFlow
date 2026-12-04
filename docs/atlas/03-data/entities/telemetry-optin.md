# TelemetryOptin 实体（`telemetry_optin` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/agent/entities/telemetry-optin.entity.ts`

## 所属模块与源文件

- 模块：agent（`apps/admin-api/src/modules/agent/entities/`）
- 源文件：`apps/admin-api/src/modules/agent/entities/telemetry-optin.entity.ts`

## 表名

`telemetry_optin`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | 代理主键 |
| `installId` | varchar(128) | — | 安装维度身份 |
| `name` | inferred | — | 用户匿名 id 的哈希（R304 派生能力） |
| `optIn` | boolean | — | 当前授权状态 |
| `optedAt` | timestamptz | — | 最近一次授权/撤销时刻 |
| `source` | varchar(64) | — | 授权动作来源（安装向导 / 设置页 / revoke 等），用于追溯谁改的状态 |
| `createdAt` | timestamptz | — | 入库时刻 |
| `userIdHash` | varchar(64) | nullable | 用户匿名 id 的哈希（R304 派生能力）；可空 = 尚未绑定登录主体 |
## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-approval](agent-approval.md) · [agent-event](agent-event.md) · [agent-session](agent-session.md) · [agent-step](agent-step.md) · [agent-tool-call](agent-tool-call.md) · [funnel-event](funnel-event.md)
