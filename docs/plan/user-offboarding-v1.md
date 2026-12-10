# 员工离职治理 v1 · 一键停用、授权回收、节点脱管、审计留痕（M8 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [digital-employee-program.md](digital-employee-program.md) D-28（离职：grant 失效 → 节点 orphaned → 停派新任务 → 管理员处置）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G9）

**目前「禁用账号」只把 `isActive=false` 并 bump sessionVersion：登录与在途 JWT 会失效，但该用户已有的员工授权仍是 active，重新启用后权限原样回来；个人节点也只在硬删除用户时才 orphaned。企业离职需要一条原子、可审计的软离职：停用账号、撤销全部员工授权、个人节点转 orphaned、关闭在途员工线程，账号与审计历史保留（不硬删）。**

一句话验收：
**① ADMIN 在用户管理页对某业务用户点「离职处理」→ 确认 → 该用户 `isActive=false`、sessionVersion+1、所有 active employee grant 变 revoked、personal 节点变 orphaned、active/idle agent_thread 变 closed；响应逐项计数。**
**② 重复离职幂等：`deactivated=false`、其它计数 0，行状态不变。**
**③ 真 `audit_logs` 一行 `user.offboard`，detail 含四类计数与 reason，不含密码/令牌。**
**④ 该用户原密码登录 → 401 `ACCOUNT_INACTIVE`；非 ADMIN 调端点 403；自离职/最后一名管理员离职 400；不存在的用户 404，均零副作用。**
**⑤ 真栈浏览器第 4 级：ADMIN UI 离职 → 状态变「已禁用」→ 真库副作用 → 该用户登录失败。**

零新表、零迁移、零新 npm 依赖；不改用户删除/启用禁用既有语义；新增的离职动作是软删除，保留用户行与审计历史。

---

## 1. 现状与缺口（已核实）

| 层 | 已有 | 缺（本程补） |
|---|---|---|
| 账号停用 | `PATCH /users/:id {isActive:false}`：ADMIN-only、禁止自禁、bump sessionVersion、在途 JWT 401、API-Key owner_inactive 拒绝 | 只有停用；不触碰员工授权/节点/线程 |
| 员工授权 | R344 `batch-revoke` 可按员工 × 用户批量撤销 | 没有按**用户**跨员工回收的入口 |
| 节点 | `users.remove` 在硬删前把 personal online/offline 置 orphaned（`owner_user_id` FK SET NULL 前置） | 软离职不触发；管理员需手工逐设备处理 |
| 线程 | `EmployeeThreadSweepService` 按会话终态清 active 线程 | 用户离职时无法一次关闭其 active/idle 线程（S=[] fail-closed） |
| 审计 | `user.create/update/delete`；`employee.grant.*` | 无 `user.offboard`，无法从审计回答「谁在何时把谁离职、回收了多少授权/节点/线程」 |
| 验收 | 用户禁用单测 | 真 PG 副作用 + 真登录失权 + 真栈浏览器 |

**为什么不是「直接用删除用户」**：删除用户会 CASCADE 掉 employee_grant/memory 等行，且账号无法保留审计主体；离职是组织流程，通常先停用、保留账号 30–90 天供追溯，再决定硬删。

---

## 2. 冻结契约

### 2.1 切片 A：后端离职端点

**A-1 路由**：`POST /api/users/:id/offboard`，`@UseGuards(RolesGuard)` + `@Roles(UserRole.ADMIN)`；请求 DTO `OffboardUserDto { reason?: string（≤200，只进审计，不落 users 列） }`；响应 `UserOffboardResponseDto { userId:number, deactivated:boolean, grantsRevoked:number, nodesOrphaned:number, threadsClosed:number }`。

**A-2 `UserOffboardingService.offboard(userId, actor, dto?)`**（新文件，UsersModule provider）：
- 事务内：
  1. 目标不存在 ⇒ 404 `USER_ID_NOT_FOUND`；`actingUserId === userId` ⇒ 400 `USER_SELF_OFFBOARD_FORBIDDEN`；目标为 ADMIN 时对 admin 行集合 `SELECT ... FOR UPDATE`，若仅 1 名 ⇒ 400 `USER_LAST_ADMIN_CANNOT_OFFBOARD`（与 remove 同并发姿态）。
  2. 目标 `isActive=true` ⇒ `UPDATE users SET isActive=false, sessionVersion=sessionVersion+1, updatedAt=now() WHERE id=$1 AND isActive=true RETURNING id`，`deactivated=true`；已 false ⇒ `deactivated=false`、不再 bump（幂等）。
  3. `UPDATE employee_grant SET status='revoked', revoked_at=now(), updated_at=now() WHERE user_id=$1 AND status='active' RETURNING id` → `grantsRevoked`（system 行 user_id=NULL 不命中）。
  4. `UPDATE node SET status='orphaned', updated_at=now() WHERE owner_user_id=$1 AND capability_profile='personal' AND status IN ('online','offline') RETURNING id` → `nodesOrphaned`（shared 不动；已 orphaned/revoked 不动）。
  5. `UPDATE agent_thread SET status='closed', closed_at=now(), updated_at=now() WHERE user_id=$1 AND status IN ('active','idle') RETURNING id` → `threadsClosed`（system 线程 user_id=NULL 不命中）。
- 审计 `user.offboard` **事务提交后** best-effort：`resource:"user"`、`resourceId=String(userId)`、actor userId/username、detail `{deactivated, grantsRevoked, nodesOrphaned, threadsClosed, reason}`；失败只 warn，不回滚。
- 事务内全部写走传入 `manager` 的仓储；任何一步失败整笔回滚，不留半离职状态。
- 不删除 RefreshToken/API Key（isActive=false + sessionVersion 已使 JWT/API key 失效；保留行供审计）；不删 memory/audit。

**A-3 错误码**（`common/errors/catalog/auth.ts`，按既有 400/404/403 口径）：
- `USER_SELF_OFFBOARD_FORBIDDEN`（400，zh「不能对自己的账号执行离职处理」）
- `USER_LAST_ADMIN_CANNOT_OFFBOARD`（400，zh「不能对最后一个管理员执行离职处理」）
- 生成链：`gen:error-i18n` / error catalog registry / `docs/api-reference` 按既有脚本重跑；不得手改生成物。

**A-4 文档**：`docs/atlas/01-apps/admin-api/modules/audit.md` user 域补 `user.offboard`，头部计数按脚本实测；`docs/atlas/05-interfaces/rest-api.md` 补 `POST /users/:id/offboard` 行；`docs/PLAN-CLAIMS.md` R346 claim 行（无迁移，不占时间戳）。

**A-5 单测**：服务事务四类写、幂等、自离职/最后管理员/404/非 ADMIN 零副作用、审计 detail 精确；控制器路由/ADMIN/透传。用户既有 `remove` 与 `update` 回归不变。

### 2.2 切片 B：前端离职入口

**B-1 `api/users.ts`**：新增 `offboard(id, body?)`，请求/响应类型从 `components['schemas']` 派生（`OffboardUserDto` / `UserOffboardResponseDto`）。

**B-2 新组件 `UserOffboardingModal.tsx`**（独立组件，`UserManagementPage` 只接线）：
- 触发按钮「离职处理」（danger/link，仅 `isActive !== false` 的行可用）；弹窗展示影响说明：账号立即停用、在途会话失效、全部员工授权撤销、个人节点转待处置、在途员工线程关闭；reason 可选（maxLength 200，trim 空不传）。
- 提交调 `usersApi.offboard`；成功 toast 含 `grantsRevoked / nodesOrphaned / threadsClosed` 计数并刷新用户列表；失败 `showApiError` 不关闭。
- 自己那行禁用入口（后端兜底）；不把 userId/内部 UUID 以裸文本暴露。
- 为守住用户表操作列宽度：优先把「离职处理」放进现有操作列的 `Dropdown`「更多」菜单（与编辑/重置密码并列），或单独一个紧凑 danger 按钮；以不破坏既有 250px 列宽和移动卡功能对等为准。
- i18n `users.offboard.*` 放 users locale 单元（zh/en 成对）：trigger/title/desc/deactivate/revokeGrants/orphanNodes/closeThreads/reason/reasonPlaceholder/confirm/cancel/done/doneCounts/fail。

**B-3 审计标签**：`pages/audit/index.tsx` `ACTION_LABEL_KEYS` 补 `'user.offboard'`；`audit.{zh,en}.ts` 成对词条。该文件 +1 行触 size 棘轮，由 lead 独占重签。

### 2.3 切片 C：真 PG 验收 + 反假绿（第 3 级）

新增 `apps/admin-api/test/user-offboarding-real-pg.e2e-spec.ts`（独立 schema `offb_${RUN}`，真 Nest + 真 TypeORM + 真 HTTP + 真 `AuditService`；迁移清单按真实依赖，至少 users/employee/employee_grant/node/agent_thread 相关迁移）：
- **C1 四类副作用**：seed 目标用户（active）+ 2 条 active grant（另 1 条 revoked 不得计数）+ 2 个 personal 节点（online/offline；另 1 个 shared 不动）+ 2 条 active/idle agent_thread（另 1 条 closed 不动）→ `POST /users/:id/offboard` ⇒ 200 响应 `deactivated=true, grantsRevoked=2, nodesOrphaned=2, threadsClosed=2`；DB 逐行断言：user inactive + sessionVersion+1、active grant 全 revoked、personal 节点全 orphaned、shared/closed 不变、线程 closed+closed_at 非空。
- **C2 幂等**：同用户再次 offboard ⇒ 200 `deactivated=false, grantsRevoked=0, nodesOrphaned=0, threadsClosed=0`，行状态与 `sessionVersion` 不变（不再 bump）。
- **C3 登录失权**：offboard 后用原密码 `POST /api/auth/login` ⇒ 401 `ACCOUNT_INACTIVE`（以真实 auth 错误码为准）；同用户旧 JWT（若 e2e 可构造）在受保护端点 401（可选，若 auth 装配不便可只断言登录）。
- **C4 保护与零副作用**：自离职 400 `USER_SELF_OFFBOARD_FORBIDDEN`；最后一名 ADMIN 400 `USER_LAST_ADMIN_CANNOT_OFFBOARD`；不存在 id 404 `USER_ID_NOT_FOUND`；非 ADMIN 403；以上目标行/关联行零变化。
- **C5 审计**：真 `audit_logs` 一行 `user.offboard`，detail 严格 `{deactivated, grantsRevoked, nodesOrphaned, threadsClosed, reason}`，无 password/token 字段。
- **反假绿至少两条**：① 删/短路 grant UPDATE ⇒ C1 的 revoked 行断言转红；② 删/短路 node UPDATE ⇒ C1 的 orphaned 断言转红；`cp` 逐字还原、`diff -q` 0、sha256 一致、复跑全绿。产物 `artifacts/verification/user-offboarding-v1/patch/`。

### 2.4 切片 D：真栈浏览器 L4

新增 `apps/admin-web/e2e/user-offboarding-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.user-offboarding.config.ts`（API 3114 / web 5181，真 `dist/main` + 真 PG/Redis + 真 Chromium，双视口，不启 LLM/执行器）：
- D1 前置（真 API）：建能力→员工→发布版本、目标业务用户 + 一条 active grant、一个 personal 节点（可用注册接口或直接 seed）；回读 DB。
- D2 ADMIN 真 UI 登录 → 用户管理页 → 目标行 →「离职处理」→ 弹窗影响说明；截图。
- D3 确认离职 ⇒ toast 含计数、目标行状态变「已禁用」；真 DB：user inactive、grant revoked、节点 orphaned、审计 `user.offboard` 1 行；截图。
- D4 目标用户原密码登录 ⇒ 失败（页面显示禁用/凭据错误，API 401 `ACCOUNT_INACTIVE`）；截图。
- 双视口 desktop/narrow；截图 ≤6 合计 + evidence JSON（steps/gaps/pageErrors/apiAssertions/dbAssertions）。
- 反假绿：把 D3 的 UI 确认改成 API 直提交 ⇒「弹窗影响说明/按钮触发后 UI 状态」断言转红；还原后复跑全绿。

---

## 3. 文件边界（写域互斥）

**A（后端）**：新增 `apps/admin-api/src/modules/users/user-offboarding.service.ts`；改 `users.controller.ts`、`users.module.ts`、`dto/user-response.dto.ts`（或新增 offboard DTO 文件）、`common/errors/catalog/auth.ts`、`docs/atlas/01-apps/admin-api/modules/audit.md`、`docs/atlas/05-interfaces/rest-api.md`、`docs/PLAN-CLAIMS.md`、生成物（error-i18n / openapi / api-types / api-reference）。测试：`src/modules/users/__tests__/user-offboarding.service.spec.ts`（新）、`users.controller.spec.ts`。**不得改**前端、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、`scripts/source-size-baseline.json`、迁移。

**B（前端）**：新增 `src/components/users/UserOffboardingModal.tsx`；改 `src/api/users.ts`、`src/pages/UserManagementPage.tsx`、`src/pages/audit/index.tsx`、`src/locales/groups/{users,audit}.{zh,en}.ts`、`src/__tests__/{user-management,audit-action-labels}.test.tsx`（如存在）。**不得改** `src/types/generated/**`、`src/locales/generated/**`、`scripts/source-size-baseline.json`、`apps/admin-api/**`、`e2e/**`。

**C（真 PG）**：新增 `apps/admin-api/test/user-offboarding-real-pg.e2e-spec.ts`（如需 helper 可加 `.helpers.ts`）+ `artifacts/verification/user-offboarding-v1/patch/**`。不改任何 `src/**`（反假绿临时改动须 `diff -q` 还原）。

**D（浏览器）**：新增 `apps/admin-web/e2e/user-offboarding-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.user-offboarding.config.ts` + `artifacts/verification/user-offboarding-v1/browser/**`。不改 `src/**` / 别人的 spec。

**公共纪律**：只改自己写域；别人改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖；不新增迁移。

---

## 4. 验证矩阵（AGENTS.md §4.4）

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（服务/控制器单测）+ 错误码生成链 | 四类副作用/幂等/保护/审计分支单测；`check:error-i18n`、`check:api-reference`、`check:web-type-drift`、`check:size-caps` 绿 |
| B | 第 2 级（组件/页面单测） | 弹窗影响说明/计数/成功刷新/失败不关/自己禁用；审计标签；`lint:i18n`、`check:web-type-drift` 绿 |
| C | 第 3 级（真 PG） | C1–C5 行级断言 + 真 audit_logs + 真登录失权；反假绿两条转红 + 字节还原 |
| D | 第 4 级（真栈浏览器） | ADMIN UI 离职 → 状态/真库副作用 → 目标登录失败；反假绿；截图 + evidence |

**反假绿至少两条**：C 的 grant UPDATE 短路 + node UPDATE 短路；D 的 UI 确认绕过。

---

## 5. 非目标 / 边界

1. 不做硬删除（仍用现有 `DELETE /users/:id`），不做离职交接/资产回收工单/审批流；离职是 ADMIN 单步动作 + 审计。
2. 不做批量离职/CSV 导入（另立切片）；不做通知邮件/IM。
3. 不删除 RefreshToken/API Key/memory/audit 行；`isActive=false + sessionVersion+1` 已让 JWT 与 API-Key 失效，保留行供追溯。
4. 只处理 personal 节点；shared 节点不因单个使用者离职而停用（与 `users.remove` 同口径）。
5. 线程关闭只关闭 `user_id=该用户` 的 active/idle 线程，不关闭 system 线程；不杀执行器进程/不追回已生成回复。
6. 仅 Chromium；无 LLM/执行器。

---

## 6. 汇报格式（每切片）

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
