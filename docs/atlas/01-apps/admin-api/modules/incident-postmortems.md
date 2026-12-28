# incident-postmortems 模块 — 事故复盘与行动项

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-25 · 对应代码: apps/admin-api/src/modules/incident-postmortems

## 职责与权限边界

结构化复盘：标题 / 等级（sev1–sev3）/ 状态（draft→review→published）、摘要、时间线、根因（含机制与安全网失效）、新增护栏、关联任务与行动项（owner / dueAt / 状态）。非 ADMIN 仅见已发布；写面为 ADMIN 或当前值班人员。行动项不新建任务系统，只挂既有 `linkedTaskId`。

## 数据表、错误码与审计

- 迁移 `1790000000333-CreateIncidentPostmortems`：`incident_postmortems`。
- 错误码分片 `incident-postmortem-codes.ts`（`INCIDENT_POSTMORTEM_*`）。
- 审计 `incident_postmortem.create` / `update` / `publish` / `action_item_add` / `action_item_update`，resource `incident_postmortem`。

## Web 入口与验收

- 页面 `/incident-postmortems`，i18n 单元 `incidentPostmortems`。
- 验收：单测 + 静态守卫；真 PG 与浏览器按后续轮次补强。
