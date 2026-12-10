# 记忆升格结果通知 v1 · 审批结果主动送达（R360 切片任务书）

> 状态：契约冻结（2026-12-11）· 目标分支 `develop` · 上游：
> [team-memory-promotion-v1.md](team-memory-promotion-v1.md)（R355 升格审批）、
> [notification-inbox-v1.md](notification-inbox-v1.md)（R359 收件箱）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G22）

**R359 的通知中心只覆盖员工授权申请批准/拒绝；R355 的私人记忆升格仍要申请人反复查看申请状态。本轮复用同一收件箱：ADMIN 批准/拒绝记忆升格时给申请人写一条用户通知，顶栏铃铛新增两种 kind 的本地化标题；通知失败不回滚审批。**

一句话验收：
**① 用户提交升格申请 → ADMIN 批准/拒绝 → 申请人收件箱新增 1 行，kind/payload 正确、unread +1；**
**② 铃铛显示「记忆升格已批准/已拒绝」并可标记已读；他人通知不可见；**
**③ 通知写入失败不影响升格审批事务与审计；**
**④ 真 PG + 真栈双视口；反假绿转红。**

---

## 1. 现状

`UserNotificationService` 与 `/user-notifications` 已存在；`NotificationBell` 目前只识别两种 grant request kind，其余显示「新通知」。`MemoryPromotionService.approve/reject` 已写审计但不写通知。本轮只补这两处，无迁移/无新端点。

---

## 2. 冻结契约

### 2.1 后端

- `MemoryPromotionService` 注入**可选** `UserNotificationService`（放末尾，保持既有 DI 可降级）；`UserNotificationModule` 标 `@Global()`（AppModule 已注册），**不**在 `MemoryModule` 显式 import，避免 standalone 记忆 e2e 的有限实体装配因 UserNotification 实体/表缺失而编译失败；standalone 场景下通知服务为 null 即降级。
- `approve` 成功并写 `employee.memory.promote` 审计后，best-effort：
  - kind `employee.memory.promotion.approved`
  - payload `{requestId,employeeId,memoryId,promotedMemoryId,note?,decidedBy}`
  - userId=申请人的 `request.requesterUserId`
- `reject` 成功并写 `employee.memory.promote_reject` 审计后，best-effort：
  - kind `employee.memory.promotion.rejected`
  - payload `{requestId,employeeId,memoryId,note?,decidedBy}`（无 promotedMemoryId）
- 通知失败只 warn，不影响审批/团队记忆行/审计；不新增表、错误码、端点。
- 单测：approve/reject 写通知 kind/payload/用户；通知失败不回滚；无通知服务时降级；不改变既有审计断言。

### 2.2 前端

- `NotificationBell.titleOfKind` 加两个静态分支：`shell.notification.kind.employee_memory_promotion_approved` / `..._rejected`；zh/en 成对：「记忆升格已批准」「记忆升格已拒绝」。
- 补/扩 `notification-bell.test.tsx` 两个 kind 的本地化标题；不改 API 层。
- 不新增路由/页面；不破坏 ADMIN 收件箱入口。

### 2.3 真 PG（第 3 级）

新增 `apps/admin-api/test/memory-promotion-notification-real-pg.e2e-spec.ts`（独立 schema `mpn_${RUN}`，复用 R355 夹具，迁移 209/210/211/213/215/217/225/227）：
- C1 用户申请升格 → ADMIN approve → 申请人收件箱 1 行 approved kind/payload、unread +1；team memory 行保留。
- C2 reject → rejected kind、无 promotedMemoryId、无 team 行；另一用户收件箱隔离。
- C3 通知服务失败注入 ⇒ approve/reject 仍 200，team 行/审计照常；分页/已读沿用 R359 不重复证明。
- 反假绿：approve/reject 不写通知 ⇒ C1/C2 行断言红；逐字还原 + diff-q 0 + sha256 一致后复跑。

### 2.4 真栈浏览器 L4

新增 `apps/admin-web/e2e/memory-promotion-notification-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.memory-promotion-notification.config.ts`（API 3125 / web 5192，真 dist+PG/Redis+Chromium）：
- 用户 A 真 UI 写私人记忆 → 申请升格 → ADMIN 员工详情升格面板批准 → A 顶栏铃铛出现「记忆升格已批准」→ 已读 count=0；截图。
- 双视口 desktop/narrow；截图 ≤6 + evidence；反假绿 UI 已读改本地隐藏不调 API → 刷新计数仍 1 转红，还原 2 passed。

---

## 3. 文件边界

**A（后端）**：`apps/admin-api/src/modules/memory/memory-promotion.service.ts`、`memory.module.ts`、`__tests__/memory-promotion.service.spec.ts`（或新增通知 spec）、`docs/PLAN-CLAIMS.md`（R360 claim）。**不得改** UserNotificationService/Controller、前端源码（生成物除外）、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、size 基线、迁移；不 stage。

**B（前端）**：`apps/admin-web/src/components/layout/NotificationBell.tsx`、`src/locales/groups/shell.{zh,en}.ts`、`src/__tests__/notification-bell.test.tsx`。**不得改**生成物、e2e、`apps/admin-api/**`。

**C（真 PG）**：新增 `apps/admin-api/test/memory-promotion-notification-real-pg.e2e-spec.ts` + `artifacts/verification/memory-promotion-notification-v1/patch/**`；不改 `src/**`。

**D（浏览器）**：新增 `apps/admin-web/e2e/memory-promotion-notification-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.memory-promotion-notification.config.ts` + `artifacts/verification/memory-promotion-notification-v1/browser/**`；不改 `src/**`。

---

## 4. 验证矩阵

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级单测 | 两类 kind/payload/失败降级/审计不变 |
| B | 第 2 级组件单测 | 两种标题本地化 |
| C | 第 3 级真 PG | C1–C3 + 反假绿 |
| D | 第 4 级真栈 | UI 申请→批准→铃铛→已读；双视口 + 反假绿 |

---

## 5. 非目标

1. 不通知升格申请提交（只通知结果）；不做撤销/批量审批。
2. 不改 memory promotion 的状态机/审计/回收；通知 best-effort 不替代审计。
3. 不做真实邮件/IM；只复用站内收件箱。
4. 仅 Chromium；不证明真实 LLM。

---

## 6. 汇报格式

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
