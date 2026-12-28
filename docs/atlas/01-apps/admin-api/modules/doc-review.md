# doc-review 模块 — 知识库文档复审（Document Review）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/doc-review

## 职责与权限边界

给知识库文档指定负责人与复审到期日，到期提醒、逾期看板与延后，避免文档腐烂。非 ADMIN 只能看到自己负责的复审记录；改期/复审/延后均校验「负责人本人或 ADMIN」并落 `kb-doc-review:write` 属主证据（三个端点声明 `scope="ownership"`）。

## 端点（前缀 `/kb-doc-reviews`）

| 方法 | 路径 | 状态码 | 说明 |
|---|---|---:|---|
| GET | `/?status&mine&overdue` | 200 | 分页列表；非 ADMIN 只看本人负责 |
| GET | `/stats` | 200 | ADMIN：due / overdue / reviewed 计数 |
| POST | `/ensure` | 200 | ADMIN：为缺失复审记录的文档批量建记录（默认 90 天，返回 created / skipped） |
| PATCH | `/:id` | 200 | 改 dueAt / owner / notes（负责人或 ADMIN） |
| POST | `/:id/review` | 200 | 标记已复审并推进下一周期 |
| POST | `/:id/snooze` | 200 | 延后 1–90 天 |

## 数据表、错误码与审计

- 迁移 `1790000000301-CreateKbDocReviews`：表 `kb_doc_reviews`（`docId` 唯一、`ownerUserId`、`dueAt`、`status`、`lastReviewedAt`、`lastNotifiedAt`、`notes`），索引 `(ownerUserId, dueAt)`、`(status, dueAt)`，CHECK 限定状态值域；唯一索引保证一文档一条复审记录（`ensure` 冲突即跳过，幂等）。
- 错误码 5 个：`DOC_REVIEW_NOT_FOUND`(404) / `FORBIDDEN`(403) / `INVALID_STATE`(409) / `INVALID_DAYS`(400) / `DOC_MISSING`(400)。
- 审计：`doc_review.ensure` / `.update` / `.review` / `.snooze`，fail-open。
- 定时提醒：每天 09:00 `@Cron` + `LeaderGateService` + `guardedCron`，对到期且 7 天未提醒的记录通知负责人并刷新 `lastNotifiedAt`。

## Web 入口与验收

- 页面 `/doc-review`：统计卡、待复审/逾期列表、复审与延后操作、负责人筛选，i18n 单元 `docReview`。
- 验收：service spec 覆盖 review 推进 dueAt、snooze 边界、非 owner 403、ensure 幂等（内存替身级）。
