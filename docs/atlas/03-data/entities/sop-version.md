# SopVersion 实体（`sop_versions` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/sop/entities/sop-version.entity.ts`

## 所属模块与源文件

- 模块：sop（`apps/admin-api/src/modules/sop/entities/`）
- 源文件：`apps/admin-api/src/modules/sop/entities/sop-version.entity.ts`

## 表名

`sop_versions`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `sopId` | uuid | — | — |
| `version` | varchar(32) | — | — |
| `frontMatterJson` | jsonb | — | 该版本的 front-matter 完整快照 |
| `bodyMarkdown` | text | — | 该版本的正文完整快照 |
| `changelog` | text | nullable | 本次变更说明（澄清修订时写「补充了什么」） |
| `contentHash` | varchar(64) | — | sha256(stable(frontMatter + body))——执行器侧「我执行的是哪份」的校验锚点 |
| `publishedBy` | varchar(128) | — | — |
| `t` | timestamptz | — | — |
| `createdAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_sop_versions_sopId_publishedAt`
- `uq_sop_versions_sopId_version`
- `idx_sop_versions_contentHash`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-media](agent-media.md) · [sop-assignment](sop-assignment.md) · [sop-clarification](sop-clarification.md) · [sop](sop.md)
