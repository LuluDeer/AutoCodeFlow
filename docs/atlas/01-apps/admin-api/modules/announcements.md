# announcements 模块 — 公司公告与已读回执

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/announcements

## 职责与权限边界

公司公告与已读回执（受众 all/role/project 定向、未读计数与已读回执；`/announcements`）

写端点按当前 JWT 用户 / 创建者 / ADMIN 收口；审计走 `@Optional()` `AuditService`，fail-open。

## 数据表、错误码与审计

- 迁移见 `apps/admin-api/src/migrations/`（R44 Wave 7）。
- 错误码分片：`apps/admin-api/src/common/errors/catalog/announcements-codes.ts`。
- 审计 action 见 `docs/atlas/01-apps/admin-api/modules/audit.md`「谁在写审计」表；resource 为对应域机器码。

## Web 入口与验收

- 页面见 `apps/admin-web/src/pages/announcements/`，i18n 单元按页面目录注册。
- 验收：service 单测（内存替身）+ 共享守卫；未达浏览器真机。
