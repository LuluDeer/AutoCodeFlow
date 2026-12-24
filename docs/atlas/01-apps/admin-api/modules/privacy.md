# privacy 模块 — 数据合规导出与删除（Privacy Requests）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/privacy

## 职责与权限边界

员工数据导出与匿名化删除的申请、双人审批与执行留痕。本人可申请导出；**erasure 只有 ADMIN 可发起**，且必须由另一名管理员审批（自批 403），执行前请求体须带确认串 `ERASE <subjectUserId>`。同一数据主体同时只允许一条未结请求（部分唯一索引，重复 409）。审计只保留事实、不改写历史行。

## 端点（前缀 /privacy-requests）

| 方法 | 路径 | 状态码 | 说明 |
|---|---|---:|---|
| GET | `/` | 200 | 本人请求或 ADMIN 全量（status / type 过滤与分页） |
| POST | `/` | 201 | 发起请求；export 本人可申请，erasure 仅 ADMIN + confirm 串 |
| GET | `/:id` | 200 | 详情（含导出快照 / 删除摘要），本人或 ADMIN，越权 404 |
| POST | `/:id/approve` | 200 | ADMIN；erasure 审批人不得是发起人 |
| POST | `/:id/reject` | 200 | ADMIN；仅 pending 可驳 |
| POST | `/:id/execute` | 200 | 仅 approved；export 生成 JSON 快照，erasure 事务内匿名化 |
| GET | `/:id/download` | 200 | export 且 completed，返回 `application/json` 附件 |

## 数据表、错误码与审计

- 迁移 `1790000000302-CreatePrivacyRequests`：表 `privacy_requests`（`subjectUserId`、`requestedByUserId`、`type`、`status`、`reason`、`result` jsonb、`approvedByUserId`、`approvedAt`、`completedAt`、`errorMessage`），索引 `(subjectUserId, createdAt)`、`(status)`，部分唯一索引 `uq_privacy_requests_active_subject`（同一主体仅一条 pending / approved / processing），三条 CHECK（type / status / `pg_column_size(result) <= 5MB`）；down 逆序回收。**未改 users 表**。
- 错误码 8 个：`PRIVACY_NOT_FOUND`(404) / `FORBIDDEN`(403) / `DUPLICATE_PENDING`(409) / `INVALID_STATE`(409) / `CONFIRM_MISMATCH`(400) / `SELF_APPROVAL`(403) / `EXPORT_TOO_LARGE`(413) / `EXECUTE_FAILED`(500)。
- 审计：`privacy.request.create` / `.approve` / `.reject` / `.execute`，`@Optional()` fail-open。

## Web 入口与验收

- 页面 `/privacy`：请求列表、创建导出、管理员审批与执行、下载，i18n 单元 `privacy`。
- 验收：service spec 9/9（双人审批、confirm 400、重复 pending 409、导出白名单、erasure 范围）。

## 已知边界

- `users` 当前只有 email / username；erasure 用 `information_schema` 探测 displayName / phone / avatar，存在才置空，email 恒重写为 `anonymized-<id>@anonymized.invalid` 并保留 id。
- 审计事实不改写（`audit_logs` 有 append-only 触发器），摘要只记 `auditRowsRetained` 计数。
- 导出各分区限 500 行、单条字符串截断 2000 字符，总量上限 5MB，超限收缩并置 `meta.truncated`。
