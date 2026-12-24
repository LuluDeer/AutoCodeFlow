# approval-delegation 模块 — 审批外出委托（Approval Delegation）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/approval-delegation

## 职责与权限边界

审批人外出/休假期间把待办委托给同事，并按周期提醒受托人。所有读写按「委托人本人或 ADMIN」收口，越权改/删一律 404（不暴露存在性），跨人查询 effective 返回 403。控制器类级 `JwtAuthGuard`，`approval-delegations` 已列入 `jwt-auth.guard.ts` 的 `JWT_ONLY_API_KEY_PATHS`；写端点声明 `@WriteGuard("approval-delegation", { scope: "authenticated" })`，归属校验在 service 内完成。委托只是登记与提醒，**不改写审批路由**。

## 端点（前缀 `/approval-delegations`）

| 方法 | 路径 | 状态码 | 响应 DTO | 说明 |
|---|---|---:|---|---|
| GET | `/mine` | 200 | `ApprovalDelegationMineDto` | 当前用户给出与收到的委托（`given` / `received`） |
| GET | `/effective?userId&source&at` | 200 | `ApprovalDelegationEffectiveDto` | 命中的有效委托，多命中取 `startsAt` 最新并回 `matchedCount` |
| POST | `/` | 201 | `ApprovalDelegationViewDto` | 创建；普通用户 delegator 强制为本人，ADMIN 可代建；时间窗重叠 409 |
| PATCH | `/:id` | 200 | `ApprovalDelegationViewDto` | 仅委托人本人或 ADMIN |
| DELETE | `/:id` | 204 | 无响应体 | 仅委托人本人或 ADMIN |
| POST | `/:id/notify` | 200 | `ApprovalDelegationViewDto` | 手动提醒受托人，成功才刷新 `lastNotifiedAt` |

## 数据表、错误码与审计

- 迁移 `1790000000295-CreateApprovalDelegations`：表 `approval_delegations`（`delegatorUserId`、`delegateUserId`、`sourceScope`、`startsAt`、`endsAt`、`enabled`、`lastNotifiedAt`），索引 `(delegateUserId, startsAt, endsAt)` 与 `(delegatorUserId)`，三条 CHECK（来源值域 / `endsAt > startsAt` / 不得委托给自己）；down 逆序拆索引与约束后拆表。
- 错误码 6 个进 `catalog/approval-delegation-codes.ts`：`APPROVAL_DELEGATION_NOT_FOUND`(404) / `FORBIDDEN`(403) / `WINDOW_INVALID`(400) / `OVERLAP`(409) / `SELF_DELEGATION`(400) / `USER_INVALID`(400)。
- 审计：`approval_delegation.create` / `.update` / `.delete` / `.notify`（另定时扫描记 `.reminder`），`@Optional()` 注入 + fail-open。
- 定时提醒：`@Cron` 每 10 分钟，`LeaderGateService` + `guardedCron`，同一委托 6 小时节流（`lastNotifiedAt` 为唯一锚点），通知失败只 warn。

## Web 入口与验收

- 页面 `/approval-delegations`（`apps/admin-web/src/pages/approval-delegations/`），i18n 单元 `approvalDelegations`。
- 验收（切片自测）：service spec 10/10，覆盖时间窗非法、自委托、重叠/首尾相接、代建越权、停用账号、非本人改删 404、effective 取最新、提醒节流。**未跑真 PG 与浏览器路径**。
