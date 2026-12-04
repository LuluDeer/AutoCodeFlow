# WebhookDelivery 实体（`webhook_deliveries` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/application/entities/webhook-delivery.entity.ts`

## 所属模块与源文件

- 模块：application（`apps/admin-api/src/modules/application/entities/`）
- 源文件：`apps/admin-api/src/modules/application/entities/webhook-delivery.entity.ts`

## 表名

`webhook_deliveries`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `scope` | varchar(32) | — | 投递面命名空间：本期固定 `app_release` |
| `deliveryKey` | varchar(128) | — | 调用方投递 id（`x-autoflow-delivery`，trim 后非空才落账本） |
| `appId` | uuid | nullable | 关联应用（不加外键，见类注释） |
| `receivedAt` | timestamptz | — | 首次接收时间（过期后同键再次 claim 会刷新为新的接收时刻） |
| `expiresAt` | timestamptz | — | 该键的去重窗口终点 |

## 索引与约束

类级 `@Index`（以源码为准）：

- `uq_webhook_deliveries_scope_delivery_key`
- `idx_webhook_deliveries_expires_at`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[app-deployment-event](app-deployment-event.md) · [app-deployment](app-deployment.md) · [application-version](application-version.md) · [application](application.md) · [mutex-group](mutex-group.md)
