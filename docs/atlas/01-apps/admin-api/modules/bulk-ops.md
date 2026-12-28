# bulk-ops 模块 — 批量操作（Bulk Ops）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/bulk-ops

## 职责与权限边界

提供工作项批量改派/改状态/改优先级/关闭、本人通知批量标已读、本人发起的待接收委派批量取消三组能力。仅认 JWT 当前用户身份（`bulk-ops` 已纳入 `JWT_ONLY_API_KEY_PATHS`），支持 `dryRun` 预览与逐项 ACL 部分失败明细（权限外或不存在条目进失败列表，不跨权查询）。控制器 3 个写端点声明 `@WriteGuard("bulk-ops", { scope: "authenticated" })`（非 ownership 运行时落证 scope，避免部分失败或全失败误报 500）。

## 端点

- POST `/bulk-ops/work-items` — 工作项批量操作（id 去重、上限 200）
- POST `/bulk-ops/notifications` — 本人通知批量标已读（按 `id IN(...) AND userId=当前用户` 条件更新）
- POST `/bulk-ops/delegations` — 委派批量取消（逐项复用 `EmployeeDelegationService.cancel`）

## 数据表与一致性

- 无新增表、无迁移（0 迁移切片）。非预览执行按「`id` 条件 + 权限/状态谓词」条件 UPDATE，以 `affected` 判定单项成败并汇总计数。
- 逐项失败码为本地字面量（`BULK_OPS_ITEM_NOT_FOUND`、`BULK_OPS_ITEM_FORBIDDEN`、`BULK_OPS_INVALID_STATE_TRANSITION`、`BULK_OPS_SLA_REQUIRED`、`BULK_OPS_MISSING_PARAM`、`BULK_OPS_DELEGATION_INVALID_STATE`）挂在响应 `results[].errorCode`，同时已并入全局 `ERROR_CATALOG`（`BULK_OPS_CODES` 分片，前端错误文案表 672 码）供多语言查询。
- 非预览执行写 3 类汇总审计 action（只记计数，不塞条目明细）；真 PG 隔离库 `autoflow_w4_bulk` 实测 4 场景（含 ACL 与 dryRun 不落库、审计计数落库）通过，后端单测 7 例通过。

## Web 入口与验收说明

- 前端页面：`apps/admin-web/src/pages/bulk-ops/BulkOpsPanel.tsx`（独立路由 `/bulk-ops`）与可嵌入列表工具条的 `BulkOpsToolbar.tsx`。
- 命令面板：`components/command-palette-sources/useExtraCommandPaletteItems.tsx` 已挂入 `CommandPalette` 的 `pageNavActions`（用 `shell` 单元词条并按 `to` 去重）。
- 草稿 hook：`hooks/useComposerDraft.ts`（6 例单测通过，作为通用可复用 hook 交付，未改双顶格基线的 `WorkbenchComposer`）。最高验收级别第 3 级。
