# Sop 实体（`sops` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/sop/entities/sop.entity.ts`

## 所属模块与源文件

- 模块：sop（`apps/admin-api/src/modules/sop/entities/`）
- 源文件：`apps/admin-api/src/modules/sop/entities/sop.entity.ts`

## 表名

`sops`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `slug` | varchar(128) | unique | 机器可读标识（如 `daily-report`） |
| `title` | varchar(255) | — | — |
| `currentVersion` | varchar(32) | nullable | 当前已发布版本（semver） |
| `status` | varchar(16) | default "draft" | — |
| `applicationId` | uuid | nullable | 关联应用（可选——声明式 SOP 的验收锚点未必挂在某个应用上） |
| `frontMatterJson` | jsonb | nullable | 解析后的 front-matter（**机器读的契约**） |
| `bodyMarkdown` | text | nullable | — |
| `createdBy` | varchar(128) | — | 创建者：`agent:<sessionId>` 或 `user:<id>`（审计与定责用） |
| `createdAt` | timestamptz | — | — |
| `updatedAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_sops_status_updatedAt`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-media](agent-media.md) · [sop-assignment](sop-assignment.md) · [sop-clarification](sop-clarification.md) · [sop-version](sop-version.md)
