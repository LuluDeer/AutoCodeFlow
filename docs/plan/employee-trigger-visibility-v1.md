# 员工定时运行可见性 v1 · 定时计划与最近运行（R351 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [digital-employee-program.md](digital-employee-program.md) Phase 3（员工主动性/定时运行）、
> [employee-desk-v1.md](employee-desk-v1.md) 的 `employee_trigger` / `employee_run`
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G14）

**后端已经实现 `employee_trigger` 同步、每分钟扫描和 `employee_run` 入队，但管理端看不到「这个员工下次何时自动运行、最近跑过没有、失败还是成功」。本轮把定时运行变成可运营的只读面板：员工详情页显示定时计划与最近运行，管理员能判断自动员工是否真的在工作。**

一句话验收：
**① ADMIN 在员工详情页看到该员工的定时计划（cron/timezone/enabled/nextRunAt/lastRunAt）和最近 20 条 `employee_run` 会话（状态/标题/触发来源/创建时间）；**
**② 未发布/无触发器显示明确空态；员工不存在 404；非 ADMIN 403；**
**③ 真 PG 验证发布版本同步触发器、`employee_run` 会话与线程的查询隔离（只显示该员工的 run，不串其它员工/普通 chat）；**
**④ 真栈浏览器双视口打开员工详情，看到定时计划与最近运行；反假绿转红。**

零迁移、零新错误码、零新 npm 依赖；只读，不改触发器调度/运行语义。

---

## 1. 现状与缺口（已核实）

| 项 | 现状 | 缺 |
|---|---|---|
| 触发器 | `EmployeeTriggerService.syncTriggers` 发布时同步 `employee_trigger`；`scanDue` 每分钟执行 | 无读 API/页面 |
| 运行记录 | `EmployeeRunService.execute` 建 `employee_run` 会话 + `agent_thread` + 审计 | 无按员工查询运行记录的 API/页面 |
| 管理端 | 员工详情有 grants/audit/usage 面板 | 无定时计划/运行面板 |

---

## 2. 冻结契约

### 2.1 切片 A：后端只读 API

- `GET /api/employees/:id/triggers`（ADMIN-only）：
  - 员工不存在 404 `EMPLOYEE_NOT_FOUND`；
  - 返回 `EmployeeTriggerDto[]`：`id, kind, cronExpression, timezone, enabled, nextRunAt, lastRunAt`；
  - 按 `nextRunAt ASC NULLS LAST, createdAt ASC`（同 cron 多条稳定）；无触发器返回 `[]`。
- `GET /api/employees/:id/runs?page&pageSize`（ADMIN-only）：
  - 员工不存在 404；分页默认 20/上限 100；
  - 查询 `agent_thread.employee_id = :id` 且 `agent_sessions.kind = 'employee_run'`，按 `agent_sessions.createdAt DESC`；
  - 返回 `{data: EmployeeRunItemDto[], total, page, pageSize}`，行：`sessionId, threadId, status, title|null, triggerSource, createdAt, lastActiveAt|null`；
  - 不串其它员工、不串普通 `employee_chat` 会话；无 run 返回空页。
- DTO 与 `employee.controller.ts` 路由；`EmployeeTriggerService` 加 `listForEmployee(employeeId)`；`EmployeeUsageService` 或新 `EmployeeRunQueryService` 做 run 查询（可复用 raw SQL，需无 N+1）。
- 文档 `docs/atlas/05-interfaces/rest-api.md` 补 2 条；`docs/PLAN-CLAIMS.md` R351 claim（无迁移）；生成链二次 sha256 一致；`check:api-reference` 323 路径（实际以脚本为准）。

### 2.2 切片 B：员工详情页只读面板

- 新 `EmployeeTriggerPanel.tsx`（或拆两个子表）：放在 `EmployeeDetailPage` 的 usage 面板之后；`Card` 标题「定时运行」。
- 上方「定时计划」表：cron/timezone/启用状态/下次运行/上次运行；下方「最近运行」表：状态/标题/触发来源/创建时间；分页 20；加载/空/错误重试；无触发器空态「该员工没有定时计划」。
- API `api/employees.ts` 加 `getEmployeeTriggers(id)` / `getEmployeeRuns(id,{page,pageSize})`，类型从生成 schema 派生。
- i18n `empDetail.triggers.*` 成对；不改变 grants/audit/usage/version 面板。
- 单测：两表渲染、空态、错误重试、分页参数、非 ADMIN 页面仍可渲染（API 403 由 error state 表现）。

### 2.3 切片 C：真 PG（第 3 级）

新增 `apps/admin-api/test/employee-trigger-visibility-real-pg.e2e-spec.ts`（独立 schema `etrg_${RUN}`，真 Nest/TypeORM/HTTP）：
- C1 发布带 2 条 cron 的版本 → `GET /employees/:id/triggers` 返回 2 条，enabled=true，nextRunAt 非空，timezone 正确；旧版本触发器 enabled=false（发布同步）。
- C2 造 3 个 `employee_run` 会话 + 线程（1 个同员工、1 个其它员工、1 个 employee_chat）→ runs 只返回同员工 2 条?（按实际 seed：同员工 2 条）且不分页串；total 正确。
- C3 非 ADMIN 403；不存在员工 404；无触发器/无 run 空数组/空页。
- 反假绿：① 把 runs 的员工过滤去掉 ⇒ C2 串员工断言红；② 把 trigger 查询改成全表 ⇒ C1 条数红；`cp` 逐字还原 + `diff -q` 0 + sha256 一致后复跑。

### 2.4 切片 D：真栈浏览器 L4

新增 `apps/admin-web/e2e/employee-trigger-visibility-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-trigger-visibility.config.ts`（API 3118 / web 5185，真 dist + 真 PG/Redis + Chromium）：
- ADMIN 登录 → 员工详情 → 看到「定时运行」面板、2 条定时计划、最近运行行；截图。
- 无触发器员工显示空态；双视口 desktop/narrow；截图 ≤6 + evidence JSON；反假绿：把面板数据改空/触发查询改全表，断言转红，还原后 2 passed。

---

## 3. 文件边界

**A（后端）**：`apps/admin-api/src/modules/employee/employee-trigger-visibility.service.ts`（新，如需要）、`employee.controller.ts`、`employee.module.ts`、`dto/employee-trigger-visibility.dto.ts`（新）、`__tests__/employee-trigger-visibility.service.spec.ts`、`__tests__/employee.controller.spec.ts`（如存在）、`docs/atlas/05-interfaces/rest-api.md`、`docs/PLAN-CLAIMS.md`、生成物。**不得改**前端、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、`scripts/source-size-baseline.json`、迁移。

**B（前端）**：`apps/admin-web/src/api/employees.ts`、`apps/admin-web/src/pages/employee-detail/EmployeeTriggerPanel.tsx`（新）、`EmployeeDetailPage.tsx`、`locales/groups/employeeDetail.{zh,en}.ts`、`__tests__/employee-trigger-panel.test.tsx`。**不得改**生成物、e2e、`apps/admin-api/**`。

**C（真 PG）**：新增 `apps/admin-api/test/employee-trigger-visibility-real-pg.e2e-spec.ts` + `artifacts/verification/employee-trigger-visibility-v1/patch/**`；不改 `src/**`。

**D（浏览器）**：新增 `apps/admin-web/e2e/employee-trigger-visibility-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-trigger-visibility.config.ts` + `artifacts/verification/employee-trigger-visibility-v1/browser/**`；不改 `src/**`。

**公共纪律**：只改自己写域；别人改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖/迁移。

---

## 4. 验证矩阵

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（服务/控制器单测）+ 生成链 | triggers/runs 查询、404/403/空态；`check:api-reference`、`check:size-caps` 绿 |
| B | 第 2 级（组件单测） | 两表/空态/错误/分页；`lint:i18n`、`check:web-type-drift` 绿 |
| C | 第 3 级（真 PG） | C1–C3 行级断言 + 反假绿 |
| D | 第 4 级（真栈浏览器） | 面板可见/空态/双视口 + 反假绿 |

---

## 5. 非目标 / 边界

1. 只读：不做启用/停用触发器、手动触发、修改 cron；这些是后续写面。
2. 不改调度器/运行服务的任何语义；不新增通知。
3. 只显示 `employee_run`，不显示 `employee_chat`；不跨员工泄漏。
4. 仅 Chromium；不证明真实 LLM 执行（run 会话可 seed）。

---

## 6. 汇报格式

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
