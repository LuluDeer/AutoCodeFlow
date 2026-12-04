# ExecutorUserBinding 实体（`executor_user_bindings` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/executor/entities/executor-user-binding.entity.ts`

## 所属模块与源文件

- 模块：executor（`apps/admin-api/src/modules/executor/entities/`）
- 源文件：`apps/admin-api/src/modules/executor/entities/executor-user-binding.entity.ts`

## 表名

`executor_user_bindings`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `executorId` | uuid | — | — |
| `userId` | int | — | users.id 是 integer（不是 uuid），与 project_members.userId 同型 |
| `source` | varchar(16) | — | 绑定来源：login=登录用户一键注册 |
| `createdAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `IDX_executor_user_bindings_userId`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[executor-app-version](executor-app-version.md) · [executor-metrics-history](executor-metrics-history.md) · [executor](executor.md)
