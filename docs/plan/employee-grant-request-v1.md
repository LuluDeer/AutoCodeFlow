# 员工授权申请 v1 · 使用者可发现、可申请，管理员一键审批（M9 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [digital-employee-program.md](digital-employee-program.md) Phase 1「员工工位 / 员工授权管理」、
> [user-offboarding-v1.md](user-offboarding-v1.md)（离职回收）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G10）

**R338–R346 已让「被授权的业务用户」能使用员工，但授权只能由 ADMIN 主动发放；业务用户既看不到未授权的已发布员工，也没有一条「申请开通」的路径——入职/转岗仍靠线下沟通，管理员不知道谁需要什么。本轮补员工授权自助申请 v1：业务用户在工作台发现已发布员工、提交一次申请（可选理由），ADMIN 在员工列表页看到待审批队列并批准/拒绝；批准即创建 active grant，申请人立即在「我的员工」看到该员工。**

一句话验收：
**① 业务用户在工作台「发现员工」看到已发布但未授权的员工 → 提交申请 → 状态变「待审批」；重复申请被幂等拒绝（409）。**
**② ADMIN 员工列表页看到待审批数/队列 → 批准 → 真 `employee_grant` 新增 active 行 + 申请人「我的员工」出现该员工；拒绝 → 申请变 rejected 且不建 grant。**
**③ 真 `audit_logs` 有 `employee.grant.request.create/approve/reject`，申请人/员工/决定人可追溯；审批只允许 pending 一次（重复批准 409，不重复建 grant）。**
**④ 真栈浏览器第 4 级：用户 UI 申请 → ADMIN UI 队列批准 → 用户刷新看到员工；招聘/离职/权限边界不回退。**

零新表由本轮新增 `employee_grant_request`（一条迁移 222）；零新 npm 依赖；不改 grant 的 E∩G 求值语义。

---

## 1. 现状与缺口（已核实）

| 层 | 已有 | 缺（本程补） |
|---|---|---|
| 员工发现 | `GET /employee-desk` 只返回「已授权 + E∩G 非空」的员工 | 业务用户看不到已发布但未授权的员工，也无申请入口 |
| 授权写面 | 单条/批量 create、quota、revoke（R283/R341–344） | 没有「申请 → 审批 → 建 grant」的记录与闭环 |
| 账号/员工管理 | 管理员可查员工、发授权 | 管理员没有待审批队列/计数，无法知道谁在等 |
| 审计 | `employee.grant.create/revoke/batch_*` | 申请/批准/拒绝三个动作无审计 |
| 验收 | 授权写面真 PG / 真栈 | 申请→审批→使用者可见的真库 + 真栈旅程 |

---

## 2. 冻结契约

### 2.1 切片 A：后端（表、服务、端点）

**A-1 迁移 `1790000000222-CreateEmployeeGrantRequest`**（先登记 `docs/PLAN-CLAIMS.md` 时间戳分配表，再建文件）：
- 新表 `employee_grant_request`：
  - `id uuid PK`
  - `employee_id uuid NOT NULL → employee(id) ON DELETE CASCADE`
  - `user_id int NOT NULL → users(id) ON DELETE CASCADE`
  - `status varchar(16) NOT NULL DEFAULT 'pending' CHECK IN ('pending','approved','rejected')`
  - `reason varchar(500) NULL`
  - `decision_note varchar(500) NULL`
  - `requested_at timestamptz NOT NULL DEFAULT now()`
  - `decided_at timestamptz NULL`
  - `decided_by varchar(64) NULL`
  - `grant_id uuid NULL → employee_grant(id) ON DELETE SET NULL`
  - `created_at/updated_at timestamptz NOT NULL DEFAULT now()`
  - CHECK：pending ⇒ `decided_at/decided_by/grant_id` 全 NULL；approved ⇒ `decided_at`、`decided_by`、`grant_id` 全非 NULL；rejected ⇒ `decided_at`、`decided_by` 非 NULL、`grant_id` NULL。
- 部分唯一索引 `uq_employee_grant_request_pending (employee_id,user_id) WHERE status='pending'`；`idx_employee_grant_request_status_requested (status,requested_at DESC)`；`idx_employee_grant_request_user (user_id,requested_at DESC)`。
- 实体 `employee-grant-request.entity.ts`；`EmployeeModule` 注册实体/service/controller。down 逆序删索引/表，可重复 revert；头注登记「为什么不是 grant 的字段」：申请是独立生命周期实体，不能被 grant 的 revoke/过期状态覆盖。

**A-2 用户侧 API（JWT，类 `EmployeeDeskController` 新增或新控制器，保持 `/employee-desk` 前缀）**：
- `GET /employee-desk/directory?page&pageSize`：已发布 + current version published 的全体员工（与工位同发布口径），每行 `{employeeId,name,title,avatar,currentVersion,capabilities, grantState:'granted'|'pending'|'none', pendingRequestId:string|null}`；分页默认 20/上限 100。只做读，不泄露他人 grant/申请。
- `POST /employee-desk/:employeeId/access-requests` body `{reason?: string ≤500}`：
  - 员工未发布/当前版本非 published ⇒ 409 `EMPLOYEE_NOT_PUBLISHED`；
  - 已有 active 未过期 grant ⇒ 409 `EMPLOYEE_GRANT_ALREADY_ACTIVE`（复用既有码）；
  - 已有 pending 申请 ⇒ 409 `EMPLOYEE_GRANT_REQUEST_PENDING`（新码）；
  - 成功插入 pending + 审计 `employee.grant.request.create`（resource `employee_grant_request`，resourceId requestId，detail `{employeeId, userId, reason, requestedAt}`）；返回 `{id,status:'pending',requestedAt}`。
- `GET /employee-desk/access-requests`（当前用户）：本人申请列表，含 `employeeName` / `status` / `reason` / `requestedAt` / `decidedAt` / `decisionNote`；分页默认 20。

**A-3 ADMIN 侧 API（JWT + `@Roles(ADMIN)`，前缀 `/employee-grant-requests`）**：
- `GET /employee-grant-requests?status=pending|approved|rejected&page&pageSize`：全量队列，join employee.name + users.username/email；按 `requestedAt DESC, id DESC`；默认 20/上限 100。
- `GET /employee-grant-requests/summary`：`{pending:number}`（员工列表页角标）。
- `POST /employee-grant-requests/:id/approve` body `{note?: string ≤500}`：
  - 事务内 `SELECT ... FOR UPDATE` 请求行；不存在 404 `EMPLOYEE_GRANT_REQUEST_NOT_FOUND`；非 pending 409 `EMPLOYEE_GRANT_REQUEST_NOT_PENDING`；员工/当前版本未发布 409 `EMPLOYEE_NOT_PUBLISHED`。
  - 已有 active 未过期 grant（并发/重复）⇒ 直接复用其 id；否则插入一条默认 grant（`principalKind='user', userId, capabilitySubset=[], scopeJson={}, quota={}, deviceBinding=[], expiryAt=null, status='active', grantedBy=actor.username`；DB 触发器仍校验收窄）；唯一冲突 23505 ⇒ 回读既有 active grant 复用（幂等）。
  - 更新请求 `status='approved', decidedAt=now, decidedBy=actor.username, grantId=<id>`；**同一事务**；审计 `employee.grant.request.approve` 事务后 best-effort（detail requestId/employeeId/userId/grantId/note/decidedBy）。
  - 响应 `{id,status:'approved',grantId,decidedAt}`。
- `POST /employee-grant-requests/:id/reject` body `{note?: string ≤500}`：事务锁行；非 pending 409；更新 rejected/decidedAt/decidedBy/decisionNote；审计 `employee.grant.request.reject`；响应 `{id,status:'rejected',decidedAt}`。
- 新增错误码：`EMPLOYEE_GRANT_REQUEST_PENDING`（409）、`EMPLOYEE_GRANT_REQUEST_NOT_FOUND`（404）、`EMPLOYEE_GRANT_REQUEST_NOT_PENDING`（409）；error-i18n 生成链。
- 不新增「取消申请」端点（v1 非目标）；重复申请在 pending 时直接 409。

**A-4 文档与生成链**：`docs/atlas/01-apps/admin-api/modules/audit.md` 补三个 action、头部计数按脚本；`docs/atlas/05-interfaces/rest-api.md` 补 4 条用户/管理路由；`docs/PLAN-CLAIMS.md` 迁移 222 行 + R347 claim 行。按序 `gen:error-i18n → openapi:export → gen:api-types → gen:api-reference`，二次运行逐字节一致；必要时补 `openapi-en-map.json`。

### 2.2 切片 B：前端（用户发现 + 管理员审批）

**B-1 用户侧（`api/employee-desk.ts` + 新 `EmployeeDirectoryDrawer.tsx`）**：
- 类型全从生成 schema 派生：`EmployeeDirectoryItemDto` / `EmployeeDirectoryListDto` / `EmployeeGrantRequestCreateDto` / `EmployeeGrantRequestResponseDto`。
- `fetchEmployeeDirectory(params)` / `requestEmployeeGrant(employeeId, body)` / `fetchMyGrantRequests(params)`。
- `WorkbenchEmployeeSection` 标题行加「发现员工」按钮（`data-testid="workbench-employee-discover"`），打开抽屉：
  - 列表每行：头像/姓名/岗位/能力数 + 状态（已开通 / 待审批 / 可申请）；可申请行有「申请开通」按钮（danger? primary link），点击弹 reason 输入（≤500，可选）+ 确认；成功后该行变「待审批」、toast、刷新；失败 `showApiError` 保留弹窗。
  - 空态说明「暂无已发布员工」；加载/错误重试三态。
  - 抽屉底部可显示「我的申请」最近 5 条状态（可选但建议，便于用户知道拒绝原因）；不泄露他人员工/申请。
- `WorkbenchSessionRail` 只做 prop 透传（与 memory 入口同款）；`WorkbenchPage` 根渲染抽屉。

**B-2 管理员侧（`api/employeeGrantRequests.ts` + `EmployeeGrantRequestsDrawer.tsx`）**：
- 类型全从生成 schema 派生：`EmployeeGrantRequestItemDto` / `EmployeeGrantRequestListDto` / `EmployeeGrantRequestSummaryDto` / decision DTO。
- `fetchGrantRequests` / `fetchGrantRequestSummary` / `approveGrantRequest` / `rejectGrantRequest`。
- `EmployeeListPage` 的 `PageHeader.extra` 加「授权申请 (N)」按钮（badge 数字取 summary，失败静默 0），打开抽屉：
  - 筛选 pending/approved/rejected（默认 pending）；表格列：员工、申请人（username/email）、理由、申请时间、状态；pending 行有「批准」「拒绝」文字按钮，点击弹确认 + note（≤500，可选）；成功后刷新列表 + summary + toast；失败 `showApiError` 不关闭。
  - 空态/加载/错误重试；桌面表格 + 移动卡片同款入口（移动端可只保留抽屉内的表格横向滚动，不另做卡片）。
- 审批动作成功后不需要刷新员工列表本身（除非员工页展示 grant 数；本页不展示），但刷新 summary。
- i18n：`workbench.employeeDiscover.*` / `empList.grantRequests.*` 成对；审计标签 `audit.action.employee_grant_request_create/approve/reject` 成对。

### 2.3 切片 C：真 PG 验收（第 3 级）

新增 `apps/admin-api/test/employee-grant-request-real-pg.e2e-spec.ts`（独立 schema `egreq_${RUN}`，真 Nest + 真 TypeORM + 真 HTTP + 真 `AuditService`，迁移 209/210/211/215 + 222）：
- **C1 申请/目录状态**：用户 A 申请员工 E → 201 pending；directory 对 A 返回 E `grantState='pending'`；再次申请 409 `EMPLOYEE_GRANT_REQUEST_PENDING`；用户 B 目录 E `grantState='none'` 且看不到 A 的申请。
- **C2 管理员队列**：ADMIN GET pending 看到 A 的申请（employee/user 名/理由）；summary pending 计数正确；非 ADMIN 403。
- **C3 批准**：ADMIN approve → 200 approved + grantId；真 `employee_grant` 新增 1 行 active（userId=A, employeeId=E, subset=[]）；A 的 `GET /employee-desk` 出现 E；重复 approve 409 `EMPLOYEE_GRANT_REQUEST_NOT_PENDING` 且 grant 行数不变。
- **C4 拒绝**：A 对另一员工申请 → ADMIN reject（note）→ 200 rejected、无 grant；A 再申请同员工 → 201 新 pending（唯一索引只挡 pending，历史 rejected 保留）。
- **C5 审计**：真 `audit_logs` 含 create/approve/reject 三类行，detail 含 employeeId/requestId/userId/grantId/note（按动作）；无密码/令牌。
- **C6 保护**：不存在 request 404 `EMPLOYEE_GRANT_REQUEST_NOT_FOUND`；非 pending 409；未发布员工申请 409 `EMPLOYEE_NOT_PUBLISHED`；所有失败零副作用。
- 反假绿至少两条：① approve 事务内不插 grant（只改 request status）⇒ C3 的 grant 行/员工 desk 可见断言转红；② 去掉目录的 grantState pending 过滤/映射 ⇒ C1 状态断言红；`cp` 逐字还原 + `diff -q` 0 + sha256 一致后复跑。

### 2.4 切片 D：真栈浏览器 L4

新增 `apps/admin-web/e2e/employee-grant-request-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-grant-request.config.ts`（API 3115 / web 5182，真 `dist/main` + 真 PG/Redis + 真 Chromium，双视口，不启 LLM/执行器）：
- D1 前置（真 API）：员工+发布版本+能力；业务用户 A（无 grant）；ADMIN 临时账号。
- D2 A 登录 → 工作台「我的员工」→「发现员工」→ 找到员工、显示「可申请」→ 点「申请开通」→ 填理由 → 确认 → 行变「待审批」、toast；截图。
- D3 ADMIN 真 UI 登录 → 员工列表页「授权申请 (1)」→ 抽屉 pending 行 A/员工/理由 → 点「批准」→ 确认 → toast；截图。
- D4 A 刷新工作台 →「我的员工」出现该员工（或 API 复核 + UI 可见）；截图；真 DB grant active。
- D5 拒绝路径（可复用 D2 对另一员工申请）：ADMIN 拒绝 → A 刷新看到 rejected/可重新申请（按实际 UI）；截图。
- 双视口 desktop/narrow；截图 ≤6 合计 + evidence JSON；反假绿：把 D3 的 UI 批准改为 API 直提 →「管理员抽屉行状态变化/批准后刷新」断言转红，还原后复跑全绿。

---

## 3. 文件边界（写域互斥）

**A（后端）**：`apps/admin-api/src/migrations/1790000000222-CreateEmployeeGrantRequest.ts`（新）、`src/modules/employee/entities/employee-grant-request.entity.ts`（新）、`employee-grant-request.service.ts`（新）、`employee-grant-request.controller.ts`（新或并入 employee.controller）、`employee-desk.controller.ts`/`employee-desk.service.ts`（新增目录/申请读面）、`dto/employee-grant-request.dto.ts`（新）、`employee.module.ts`、`common/errors/catalog/employee.ts`（按实际码表文件）、`docs/atlas/01-apps/admin-api/modules/audit.md`、`docs/atlas/05-interfaces/rest-api.md`、`docs/PLAN-CLAIMS.md`、生成物（error-i18n / openapi / api-types / api-reference / en-map）、单测（新 service/controller spec）。**不得改**前端、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、`scripts/source-size-baseline.json`。

**B（前端）**：新增 `src/api/employeeGrantRequests.ts`、`src/components/workbench/EmployeeDirectoryDrawer.tsx`、`src/components/employee-list/EmployeeGrantRequestsDrawer.tsx`；改 `src/api/employee-desk.ts`、`src/components/workbench/WorkbenchEmployeeSection.tsx`、`src/components/workbench/WorkbenchSessionRail.tsx`、`src/pages/WorkbenchPage.tsx`、`src/pages/EmployeeListPage.tsx`、`src/pages/audit/index.tsx`、`src/locales/groups/{workbench,empList,audit}.{zh,en}.ts`、相关 `src/__tests__`。**不得改** `src/types/generated/**`、`src/locales/generated/**`、`scripts/source-size-baseline.json`、`apps/admin-api/**`、`e2e/**`。

**C（真 PG）**：新增 `apps/admin-api/test/employee-grant-request-real-pg.e2e-spec.ts`（如需 helper 可加）+ `artifacts/verification/employee-grant-request-v1/patch/**`。不改任何 `src/**`。

**D（浏览器）**：新增 `apps/admin-web/e2e/employee-grant-request-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-grant-request.config.ts` + `artifacts/verification/employee-grant-request-v1/browser/**`。不改 `src/**`。

**公共纪律**：只改自己写域；别人改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖；不新增其它迁移。

---

## 4. 验证矩阵（AGENTS.md §4.4）

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（服务/控制器单测）+ 迁移/错误码/生成链 | 申请/目录/批准/拒绝/幂等/权限单测；`check:migrations`、`check:error-i18n`、`check:api-reference`、`check:audit-doc`、`check:size-caps` 绿 |
| B | 第 2 级（组件/页面单测） | 用户发现/申请/状态；管理员队列/批准/拒绝/角标；审计标签；`lint:i18n`、`check:web-type-drift`、`check:size-caps` 绿 |
| C | 第 3 级（真 PG） | C1–C6 行级断言 + 真 audit_logs；反假绿两条转红 + 字节还原 |
| D | 第 4 级（真栈浏览器） | 用户申请 → 管理员批准 → 用户可见；拒绝路径；反假绿；截图 + evidence |

**反假绿至少两条**：C 的 approve 不插 grant + 目录状态映射；D 的 UI 批准绕过。

---

## 5. 非目标 / 边界

1. 不做申请取消、批量审批、审批流多级/会签、通知（邮件/IM）与 SLA 提醒；申请只属于「员工 × 用户」一条 pending。
2. 不做员工市场排序/推荐/搜索高级筛选（v1 目录只分页 + 基本信息）。
3. 申请不指定 quota/expiry/能力收窄：批准生成默认 grant（subset=[]/quota={}/expiry=null），管理员可后续用 R341/R344 的 PATCH/撤销治理。
4. 不做 LDAP/企微/钉钉账号导入；业务用户必须已存在。
5. 不证明批准后真实 LLM 会话（D 只到工位可见/领取；模型调用不在本程）；仅 Chromium。
6. 审批人不能是申请人自己？本程不额外加限制（ADMIN 才可审批；管理员给自己申请员工由 grant create 语义照常处理），写在边界。

---

## 6. 汇报格式（每切片）

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
