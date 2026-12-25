# access-review 模块 — 数字员工授权复核

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/access-review

## 职责与权限边界

管理员按活动对 `employee_grant` 的生效授权做定期复核：草稿 → 启动快照 active 授权 → 逐项 keep/revoke（revoke 撤销授权）→ 完成/取消。全部端点仅 ADMIN。

## 数据表、错误码与审计

- 迁移 `1790000000320-CreateAccessReviewCampaigns`：表 `access_review_campaigns` / `access_review_items`。
- 错误码分片 `access-review-codes.ts`。
- 审计 `access_review.create` / `start` / `item_decided` / `complete` / `cancel`，resource `access_review`，fail-open。

## Web 入口与验收

- 页面 `/access-reviews`（仅 ADMIN），i18n 单元 `accessReviews`。
- 验收：service 单测 + 真 PG 进程内业务断言（见交接）。
