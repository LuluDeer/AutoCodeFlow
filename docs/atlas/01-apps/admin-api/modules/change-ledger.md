# change-ledger 模块 — 资产变更时间线与白名单回滚（Change Ledger）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/change-ledger

## 职责与权限边界

自动采集知识库文档（`POST/PATCH /kb-docs`）与系统配置（`PUT /config`、`POST /config/batch`、`DELETE /config/:key`）变更的脱敏前后快照与字段级 diff，并提供白名单资产的安全回滚。回滚仅限管理员（`@Roles(ADMIN)`），拒绝敏感凭据键，做当前值漂移比对与条件更新原子抢占（防并发二次回滚），回滚本身落一条 rollback 账本行留痕并写审计。非管理员查询时不可见 `system_config` 类条目。路径 `change-ledger` 已纳入 `JWT_ONLY_API_KEY_PATHS`。

## 端点

- GET `/change-ledger`、GET `/change-ledger/:id`、GET `/change-ledger/asset/:assetType/:assetId` — 账本列表、详情与单资产时间线
- POST `/change-ledger/:id/rollback`（JWT+ADMIN）— 对目标条目执行白名单回滚（支持显式允许覆盖漂移选项）

## 数据表与一致性

- 迁移 `1790000000289-CreateChangeLedgerEntries`：表 `change_ledger_entries`，部分唯一索引 `uq_change_ledger_rollback_of`（`rollbackOfId` 非空唯一）库级防二次回滚；up/down 对称。
- 采集拦截器在本模块内以 `APP_INTERCEPTOR` 注册：仅匹配上述写路径、跳过 `/change-ledger` 自身，业务失败不记账，拦截器内部异常仅 warn 不阻断主请求。
- 敏感字段值脱敏落库（`***`）但保留变化事实；回滚走 KB 公开 `update` 与 `SystemConfigService` 公开 `upsert`。
- 真 PG 隔离库 `autoflow_w4_change` 实测 4 场景通过（含并发双回滚恰好 1 成功 1 拒绝、漂移拦截与敏感键拒绝）；后端单测 25 例通过。业务错误码为 `change_ledger.*` 小写点分字面量，由模块内异常类自包含渲染。

## Web 入口与验收说明

- 前端面板：`apps/admin-web/src/pages/change-ledger/ChangeLedgerPanel.tsx`（独立路由 `/change-ledger`，可选 `assetType`/`assetId` props 也可嵌入详情；i18n 单元 `changeLedger`）。
- 审计 action `change_ledger.rollback`（resource `change-ledger`）已登记标签与 audit.md；最高验收级别第 3 级，HTTP 级采集链路与浏览器点击未端到端验证。
