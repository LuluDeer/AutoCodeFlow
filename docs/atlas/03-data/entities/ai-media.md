# AiMedia 实体（`ai_media` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/ai/entities/ai-media.entity.ts`

## 所属模块与源文件

- 模块：ai（`apps/admin-api/src/modules/ai/entities/`）
- 源文件：`apps/admin-api/src/modules/ai/entities/ai-media.entity.ts`

## 表名

`ai_media`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `name` | varchar(128) | — | 原始文件名（**已过安全字符闸** |
| `mime` | varchar(128) | nullable | — |
| `sizeBytes` | int | — | — |
| `storedPath` | varchar(512) | — | 相对 `uploads/ai-media` 的路径（绝不存绝对路径——换部署目录即失效） |
| `uploadedBy` | varchar(128) | — | `user:<id>` 形态（谁会看到这段视频是审计问题） |
| `createdAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_ai_media_createdAt`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[ai-sop-session](ai-sop-session.md)
