# Capability 实体（`capabilities` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-23 · 对应代码: `apps/admin-api/src/modules/capability/entities/capability.entity.ts`

## 所属模块与源文件

- 模块：capability（`apps/admin-api/src/modules/capability/entities/`）
- 源文件：`apps/admin-api/src/modules/capability/entities/capability.entity.ts`

## 表名

`capabilities`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `key` | varchar(128) | unique | 稳定标识：`browser` / `filesystem` / 能力域 |
| `kind` | varchar(24) | — | 能力类型：`skill` \| `mcp` \| `agent` \| `provider` \| `template` |
| `label` | varchar(128) | — | — |
| `description` | text | nullable | — |
| `version` | varchar(32) | default "1.0.0" | — |
| `source` | jsonb | default `{type:"builtin"}` | N25 八源闭包 `{ type, ref? }`，`type` ∈ `builtin` / `registry` / `git` / `folder` / `npm` / `github` / `server` / `mcp:`（闭包唯一事实源是 `source-policy.ts` 的 `SUPPORTED_SOURCE_TYPES`） |
| `visibility` | varchar(16) | default `"private"` | 可见性：`global` \| `project` \| `private` |
| `scope` | jsonb | default `{mode:"supervised",guidance:"L2"}` | 授权口径 `{ mode: managed \| supervised \| self_service, guidance: L1 \| L2 \| L3 }`（列名是 `scope`，不是 `type`） |
| `manifest` | jsonb | NOT NULL | 能力声明，**封闭键集合**（`capability.service.ts` 的 `ALLOWED_MANIFEST_KEYS`），形态随 `kind` 变化，写入前经 service 确定性校验 |
| `contentHash` | varchar(64) | nullable | R38 内容指纹：`sha256(stableStringify({manifest, scope, source}))`（64 位小写 hex）。**服务端派生列**（create/update 现算，客户端直传 400）；NULL 只出现在迁移回填前的历史行与绕过 service 的裸 SQL 种子行，读面用 `contentHashOf` 按同一纯函数现算兜底。口径唯一事实源：`capability-content-hash.ts`（复用 `sop-frontmatter.ts` 的 `stableStringify`） |
| `enabled` | boolean | default true | — |
| `createdBy` | varchar(64) | nullable | 创建人身份键（`user:<id>\|<username>`）；NULL = 系统/迁移写入 |
| `owner` | varchar(128) | nullable | N16：发布者身份键 |
| `backer` | varchar(128) | nullable | N16：部门/角色背书（非个人） |
| `versionPin` | varchar(64) | nullable | N16：钉死版本（语义化版本或 hash） |
| `attestation` | jsonb | nullable | N16：发布背书声明 `{signer, at?, scope?}` |
| `createdAt` | timestamptz | — | — |
| `updatedAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_capabilities_kind`
- `idx_capabilities_visibility`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
