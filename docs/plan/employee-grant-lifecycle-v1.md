# 数字员工授权生命周期 v1 · 到期自动失效 + 批量撤销（M6 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [digital-employee-program.md](digital-employee-program.md) D-28（离职授权失效）、
> [employee-grant-batch-v1.md](employee-grant-batch-v1.md)（批量发放口径）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G7）

**R343 让管理员能一次给 ≤200 人发授权，但授权没有「结束」：到期后行仍停在 `active`（部分唯一索引继续占位，同一用户重新授权会 409/被跳过），管理员也仍然只能逐行撤销。本轮补齐授权生命周期的后半段——到期自动失效（可审计、可立即重新授权）与批量撤销（≤200 人、原子校验、幂等跳过），并让管理端看见「已过期」状态、能在员工详情页一次收回一批人的访问。**

一句话验收：
**① 某用户已有一条过期 `active` grant ⇒ ADMIN 再批量发放同一用户 ⇒ `created=1, skipped=0`，旧行变 `status='expired'`、新行 active；不再撞 `uq_employee_grant_active`。**
**② ADMIN 在员工详情页「批量撤销」勾选 2 条 active grant → 真库 2 行变 `revoked`；同批重提 ⇒ `revoked=0, skipped=2`（幂等）；任一 userId 不存在 ⇒ 400 `VALIDATION_FAILED` 零写入。**
**③ 过期扫描/懒失效写 `employee.grant.expire`，批量撤销写 `employee.grant.batch_revoke`；真 `audit_logs` 行级可查。浏览器旅程第 4 级断言「已过期」标签、重新发放、批量撤销与业务用户失权。**

一条迁移（`1790000000221`，只改 `employee_grant` 两个 CHECK 约束）+ 零新表 + 零新 npm 依赖；不改 v1/v2 的 create/quota/verdict 语义。

---

## 1. 现状与缺口（已核实）

| 层 | 已有 | 缺（本程补） |
|---|---|---|
| 状态模型 | `employee_grant.status` 仅 `active / revoked`；`chk_employee_grant_status` 封闭值域 | 无 `expired` 终态；过期行长期停留 `active` |
| 唯一性 | 部分唯一索引 `uq_employee_grant_active (employee_id,user_id) WHERE status='active'` | 过期行占着 active 槽位 ⇒ 重新授权路径被自己挡死 |
| 写入 | `create` 依赖唯一索引冲突报 `EMPLOYEE_GRANT_ALREADY_ACTIVE`；`batchCreate` 把任何 `status='active'` 都算 skipped | 过期语义在写面完全缺失（不是「等 cron 清」而是「根本没人清」） |
| 清扫 | 无 | 定时任务把 `expiry_at <= now()` 的 active 行转 `expired`（多副本 leader 门禁） |
| 读面 | `findActiveForUser` / desk 在内存里过滤过期（fail-closed）；`list` 原样返回 DB status | 管理端把过期行显示成「生效中」；列表只有 userId，没有可读身份 |
| 撤销 | 单条 `POST /employees/:id/grants/:grantId/revoke`（仅 active） | 批量撤销（离职/项目结束一次收回一批人） |
| 审计 | `employee.grant.create/revoke/batch_create/quota.updated` | `employee.grant.expire`（系统终止）、`employee.grant.batch_revoke`（管理员批量收回） |
| 验收 | 单条/批量发放真 PG e2e | 过期后重新授权、清扫、批量撤销、迁移 up/down 的真库证据 + 真栈浏览器 |

**这是真实缺陷不是理论问题**：授权带 `expiryAt` 是 v1 起就有的能力；到期后用户侧被 `findActiveForUser` 拒绝（403），但管理端仍显示「生效中」，且同一用户无法重新授权（单条 23505 → 409；批量被 `skipped`）。

---

## 2. 冻结契约

### 2.1 切片 A：后端（状态、清扫、批量撤销）

**A-1 迁移 `1790000000221-AddEmployeeGrantExpiredStatus`**（先登记 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表，再建文件）：
- `up`：`DROP CONSTRAINT IF EXISTS chk_employee_grant_status` → 重建 `CHECK ("status" IN ('active','revoked','expired'))`；`DROP CONSTRAINT IF EXISTS chk_employee_grant_revoked_ts` → 重建 `CHECK (("status"='active' AND "revoked_at" IS NULL) OR ("status" IN ('revoked','expired') AND "revoked_at" IS NOT NULL))`。
- `down`：先把 `status='expired'` 的行转 `status='revoked'`、`revoked_at=COALESCE("revoked_at","expiry_at",now())`，再按相反顺序恢复旧两条约束；可重复 revert。
- 迁移头注写清依据（D-28 / R1 `clearGrant`+`grantMessage` 的「到期即撤权」语义、R6 `ownerLifecycleEvents` 的「过期即断连并失效令牌」语义，只借思路不复制代码），以及 `expired` 与 `revoked` 的区别（系统到期 vs 管理员主动收回）。
- 实体 `EmployeeGrantStatus` 扩为 `"active" | "revoked" | "expired"`。

**A-2 `EmployeeGrantService` 纯服务能力**：
- 新增 `expireOverdue(now = new Date()): Promise<ExpiredGrantRow[]>`：单条条件 `UPDATE "employee_grant" SET "status"='expired', "revoked_at"="expiry_at", "updated_at"=now() WHERE "status"='active' AND "expiry_at" IS NOT NULL AND "expiry_at" <= $1 RETURNING "id","employee_id","user_id","principal_kind","principal_ref","expiry_at"`；返回逐行事实。任何 DB 错误向上抛（由 cron 闸兜）。
- 私有 `expireOverdueForEmployee(manager, employeeId, userIds?, now?)`：同款条件 + 员工/指定用户过滤，供写路径在同一事务内先「结清过期旧行」。
- `create`：事务内拿到员工 advisory lock 后、insert 前，先对 `(employeeId, [dto.userId])` 执行懒失效；旧过期行变 `expired`，新 insert 不再撞唯一索引。
- `batchCreate`：事务内 advisory lock 后、`existing` 查询前，先对 `(employeeId, ids)` 懒失效；`skipped` 只统计真正 active 的行。
- 懒失效产生的每条 `active→expired` 都写 `employee.grant.expire` 审计（事务外 best-effort，`resource:"employee"`、`resourceId=employeeId`、detail `{employeeId, grantId, userId, principalKind, principalRef, expiredAt, trigger:'lazy'}`）；审计失败只 warn。
- `list(employeeId)`：返回行附带 `username` / `email`（**一次** `users` 批量查询，禁止 N+1；system 行或用户已删为 null）。仍按 `grantedAt DESC`。
- `batchRevoke(employeeId, dto, user)`：
  - DTO `BatchRevokeEmployeeGrantDto`：`userIds: number[]` 1–200 去重、`@IsInt({each:true})`；`reason?: string` 最长 200 字（只进审计，不落库）。
  - 事务内：`requireEmployee` → 员工级 advisory lock → 懒失效（同员工全部到期行）→ 批量校验 user id 存在（任一不存在 ⇒ 400 `VALIDATION_FAILED` 并列缺失 id，**零写入**）→ 查指定用户的 active 行 → 单条条件 `UPDATE ... WHERE "id" = ANY($1::uuid[]) AND "status"='active' RETURNING "id","user_id"` 置 `revoked` + `revoked_at=now()`。
  - 无 active 行的用户进 `skippedUserIds`（已撤销/已过期/从未授权都不报错，幂等）；响应 `{revoked, skipped, revokedGrantIds, skippedUserIds}`。
  - 审计 `employee.grant.batch_revoke`，detail `{employeeId, revoked, skipped, userIds: revokedUserIds, skippedUserIds, reason, revokedBy}`；事务外 best-effort。
- `revoke` 单条行为不变：仍只允许 `status='active'`；`expired` 行走 `EMPLOYEE_GRANT_NOT_ACTIVE` 409（由状态决定，不额外加锁）。
- `updateQuota` 行为不变：`expired` 不是 active ⇒ 既有 400 `EMPLOYEE_GRANT_INVALID`。

**A-3 清扫服务 `EmployeeGrantExpiryService`**（新文件 `employee-grant-expiry.service.ts`，加入 `EmployeeModule.providers`）：
- `@Cron("*/5 * * * *")`，方法体必须 `guardedCron("employee.expireOverdueGrants", logger, () => ...)` 包裹（cron-guard 硬规则），并先过 `LeaderGateService.isLeader`（@Optional，standalone 装配缺席时不启用门禁）；非 leader 直接返回、不查库。
- 调 `grantService.expireOverdue()`，>0 时 `logger.warn` 留痕；不新增运行指标（避免 metric 文档面扩散）。
- 清扫产生的每条 `active→expired` 写 `employee.grant.expire` 审计（`trigger:'sweep'`），审计失败只 warn、不回滚状态。

**A-4 响应 DTO / 路由**：
- `EmployeeGrantResponseDto.status` 描述改 `active / revoked / expired`；新增可选 `username?: string | null`、`email?: string | null`。
- `toEmployeeGrantDto` 计算**有效状态**：`status='active'` 且 `expiryAt <= now()` ⇒ 返回 `'expired'`（即使清扫尚未跑到，管理端也不说谎）；`revokedAt` 原样。
- 新增 `BatchRevokeEmployeeGrantResponseDto`。
- `EmployeeGrantController` 新增 `@Post(":id/grants/batch-revoke")`，类级 JWT + `@Roles(UserRole.ADMIN)`，**必须放在 `:id/grants/:grantId/...` 之前不影响既有路由匹配**（Nest 静态段优先，保持与 batch 同位置）。

**A-5 文档与生成链**：
- `docs/atlas/01-apps/admin-api/modules/audit.md`：employee 域动作行补 `employee.grant.batch_revoke` / `employee.grant.expire`，头部 action/域计数按 `check-audit-actions-doc` 实测同步。
- `docs/atlas/01-apps/admin-api/README.md`：迁移数 176→177（首尾 `1790000000221` 描述）。
- `docs/atlas/05-interfaces/rest-api.md`：员工授权行补 `POST /employees/:id/grants/batch-revoke`。
- 按序 `npm run openapi:export` → `npm run gen:api-types` → `npm run gen:api-reference`；二次重跑逐字节一致；需要时补 `scripts/api-i18n/data/openapi-en-map.json`（新路由注解自带英文则不动）。
- `docs/PLAN-CLAIMS.md`：补迁移分配表 `1790000000221` 行 + 本轮 claim 行。

### 2.2 切片 B：前端（状态可见 + 批量撤销入口）

**B-1 `api/employees.ts`**：新增 `batchRevokeGrants(employeeId, body)`，请求/响应类型全部从 `components['schemas']` 派生（禁止顶层手写镜像）；`EmployeeGrant` 自动带 `username`/`email`。

**B-2 新增独立组件 `EmployeeGrantBatchRevokeModal.tsx`**：
- 自带「批量撤销」触发按钮与弹窗开关；`EmployeeGrantsPanel` 只加 1 import + 1 JSX（净增 ≤2 行）。
- 弹窗列出**当前 active（按有效状态判断，排除已过期）**的授权行：勾选列、用户名（`username ?? #userId`）、邮箱、过期时间、配额摘要；支持全选当前可撤销行；显示已选 N 条。
- `reason` 可选（`Input.TextArea` maxLength 200，留空不传）；确认文案「将撤销 N 条授权，相关用户将立即失去该员工的访问权限」。
- 提交调批量端点；成功 toast 含 `revoked/skipped`；`onRevoked()` 让面板 `fetchGrants()` 重拉；失败 `showApiError` 不关闭不重拉。
- 无 active 行时按钮禁用并提示「没有可撤销的授权」。

**B-3 `EmployeeGrantsPanel.tsx`**：
- `statusTag` 三分支：active 绿 / revoked 默认 / expired 橙（`empDetail.grants.status.expired`）。
- 行内「调整配额 / 撤销」入口只对**有效 active** 显示（用同一 `isGrantActive` 纯函数判断，`status==='active' && !expired`），过期行不得露出可操作按钮。
- 列表「用户 ID」列改为「用户」：优先 `username`，次选 `email`，最后 `#userId`；移动卡同步。
- 仅此两类改动；批量撤销逻辑全在新组件。

**B-4 审计标签**：`pages/audit/index.tsx` 的 `ACTION_LABEL_KEYS` 补 `'employee.grant.batch_revoke'` / `'employee.grant.expire'`；`locales/groups/audit.{zh,en}.ts` 加成对词条。**该文件每 +1 行会触 size 棘轮，由 lead 独占重签，B 不碰 `scripts/source-size-baseline.json`。**

**B-5 i18n**：新增键放 `empDetail`（批量撤销弹窗）与 `audit`（动作标签）单元，成对点号字面量；不得放 shell 单元。至少覆盖：`empDetail.grants.status.expired`、`empDetail.grants.batchRevoke.trigger/title/ok/cancel/reason/reasonPlaceholder/confirm/empty/selected/done/fail`、`audit.action.employee_grant_batch_revoke`、`audit.action.employee_grant_expire`。

### 2.3 切片 C：真 PG 验收 + 反假绿（第 3 级）

新增 `apps/admin-api/test/employee-grant-lifecycle-real-pg.e2e-spec.ts`（独立 schema `glife_${RUN}`，真 Nest + 真 TypeORM + 真 HTTP + 真 `AuditService` 写 `audit_logs`；迁移清单含 209/210/211/215/**221**）：
- **C1 过期后批量重发**：seed 一条 `status='active'` 且 `expiry_at=2020-01-01` 的 grant → `POST /grants/batch` 同 userId ⇒ 201 `created=1, skipped=0`；DB 两行：旧行 `status='expired'` 且 `revoked_at=expiry_at`、新行 `status='active'`；`employee.grant.expire` 审计行 detail 对得上。
- **C2 过期后单条重发**：同 C1 场景走 `POST /grants` ⇒ 201 新行；旧行 expired；不得再出现 409 `EMPLOYEE_GRANT_ALREADY_ACTIVE`。
- **C3 清扫**：seed 两条过期 active + 一条未来 active → `EmployeeGrantService.expireOverdue(fixedNow)` ⇒ 返回 2 行，状态/`revoked_at` 逐字；未来行不动；真审计 2 行 `employee.grant.expire`（trigger=sweep）。
- **C4 批量撤销**：2 个 active → `POST /grants/batch-revoke` ⇒ 200/201 `revoked=2`；DB 两行 revoked + `revoked_at` 非空；真审计 detail 含 reason/userIds；同批重提 ⇒ `revoked=0, skipped=2`、行数不变；含不存在 userId ⇒ 400 `VALIDATION_FAILED` 且零新增/零状态变化。
- **C5 读面**：`GET /grants` 对「DB active 但已过期」返回 `status='expired'`；`username`/`email` 与 seed 用户一致；system 行为 null。
- **C6 迁移 221**：`up` 后 CHECK 接受 expired；`down` 把 expired 转 revoked 并恢复旧 CHECK（插入 expired 被拒）；再 `up` 恢复；全幂等。
- **反假绿至少两条**（人工执行、产物 `artifacts/verification/employee-grant-lifecycle-v1/patch/`）：① 删/短路 `create`/`batchCreate` 的事务内懒失效 ⇒ C1 必须撞 23505 转红；② 短路批量撤销的 UPDATE ⇒ C4 的 DB 行断言转红；`cp` 逐字还原、`diff -q` exit 0、sha256 一致、复跑全绿。

### 2.4 切片 D：真栈浏览器 L4

新增 `apps/admin-web/e2e/employee-grant-lifecycle-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-grant-lifecycle.config.ts`（独立端口 API 3112 / web 5179，真 `dist/main` + 真 PG/Redis + 真 Chromium，不启 LLM/执行器）：
- **D1 前置（真 API）**：新建员工 + 2 个用户；user1 创建一条 `expiryAt` 已过去的 grant（API 接受历史时间），user2 创建一条 active grant；回读 DB 两行。
- **D2 真 UI 过期可见**：ADMIN 登录 → 员工详情 → 授权表 user1 行显示「已过期」（不是「生效中」），用户名可见，且该行无「调整配额/撤销」按钮；截图。
- **D3 真 UI 批量重发**：点「批量授权」勾选 user1 → 提交 ⇒ toast「新建 1，跳过 0」；API 回读 user1 有两行（旧 expired / 新 active），active 总数 0→1（user2 原 1）。
- **D4 真 UI 批量撤销**：点「批量撤销」勾选 user1+user2 两条 active → 填原因 → 提交 ⇒ toast「撤销 2，跳过 0」；DB active 0 行、两行 revoked；同批重提 ⇒ toast「撤销 0，跳过 2」行数不变。
- **D5 失权副作用（真 API）**：用 user1 登录 token 在 D3 后 `POST /api/employee-desk/:employeeId/sessions` 得 201（证明重发有效），D4 后再发一次 ⇒ 403 `EMPLOYEE_GRANT_MISSING`（证明撤销真的收回访问）。
- 双视口 desktop/narrow；截图 ≤6（合计）+ evidence JSON；**反假绿**：把 D3/D4 的 UI 勾选改成 API 直提交 ⇒「弹窗内已选 N 条」断言必须转红，还原后复跑全绿。

---

## 3. 文件边界（写域互斥）

**A（后端）**：`apps/admin-api/src/migrations/1790000000221-AddEmployeeGrantExpiredStatus.ts`（新）、`src/modules/employee/entities/employee-grant.entity.ts`、`src/modules/employee/employee-grant.service.ts`、`employee-grant.controller.ts`、`employee-grant-expiry.service.ts`（新）、`employee.module.ts`、`dto/employee-grant.dto.ts`、`src/modules/employee/__tests__/employee-grant.service.spec.ts`、`__tests__/employee-grant.controller.spec.ts`、`__tests__/employee-grant-expiry.service.spec.ts`（新）、`docs/atlas/01-apps/admin-api/modules/audit.md`、`docs/atlas/01-apps/admin-api/README.md`、`docs/atlas/05-interfaces/rest-api.md`、`docs/PLAN-CLAIMS.md`、生成物（`openapi.json` / `api-types.ts` / `api-reference.md` / `openapi-en-map.json`）。**不得改**前端、e2e spec、`docs/plan/**`、`AGENTS.md`、`Makefile`、`scripts/source-size-baseline.json`。

**B（前端）**：新增 `src/pages/employee-detail/EmployeeGrantBatchRevokeModal.tsx`；改 `src/api/employees.ts`、`src/pages/employee-detail/EmployeeGrantsPanel.tsx`、`src/pages/audit/index.tsx`、`src/locales/groups/{employeeDetail,audit}.{zh,en}.ts`、`src/__tests__/{employee-grants-panel,employee-grant-batch-revoke,audit-action-labels}.test.tsx`。**不得改** `src/types/generated/**`、`src/locales/generated/**`、`scripts/source-size-baseline.json`、`apps/admin-api/**`、`e2e/**`。

**C（真 PG）**：新增 `apps/admin-api/test/employee-grant-lifecycle-real-pg.e2e-spec.ts` + `artifacts/verification/employee-grant-lifecycle-v1/patch/**`。不改任何 `src/**`（反假绿临时改动须 `diff -q` 还原）。

**D（浏览器）**：新增 `apps/admin-web/e2e/employee-grant-lifecycle-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-grant-lifecycle.config.ts` + `artifacts/verification/employee-grant-lifecycle-v1/browser/**`。不改 `src/**` / 别人的 spec。

**公共纪律**：只改自己写域；别人改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖；不新增迁移（除 A 的 221）。

---

## 4. 验证矩阵（AGENTS.md §4.4）

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（服务/控制器/cron 单测）+ 生成链幂等 | 懒失效/清扫/批量撤销/审计分支单测；`check:migration-symmetry`、`check:migrations`、`check:audit-doc`、`check:api-reference`、`check:web-type-drift`、`check:size-caps` 绿 |
| B | 第 2 级（组件/页面单测） | 过期标签/按钮隐藏/多选→payload→结果提示→重拉；审计标签测试绿；`lint:i18n`、`i18n-route-units`、`check:web-type-drift` 绿 |
| C | 第 3 级（真 PG） | C1–C6 行级断言 + 真审计；反假绿两条转红 + 字节还原 |
| D | 第 4 级（真栈浏览器） | 真 UI 过期可见 → 批量重发 → 批量撤销 → 业务用户失权；反假绿转红；截图 + evidence |

**反假绿至少两条**：C 的懒失效短路 + 批量撤销短路；D 的 UI 勾选绕过。

---

## 5. 非目标 / 边界

1. 不做用户账号批量导入（D-31 另立切片）；不做组织架构/部门。
2. 不终止已创建的会话：撤销/到期只阻止**新会话**与新工具调用求值（`employee_chat` 每次工具调用走 E∩G 求值）；在途模型调用与已生成回复不追回，写进边界。
3. 不做到期提醒/通知、不做批量延长有效期、不做审批流。
4. `reason` 只写审计 detail，不新增 `revoke_reason` 列；过期时间按服务端时钟判定，不处理客户端时区。
5. 上限 200 用户/批；超过需分次。
6. 浏览器仅 Chromium；无 LLM/执行器证明（本程只到授权写面与 desk 闸门）。

---

## 6. 汇报格式（每切片）

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
