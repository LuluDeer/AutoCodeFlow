# AiSopSession 实体（`ai_sop_sessions` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/ai/entities/ai-sop-session.entity.ts`

## 所属模块与源文件

- 模块：ai（`apps/admin-api/src/modules/ai/entities/`）
- 源文件：`apps/admin-api/src/modules/ai/entities/ai-sop-session.entity.ts`

## 表名

`ai_sop_sessions`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `status` | varchar(16) | default "active" | active（还在对话）/ drafted（已出稿）/ saved（已保存为 SOP 草稿） |
| `messagesJson` | jsonb | nullable | SopSessionMessage[]（见 ai-sop-session.protocol.ts） |
| `mediaJson` | jsonb | nullable | SopSessionMediaRef[]：本会话挂的所有视频（≤ MAX_SESSION_VIDEOS） |
| `draftJson` | jsonb | nullable | `SopSessionDraft` \| null：最近一次产出的草稿 |
| `provider` | varchar(64) | nullable | 指定使用的 provider id（空 = 走 ai.routes.video） |
| `questionsAsked` | int | default 0 | 已追问次数（硬闸输入 |
| `turnLockedAt` | timestamptz | nullable | 回合锁：非空 = 有 worker 正在跑这一轮（>5 分钟视为陈旧锁，可被抢占） |
| `createdBy` | varchar(128) | — | — |
| `createdAt` | timestamptz | — | — |
| `updatedAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_ai_sop_sessions_createdAt`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[ai-media](ai-media.md)
