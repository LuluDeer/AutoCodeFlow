# my-todo 模块 — 我的待办聚合与凭据临期提醒（My To-Do）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/my-todo

## 职责与权限边界

按当前登录用户聚合多源个人待办（审批、内部委派、工作项、临期凭据、订阅死信及可探测的移交确认单），只认 `@CurrentUser()` 身份，不接受外部传入 `userId` 越权查询。`/me/todo` 已纳入 `jwt-auth.guard.ts` 的 `JWT_ONLY_API_KEY_PATHS`（`acf_` API Key 一律 401）。凭据临期提醒手动触发端点限 `ADMIN`。

## 端点

- GET `/me/todo?kind=&limit=&offset=&page=` — 聚合本人待办（严重度权重与到期时间排序，支持分类过滤与分页；单源异常隔离降级到 `degradedSources`）
- POST `/me/todo/credential-reminders/run` — 手动触发凭据临期提醒扫描（`ADMIN`，支持 `dryRun` 预览不写库）

## 数据表与一致性

- 迁移 `1790000000283-CreateMyTodoReminders`：表 `my_todo_reminders`，唯一约束 `("credentialId", "expiresAt", "remindedOn")` 保证同一凭据同一到期日每天最多提醒一次；down 逆序先 DROP INDEX 后 DROP TABLE。
- 每日 08:30 定时扫描经 LeaderGate 门禁与异常闸，账本原生 `INSERT ... ON CONFLICT DO NOTHING` 原子认领后写站内通知（kind=`my_todo.credential.expiring`）。
- 真 PG 隔离库 `autoflow_w4_todo` 实测 ACL 隔离、凭据分档、dryRun 零写库与顺序/并发去重 3 场景通过。

## Web 入口与验收说明

- 前端页面：`apps/admin-web/src/pages/my-todo/MyTodoPage.tsx`（路由 `/me/todo`，i18n 单元 `myTodo`）。
- 最高验收级别第 3 级（真实 PG + 真 Nest/TypeORM DI 副作用断言），未做真实浏览器点击路径验证。
