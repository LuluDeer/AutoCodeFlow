# scim 模块 — SCIM 2.0 目录同步

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-25 · 对应代码: apps/admin-api/src/modules/scim

## 职责与权限边界

对外提供 SCIM 2.0 `/scim/v2` 用户与组端点：`@Public()` + `ScimTokenGuard` 校验 `scim_` Bearer 令牌（库内只存 SHA-256 摘要、恒定时间比对）；5 个写端点带 `@WriteGuard(scope:'token')`。`active=false` 触发用户停用与审计，管理员账号受保护。管理面 `/scim/admin/tokens` 仅 ADMIN，明文令牌只在创建响应一次性返回。

## 数据表、错误码与审计

- 迁移 `1790000000325-CreateScimTables` / `1790000000326-AddUsersExternalId`：`scim_tokens` / `scim_groups` 与 `users.externalId` 唯一索引。
- 错误码分片 `scim-codes.ts`（`SCIM_*`）。
- 审计 `scim.token_create` / `token_revoke` / `user_provisioned` / `user_deactivated` / `group_sync`，resource `scim_token` / `scim_user` / `scim_group`。

## Web 入口与验收

- 页面 `/scim`（仅 ADMIN），i18n 单元 `scim`。
- 验收：单测 + 守卫基线（补偿守卫、token 写端点清单）；真 PG 与 IdP 联调按后续轮次补强。
