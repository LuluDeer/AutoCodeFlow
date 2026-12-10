# 员工配额治理 v1 · 让 grant.quota 成为可强制的企业级成本边界（M4 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [digital-employee-program.md](digital-employee-program.md) Phase 1 / R-03 / Q-04、
> [employee-desk-v3.md](employee-desk-v3.md)（M3，已交付 Round 340）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；发现契约与代码冲突先回报，由 lead 裁决。**
> 参考语义来自 R3（模型/账号路由）、R1（值守型 Agent 运行时）、R6（助手网关），只借思路不搬代码。
> **后续（Round 342）**：[employee-quota-v2.md](employee-quota-v2.md) 在本切片之上补「管理员可调整配额 + 真审计 + 真栈浏览器验收」；v1 verdict 语义不变。

---

## 0. 本程目标（G4）

**把 `employee_grant.quota`（当前 jsonb 只存不计量）变成「可校验配置 → 真实强制 → 可观测提示 → 有审计」的企业级成本边界。**

一句话验收：
**① 管理员给「员工 × 用户」授权配置 `dailyRuns / monthlyRuns / maxActive`（留空=不限）后，业务用户第 N+1 次开会话被 429 `EMPLOYEE_QUOTA_EXCEEDED` 拒绝，错误 detail 指明 `layer='grant'`、命中的 `rule`、`used/limit`、`resetsAt`；拒绝后零新 session、零新 thread，并落一行审计（action `employee.session.start`，detail `result='quota_exceeded'`）。**
**② 三条规则各自独立计量、全部有余量才放行（Q-04：取最小 + 独立计量）；绑定规则 = `used/limit` 最大者，比例并列时按 dailyRuns → monthlyRuns → maxActive 固定序。**
**③ 管理端授权弹窗能填配额、授权列表能读到配额；业务工位「我的员工」行显示「今日剩余 N 次」（不限时不显示）；用量面板不回退。**

**零新表、零迁移、零新 npm 依赖、不改 `employee_run` 语义、不扩 `employee_chat` 工具白名单。**

---

## 1. 拍板：Q-04（三层配额如何叠加）

**决定（lead 用授权拍板，采纳规划稿建议 A）：取最小 + 各层独立计量。**

- 每一层/每条规则独立累计，必须**全部**有余量才放行；等价于「有效上限取最小」，但**不把不同规则的用量并成一个池**。
- 报错必须指明**哪一层、哪条规则先耗尽**，附 `used/limit/resetsAt`，让业务用户知道「等重置」还是「找管理员提额」。
- v1 只落地 `grant` 层（员工 × 用户）三条规则；`user` / `node` 层留到 Phase 2，复用同一 verdict 纯函数与 `QuotaRule[]` 抽象（本程先把抽象留好，不实现未来层）。
- 拒绝是 fail-closed（配额配置存在且越界 ⇒ 必拒）；未配置任何规则 ⇒ 行为逐字节等于今天（不限）。

---

## 2. 现状与缺口（已核实，不要再探索）

| 层 | 已有 | 缺（本程补） |
|---|---|---|
| 授权 | `employee-grant.entity.ts:87` `quota jsonb default '{}'`；`dto/employee-grant.dto.ts:73` `@IsOptional @IsObject`，只存不校验 | typed `EmployeeQuotaDto` + 逐维校验 + 跨字段约束 |
| 开会话闸门 | `employee-desk.service.ts:220-394` 11 步，④ active grant 在 266-282，⑦ 建 session 在 307；构造器 8 参数（:66-80）已顶 size-caps 上限 | 在 ④ 后、⑦ 前插配额闸门（此时零写入）；**不得加第 9 个构造参数** |
| 批量计数 | `employee-thread.service.ts:417` `aggregateUserThreads(userId, employeeIds)` 已按 user × employee 批量聚合（listDesk :161 在用），无时间/状态过滤 | 扩成可返回 `{today,last30Days,active}` 的批量配额用量（仍一条 `IN` 查询，无 N+1） |
| 错误码 | `common/errors/catalog/employee.ts` 分片 + `gen:error-i18n` 生成链 | 新增 1 码（`429`）+ 生成物 + status registry + api-reference 计数 |
| 审计 | `EmployeeDeskService.writeAudit`（:429-447）已用字面量 action；`employee.session.start` 已登记 | 拒绝分支复用**同一 action**，detail 加 `result:'quota_exceeded'`（新增 action 会撞 audit 文档计数，刻意不做） |
| 工位读面 | `dto/employee-desk.dto.ts:52` `EmployeeDeskItemDto` 有 `threadCount`/`lastActiveAt`，无配额字段 | 新增只读 `remainingDailyRuns: number \| null`（null = 不限） |
| 管理读面 | `EmployeeGrantCreateModal.tsx:54` 注释「quota 在 Phase 1 不暴露」；payload :91-101 | 3 个可选数字输入 + 授权列表配额摘要；复用 `grant.quota` 既有派生类型 |
| 生成链 | `openapi:export` → `gen:api-types` → `gen:api-reference`；`gen:error-i18n` | 新增/改 DTO 后必须按序重跑，生成物不许手改 |

---

## 3. 冻结契约

### 3.1 配额配置 schema（员工 × 用户授权）

`employee_grant.quota` JSON 对象，三条规则**全部可选**；`{}` / 字段缺失 = 该维不限（老数据逐字兼容）：

| 键 | 类型 | 范围 | 语义 |
|---|---|---|---|
| `dailyRuns` | integer | 1–10000 | 自然日（**UTC**）内该员工 × 该用户创建的员工会话（thread）数上限 |
| `monthlyRuns` | integer | 1–100000 | 滚动 30 天内同上计数上限 |
| `maxActive` | integer | 1–1000 | 当前处于打开态（非终态）的同员工 × 用户 thread 数上限 |

- 校验：`@IsInt` + `@Min(1)` + `@Max(...)` + `@IsOptional`；**跨字段**：若 `dailyRuns` 与 `monthlyRuns` 同时存在，必须 `dailyRuns <= monthlyRuns`，否则 400 `VALIDATION_FAILED`（在 `EmployeeGrantService.create` 落库前用纯函数断言）。
- 计量事实源 = `agent_thread`（实体 `AgentThread`；`principalKind='user'` + `userId` + `employeeId`，日期列 `@CreateDateColumn createdAt` → `created_at`），**不新建用量事件表**；开始会话是同步点，无「在途预留」窗口（写进边界说明）。非终态按实体值域取 `active | idle`，`closed` 为终态。
- `resetsAt`：`dailyRuns` = 下一个 UTC 00:00 的 ISO 串；`monthlyRuns` / `maxActive` = `null`（滚动窗口 / 状态量，无固定重置时刻）。

### 3.2 切片 A：后端闸门（P0）

**A-1 纯函数 `apps/admin-api/src/modules/employee/employee-quota.util.ts`（新增）**
- `parseQuota(raw: Record<string, unknown> | null | undefined): EmployeeQuotaRules`：`{dailyRuns:number|null,...}`，忽略未知键、非法值按「不限」处理但**不得静默吞掉越界值**（越界值在 grant 写入时已被拒，运行期只防御性忽略并 `logger.warn`）。
- `evaluateQuota(rules, usage, now = new Date()): { allowed: true } | { allowed: false; binding: {rule, used, limit, resetsAt} }`：逐规则 `used >= limit` 即拒；binding = `used/limit` 最大者，并列按固定序。零规则 ⇒ allowed。
- `nextUtcMidnight(now)` 纯函数，可被 e2e 直接断言。

**A-2 批量用量 `employee-thread.service.ts`（扩现有方法或新增 `aggregateQuotaUsage(userId, employeeIds)`）**
- 返回 `Map<employeeId, {today:number; last30Days:number; active:number}>`，一条 `IN` 查询 + 内存分桶，无 N+1；日期字段先用 CodeGraph 确认 `EmployeeThread` 实体的真实列名（**不要猜 `createdAt`**，历史有过列名漂移事故）。
- 既有 `aggregateUserThreads` 的调用方语义逐字不变（listDesk 的 `threadCount` / `lastActiveAt` 不得变）。
- 构造器参数数量**不变**。

**A-3 闸门 `employee-desk.service.ts`**
- `startSession` 在 ④（active grant 校验后）与 ⑦（建 session 前）之间调用：取 `grant.quota` → `evaluateQuota` → 越界抛 `AppError(ErrorCode.EMPLOYEE_QUOTA_EXCEEDED, {employeeId, layer:'grant', rule, used, limit, resetsAt})`。此时零写入，无需回滚。
- 拒绝分支调 `this.writeAudit({resourceId: employeeId, detail: {action:'employee.session.start', result:'quota_exceeded', rule, used, limit}})`（best-effort、异常只 warn，不阻塞 429）。
- `listDesk` 复用同一批量用量给每条 `EmployeeDeskItemDto` 填 `remainingDailyRuns = rules.dailyRuns==null ? null : Math.max(0, limit - today)`。

**A-4 DTO / 错误码 / 生成物**
- `dto/employee-grant.dto.ts`：新增 `EmployeeQuotaDto`（请求 :73 与响应 :147 都改用它，`@ApiPropertyOptional` 带中文 description）；`dto/employee-desk.dto.ts` 增 `remainingDailyRuns`（`@ApiPropertyOptional({nullable:true, type:Number, description:...})`）。
- `common/errors/catalog/employee.ts` 增 `EMPLOYEE_QUOTA_EXCEEDED: {status:429, zh:'员工 {{employeeId}} 的配额已用尽（{{rule}}：{{used}}/{{limit}}）', en:'...'}`；占位符集合中英一致。
- **按顺序重跑**：`npm run gen:error-i18n`、`node scripts/check-api-error-format.mjs --gen-registry`、`npm run openapi:export`、`npm run gen:api-types`、`npm run gen:api-reference`；新字段若 `inject-openapi-en.mjs --check` 报缺映射，补 `scripts/api-i18n/data/openapi-en-map.json`。生成物不许手改。
- `docs/api-reference.md` 的错误码计数若守卫要求同步则同步（当前 431）。

### 3.3 切片 B：前端读面（P1）

**B-1 授权弹窗 `EmployeeGrantCreateModal.tsx`**
- 扩展 `GrantFormValues`，加三个可选数字输入（`dailyRuns`/`monthlyRuns`/`maxActive`），分组标题「配额（留空为不限）」；提交时只把**有值**的键放进 `quota`（空串/NaN 不写）；前端也校验 `dailyRuns <= monthlyRuns`，失败走既有 Form 报错路径。
- **不改**撤销逻辑、不新建编辑页；payload 其余字段逐字不变。

**B-2 授权列表 `EmployeeGrantsPanel.tsx`**
- 每行/每卡展示配额摘要（如「每日 20 · 30 天 400 · 并发 3」，无限限显示「不限」），数据源用既有 `grant.quota` 派生类型，不写手写镜像。

**B-3 工位读面 `WorkbenchEmployeeSection.tsx`**
- 员工行 sub 区能力徽标旁显示 `remainingDailyRuns != null ? '今日剩余 N 次' : 不渲染`；用 `workbench.employees.*` 既有 locale group 新增成对 zh/en 键。
- **不得**用 `threadCount` 假装剩余次数；不得改「选中员工 → 草稿 → 提交」主路径。

**B-4 用量面板**：不回退既有筛选/导出/三态；本程**不改**面板逻辑（配额读面放在授权列表 + 工位，避免误读「员工总用量 vs 单人配额」）。

### 3.4 切片 C：验收与反假绿（P0）

**C-1 真 PG e2e**：扩 `apps/admin-api/test/employee-desk-real-pg.e2e-spec.ts`
- `seedGrant`（:316，quota 硬编码 `'{}'`）改为可传 quota；沿用同 schema（`edesk_${RUN}`）、`postSession`（:251）、`countSessionsForEmployee`（:237）、`auditLog`（:172），**不造第三套 seed**。
- 用例：① `dailyRuns=1` ⇒ 首次 201、第二次 429 + detail 四件套 + 零新增 session/thread + 审计 `result='quota_exceeded'`；② `dailyRuns=2, monthlyRuns=1` ⇒ 第二次由 `monthlyRuns` 绑定（证明独立计量、取最小）；③ `{}` ⇒ 两次都 201（兼容回归）；④ UTC 日界用 `nextUtcMidnight` 断言 `resetsAt`。
- **反假绿**：把闸门 verdict 短路成恒 allowed ⇒ ①/② 必须转红（session 被建）；逐字还原后 `diff -q` 字节一致并复跑全绿。

**C-2 前端用例**（在 B 的既有测试文件内）：授权弹窗提交带 quota / 空值不写键 / `dailyRuns>monthlyRuns` 报错；授权列表摘要；工位「今日剩余 N 次」与「不限不渲染」。

---

## 4. 切片与文件边界（写域不重叠）

**A（后端）拥有**
- 新增 `apps/admin-api/src/modules/employee/employee-quota.util.ts`
- `apps/admin-api/src/modules/employee/employee-thread.service.ts`（仅批量计数方法）
- `apps/admin-api/src/modules/employee/employee-desk.service.ts`（仅 startSession 闸门 + listDesk 字段）
- `apps/admin-api/src/modules/employee/dto/employee-grant.dto.ts`、`dto/employee-desk.dto.ts`
- `apps/admin-api/src/modules/employee/employee-grant.service.ts`（仅 quota 校验断言）
- `apps/admin-api/src/common/errors/catalog/employee.ts`
- 生成物：`apps/admin-api/openapi.json`、`apps/admin-web/src/types/generated/api-types.ts`、`docs/api-reference.md`、`apps/admin-web/src/locales/generated/error-codes.{zh,en}.ts`、`scripts/error-status-registry.json`、`scripts/api-i18n/data/openapi-en-map.json`
- 新增/扩展后端单测：`employee-quota.util.spec.ts`、`employee-desk.service.spec.ts`、`employee-grant.controller.spec.ts`
- **不得改**：`docs/plan/*`、`apps/admin-web/src/pages/**`、`apps/admin-web/src/locales/groups/**`、`docs/AGENT_HANDOFF.md`、`AGENTS.md`、`Makefile`、任何迁移、`employee_run` / `employee_chat-gate` 相关文件。

**B（前端）拥有**
- `apps/admin-web/src/pages/employee-detail/EmployeeGrantCreateModal.tsx`、`EmployeeGrantsPanel.tsx`
- `apps/admin-web/src/components/workbench/WorkbenchEmployeeSection.tsx`
- `apps/admin-web/src/locales/groups/employeeDetail.{zh,en}.ts`、`workbench.{zh,en}.ts`
- `apps/admin-web/src/__tests__/employee-grants-panel.test.tsx`、`workbench-employee-desk.test.tsx`
- **不得改**：`src/api/**`（类型从 A 的生成物派生）、`src/types/generated/**`、`src/locales/generated/**`、`apps/admin-api/**`、`EmployeeUsagePanel.tsx`。

**C（验收）拥有**
- `apps/admin-api/test/employee-desk-real-pg.e2e-spec.ts`（扩展；若触 900 行 size-caps 则收回本文件的配额用例，保持与 HEAD 一致）
- 新增 `apps/admin-api/test/employee-quota-real-pg.e2e-spec.ts`（配额用例独立 spec，独立 SCHEMA，夹具可复制但不改产品代码；2026-12-10 lead 因 size-caps 实测 988>900 追加授权）
- `artifacts/verification/employee-quota-v1/**`（运行日志/反假绿证据，gitignore 已覆盖）
- **不得改**：任何 `src/**` 产品代码（反假绿临时改动必须逐字还原并用 `diff -q` 证明）。

**公共纪律**：只改自己声明拥有的文件；`git status --short` 里不是自己的改动一律不动、不 stage；`AGENTS.md` / `Makefile`（用户工作区既有改动）永不 stage；不新增依赖、不新增迁移、不改 size-caps 基线。

---

## 5. 验证矩阵（按 AGENTS.md §4.4 分级）

| 切片 | 必须做到 | 证据要求 |
|---|---|---|
| A | 第 2 级（纯函数 + 服务单测）+ 生成链幂等 | verdict 六类用例（零规则/单规则越界/多规则绑定/并列序/UTC 日界/非法配置回落）；`gen:*` 后 `git diff --exit-code` 二次运行无漂移；`check:error-i18n`、`check-api-error-format`、`check:api-reference`、`check:web-type-drift` 绿 |
| B | 第 2 级（组件/页面单测） | 新用例全绿；`npm run lint:i18n`（根 + web）、`check:i18n-zh-translation`、`check:web-type-drift` 绿；明确写「未到浏览器级」 |
| C | 第 3 级（真 PG 进程内集成） | 4 组用例断言行级副作用（session/thread 计数、审计 detail、429 detail）；反假绿转红 + 字节还原证据 |

**门禁（收口时 lead 集成跑，不要求子 agent 跑全量）**：`make check FILES="..."`、`check:size-caps`、`check:api-reference`、`check:api-i18n`、`check:web-type-drift`、`check:error-i18n`、`check:docs`、`check:route-authz`、`npm run lint:i18n`。本机 jest 需 `PATH=/opt/homebrew/opt/node@26/bin:$PATH`；全量 jest 需 `--experimental-vm-modules --max-old-space-size=10240`。

---

## 6. 非目标 / 已知边界（写进汇报，不许伪装成已支持）

1. **不做** token / 金额 / 分钟数计量：没有行级 token 归因事实源，硬做等于把猜测写进配置（与 R-03 的「先成本可见」一致）；`perSession` 预算透传也不在本程。
2. **不做**在途预留（R3 的 `reserved`）：开会话闸门是同步点，计数与建 session 之间无 await 窗口；若将来改成异步派发必须重开此决策。
3. **只落地 grant 层**；`user` / `node` 层按 Q-04 留到 Phase 2，复用 `QuotaRule[]` 抽象。
4. 计量事实源是 `agent_thread`（含已归档 thread），不是 append-only 用量事件；thread 被物理删除时计数会下降（产品当前无硬删端点）。
5. `dailyRuns` 按 **UTC 自然日**，不按用户时区；`resetsAt` 给 UTC 时刻，前端不本地化。
6. 审计是 best-effort（沿用 `writeAudit` 既有语义），审计失败只 warn，不回滚 429。
7. 仅断言服务端与组件层；本程**不跑真栈浏览器**（v3 已把审批闭环推到 L4，本程不回归该旅程）。

---

## 7. 汇报格式（每个切片返回时必须包含）

1. 改动/新增文件清单（绝对路径，标注「新增/修改」）；
2. 每条验证命令的 exit code / passed 数 / 耗时；
3. **最高验收级别**（第 1–4 级之一，按 §4.4 写明证明了什么、没证明什么）；
4. 未覆盖边界与已知缺口；
5. 与冻结契约的偏差（没有就写「无」，有就逐条说明原因与替代方案）。
