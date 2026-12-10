# 团队记忆升格 v1 · 私人事实经审批共享（R355 切片任务书）

> 状态：契约冻结（2026-12-11）· 目标分支 `develop` · 上游：
> [employee-memory-center-v1.md](employee-memory-center-v1.md)（R345 私人记忆）、
> [digital-employee-program.md](digital-employee-program.md) Phase 2（记忆升格审批流）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G18）

**R345 的私人记忆只有本人可见，团队事实无法沉淀。本轮补「私人记忆升格」v1：用户把自己的 private 记忆申请升格为团队记忆；ADMIN 审批后生成 `scope='team'` 的共享行（`sensitive` 永远不可升格，D-18），团队成员（拥有该员工 active grant 的用户）可在工作台记忆抽屉查看团队记忆；申请/批准/拒绝全审计。**

一句话验收：
**① 用户在自己的 private 记忆上点「申请升格」→ 填理由 → 真 DB `memory_promotion_request` pending；重复申请 409；sensitive 409；**
**② ADMIN 在员工详情「记忆升格」面板看到申请与记忆正文 → 批准 → 真团队记忆行（scope=team、team_id=员工项目/默认项目、owner NULL、promoted_from 原 memory）生成；拒绝不生成；**
**③ 有员工 active grant 的用户能在「团队记忆」列表看到已批准内容；无 grant 403/空；他人 private 永远不可见；**
**④ 真 PG + 真栈双视口；反假绿转红。**

零新外部依赖；团队 = 拥有该员工 active grant 的用户集合（v1 口径，不引入 team 实体）；`team_id` 取员工 `projectId ?? DEFAULT_PROJECT_ID`。

---

## 1. 现状

- R345 `MemoryService` 只有 private 域读写；`Memory` 表已有 `scope/team_id/promoted_from` 字段和 `chk_memory_owner_by_scope`（private owner 必填、team team_id 必填且 owner NULL、sensitive 不能进 team）。
- 无升格申请表/审批 API/团队读面/UI。

---

## 2. 冻结契约

### 2.1 后端

**A-1 迁移 225 `CreateMemoryPromotionRequest`**：
- 新表 `memory_promotion_request`：
  - `id uuid PK`
  - `memory_id uuid NOT NULL → memory(id) ON DELETE CASCADE`
  - `employee_id uuid NOT NULL → employee(id) ON DELETE CASCADE`
  - `requester_user_id int NOT NULL → users(id) ON DELETE CASCADE`
  - `team_id uuid NOT NULL`
  - `status varchar(16) NOT NULL DEFAULT 'pending' CHECK IN ('pending','approved','rejected')`
  - `reason varchar(500) NULL`、`decision_note varchar(500) NULL`
  - `decided_at timestamptz NULL`、`decided_by varchar(64) NULL`
  - `promoted_memory_id uuid NULL → memory(id) ON DELETE SET NULL`
  - `created_at/updated_at timestamptz NOT NULL DEFAULT now()`
  - CHECK：pending ⇒ decision 列全 NULL；approved ⇒ promoted_memory_id 非空 + decided_at/by 非空；rejected ⇒ promoted_memory_id NULL + decided_at/by 非空。
  - 部分唯一索引 `uq_memory_promotion_pending (memory_id) WHERE status='pending'`；索引 `(status,created_at DESC)`、`(employee_id,status)`。
- 实体 `memory-promotion-request.entity.ts`；MemoryModule 注册；down 逆序。

**A-2 API**：
- `POST /employees/:id/memories/:memoryId/promote`（JWT，body `{reason? ≤500}`）：
  - 员工存在；memory 必须 `id + owner_user_id=当前用户 + scope='private'`，否则 404 `MEMORY_NOT_FOUND`（不泄露他人）；
  - `sensitivity='sensitive'` ⇒ 409 `MEMORY_TEAM_SENSITIVE_FORBIDDEN`；
  - 已有 pending 申请 ⇒ 409 `MEMORY_PROMOTION_PENDING`；
  - team_id = employee.projectId ?? `DEFAULT_PROJECT_ID`；插入 pending；审计 `employee.memory.promote_request`（detail `{memoryId,employeeId,requesterUserId,teamId,reason}`）；返回 request row。
- `GET /employees/:id/memories/team?page&pageSize`（JWT）：ADMIN 或拥有该员工 active 未过期 grant 的用户可读；返回 `scope='team' AND employee_id=:id` 的分页行（id/employeeId/scope/content/sensitivity/createdAt/promotedFrom），按 createdAt DESC；无 grant 且非 ADMIN 403 `EMPLOYEE_GRANT_MISSING`。
- `GET /employees/:id/memory-promotions?status=pending|approved|rejected`（ADMIN）：该员工申请列表，join memory 内容/敏感级 + requester username；分页 20/100。
- `POST /employees/:id/memory-promotions/:requestId/approve`（ADMIN，200）：
  - 事务锁 request；仅 pending 可批（非 pending 409 `MEMORY_PROMOTION_NOT_PENDING`）；
  - 源 memory 仍 private + 同员工 + sensitivity 非 sensitive；否则 409 `MEMORY_PROMOTION_SOURCE_INVALID`；
  - 插入 team memory（`scope='team'`, `team_id=request.team_id`, `owner_user_id=NULL`, `content/sensitivity`, `promoted_from=memory.id`）；更新 request approved/decidedAt/decidedBy/promotedMemoryId；审计 `employee.memory.promote`（detail memoryId/promotedMemoryId/employeeId/teamId/note）；返回 `{requestId,status:'approved',promotedMemoryId}`。
- `POST .../reject`（ADMIN，200）：锁行、仅 pending；更新 rejected/decidedAt/decidedBy/decisionNote；审计 `employee.memory.promote_reject`；返回 `{requestId,status:'rejected'}`。
- 新错误码：`MEMORY_NOT_FOUND`(404，可复用？若已有则复用)、`MEMORY_TEAM_SENSITIVE_FORBIDDEN`(409)、`MEMORY_PROMOTION_PENDING`(409)、`MEMORY_PROMOTION_NOT_PENDING`(409)、`MEMORY_PROMOTION_SOURCE_INVALID`(409)；按现有 catalog 实际文件补。
- 文档 rest-api/audit.md（3 actions）、PLAN-CLAIMS R355（迁移 225）、生成链。

**A-3 单测**：申请成功/重复/sensitive/他人 404；团队读面 grant/ADMIN/403；审批成功生成 team 行/审计；非 pending/源失效；拒绝；列表过滤。

### 2.2 前端

- `api/memories.ts`：`listTeamMemories(id, params)`、`requestMemoryPromotion(employeeId,memoryId,body)`、admin `listMemoryPromotions`/approve/reject（生成 schema 派生）。
- `EmployeeMemoryDrawer`：增加「私人记忆 / 团队记忆」Tabs；私人行加「申请升格」（`employee-memory-promote`），确认+reason ≤500，成功提示；团队 tab 展示 `scope=team` 内容/敏感级/时间；无 grant/无团队记忆空态。
- 员工详情页新增 `EmployeeMemoryPromotionsPanel`（ADMIN）：「记忆升格」表格（申请人/记忆预览/理由/申请时间/状态）+ pending 行批准/拒绝（note ≤500）+ 刷新；接在 usage 面板之后。
- 审计标签 `employee.memory.promote_request/promote/promote_reject` 成对。
- i18n `workbench.memory.teamTab/promote/...`、`empDetail.memoryPromotions.*` 成对。
- 测试：申请 payload/成功/失败；团队 tab；管理面板批准/拒绝/刷新/空态；审计标签。

### 2.3 真 PG（第 3 级）

新增 `apps/admin-api/test/memory-promotion-real-pg.e2e-spec.ts`（独立 schema `mprm_${RUN}`，迁移 209/210/211/213/215/217 + 225）：
- C1 用户 A 写 private memory → promote → pending；真表行 team_id/requester/reason；重复 409；sensitive 409；他人 memory 404。
- C2 ADMIN approve → true team memory row（scope=team/owner null/team_id/promoted_from）；request approved/promotedMemoryId；审计 promote 1 行；A 与 B（有 grant）team 列表可见；无 grant C 403。
- C3 ADMIN reject → rejected、无 team row、审计 PromoteReject；source private 仍可读；重复审批 409。
- C4 非 ADMIN 审批 403；不存在员工/request 404；非法 status 400；失败零副作用。
- 反假绿：① approve 不插 team memory ⇒ C2 行断言红；② team read 不加 scope='team' ⇒ 混入 private 行红；逐字还原 + sha256 一致后复跑。

### 2.4 真栈浏览器 L4

新增 `apps/admin-web/e2e/memory-promotion-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.memory-promotion.config.ts`（API 3122 / web 5189，真 dist+PG/Redis+Chromium）：
- 用户 A 工作台打开员工记忆抽屉 → 写 private memory（或 API seed）→「申请升格」→ 理由；ADMIN 员工详情「记忆升格」面板看到 pending → 批准 → 用户刷新团队 tab 看到内容；截图。
- 双视口 desktop/narrow；截图 ≤6 + evidence JSON；反假绿把 UI 批准改 API 直提 → 面板状态/团队可见断言红，还原后 2 passed。

---

## 3. 文件边界

**A（后端）**：新迁移 225、`memory/entities/memory-promotion-request.entity.ts`、`memory/memory-promotion.service.ts`、`memory/memory.controller.ts`（或新 controller）、`memory/memory.module.ts`、`memory/dto/memory-promotion.dto.ts`、`memory/memory.service.ts`（team read）、`common/errors/catalog/*`、`docs/atlas/01-apps/admin-api/README.md`/`06-infra/deployment-and-ci.md`/`05-interfaces/rest-api.md`/`01-apps/admin-api/modules/audit.md`、`docs/PLAN-CLAIMS.md`、生成物、`__tests__`。**不得改**前端源码、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、size 基线。

**B（前端）**：`src/api/memories.ts`、`components/workbench/EmployeeMemoryDrawer.tsx`、`pages/EmployeeDetailPage.tsx`、`pages/employee-detail/EmployeeMemoryPromotionsPanel.tsx`（新）、`locales/groups/workbench.{zh,en}.ts`/`employeeDetail.{zh,en}.ts`/`audit.{zh,en}.ts`、`pages/audit/index.tsx`、`__tests__` 相关。**不得改**生成物、e2e、`apps/admin-api/**`。

**C（真 PG）**：新增 `apps/admin-api/test/memory-promotion-real-pg.e2e-spec.ts` + `artifacts/verification/memory-promotion-v1/patch/**`；不改 `src/**`。

**D（浏览器）**：新增 `apps/admin-web/e2e/memory-promotion-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.memory-promotion.config.ts` + `artifacts/verification/memory-promotion-v1/browser/**`；不改 `src/**`。

**公共纪律**：只改自己写域；不 stage；用户工作区文件永不 stage；不新增依赖。

---

## 4. 验证矩阵

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级单测 + 迁移/生成链 | 申请/审批/团队读面/错误码/审计；`check:migrations`、`check:api-reference`、`check:size-caps` 绿 |
| B | 第 2 级组件单测 | 私人/团队 tabs、申请、管理面板批准/拒绝/空态 |
| C | 第 3 级真 PG | C1–C4 + 反假绿 |
| D | 第 4 级真栈 | 申请→管理批准→团队可见 + 双视口 + 反假绿 |

---

## 5. 非目标

1. 不做 team 实体/项目成员模型；团队=有该员工 active grant 的用户，team_id 仅取员工项目/默认项目。
2. 不做多级会签/撤销升格/批量升格；sensitive 永不可升格（D-18）。
3. 不把团队记忆注入 Agent LLM 上下文（v1 仅共享读面/UI；后续切片接入）。
4. 不做通知/邮件；仅 Chromium。

---

## 6. 汇报格式

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
