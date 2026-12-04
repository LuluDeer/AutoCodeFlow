# SopClarification 实体（`sop_clarifications` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/sop/entities/sop-clarification.entity.ts`

## 所属模块与源文件

- 模块：sop（`apps/admin-api/src/modules/sop/entities/`）
- 源文件：`apps/admin-api/src/modules/sop/entities/sop-clarification.entity.ts`

## 表名

`sop_clarifications`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `clientClarificationId` | varchar(64) | nullable | 执行器生成的幂等键（UUID） |
| `assignmentId` | uuid | — | — |
| `round` | int | — | 澄清轮次（1 起 |
| `question` | text | — | 执行器的疑问（不可信——入库前长度钳位 + 脱敏） |
| `questionContextJson` | jsonb | nullable | 疑问发生时的上下文（当前步骤、已尝试动作——同样不可信） |
| `answer` | text | nullable | 中台 Agent（或人）的回复 |
| `resolution` | varchar(32) | nullable | 处置结果 |
| `newSopVersion` | varchar(32) | nullable | 若 sop_amended，记录发的新版本 |
| `mediaRefsJson` | jsonb | nullable | 视频/截图引用（多模态入口，04 §5） |
| `reviewSessionId` | uuid | nullable | 处理本次澄清的 sop_review 会话（因果链） |
| `createdAt` | timestamptz | — | — |
| `updatedAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_sop_clarifications_assignmentId_round`
- `uq_sop_clarifications_clientId`
- `idx_sop_clarifications_pending`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-media](agent-media.md) · [sop-assignment](sop-assignment.md) · [sop-version](sop-version.md) · [sop](sop.md)
