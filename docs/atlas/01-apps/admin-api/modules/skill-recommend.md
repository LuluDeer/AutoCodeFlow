# skill-recommend 模块 — 团队技能推荐与升级主动提醒（Skill Recommend）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/skill-recommend

## 职责与权限边界

端点走 JWT 登录鉴权（推荐/升级列表按 `@CurrentUser` 视角过滤本人已装/已藏与不可见技能；手动检查升级提醒尊重通知去重账本）。

## 端点

- GET /skill-recommend/recommendations — 团队技能推荐分页列表（含结构化 `reasonCode` 与聚合统计）
- GET /skill-recommend/upgrades — 当前用户已安装但落后于最新发布版本的技能列表
- POST /skill-recommend/upgrades/check — 立即执行升级提醒检查与去重投递

## 数据表与一致性

- 迁移 `1790000000279-CreateSkillRecommendDeliveries`：`skill_recommend_deliveries`，唯一键 `(userId, capabilityId, deliveredVersion, kind)` 保证同用户同技能同版本只提醒一次，版本再升级才允许再次提醒。
- 升级提醒经 `UserNotificationService` 真实落站内通知行；周期检查走 cron 异常闸与 LeaderGate 门禁。

## Web 入口与验收说明

- 前端面板：`apps/admin-web/src/pages/skill-recommend/SkillRecommendPanel.tsx`，已挂载为技能大厅 `/skill-hub` 的第 4 个 Tab「团队推荐」。
- 最高验收级别第 3 级（真 PG `autoflow_w3_notify` 验证聚合排除、同版本去重与新版再次提醒）。