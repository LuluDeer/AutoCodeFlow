# oncall 模块 — 值班表与告警路由升级（Oncall & Alert Routing）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/oncall

## 职责与权限边界

管理端点全部 ADMIN + JWT，且 `/oncall` 已纳入 `jwt-auth.guard.ts` 的 `JWT_ONLY_API_KEY_PATHS`（`acf_` API Key 一律 401）。告警路由不写审批/业务状态，只负责触达、去重、确认与升级记账。

## 端点

- GET/POST /oncall/schedules、GET/PATCH/DELETE /oncall/schedules/:id — 值班表 CRUD（轮换周期、时区、锚点、有序成员）
- GET /oncall/schedules/:id/overrides、POST /oncall/overrides — 覆盖窗口查询与新增（覆盖窗口优先于轮换）
- GET/POST /oncall/alert-rules、PATCH/DELETE /oncall/alert-rules/:id — 告警路由规则 CRUD（最低级别、来源前缀、目标渠道、冷却与升级分钟数）
- GET /oncall/current?scheduleId= — 查询当前值班人与下次轮换时间
- POST /oncall/alerts、POST /oncall/alerts/:id/ack — 触发告警路由与确认告警（条件 UPDATE CAS 防重复确认）

## 数据表与一致性

- 迁移 `1790000000276-CreateOncallAndAlertRoutes`：`oncall_schedules`、`oncall_members`、`oncall_overrides`、`alert_route_rules`、`alert_route_logs`（5 表，down 逆序对称 DROP）。
- 同 fingerprint 冷却窗口去重累加 `dedupCount` 不重复轰炸渠道；超时未 ack 由 leader 门禁 + 条件 UPDATE 原子认领扫描升级，已 ack 不升级；路由日志记录各渠道投递结果脱敏 JSONB。
- 真 PG 隔离库 `autoflow_w3_touch` 实测轮换/覆盖、去重、升级与确认阻断通过（9 场景合并验收），其余口径见 `docs/AGENT_HANDOFF.md`。

## Web 入口与验收说明

- 前端面板：`apps/admin-web/src/pages/oncall/OncallPage.tsx`（值班表/路由规则/告警处理分段）。
- 最高验收级别第 3 级（真实 PG + 真 Nest DI 持久化断言），未做外部真实钉钉/飞书群机器人投递验证。