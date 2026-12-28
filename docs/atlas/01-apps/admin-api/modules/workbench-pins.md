# workbench-pins 模块 — 个人跨对象置顶快捷入口（Workbench Pins）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/workbench-pins

## 职责与权限边界

登录用户把常用任务（`task`）、任务模板（`task_template`）与站内页面（`page`）固定为个人置顶快捷入口，按 `userId` 严格隔离（非本人条目读/删/改一律 404）。控制器类级 `JwtAuthGuard`，`workbench-pins` 已列入 `jwt-auth.guard.ts` 的 `JWT_ONLY_API_KEY_PATHS`；写端点使用 `@WriteGuard("workbench-pins", { scope: "authenticated" })` 并在 service 内按本人身份强校验。`page` 目标仅接受站内安全路径（禁 `javascript:` 等协议外跳），`task`/`task_template` 校验目标存在且当前用户可见。

## 端点（前缀 `/workbench-pins`）

| 方法 | 路径 | 状态码 | 响应 DTO | 说明 |
|---|---|---:|---|---|
| GET | `/workbench-pins` | 200 | `WorkbenchPinListDto` | 本人置顶列表（按 `sortOrder` 升序，`items`） |
| POST | `/workbench-pins` | 201 | `WorkbenchPinViewDto` | 新增置顶；重复目标幂等返回已有条目；每用户上限 30（`WORKBENCH_PIN_LIMIT_EXCEEDED` 409） |
| PUT | `/workbench-pins/order` | 200 | `WorkbenchPinOrderResultDto` | 批量重排（ids 集合须与当前全集一致且无重复），字面量路由先于 `:id` |
| DELETE | `/workbench-pins/:id` | 204 | 无响应体 | 删除本人置顶；非本人 404（`WORKBENCH_PIN_NOT_FOUND`） |

## 数据表、错误码与审计

- 迁移 `1790000000293-CreateWorkbenchPins`：表 `workbench_pins`（`userId`、`targetType`、`targetRef`、`title`、`sortOrder`），索引 `idx_workbench_pins_user_sort(userId, sortOrder)` 与唯一索引 `uq_workbench_pins_user_target(userId, targetType, targetRef)`；down 逆序 DROP INDEX → DROP TABLE。无凭据列。
- 错误码 5 个全部进全局目录分片 `catalog/workbench-pins-codes.ts`（`WORKBENCH_PIN_NOT_FOUND` 404 / `WORKBENCH_PIN_TARGET_INVALID` 400 / `WORKBENCH_PIN_LIMIT_EXCEEDED` 409 / `WORKBENCH_PIN_DUPLICATE` 409（幂等保留不抛）/ `WORKBENCH_PIN_ORDER_INVALID` 400）。
- 审计 action：`workbench_pin.create` / `workbench_pin.delete` / `workbench_pin.reorder`（`resource="workbench_pin"`，`@Optional` fail-open 注入 `AuditService`）。

## Web 入口与验收

- 前端目录 `apps/admin-web/src/pages/workbench-pins/`：`WorkbenchPinsPage.tsx`（路由 `/workbench-pins`，侧栏「执行中心」与命令面板可达）与 `WorkbenchPinsPanel.tsx`（支持 `compact` 嵌入，i18n 单元 `workbenchPins`）。
- 真 PG 隔离库 `autoflow_w5_pins` 实测 7 用例通过（含跨用户隔离、幂等、非法链接拒绝、重排落库、0293 down→up 对称）。
