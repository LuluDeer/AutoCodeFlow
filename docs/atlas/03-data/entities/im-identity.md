# ImIdentity 实体（`im_identities` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/im-identity/entities/im-identity.entity.ts`

## 所属模块与源文件

- 模块：im-identity（`apps/admin-api/src/modules/im-identity/entities/`）
- 源文件：`apps/admin-api/src/modules/im-identity/entities/im-identity.entity.ts`

## 表名

`im_identities`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `platform` | varchar(16) | — | — |
| `imSenderId` | varchar(128) | — | — |
| `platformUserId` | int | nullable | 绑定的平台 user id |
| `projectId` | varchar | nullable | 项目归属（可空 = 未分配，沿用平台默认项目视图） |
| `projectRole` | varchar(16) | nullable | 项目角色 |
| `verified` | boolean | default false | 只有 Gateway sender 验证通过后才置 true |
| `createdBy` | varchar(64) | nullable | 绑定操作人身份键（user:<id>），NULL = 系统/迁移写入 |
| `createdAt` | timestamptz | — | — |
| `updatedAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `uq_im_identities_platform_sender`
- `idx_im_identities_platform_user_id`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
