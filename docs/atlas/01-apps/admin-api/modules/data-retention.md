# data-retention 模块 — 数据保留策略与法律保留

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-25 · 对应代码: apps/admin-api/src/modules/data-retention

## 职责与权限边界

管理员维护按数据类别的保留天数与启停；法律保留可按数据类/用户/任务/员工冻结清理；扫描端点支持 dry-run 预览删除与保全跳过计数。全部端点仅 ADMIN。

## 数据表、错误码与审计

- 迁移 `1790000000322-CreateDataRetentionPolicies` / `1790000000323-CreateLegalHolds`：`retention_policies` / `legal_holds`。
- 错误码分片 `data-retention-codes.ts`（`DATA_RETENTION_*`）。
- 审计 `data_retention.policy_update` / `hold_create` / `hold_release` / `sweep`，resource `data_retention`，fail-open；sweep detail 只记类别与计数。

## Web 入口与验收

- 页面 `/data-retention`（仅 ADMIN），i18n 单元 `dataRetention`。
- 验收：service 单测 + 静态守卫；真 PG 清理与保全阻断按后续轮次补强。
