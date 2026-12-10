# 工作事实看板 v1 · 结构化事实与乐观锁（R358 切片任务书）

> 状态：契约冻结（2026-12-11）· 目标分支 `develop` · 上游：
> [digital-employee-program.md](digital-employee-program.md) Phase 2（D-19/D-20、task_board 乐观锁）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G20）

**Phase 2 的 task_board 仍是空缺：工作事实（客户/订单/工单等实体快照）没有结构化落点，只能塞进记忆或对话。本轮补工作事实看板 v1：拥有员工 active grant 的用户可读/维护该员工的结构化事实（entity_type + entity_id + state JSON），乐观锁 version 防并发覆盖；ADMIN 同样可用；事实独立于 memory，不进私人/团队记忆。**

一句话验收：
**① 用户在有 grant 的员工下新建事实 `customer/C-001` state → 201 version=1；重复读取可见；**
**② 两个客户端并发更新：旧 expectedVersion → 409 `TASK_BOARD_VERSION_CONFLICT`（带 currentVersion/state），新 version 成功；**
**③ 无 grant 403、跨员工隔离、state 非对象/超限 400；**
**④ 真 PG + 真栈双视口；反假绿转红。**

---

## 1. 现状

`task_board` 仅存在于规划文档；无表/API/UI。D-19 明确事实 ≠ 记忆，不能写 memory 域。R356 团队记忆已共享可读，但事实仍需结构化实体快照。

---

## 2. 冻结契约

### 2.1 后端

**A-1 迁移 226 `CreateEmployeeTaskBoard`**：
- 新表 `employee_task_board`：
  - `id uuid PK`
  - `employee_id uuid NOT NULL → employee(id) ON DELETE CASCADE`
  - `entity_type varchar(64) NOT NULL`、`entity_id varchar(128) NOT NULL`
  - `state jsonb NOT NULL`
  - `version int NOT NULL DEFAULT 1`
  - `updated_by_thread uuid NULL → agent_thread(id) ON DELETE SET NULL`
  - `updated_by_user_id int NULL → users(id) ON DELETE SET NULL`
  - `created_at/updated_at timestamptz NOT NULL DEFAULT now()`
  - `UNIQUE (employee_id, entity_type, entity_id)`（`uq_employee_task_board_entity`）
  - `CHECK (jsonb_typeof(state) = 'object')`
  - `CHECK (octet_length(state::text) <= 65536)`（64 KiB 上限）
- 实体 `employee-task-board.entity.ts`；EmployeeModule/TypeOrm 注册；down 逆序。

**A-2 API（JWT，员工 active grant 或 ADMIN）**：
- `GET /employee-desk/:employeeId/task-board?page&pageSize`：分页（默认 20/100），按 `updated_at DESC, id DESC`；行 `{id,employeeId,entityType,entityId,state,version,updatedByUserId,updatedByThread,createdAt,updatedAt}`；无 grant 403 `EMPLOYEE_GRANT_MISSING`。
- `GET /employee-desk/:employeeId/task-board/:entityType/:entityId`：单条；不存在 404 `TASK_BOARD_NOT_FOUND`。
- `PUT /employee-desk/:employeeId/task-board/:entityType/:entityId` body `{state: object（≤64KiB）, expectedVersion?: int ≥1}`：
  - 不存在：expectedVersion 省略或 0/1? 契约：省略 = 新建（若已存在则 409 `TASK_BOARD_ALREADY_EXISTS`）；新建 version=1；
  - 已存在：`expectedVersion` 必填；`UPDATE ... WHERE version=$expected` 条件写，0 行 ⇒ 409 `TASK_BOARD_VERSION_CONFLICT`（返回 currentVersion/currentState）；
  - 成功 version+1，updatedByUserId/updatedByThread（MCP/agent 后续可选；v1 可只用 user）更新；
  - 审计 `employee.task_board.create` / `employee.task_board.update`（resource `employee`，resourceId employeeId，detail `{employeeId,entityType,entityId,version}`，不写 state 明文）。
- 错误码：`TASK_BOARD_NOT_FOUND` 404、`TASK_BOARD_ALREADY_EXISTS` 409、`TASK_BOARD_VERSION_CONFLICT` 409、`TASK_BOARD_INVALID_STATE` 400（JSON 非 object/超限/非法）；错误响应 params 含 currentVersion/currentState（state 只回给有 grant 的调用者）。
- 文档 rest-api/audit.md、PLAN-CLAIMS（迁移 226）、生成链。

**A-3 单测**：创建/读/不存在/跨员工 403/409 冲突（current state）+ 成功 version+1；无 grant；state 非 object/超限；审计 detail 不含 state。

### 2.2 前端

- `api/employee-desk.ts`：`listTaskBoard(id,params)` / `getTaskBoardEntity` / `upsertTaskBoard(id,entityType,entityId,{state,expectedVersion})`（生成 schema 派生）。
- `EmployeeMemoryDrawer` 加第三个 Tab「工作事实」（或独立 `EmployeeTaskBoardPanel` 放同一抽屉）：列表 entityType/entityId/version/updatedAt；点击行打开详情/编辑弹窗（JSON TextArea，保存时带 expectedVersion）；409 显示冲突并刷新当前版本/内容，不覆盖；创建按钮（entityType/entityId/state）。
- i18n `workbench.taskBoard.*` 成对；不改变私人/团队记忆行为。
- 单测：列表、创建、编辑 payload/expectedVersion、冲突保留、无 grant 空态、非法 JSON。

### 2.3 真 PG（第 3 级）

新增 `apps/admin-api/test/employee-task-board-real-pg.e2e-spec.ts`（独立 schema `etb_${RUN}`，迁移 209/210/211/213/215/217/226）：
- C1 创建 `customer/C-001` state → 201/DB version=1；GET 列表/单条；同员工另一事实；`entity_type+entity_id` 唯一。
- C2 并发：A 读 v1，B 更新 expected=1 → v2；A 更新 expected=1 → 409 `TASK_BOARD_VERSION_CONFLICT` 带 currentVersion=2/currentState；A 用 expected=2 成功 v3。
- C3 无 grant 403；其它员工同 entityType/entityId 隔离；不存在 404；state 非 object/超 64KiB 400；审计 create/update 各正确，无 state 明文。
- 反假绿：① PUT 不带 `version` 条件（直接 update） ⇒ C2 旧 expected 不 409 红；② GET 不加 employee_id 过滤 ⇒ C3 跨员工串行红；`cp` 逐字还原 + diff-q 0 + sha256 一致后复跑。

### 2.4 真栈浏览器 L4

新增 `apps/admin-web/e2e/employee-task-board-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-task-board.config.ts`（API 3123 / web 5190，真 dist+PG/Redis+Chromium）：
- 用户 A 工作台员工 → 记忆抽屉「工作事实」Tab → 新建 `customer/C-001` state → 列表出现 → 编辑保存 → version 增加；截图。
- 双视口 desktop/narrow；截图 ≤6 + evidence JSON；反假绿把保存改为不带 expectedVersion 的覆盖 → 冲突断言转红，还原后 2 passed。

---

## 3. 文件边界

**A（后端）**：新迁移 226、`employee/entities/employee-task-board.entity.ts`、`employee/employee-task-board.service.ts`、`employee-task-board.controller.ts`（或 employee-desk controller）、`employee.module.ts`、`employee/dto/employee-task-board.dto.ts`、`common/errors/catalog/employee.ts`、`docs/atlas/...`、`docs/PLAN-CLAIMS.md`、生成物、`__tests__`。**不得改**前端源码、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、size 基线。

**B（前端）**：`src/api/employee-desk.ts`、`components/workbench/EmployeeMemoryDrawer.tsx`（或新 TaskBoard 组件）、`locales/groups/workbench.{zh,en}.ts`、`__tests__/employee-task-board.test.tsx`。**不得改**生成物、e2e、`apps/admin-api/**`。

**C（真 PG）**：新增 `apps/admin-api/test/employee-task-board-real-pg.e2e-spec.ts` + `artifacts/verification/employee-task-board-v1/patch/**`；不改 `src/**`。

**D（浏览器）**：新增 `apps/admin-web/e2e/employee-task-board-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-task-board.config.ts` + `artifacts/verification/employee-task-board-v1/browser/**`；不改 `src/**`。

---

## 4. 验证矩阵

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级单测 + 迁移/生成链 | 创建/读/锁冲突/403/400/审计；`check:migrations`、`check:api-reference`、`check:size-caps` 绿 |
| B | 第 2 级组件单测 | 列表/创建/编辑/冲突/非法 JSON |
| C | 第 3 级真 PG | C1–C3 + 反假绿 |
| D | 第 4 级真栈 | 工作事实 Tab/创建/编辑/双视口 + 反假绿 |

---

## 5. 非目标

1. 不做 AI 自动写 task_board / 不接工具；v1 只做用户/管理员手动事实 CRUD。
2. 不做 entity 实体注册表/外键；entity_type/entity_id 只是命名键。
3. 不做删除/软删/历史版本；乐观锁只防覆盖，不存版本历史。
4. 不把 task_board 写成 memory 域；不在 task_board 存私人对话正文。
5. 仅 Chromium；不证明真实 LLM。

---

## 6. 汇报格式

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
