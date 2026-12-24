# notification-prefs 模块 — 个人通知免打扰与每日摘要（Notification Prefs）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/notification-prefs

## 职责与权限边界

全部端点只认 `@CurrentUser().id` 读写本人偏好，不接受外部 userId 参数；`/notification-prefs` 已加入 `JWT_ONLY_API_KEY_PATHS`。未配置偏好的用户保持既有行为零变化。

## 端点

- GET/PUT/PATCH /notification-prefs/me — 查询与更新本人免打扰/摘要偏好
- POST /notification-prefs/me/clear-manual-dnd — 清除手动 `dndUntil` 立即恢复提醒

## 数据表与一致性

- 迁移 `1790000000280-CreateNotificationUserPrefs`：`notification_user_prefs`（`userId` 唯一）与 `notification_deferred_items`（未汇总缓冲项）。
- 摘要任务每分钟经 LeaderGate 门禁扫描到期用户，发送成功后按缓冲行 id 条件更新 `digestedAt` 防重复汇总；重跑 0 新增。另暴露 `isPushAllowed(userId, severity)` 供外部推送方查询放行策略（外部渠道扇出侧查询接线为后续可选深化项）。

## Web 入口与验收说明

- 前端面板：`apps/admin-web/src/pages/notification-prefs/NotificationPrefsPanel.tsx`。
- 最高验收级别第 3 级（真 PG 隔离库 `autoflow_w3_notify` 验证缓冲/汇总/重跑与跨用户隔离）；既有 user-notification 15 条单测零改动通过。