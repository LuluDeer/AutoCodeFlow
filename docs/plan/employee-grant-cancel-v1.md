# 员工授权申请撤销 v1 · 待审批申请可撤回（R354 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [employee-grant-request-v1.md](employee-grant-request-v1.md)（R347 申请闭环）、
> [employee-grant-experience-v2.md](employee-grant-experience-v2.md)（R350 批量审批）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G17）

**R347 的申请只有「管理员批准/拒绝」两个出口；用户提交后发现选错员工或不再需要，只能等管理员处理。本轮补待审批申请的本人撤销：申请人可撤回 pending 申请，状态变 `cancelled`，撤销后不生成 grant、不占 pending 唯一槽，可重新申请；ADMIN 队列不再出现；审计留痕。**

一句话验收：
**① 用户撤回自己的 pending 申请 → 200 `cancelled`；真 DB `status=cancelled`、`decidedAt/by` 有值、无 grant；同员工可立即重新申请；**
**② 他人无法撤（404 不泄露）、已批准/已拒绝/已撤销再撤 409；ADMIN 队列 pending 不含 cancelled；**
**③ 审计 `employee.grant.request.cancel` 一行（resource `employee_grant_request`，detail 含 requestId/employeeId/reason）；**
**④ 真 PG + 真栈双视口；反假绿转红。**

---

## 1. 现状

R347 表 `employee_grant_request.status` CHECK 仅 `pending|approved|rejected`；R347 §5 明确「不做取消」——本轮作为 v2 补上。`GET /employee-desk/access-requests` 返回本人全部申请；`EmployeeDirectoryDrawer` 底部「我的申请」最近 5 条已展示 status/reason/decisionNote。

---

## 2. 冻结契约

### 2.1 后端

**A-1 迁移 224 `AddEmployeeGrantRequestCancelled`**（先登记 PLAN-CLAIMS 时间戳）：
- 重建 `chk_employee_grant_request_status`：`pending|approved|rejected|cancelled`。
- 重建 `chk_employee_grant_request_decision`：`cancelled` 与 `rejected` 同形——`decided_at`、`decided_by` 非空、`grant_id` NULL。
- down：先把 `cancelled` 行转为 `rejected`（保留历史），再恢复旧 CHECK；可重复 revert；头注说明数据保真取舍。
- 实体 `EmployeeGrantRequestStatus` 加 `cancelled`；不新增表/索引。

**A-2 API**：
- `POST /api/employee-desk/access-requests/:requestId/cancel` body `{reason?: string ≤200}`（JWT）：
  - 只按 `id + user_id + status='pending'` 条件写；0 行时区分：不存在/非本人 404 `EMPLOYEE_GRANT_REQUEST_NOT_FOUND`；本人但非 pending 409 `EMPLOYEE_GRANT_REQUEST_NOT_PENDING`（复用既有码）；
  - 更新 `status='cancelled', decidedAt=now, decidedBy=username, decisionNote=reason??null`；**不建 grant**；
  - 审计 `employee.grant.request.cancel`（resource `employee_grant_request`、resourceId requestId、detail `{requestId,employeeId,userId,reason}`）；
  - 返回 `{id,status:'cancelled',decidedAt}`。
- `EmployeeGrantRequestMineItemDto.status` / admin `EmployeeGrantRequestItemDto.status` / filter DTO enum 加 `cancelled`；`GET /employee-grant-requests?status=cancelled` 可查询；summary 仍只计 pending。
- 文档 rest-api + audit.md 1 action；`docs/PLAN-CLAIMS` R354（迁移 224）；生成链二次一致。

**A-3 单测**：cancel 成功/他人 404/非 pending 409/重复 404 或 409 口径/audit detail/无 grant；列表 status cancelled；admin filter。

### 2.2 前端

- `api/employee-desk.ts`：`cancelMyGrantRequest(id, body?)`；mine status 类型加 cancelled。
- `EmployeeDirectoryDrawer` 的「我的申请」行：pending 显示「撤回申请」按钮（`employee-directory-my-request-cancel`），点击确认 + reason（≤200，可选）；成功刷新列表、toast；失败 `showApiError`；status label 加「已撤回」。
- i18n `workbench.employeeDiscover.cancelRequest/cancelConfirm/cancelReason/cancelled/cancelFail` 成对；审计标签 `employee.grant.request.cancel` 加 `audit.action.employee_grant_request_cancel`。
- 测试：撤回 payload/成功刷新/失败不误改/非 pending 无按钮/cancelled 标签；审计标签。

### 2.3 真 PG（第 3 级）

新增 `apps/admin-api/test/employee-grant-cancel-real-pg.e2e-spec.ts`（独立 schema `egcn_${RUN}`，真 Nest/TypeORM/HTTP/AuditService，迁移 209/210/211/215/217/222/224）：
- C1 用户 A pending → cancel 200 cancelled；真 DB status/decidedAt/decidedBy/decisionNote；无 grant；`employee.grant.request.cancel` 审计 1 行；同员工再申请 201 新 pending。
- C2 用户 B 撤 A 的请求 404；A 撤 approved/rejected/cancelled 均 409 `EMPLOYEE_GRANT_REQUEST_NOT_PENDING`；错误路径零写入/零审计。
- C3 ADMIN pending 队列/ summary 不含 cancelled；`?status=cancelled` 能查到；count 正确。
- C4 未登录 401；不存在 request 404；reason 超 200 400；失败零副作用。
- 反假绿：① cancel 只返回成功不写 DB ⇒ C1 status 断言红；② 条件写去掉 status='pending' ⇒ C2 已批准被改 cancelled 红；逐字还原 + sha256 一致后复跑。

### 2.4 真栈浏览器 L4

新增 `apps/admin-web/e2e/employee-grant-cancel-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-grant-cancel.config.ts`（API 3121 / web 5188，真 dist+PG/Redis+Chromium）：
- 用户 A 真 UI 申请员工 → 打开「我的申请」→ 撤回 → 状态「已撤回」、toast；ADMIN 授权申请抽屉 pending 不显示该条；同员工可重新申请；截图。
- 双视口 desktop/narrow；截图 ≤6 + evidence JSON；反假绿把撤回按钮改本地隐藏不调 API → 刷新后状态仍 pending 断言红，还原后 2 passed。

---

## 3. 文件边界

**A（后端）**：新增 `apps/admin-api/src/migrations/1790000000224-AddEmployeeGrantRequestCancelled.ts`；改 `entities/employee-grant-request.entity.ts`、`employee-grant-request.service.ts`、`employee-grant-request.controller.ts`、`employee-desk.controller.ts`（cancel 路由可放 desk controller）、`dto/employee-grant-request.dto.ts`、`__tests__/{employee-grant-request.service,employee-grant-request.controller}.spec.ts`、`docs/atlas/01-apps/admin-api/README.md`/`docs/atlas/06-infra/deployment-and-ci.md`、`docs/atlas/05-interfaces/rest-api.md`、`docs/atlas/01-apps/admin-api/modules/audit.md`、`docs/PLAN-CLAIMS.md`、生成物。**不得改**前端、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、size 基线。

**B（前端）**：`apps/admin-web/src/api/employee-desk.ts`、`components/workbench/EmployeeDirectoryDrawer.tsx`、`locales/groups/workbench.{zh,en}.ts`、`pages/audit/index.tsx`、`locales/groups/audit.{zh,en}.ts`、`__tests__/{employee-directory,audit-action-labels}.test.tsx`。**不得改**生成物、e2e、`apps/admin-api/**`。

**C（真 PG）**：新增 `apps/admin-api/test/employee-grant-cancel-real-pg.e2e-spec.ts` + `artifacts/verification/employee-grant-cancel-v1/patch/**`；不改 `src/**`。

**D（浏览器）**：新增 `apps/admin-web/e2e/employee-grant-cancel-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-grant-cancel.config.ts` + `artifacts/verification/employee-grant-cancel-v1/browser/**`；不改 `src/**`。

**公共纪律**：只改自己写域；不 stage；用户工作区文件永不 stage；不新增依赖。

---

## 4. 验证矩阵

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级单测 + 迁移/生成链 | cancel/404/409/审计/列表过滤；`check:migrations`、`check:api-reference`、`check:size-caps` 绿 |
| B | 第 2 级组件单测 | 撤回/确认/失败/非 pending/标签 |
| C | 第 3 级真 PG | C1–C4 + 反假绿 |
| D | 第 4 级真栈 | 用户撤回/ADMIN 不显示/可重新申请 + 双视口 + 反假绿 |

---

## 5. 非目标

1. 不做管理员撤回已批准授权（已有 revoke/offboard 路径）；撤销只对 pending 申请。
2. 不做撤销通知/邮件；不做批量撤销申请。
3. down 迁移把 cancelled 行转 rejected，是数据保真取舍（不删除历史）。
4. 仅 Chromium；D 不证明真实 LLM 会话。

---

## 6. 汇报格式

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
