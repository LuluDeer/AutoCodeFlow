# CapabilityActivationLog 实体（`capability_activation_log` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/capability-activation/entities/activation-log.entity.ts`

## 所属模块与源文件

- 模块：capability-activation（`apps/admin-api/src/modules/capability-activation/entities/`）
- 源文件：`apps/admin-api/src/modules/capability-activation/entities/activation-log.entity.ts`

## 表名

`capability_activation_log`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `capabilityKey` | varchar(128) | — | 用了哪个能力（稳定 key |
| `capabilityVersion` | varchar(32) | nullable | 激活时的能力版本（钉死 |
| `sessionId` | varchar(128) | nullable | 哪个 Workbench/SOP 会话触发 |
| `parametersDigest` | varchar(64) | — | 参数摘要 sha256 hex |
| `userId` | int | nullable | — |
| `username` | varchar | nullable | — |
| `imPlatform` | varchar(16) | nullable | IM 来源 |
| `imSenderId` | varchar(128) | nullable | — |
| `projectId` | varchar | nullable | 归属项目（可空 = 未分配），供按项目 showback |
| `result` | varchar(16) | default "success" | — |
| `baselineMetric` | varchar(64) | nullable | N5：基线指标名（业务结果归因） |
| `improvement` | numeric | nullable | N5：相对基线的改进量 numeric(12,2) |
| `confirmed` | boolean | nullable / default false | N5：业务结果是否已确认 |
| `createdAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_cap_activation_key_created_at`
- `idx_cap_activation_user_created_at`
- `idx_cap_activation_project_created_at`
- `idx_cap_activation_session`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
