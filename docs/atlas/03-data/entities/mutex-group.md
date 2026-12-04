# MutexGroup 实体（`mutex_groups` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/application/entities/mutex-group.entity.ts`

## 所属模块与源文件

- 模块：application（`apps/admin-api/src/modules/application/entities/`）
- 源文件：`apps/admin-api/src/modules/application/entities/mutex-group.entity.ts`

## 表名

`mutex_groups`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `name` | varchar (inferred) | unique | 组名（唯一） |
| `maxConcurrentPerDevice` | int | default 1 | 同一台设备上该组允许的并发执行数（≥1，默认 1 = 组内串行） |
| `scope` | varchar | default "device" | N-15：组作用域（迁移 1790000000052，CHECK 兜底 device/global） |
| `description` | varchar | nullable | — |
| `createdAt` | timestamptz | — | — |
| `updatedAt` | timestamptz | — | — |

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[app-deployment-event](app-deployment-event.md) · [app-deployment](app-deployment.md) · [application-version](application-version.md) · [application](application.md) · [webhook-delivery](webhook-delivery.md)
