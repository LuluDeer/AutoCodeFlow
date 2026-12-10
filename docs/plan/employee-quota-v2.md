# 员工配额治理 v2 · 可调整、可审计、真栈可验收（M4b 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [employee-quota-v1.md](employee-quota-v1.md)（已交付 Round 341）、[digital-employee-program.md](digital-employee-program.md) Phase 1
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G5）

**v1 把配额变成了真闸门，但管理员只能「建授权时定死、要改就撤销重建」；业务用户越界时看到的是带 UUID 与英文规则码的报错；验收只到真 PG，没有真浏览器旅程，审计也只是 `jest.fn` 桩。v2 把这三件事一次收掉。**

一句话验收：
**① 管理员在授权列表点「调整配额」→ 改 `dailyRuns` 1→2 → 真 PATCH 落库（只改传入字段，`null` 清规则）→ 审计表多一行 `employee.grant.quota.updated`（before/after 可查）；**
**② 业务用户在真浏览器里被配额拦住时看到「今日次数已用完，请稍后或联系管理员」这类业务文案（不出现员工 UUID、不出现 `dailyRuns` 原码）；管理员提额后同一用户可继续开会话；**
**③ 真栈浏览器断言落到 `agent_sessions` 行级副作用，且反假绿能把断言打红。**

零新表、零迁移、零新 npm 依赖；不改 v1 verdict 语义；不扩 `employee_chat` 工具白名单。

---

## 1. 现状与缺口（已核实）

| 层 | 已有（v1） | 缺（v2） |
|---|---|---|
| 授权写面 | `EmployeeGrantController` 三端点全 ADMIN：`GET/POST /employees/:id/grants`、`POST …/:grantId/revoke`；`quota` 只在 create 可写 | `PATCH …/:grantId/quota`：已发授权的原地改配额（含清空单条规则），并发不丢更新，审计留痕 |
| 错误文案 | 错误码 `EMPLOYEE_QUOTA_EXCEEDED`（429）已生成 zh/en，文案含 `{{employeeId}}` 与 `{{rule}}` 原值 | 工位侧按码翻译时把 UUID / `dailyRuns` 原码暴露给业务用户；需业务化映射 |
| 工位刷新 | 工位行有 `remainingDailyRuns`（v1），开会话成功后不重拉 | 开会话成功后重拉 desk 列表，剩余次数即时归零/回升 |
| 验收 | 真 PG e2e 4 例（审计用 `auditLog` jest.fn 桩） | 真审计表落库断言 + 真 admin-api + 真 PG/Redis + 真 Chromium 的用户旅程（第 4 级） |

---

## 2. 冻结契约

### 2.1 切片 A：后端 PATCH + 真审计

**A-1 端点**：`PATCH /api/employees/:id/grants/:grantId/quota`，类级 `JwtAuthGuard` + `@Roles(UserRole.ADMIN)`（与既有三端点同口径）。

**A-2 请求 DTO `UpdateEmployeeGrantQuotaDto`**（新增于 `dto/employee-grant.dto.ts`）：
- 三个字段 `dailyRuns?: number | null`、`monthlyRuns?: number | null`、`maxActive?: number | null`，全部可选。
- **语义**：省略 = 保持原值；`null` = 清除该规则；正整数 = 覆盖该规则。范围沿用 v1（1–10000 / 1–100000 / 1–1000），`@IsInt/@Min/@Max/@IsOptional/@IsNullable` 按实际装饰器可用性实现。
- 至少含一个键，否则 400 `VALIDATION_FAILED`（禁止静默 no-op）。
- **合并后**仍须满足 `dailyRuns <= monthlyRuns`（同时存在时），否则 400 `VALIDATION_FAILED`；复用 v1 `assertQuotaCompatible`，不改其签名语义。
- 员工不存在 → 404 `EMPLOYEE_NOT_FOUND`；grant 不属于该员工 → 404 `EMPLOYEE_GRANT_NOT_FOUND`；grant 非 active / 已过期 → **400** `EMPLOYEE_GRANT_INVALID`（复用既有码与其既有 400 语义，不新增码、不改 catalog；2026-12-10 lead 裁决：契约初稿误写 409，若硬改会把 v1 create/revoke 的既有 400 语义一并改变，代价大于收益）。

**A-3 服务 `EmployeeGrantService.updateQuota(employeeId, grantId, dto, user)`**：
- 事务内**行锁**（`SELECT … FOR UPDATE` / 既有 advisory lock 二选一，由 CodeGraph 确认项目惯例）读 grant → 合并 quota → 保存；禁止「先读后写」无锁导致丢更新。
- 返回 `EmployeeGrantResponseDto`（沿用 `toEmployeeGrantDto`）。
- 生效后 v1 闸门下次读库立即看到新配额（不引入缓存）。
- 构造器参数数量**不增加**（现有 4 个）；沿用既有 `@Optional() audit`。

**A-4 审计**：action **字面量** `employee.grant.quota.updated`（`check-audit-actions-doc` 只认字面量）；resource `employee`；resourceId = grantId；detail 仅含 `{employeeId, grantId, userId, before, after, updatedBy}`（`before/after` 是合并后的三键对象，无凭据、无会话内容）。**仅当 before ≠ after 才写**；完全相同返回 200 不写审计。审计失败 best-effort（warn，不回滚已保存的配额）。同步 `docs/atlas/01-apps/admin-api/modules/audit.md` 的 employee 行（107 → 108 动作数若头部有计数则同步）。

**A-5 生成链**：按序 `npm run openapi:export` → `npm run gen:api-types` → `npm run gen:api-reference`；新 DTO 若触发 `inject-openapi-en.mjs --check` 缺映射，补 `scripts/api-i18n/data/openapi-en-map.json`。生成物不许手改。无新错误码 ⇒ 不改 error catalog / error-status registry / error-i18n 生成物。

### 2.2 切片 B：前端调整 UI + 业务化错误 + 即时刷新

**B-1 `api/employees.ts`**：新增 `updateEmployeeGrantQuota(employeeId, grantId, body)`，返回类型从生成 schema 派生；**不写顶层手写镜像**（web-type-drift 守卫）。

**B-2 `EmployeeGrantsPanel.tsx`**：active grant 行/卡加「调整配额」按钮 → 复用 `EmployeeGrantCreateModal` 的配额输入区（可抽一个 `QuotaFields` 子组件，两处复用；不许复制三份 InputNumber）→ 预填当前 quota → 保存调用 PATCH → 成功后 `fetchGrants()` 重拉 + 成功提示；失败按既有错误口径提示，不吞 400。空输入提交为 `null`（清规则）。

**B-3 业务化配额报错**：在 `apps/admin-web/src/utils/error.ts` 新增 `translateEmployeeQuotaError(data)`（或等价命名）：仅当 `errorCode === 'EMPLOYEE_QUOTA_EXCEEDED'` 时，按 `params.rule` 映射 `dailyRuns→今日次数`、`monthlyRuns→30 天次数`、`maxActive→同时进行数`，返回**不含 employeeId、不含英文规则码**的文案（zh/en 成对，从既有 `err.EMPLOYEE_QUOTA_EXCEEDED` 词条派生或新增 `workbench.employees.quota.*` 键）；其它码回落 `translateByErrorCode`。在 `useEmployeeDesk.startEmployee` 的失败分支接入，优先级高于通用 `failureMessage`。**必须补单测断言不泄露 UUID / 原码**。

**B-4 即时刷新**：`useEmployeeDesk.startEmployee` 成功后触发 desk 列表重拉（复用既有 fetch/dispatch，不新增请求瀑布）；`remainingDailyRuns` 归零后工位行立即反映。

### 2.3 切片 C：真库 PATCH 验收 + 反假绿

新增 `apps/admin-api/test/employee-grant-quota-real-pg.e2e-spec.ts`（独立 schema `gquota_${RUN}`，沿用 `employee-grant-real-pg.e2e-spec.ts` 的 seed 范式，不造第三套产品代码）：
- C1 只改 `dailyRuns`，`monthlyRuns`/`maxActive` 逐字不变；DB 回读确认。
- C2 `null` 清规则（DB 中键消失或为 null，按实体实际 JSON 行为断言）。
- C3 合并后 `dailyRuns>monthlyRuns` ⇒ 400，DB 无变化。
- C4 员工不匹配 404 / 非 active grant 400（既有 `EMPLOYEE_GRANT_INVALID` 语义）。
- C5 **真审计行**：若夹具能把 `@Optional() audit` 换成真 `AuditService`，断言 `audit_logs` 新增一行 action/detail；否则明确降级并写缺口（不许把 `jest.fn` 说成真审计）。
- **反假绿**：把服务层合并逻辑短路成「直接返回原 grant 不保存」⇒ C1/C2 必须转红（DB 回读不变）；逐字还原 + `diff -q` 字节一致。

### 2.4 切片 D：真栈浏览器 L4 旅程

新增 `apps/admin-web/e2e/employee-quota-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-quota-real.config.ts`（照抄 `playwright.employee-desk-real.config.ts` 的真栈装配，只改 `testMatch` 与 `webServer` 端口避免与既有套件冲突）。**不需要 LLM**：配额闸门在模型调用前，失败/成功都以 `agent_sessions` 行级副作用为准。
- D1 ADMIN 经真 API 幂等就位：只读能力 → 员工 → 已发布版本 → 业务用户 → active 授权（`dailyRuns=1`）；旅程结束按既有口径清理/复用，不污染 dev 库。
- D2 业务用户真 UI 登录 → 工作台「我的员工」行显示「今日剩余 1 次」→ 提交 → 会话行 +1、徽标变「今日剩余 0 次」。
- D3 再提交 → 429 → 页面显示业务化文案（断言不含员工 UUID、不含 `dailyRuns`），`agent_sessions` 行数不变。
- D4 ADMIN 真 UI 登录 → 员工详情 → 授权列表 →「调整配额」→ `dailyRuns=2` → 保存 → 回读显示 2。
- D5 业务用户刷新工作台 → 徽标「今日剩余 1 次」→ 再提交 → 会话行再 +1。
- 双视口 desktop 1440×900 / narrow 390×844；截图 ≤8 + evidence JSON（`sessionsBefore/After`、配额前后、文案、gaps）。
- 真栈起不来 ⇒ 如实记缺口，**不许标 L4 已验收**。

---

## 3. 文件边界（写域互斥）

**A（后端）**：`dto/employee-grant.dto.ts`、`employee-grant.service.ts`、`employee-grant.controller.ts`、`docs/atlas/01-apps/admin-api/modules/audit.md`、生成物（openapi.json / api-types.ts / api-reference.md / openapi-en-map.json）、`employee-grant.controller.spec.ts`。**不得改** `employee-quota.util.ts` / `employee-desk.service.ts` / v1 测试 / `docs/plan/**` / 前端页面 / `AGENTS.md` / `Makefile`。

**B（前端）**：`src/api/employees.ts`、`src/pages/employee-detail/EmployeeGrantCreateModal.tsx`（抽 `QuotaFields`）、`EmployeeGrantsPanel.tsx`、`src/utils/error.ts`、`src/pages/workbench/useEmployeeDesk.ts`、`src/locales/groups/{employeeDetail,workbench}.{zh,en}.ts`、`src/__tests__/{employee-grants-panel,error-code-i18n,workbench-employee-desk}.test.tsx`。**不得改** `src/types/generated/**` / `src/locales/generated/**`（A 生成） / `apps/admin-api/**` / e2e spec。

**C（后端验收）**：新增 `apps/admin-api/test/employee-grant-quota-real-pg.e2e-spec.ts` + `artifacts/verification/employee-quota-v2/patch/**`。**不得改任何 `src/**`**（反假绿临时改动须 `diff -q` 还原）。

**D（浏览器验收）**：新增 `apps/admin-web/e2e/employee-quota-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-quota-real.config.ts` + `artifacts/verification/employee-quota-v2/browser/**`。**不得改任何 `src/**` 或 A/B 的文件**；需要构建产物时只跑构建命令，不改源码。

**公共纪律**：只改自己写域；`git status` 里别人的改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖、不新增迁移、不改 size-caps 基线。**唯一既有先例例外**（2026-12-10 lead 裁决）：新审计动作的前端标签映射使 `pages/audit/index.tsx` 非注释行 589→590，触逐文件棘轮；该文件基线 `why` 已连续六次按「功能必需的标签映射」重签（v3 的 `employee.usage.export` 即 588→589），本轮同口径重签 589→590（回滚值 589），函数体/exports/密度未升。

---

## 4. 验证矩阵（AGENTS.md §4.4）

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（服务/控制器单测）+ 生成链幂等 | PATCH 五分支单测；`gen:api-types` 二次无 diff；`check:audit-doc`/`check:api-reference`/`check:web-type-drift`/`check:size-caps` 绿 |
| B | 第 2 级（组件/页面单测） | 调整配额提交 payload（含 null 清规则）、错误文案不泄露 UUID/原码、成功后重拉；`lint:i18n` 绿 |
| C | 第 3 级（真 PG） | C1–C4 断言行级副作用；C5 真审计或如实降级；反假绿转红 + 字节还原 |
| D | **第 4 级（真栈浏览器）** | 真 admin-api + 真 PG/Redis + 真 Chromium；D1–D5；截图 + evidence JSON；反假绿（把 D3 断言文案改成恒真或跳过 UI 点击）必须转红 |

**反假绿（至少两条）**：C 的服务层短路；D 的「管理员不改配额、直接用 API 改」回落路径必须使 D4/D5 断言失败（证明调整是 UI 真做的）。

---

## 5. 非目标 / 边界

1. 不做 user / node 层配额（Q-04 已定，留 Phase 2）；不改 v1 verdict / binding 语义。
2. 不做配额变更的审批流：ADMIN 单步直改并审计（若需四眼另立切片）。
3. 不做配额历史版本表；`before/after` 只在审计 detail。
4. 不引入 LLM（旅程只验证闸门前后，模型调用失败不作为旅程失败条件，但须在 evidence 的 `gaps` 里写明）。
5. 浏览器仅 Chromium；不验 Safari/Firefox、真实读屏软件。
6. 清理策略：演示授权/员工复用或按既有 `--clean` 口径，不污染 dev 库既有数据。

---

## 6. 汇报格式（每切片）

①文件清单（新增/修改）②每条命令 exit / passed / 耗时③最高验收级别与未证明项④边界⑤与契约偏差。
