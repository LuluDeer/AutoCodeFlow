# AgentMedia 实体（`agent_media` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/sop/entities/agent-media.entity.ts`

## 所属模块与源文件

- 模块：sop（`apps/admin-api/src/modules/sop/entities/`）
- 源文件：`apps/admin-api/src/modules/sop/entities/agent-media.entity.ts`

## 表名

`agent_media`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `assignmentId` | uuid | — | — |
| `name` | varchar(255) | — | 原始文件名（已过封闭字符集校验，不承担路径语义） |
| `mime` | varchar(128) | nullable | — |
| `sizeBytes` | int | — | — |
| `storedPath` | varchar(512) | — | 盘上路径（相对存储根 |
| `uploadedBy` | varchar(128) | — | — |
| `createdAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_agent_media_assignmentId`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[sop-assignment](sop-assignment.md) · [sop-clarification](sop-clarification.md) · [sop-version](sop-version.md) · [sop](sop.md)
