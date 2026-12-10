# 数字员工私人记忆中心 v1 · 我的记忆，我能看见、能搜、能删（M7 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [digital-employee-program.md](digital-employee-program.md) Phase 1「私人记忆（仅 private 域）」、
> [employee-desk-v2.md](employee-desk-v2.md)（员工工位入口）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G8）

**私人记忆的写/读/删 API 与「先按 (employee_id, owner_user_id) 过滤后召回」的隔离在 R285/R288/R290 已完成，但业务用户在界面上看不见、搜不到、也删不掉它们——数字员工「记住了我什么」是不可见的，删除权只存在于 API。本轮把记忆所有权交还给使用者：在工作台里按员工打开「私人记忆」抽屉，查看/搜索/新增/删除自己的私有记忆，跨用户零泄漏，写入与删除留审计（只记元数据，不记正文）。零新表、零迁移、零新依赖。**

一句话验收：
**① 业务用户 A 在工作台选中员工 →「私人记忆」→ 新增一条 → 列表出现；搜索关键词能命中；删除后列表消失、真库行删除。**
**② 同员工下业务用户 B 打开同一抽屉 ⇒ 看不到 A 的任何记忆（真空态）；A 删除时 B 直接删 A 的记忆 ⇒ 404 且 A 的行仍在。**
**③ 真 `audit_logs` 有 `employee.memory.create` / `employee.memory.delete`，detail 只有 employeeId / memoryId / sensitivity / contentLength，**不含记忆正文**，actor 为当前用户。**
**④ 真栈浏览器第 4 级走通「A 新增 → A 搜索 → A 删除 → B 零可见」。**

零新表、零迁移、零新 npm 依赖；不改 memory 的 owner/scope 隔离谓词与 `MemoryService.listPrivate/searchPrivate` 语义。

---

## 1. 现状与缺口（已核实）

| 层 | 已有 | 缺（本程补） |
|---|---|---|
| 存储/隔离 | `memory` 表 + `chk_memory_owner_by_scope`；`MemoryService` 的 list/search/delete SQL 均同时带 `employee_id + owner_user_id + scope='private'`；R285/R288/R290 真 PG/真 LLM 证据 | 无用户可见入口；删除权只能调 API |
| API | `GET /api/employees/:id/memories`（q/page/pageSize）、`POST /api/employees/:id/memories`、`DELETE /api/memories/:id`，全部只认 JWT 当前用户，DTO 不接受 ownerUserId | 写/删没有审计；响应字段无 contentLength（不必须） |
| 审计 | `audit_logs` generic 写入面；memory 零 action | `employee.memory.create` / `employee.memory.delete`（元数据级） |
| 前端 | 无 memory API 客户端、无任何记忆 UI | 工作台「私人记忆」抽屉（列表/搜索/新增/删除/空错态） |
| 验收 | memory 单测 + R288/R290 真 PG 上下文注入 | 用户路径的真 PG CRUD/隔离/审计 + 真栈浏览器 L4 |

**为什么是现在**：R344 已把授权生命周期补到“到期/撤销”，但用户对数字员工最敏感的数据是记忆。D-41 规定 private 记忆属于「员工 × 用户」，用户必须能查看和删除；没有 UI 时，删除权在合同上存在、在产品上不可达。

---

## 2. 冻结契约

### 2.1 切片 A：后端（记忆审计 + 模块接线）

**A-1 审计动作**：新增两个字面量 action：
- `employee.memory.create`：写入成功后 best-effort，`resource:"employee"`、`resourceId=employeeId`；`userId`/`username` 取当前 JWT 用户；detail **只**含 `{employeeId, memoryId, sensitivity, contentLength}`。
- `employee.memory.delete`：删除成功后 best-effort，resource 同上；detail `{employeeId, memoryId, sensitivity}`。
- **绝不把记忆正文、关键词、ownerUserId 写进 audit detail**；失败只 `logger.warn`，不得让已成功的写/删回滚或报错。

**A-2 `MemoryService`**：
- 构造器追加 `@Optional() private readonly audit: AuditService | null = null`（保持 `new MemoryService(repo)` 的既有单测可编译）。
- `rememberPrivate(input, actor?: { id?: number; username?: string } | null)`：insert 成功后写 `employee.memory.create`。
- `deletePrivate(id, ownerUserId, actor?)`：`MEMORY_DELETE_SQL` 的 `RETURNING` 从 `"id"` 扩为 `"id","employee_id" AS "employeeId","sensitivity"`（仍不返回 content）；删除成功后写 `employee.memory.delete`；0 行仍 404、不写审计。
- 新增私有 `writeMemoryAudit`（try/catch + warn），不改变 list/search SQL 与 owner/scope 谓词。
- `MemoryModule`：`imports` 增加 `AuditModule`（AuditModule 只依赖 audit_logs/audit_action，无循环依赖）；`MemoryController` 的 create/remove 把 `@CurrentUser()` 作为 actor 传入。
- 单测：create/delete 成功写审计；404 不写；审计抛错时业务仍成功；detail 不含 content/ownerUserId。

**A-3 文档**：`docs/atlas/01-apps/admin-api/modules/audit.md` 员工域动作行补两个 action，头部 action/域计数按 `check-audit-actions-doc` 实测同步；`docs/PLAN-CLAIMS.md` 补本轮 claim 行（无迁移，不占时间戳）。

### 2.2 切片 B：前端（工作台私人记忆中心）

**B-1 `apps/admin-web/src/api/memories.ts`**（新）：
- 类型全部从 `components['schemas']` 派生：`MemoryResponseDto` / `MemoryPageDto` / `CreateMemoryDto`。
- `listMemories(employeeId, params?: { q?: string; page?: number; pageSize?: number })` → GET `/employees/:id/memories`；
- `createMemory(employeeId, body: CreateMemoryDto)` → POST；
- `deleteMemory(memoryId)` → DELETE `/memories/:id`。

**B-2 新组件 `EmployeeMemoryDrawer.tsx`**：
- 受控 `employee: EmployeeDeskItem | null`、`open: boolean`、`onClose(): void`；employee 为 null 时不渲染内容。
- 打开时加载第 1 页（pageSize 20）；顶部搜索框（Enter/按钮触发，trim 后作为 q；清除恢复全量）；显示 `total`；底部「加载更多」（当已加载 < total）。
- 列表：内容（多行截断，title 悬浮全文）、敏感级 Tag（public/internal/sensitive 中文标签）、创建时间、删除按钮（主题化二次确认，删除成功后重拉当前 q 的第 1 页并保留搜索词；失败 toast 不关闭）。
- 新增表单：TextArea（maxLength 8000，trim 非空）+ 敏感级 Select（默认 internal）+ 提交；成功后清空表单、重拉第 1 页、toast「已记住」；失败 `showApiError` 不关闭。
- 状态：loading / empty（区分「没有记忆」与「搜索无结果」）/ error（重试）；空态必须说明「只有你能看见这些记忆」。
- 不把 `ownerUserId` 放进任何请求体；不显示 employeeId/UUID 给用户。

**B-3 工作台接线**：
- `WorkbenchEmployeeSection` 增加 `onOpenMemory?: (employee: EmployeeDeskItem) => void`；当 `activeEmployeeId` 命中员工时，在历史区上方渲染「私人记忆」按钮（Button type="text" + BookOutlined，稳定的 `data-testid="workbench-employee-memory"`）。
- `WorkbenchPage` 持有 `memoryEmployee` 状态（null=关闭），传给 rail；页面根部渲染 `<EmployeeMemoryDrawer employee={memoryEmployee} open={memoryEmployee !== null} onClose={() => setMemoryEmployee(null)} />`。
- 员工会话草稿 chip（`WorkbenchCenter`）可选加同款入口；本程最低要求 rail 入口可用，不要求改 center chip。
- 新 i18n 键放 `workbench.memory.*`（`workbench.zh.ts` / `workbench.en.ts` 成对），至少覆盖：trigger、title、desc、searchPlaceholder、search、clear、empty、emptySearch、error、retry、addTitle、contentLabel、contentPlaceholder、sensitivityLabel、sensitivity.public/internal/sensitive、add、adding、added、addFail、delete、deleteConfirmTitle、deleteConfirmDesc、deleteOk、deleteCancel、deleted、deleteFail、loadMore、total、onlyMine。

**B-4 审计标签**：`pages/audit/index.tsx` 的 `ACTION_LABEL_KEYS` 补 `employee.memory.create` / `employee.memory.delete`；`audit.{zh,en}.ts` 成对词条。该文件每 +1 行触 size 棘轮，由 lead 独占重签，B 不碰基线。

### 2.3 切片 C：真 PG 验收 + 反假绿（第 3 级）

新增 `apps/admin-api/test/employee-memory-center-real-pg.e2e-spec.ts`（独立 schema `memcen_${RUN}`，真 Nest + 真 TypeORM + 真 HTTP + 真 `AuditService` 写 `audit_logs`；复用 `memory-private-real-pg.e2e-spec.ts` 的迁移/前置表口径）：
- **C1 创建/列表/搜索隔离**：用户 A 创建 2 条（含 `%`/`_` 关键词）→ GET 列表 total=2；`q` 搜索只命中 1 条且元字符按字面量；用户 B 同员工 GET total=0；DB 行 `owner_user_id=A`、scope=private。
- **C2 删除与越权**：A 删自己的 1 条 → DB 行消失、total=1；B 删 A 剩余记忆 → 404 `MEMORY_NOT_FOUND` 且 A 的行仍在；B 删不存在的 id → 404。
- **C3 审计**：真 `audit_logs` 新增 `employee.memory.create`（A 创建 2 条 ⇒ 2 行；detail employeeId/memoryId/sensitivity/contentLength，`content` 不出现、`ownerUserId` 不出现）与 `employee.memory.delete`（A 删除 1 条 ⇒ 1 行，detail 同口径）；B 的 404 不产审计。
- **C4 分页/边界**：pageSize=1 翻页 total/页数正确；pageSize 越界被 `clampPageSize` 收敛（不断言 500）；q 长度 >200 由 DTO 400（若 DTO 已限制）。
- **反假绿至少两条**：① 把 `MEMORY_LIST_SQL` 的 `owner_user_id = $2` 去掉 ⇒ C1 的 B 可见断言转红；② 去掉 create 审计写点 ⇒ C3 红；`cp` 逐字还原、`diff -q` 0、sha256 一致、复跑全绿。产物 `artifacts/verification/employee-memory-center-v1/patch/`。

### 2.4 切片 D：真栈浏览器 L4

新增 `apps/admin-web/e2e/employee-memory-center-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-memory-center.config.ts`（API 3113 / web 5180，真 `dist/main` + 真 PG/Redis + 真 Chromium，不启 LLM/执行器，双视口）：
- **D1 前置（真 API）**：建能力 → 员工 → 草稿版本 → 发布 → 2 个业务用户 + 各一条 active grant；回读 DB。
- **D2 用户 A 真 UI**：登录 → 工作台「我的员工」→ 选中员工 → 点「私人记忆」→ 抽屉空态（含「只有你能看见」文案）；截图。
- **D3 A 新增**：UI 填写内容（含中文与特殊字符）+ 敏感级 internal → 提交 ⇒ toast「已记住」、抽屉列表出现该内容、total=1；真 DB 出现 1 行 owner=A。
- **D4 A 搜索**：输入关键词 → 列表只剩命中行；清空 → 恢复；截图。
- **D5 A 删除**：点删除 → 二次确认 → toast「已删除」、列表空态、真 DB 行删除、真审计 `employee.memory.delete` 1 行且 detail 不含正文；截图。
- **D6 B 零可见**：新建 browser context 用 B 登录 → 同员工 → 打开记忆抽屉 ⇒ 空态；DB 无 B 的记忆行；A 的已删行不复现。
- 反假绿：将 D3 的 UI 提交改成 API 直提交 ⇒「抽屉 total=1/列表出现内容」断言必须转红；还原后复跑全绿；证据 `artifacts/verification/employee-memory-center-v1/browser/`。

---

## 3. 文件边界（写域互斥）

**A（后端）**：`apps/admin-api/src/modules/memory/{memory.service.ts,memory.module.ts,memory.controller.ts}`、`src/modules/memory/__tests__/memory-private.spec.ts`、`docs/atlas/01-apps/admin-api/modules/audit.md`、`docs/PLAN-CLAIMS.md`。**不得改**前端、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、`scripts/source-size-baseline.json`、迁移。

**B（前端）**：新增 `src/api/memories.ts`、`src/pages/workbench/EmployeeMemoryDrawer.tsx`（或 `src/components/workbench/EmployeeMemoryDrawer.tsx`，二选一但需在报告中写明）；改 `src/components/workbench/WorkbenchEmployeeSection.tsx`、`src/pages/WorkbenchPage.tsx`、`src/pages/audit/index.tsx`、`src/locales/groups/{workbench,audit}.{zh,en}.ts`、`src/__tests__/{employee-memory-drawer,audit-action-labels}.test.tsx`。**不得改** `src/types/generated/**`、`src/locales/generated/**`、`scripts/source-size-baseline.json`、`apps/admin-api/**`、`e2e/**`。

**C（真 PG）**：新增 `apps/admin-api/test/employee-memory-center-real-pg.e2e-spec.ts`（如需 helper 可加 `.helpers.ts`）+ `artifacts/verification/employee-memory-center-v1/patch/**`。不改任何 `src/**`（反假绿临时改动须 `diff -q` 还原）。

**D（浏览器）**：新增 `apps/admin-web/e2e/employee-memory-center-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-memory-center.config.ts` + `artifacts/verification/employee-memory-center-v1/browser/**`。不改 `src/**` / 别人的 spec。

**公共纪律**：只改自己写域；别人改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖；不新增迁移；不 hand-write 生成类型。

---

## 4. 验证矩阵（AGENTS.md §4.4）

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（服务/控制器单测） | 审计成功/404不写/审计失败不影响业务/detail 不含正文；`check:audit-doc`、`check:interface-maps`、`check:size-caps` 绿 |
| B | 第 2 级（组件/页面单测） | 打开加载/搜索/新增/删除/空错态/审计标签；`lint:i18n`、`check:web-type-drift`、`check:size-caps` 绿 |
| C | 第 3 级（真 PG） | C1–C4 行级断言 + 真 audit_logs；反假绿两条转红 + 字节还原 |
| D | 第 4 级（真栈浏览器） | A 新增→搜索→删除、B 零可见；反假绿转红；截图 + evidence |

**反假绿至少两条**：C 的 owner 谓词删除 + 审计写点删除；D 的 UI 提交绕过。

---

## 5. 非目标 / 边界

1. 不做团队记忆、记忆升格审批、task_board、记忆编辑（只支持新增/删除；需要修改就删除后重加）、记忆导出。
2. 不证明 LLM 在下一轮真的读到记忆（R288/R290 已证明上下文注入；本程只证明用户能管理记忆与审计）。**删除只影响下一次上下文组装，不追回已生成回复/在途会话上下文。**
3. ADMIN 没有读他人 private 记忆的旁路（D-41 不变）；本程不新增任何管理端记忆浏览。
4. 不做记忆加密、向量检索、pgvector（Phase 2）；列表/搜索仍是 SQL `ILIKE` + 先过滤后召回。
5. 仅 Chromium；无 LLM/执行器。

---

## 6. 汇报格式（每切片）

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
