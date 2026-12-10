# 员工定时运行控制 v1 · 启用/停用 + 立即运行（R352 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [employee-trigger-visibility-v1.md](employee-trigger-visibility-v1.md)（R351 只读面板）、
> [digital-employee-program.md](digital-employee-program.md) Phase 3
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G15）

**R351 已经能看到定时计划和最近运行；本轮补运营动作：ADMIN 可以停用/启用某条定时计划，并立即手动运行一次；所有动作审计留痕。让数字员工的自动运行从「只能看」变成「可运营」。**

一句话验收：
**① ADMIN 停用一条 trigger → `enabled=false`，调度扫描不再拾取；启用 → `enabled=true` 且重新计算 `nextRunAt`；**
**② ADMIN 点击「立即运行」→ 真 `employee_run` 会话 + 线程入队（或版本非 published 时明确 skipped），不改变 `nextRunAt`，不伪造成功；**
**③ 所有动作写 `employee.trigger.enable/disable/run` 审计（resource `employee`，detail 含 employeeId/triggerId），失败路径零副作用；**
**④ 真 PG + 真栈浏览器双视口验收；反假绿转红。**

零迁移、零新 npm 依赖；沿用既有调度/运行服务语义。

---

## 1. 现状与缺口

| 项 | 现状 | 缺 |
|---|---|---|
| 触发器读写 | R351 `GET /employees/:id/triggers` 只读；`EmployeeTriggerService` 有 sync/scan | 无 enable/disable/run-now API/UI |
| 运行 | `EmployeeRunService.execute(trigger)` 可建会话+线程+入队+审计 | 无手动运行入口 |
| 面板 | R351 只读表 | 无操作列/确认/刷新 |

---

## 2. 冻结契约

### 2.1 后端

**A-1 `POST /api/employees/:id/triggers/:triggerId/disable`（ADMIN、200）**
- **R352 扩展**：`GET /api/employees/:id/triggers?includeDisabled=true` 返回全部行（默认 false 保持 R351 enabled-only）；排序 `enabled DESC, nextRunAt ASC NULLS LAST, createdAt ASC`。R352 控制面板使用 `includeDisabled=true` 以展示并重新启用已停用行。
- 校验员工存在（404 `EMPLOYEE_NOT_FOUND`）、trigger 属于该员工（404 `EMPLOYEE_TRIGGER_NOT_FOUND` 新码）。
- 条件更新 `enabled=false`（幂等）；返回 `EmployeeTriggerDto`（同 R351 投影）。审计 `employee.trigger.disable`（resource `employee`，resourceId employeeId，detail `{employeeId,triggerId,cronExpression}`）。
- 不影响 `lastRunAt`/`nextRunAt`（停用保留展示；重新启用才重算）。

**A-2 `POST /api/employees/:id/triggers/:triggerId/enable`（ADMIN、200）**
- 同上归属校验；若已启用直接返回当前行（幂等）；否则 `computeNextCronFirePoint(cronExpression,timezone)` 重算 `nextRunAt`，若无法解析 ⇒ 409 `EMPLOYEE_TRIGGER_INVALID_CRON`（新码）；更新 enabled=true + nextRunAt；审计 `employee.trigger.enable`。
- 不自动补跑停用期间漏掉的拍（与 `scanDue` 的「只补最近一拍」不冲突；手动/恢复语义写清楚）。

**A-3 `POST /api/employees/:id/triggers/:triggerId/run-now`（ADMIN、201）**
- 归属校验同 A-1；调用现有 `EmployeeRunService.execute(trigger)`；返回 `{status:"ran"|"skipped", sessionId?:string}`。
- **不修改 `nextRunAt`/`lastRunAt`**（手动运行不是调度拍；`employee_run` 会话本身会出现在 R351 runs 中）；审计 `employee.trigger.run`（resource `employee`，detail `{employeeId,triggerId,status,sessionId?}`；skipped 也记，便于运营判断）。
- 版本/员工非 published 时 `execute` 返回 skipped，不建会话；系统错误上抛。

**A-4**：DTO `EmployeeTriggerActionResponseDto`（复用 R351 `EmployeeTriggerDto` 或包装）、`EmployeeTriggerRunNowResponseDto`；错误码 `EMPLOYEE_TRIGGER_NOT_FOUND`（404）、`EMPLOYEE_TRIGGER_INVALID_CRON`（409）；`EmployeeTriggerService.setEnabled` 或 `EmployeeTriggerControlService`；文档 rest-api + audit.md 3 动作、`docs/PLAN-CLAIMS.md` R352（无迁移）；生成链二次一致。

### 2.2 前端

- `employeesApi`：`disableEmployeeTrigger(employeeId,triggerId)`、`enableEmployeeTrigger`、`runEmployeeTriggerNow`（类型生成 schema 派生）。
- `EmployeeTriggerPanel` 通过 `getEmployeeTriggers(id,{includeDisabled:true})` 取全部计划（默认 R351 查询不变）；「定时计划」表加操作列：启用/停用（按当前 enabled 显示）、「立即运行」；按钮二次确认（`Modal.confirm` 或组件内弹窗），成功后刷新触发器+运行列表、toast；失败 `showApiError` 不关闭/保留状态；运行中 loading；skipped toast 明确「已跳过（员工/版本未发布）」。
- 无触发器空态不变；i18n `empDetail.triggers.actions.*` 成对。
- 审计标签：`apps/admin-web/src/pages/audit/index.tsx` 的 `ACTION_LABEL_KEYS` 补 `employee.trigger.enable/disable/run`；`audit.{zh,en}.ts` 成对词条（`audit.action.employee_trigger_*`）。
- 单测：启用/停用 payload、立即运行成功/skipped、失败不刷新、确认取消不请求；审计标签。

### 2.3 真 PG（第 3 级）

新增 `apps/admin-api/test/employee-trigger-control-real-pg.e2e-spec.ts`（独立 schema `etrc_${RUN}`，真 Nest/TypeORM/HTTP，复用 R351 发布链 seed）：
- C1 停用：GET enabled false；再停用幂等 200；启用后 enabled true、nextRunAt 重算；审计 disable/enable 各 1 行。
- C2 立即运行：published trigger → 201 ran + sessionId；`agent_sessions` 有 employee_run、`agent_thread` 锚点、audit `employee.run`；**nextRunAt/lastRunAt 不变**；R351 runs 出现该会话。
- C3 skipped：版本 deprecated/员工 archived → 201 skipped，无 session/queue；audit run skipped。
- C4 404：员工不存在/trigger 不属于该员工；非 ADMIN 403；非法 cron enable 409 `EMPLOYEE_TRIGGER_INVALID_CRON`（可直接改 DB cron 后调 enable）。
- 反假绿：① disable 只改内存返回不写 DB ⇒ C1 DB/GET 红；② run-now 短路不调用 `EmployeeRunService` ⇒ C2 session 行红；逐字还原 + sha256 一致后复跑。

### 2.4 真栈浏览器 L4

新增 `apps/admin-web/e2e/employee-trigger-control-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-trigger-control.config.ts`（API 3119 / web 5186，真 dist+PG/Redis+Chromium）：
- ADMIN 员工详情 → 定时计划行「停用」→ 状态变「已停用」；再「启用」→ 状态恢复；「立即运行」→ toast/运行记录出现新行；截图。
- 双视口 desktop/narrow；截图 ≤6 + evidence JSON；反假绿把「停用」按钮改直连 API 不刷新 → UI 状态断言转红，还原后 2 passed。

---

## 3. 文件边界

**A（后端）**：`apps/admin-api/src/modules/employee/employee-trigger-visibility.service.ts`（或新 control service）、`employee.controller.ts`、`employee.module.ts`、`dto/employee-trigger-visibility.dto.ts`、`common/errors/catalog/employee.ts`、`docs/atlas/01-apps/admin-api/modules/audit.md`、`docs/atlas/05-interfaces/rest-api.md`、`docs/PLAN-CLAIMS.md`、生成物、`__tests__`。**不得改**前端源码（除生成）、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、size 基线、迁移。

**B（前端）**：`apps/admin-web/src/api/employees.ts`、`pages/employee-detail/EmployeeTriggerPanel.tsx`、`locales/groups/employeeDetail.{zh,en}.ts`、`pages/audit/index.tsx`、`locales/groups/audit.{zh,en}.ts`、`__tests__/employee-trigger-panel.test.tsx`、`__tests__/audit-action-labels.test.tsx`。**不得改**生成物、e2e、`apps/admin-api/**`。

**C（真 PG）**：新增 `apps/admin-api/test/employee-trigger-control-real-pg.e2e-spec.ts` + `artifacts/verification/employee-trigger-control-v1/patch/**`；不改 `src/**`。

**D（浏览器）**：新增 `apps/admin-web/e2e/employee-trigger-control-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-trigger-control.config.ts` + `artifacts/verification/employee-trigger-control-v1/browser/**`；不改 `src/**`。

**公共纪律**：只改自己写域；别人改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖/迁移。

---

## 4. 验证矩阵

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（服务/控制器单测）+ 生成链 | enable/disable/run-now、404/409/403、审计；`check:api-reference`、`check:size-caps` 绿 |
| B | 第 2 级（组件单测） | 操作列/确认/成功刷新/skipped/失败 |
| C | 第 3 级（真 PG） | C1–C4 行级 + 审计 + 反假绿 |
| D | 第 4 级（真栈浏览器） | 停用→启用→立即运行；双视口；反假绿 |

---

## 5. 非目标

1. 不做 cron 编辑（仍由版本编辑器管理）、不做批量启停、不做定时计划创建/删除。
2. 手动运行不推进调度拍、不补跑停用期间漏拍；不启动真实 LLM/执行器（会话入队即可）。
3. 仅 Chromium；不证明真实 worker/LLM 执行。

---

## 6. 汇报格式

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
