# 站内通知中心 v1 · 授权申请结果主动送达（R359 切片任务书）

> 状态：契约冻结（2026-12-11）· 目标分支 `develop` · 上游：
> [employee-grant-request-v1.md](employee-grant-request-v1.md)（R347 申请闭环）、
> [digital-employee-program.md](digital-employee-program.md) Phase 1/2 运营可观测
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G21）

**业务用户提交员工授权申请后只能反复刷新「我的申请」才知道 ADMIN 是否批准/拒绝。本轮补站内通知中心 v1：ADMIN 批准/拒绝申请时给申请人写一条 user notification；顶栏铃铛显示未读气泡，点开查看并标记已读。通知写入 best-effort，失败不影响审批事务；通知不是授权/审计的替代品。**

一句话验收：
**① ADMIN 批准/拒绝用户 A 的申请后，A 的 `user_notification` 新增 1 行正确 kind/payload，未读计数 +1；审批事务/审计不变；**
**② A 打开铃铛看到通知，点单条/全部已读后计数归零；他人无法读取/标记 A 的通知；**
**③ 通知服务失败（注入缺失/抛错）不得回滚 approve/reject；**
**④ 真 PG + 真栈双视口；反假绿转红。**

---

## 1. 现状

R347 申请状态可读但无推送；R354 撤销、R350 批量审批同样无通知。既有 `modules/notification` 是 webhook/channel 配置，不是用户收件箱；本轮新增独立收件箱，不改 channel。

---

## 2. 冻结契约

### 2.1 后端

**A-1 迁移 227 `CreateUserNotification`**：
- `id uuid PK`、`user_id int NOT NULL → users(id) ON DELETE CASCADE`、`kind varchar(64) NOT NULL`、`payload jsonb NOT NULL DEFAULT '{}'::jsonb`、`read_at timestamptz NULL`、`created_at timestamptz NOT NULL DEFAULT now()`。
- CHECK `jsonb_typeof(payload)='object'`；索引 `(user_id, read_at, created_at DESC)`。
- 实体 `user-notification.entity.ts`；`UserNotificationModule` 注册/导出 service；down 逆序。

**A-2 收件箱 API（`UserNotificationController`，JWT 当前用户）**：
- `GET /user-notifications?page&pageSize`：当前用户通知，createdAt DESC，分页 20/100；行 `{id,kind,payload,readAt,createdAt}`；不泄露 `userId` 以外的行。
- `GET /user-notifications/unread-count`：`{count}`（read_at IS NULL）。
- `POST /user-notifications/:id/read`：仅本人 404 `NOTIFICATION_NOT_FOUND`；幂等（已读直接返回 readAt）。
- `POST /user-notifications/read-all`：`{updated:number}`；仅本人行。

**A-3 写入触发（仅授权申请结果，v1）**：
- `EmployeeGrantRequestService.approve/reject` 成功提交并写审计后，best-effort 调 `UserNotificationService.create`：
  - kind=`employee.grant.request.approved` / `employee.grant.request.rejected`；
  - userId=申请人的 `request.userId`；
  - payload `{requestId,employeeId,grantId?,note?,decidedBy}`；
  - service/controller 不返回通知结果；通知失败只 warn。
- 批准/拒绝正文由前端按 kind + payload 本地化；DB 不存中英文正文。

**A-4 单测/文档**：收件箱 CRUD/分页/归属/幂等/未读数；审批写入 kind/payload；通知失败不影响审批；错误码/REST/审计（本切片无新审计 action）；PLAN-CLAIMS（迁移 227）；生成链。

### 2.2 前端

- `api/userNotifications.ts` 新模块（生成 schema 派生）：`listUserNotifications` / `getUnreadCount` / `markNotificationRead` / `markAllNotificationsRead`。
- 新 `NotificationBell.tsx`：放在 `MainLayout` 顶栏用户下拉前；Badge 未读数；Dropdown 最近 10 条，显示本地化标题/时间/`payload.employeeName??employeeId`，点击单条标记已读并跳转（可选），「全部已读」；空态/加载/错误；无登录不请求。
- i18n `shell.notification.*` 与 kind 文案 `shell.notification.kind.employee_grant_request_approved/rejected` 成对。
- 测试：铃铛计数、打开列表、单条/全部已读、错误态、他人不可见由 API 权限保证。

### 2.3 真 PG（第 3 级）

新增 `apps/admin-api/test/notification-inbox-real-pg.e2e-spec.ts`（独立 schema `ntin_${RUN}`，迁移 209/210/211/215/217/222/227）：
- C1 申请→ADMIN approve→A 收件箱 1 行 kind/payload、unread=1；reject 同理；grant/审计不变。
- C2 同员工别名/多用户隔离：B 收件箱不含 A 通知；B 标记 A 通知 404/零影响；A 单条/全部已读后 count=0 且幂等。
- C3 通知写入失败（可选注入故障）不回滚审批；分页/非法 id；无登录 401。
- 反假绿：① approve/reject 不写通知 ⇒ C1 行断言红；② 收件箱查询不去 user_id ⇒ C2 串用户红；逐字还原。

### 2.4 真栈浏览器 L4

新增 `apps/admin-web/e2e/notification-inbox-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.notification-inbox.config.ts`（API 3124 / web 5191，真 dist+PG/Redis+Chromium）：
- 用户 A 真 UI 申请；ADMIN 真 UI 批准；A 顶栏铃铛 unread=1 → 打开看到「授权已批准」→ 点已读 count=0；截图。
- 双视口 desktop/narrow；截图 ≤6 + evidence；反假绿把 UI 标记已读改本地隐藏不调 API → 刷新计数仍 1 断言红，还原后 2 passed。

---

## 3. 文件边界

**A（后端核心 + 写入触发）**：新迁移 227、`notification/entities/user-notification.entity.ts`、`user-notification/user-notification.service.ts`、`user-notification.controller.ts`、`user-notification.module.ts`、`dto/user-notification.dto.ts`、改 `common/errors/catalog/*`、`employee/employee-grant-request.service.ts`、`employee.module.ts`、相关 `__tests__`、`docs/atlas/**`、`docs/PLAN-CLAIMS.md`、生成物。**不得改**前端源码、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、size 基线。

**B（前端铃铛）**：新 `src/api/userNotifications.ts`、`src/components/layout/NotificationBell.tsx`（或 components 下）、`src/layouts/MainLayout.tsx`、`src/locales/groups/shell.{zh,en}.ts`（或新增 notification 单元）、`src/__tests__/notification-bell.test.tsx`。**不得改**生成物、e2e、`apps/admin-api/**`。

**C（真 PG）**：新 `apps/admin-api/test/notification-inbox-real-pg.e2e-spec.ts` + `artifacts/verification/notification-inbox-v1/patch/**`；不改 `src/**`。

**D（浏览器）**：新 `apps/admin-web/e2e/notification-inbox-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.notification-inbox.config.ts` + `artifacts/verification/notification-inbox-v1/browser/**`；不改 `src/**`。

---

## 4. 验证矩阵

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级单测 + 迁移/API/生成链 | 收件箱归属/分页/已读/写入触发/失败降级；`check:migrations`、`check:api-reference` 绿 |
| B | 第 2 级组件单测 | 铃铛计数/列表/已读/错误态 |
| C | 第 3 级真 PG | C1–C3 + 反假绿 |
| D | 第 4 级真栈 | UI 申请→批准→铃铛→已读；双视口 + 反假绿 |

---

## 5. 非目标

1. v1 只通知授权申请批准/拒绝，不通知 memory promotion/run completion；预留 kind 扩展。
2. 不做邮件/短信/企微推送（既有 channel 不变）；不做通知偏好/免打扰。
3. 不做通知正文多语言入库；payload 只含机器字段，前端翻译。
4. 不做删除通知/归档（仅标记已读）。
5. 仅 Chromium；不证明真实 LLM。

---

## 6. 汇报格式

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
