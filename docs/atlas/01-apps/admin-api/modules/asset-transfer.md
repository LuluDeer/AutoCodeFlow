# asset-transfer 模块 — 转岗/离职资产移交（Asset Transfers）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/asset-transfer

## 职责与权限边界

将员工/成员名下的白名单业务资产（4 类可移交资产，12 类私有资产明确排除）盘点为移交报告，经「预览 → 发起 → 接收人确认原子过户」流转。发起/预览限管理员或本人（service 强校验），确认/拒绝限接收人或 ADMIN，取消限发起人/原持有人/管理员；非相关第三人读详情拒绝。`@WriteGuard` 声明 `ownership` 且各写方法在权限通过后落 `asset-transfer:write` 证据。`/asset-transfers` 已纳入 `JWT_ONLY_API_KEY_PATHS`。

## 端点

- POST `/asset-transfers/preview` — 盘点原持有人名下可移交资产（不落库）
- POST `/asset-transfers` — 发起移交（生成 `pending_confirmation` 报告，确认前资产归属不变）
- POST `/asset-transfers/:id/confirm`、POST `/asset-transfers/:id/reject` — 接收人确认过户 / 拒绝取消
- POST `/asset-transfers/:id/cancel` — 发起人/原持有人/管理员取消
- GET `/asset-transfers`、GET `/asset-transfers/:id` — 分页记录与报告详情

## 数据表与一致性

- 迁移 `1790000000285-CreateAssetTransferReports`：表 `asset_transfer_reports`，部分唯一索引 `uq_asset_transfer_reports_pending_from` 限制同一原持有人至多一张进行中移交单。
- 确认在事务内按发起时快照逐项过户并做条件 CAS 更新；快照之后新增的资产不卷入本次移交；并发双确认或 confirm-vs-cancel 只有一个终态生效，失败整体回滚。
- 真 PG 隔离库 `autoflow_w4_transfer` 实测权限矩阵、并发双确认只过户一次、快照隔离与触发器注入失败回滚 6 场景通过。

## Web 入口与验收说明

- 前端页面：`apps/admin-web/src/pages/asset-transfers/AssetTransfersPage.tsx`（管理员路由 `/asset-transfers`，i18n 单元 `assetTransfers`）。
- 最高验收级别第 3 级（真实 PG 事务与并发集成断言），未做浏览器点击路径验证。
