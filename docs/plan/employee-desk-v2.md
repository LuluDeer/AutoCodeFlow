# 员工工位 v2 · 受控做事 + 使用情况可见（M2 切片任务书）

> 状态：已交付（Round 339）· 契约存档（2026-12-16 核实）· 目标分支 `develop` · 上游：[employee-desk-v1.md](employee-desk-v1.md)（已交付，Round 338）、
> [digital-employee-program.md](digital-employee-program.md) Phase 1
> **本文件由主会话冻结契约。子 agent 不得自行改契约；发现契约与代码冲突，先回报再由 lead 裁决。**

---

## 0. 本程目标（G2）

**G2：让员工「受控做事」，并让管理员看见使用情况。**

一句话验收：
**① 被授权的业务用户以员工身份开会话时，唯一放开的非只读工具 `notify.send` 必须先过用户主体求值（E∩G∩S + 能力策略），allow 才发送、ask 挂起真审批、deny/未映射/异常一律零发送并留台账；批准后重放只发送一次。**
**② 管理员在员工详情页能看到该员工的会话数、使用人数、最近使用时间、近 N 次会话与 allow/ask/deny 决策分布。**

v1 的边界仍然成立：`scope = {}` ⇒ 资源绑定工具一律拒绝；除 `notify.send` 外不放任何写/外发/删除/部署/触发类工具。

---

## 1. 现状与缺口（已核实，不要再探索）

| 层 | 已有 | 缺 |
|---|---|---|
| 白名单 | `SESSION_TOOL_ALLOWLIST.employee_chat = READ_ONLY_TOOL_NAMES`（v1）；`employee_run` 已含 `notify.send`；`TOOL_CAPABILITY_MAP["notify.send"]="notify.send"` | `employee_chat` 无任何非只读工具 |
| 求值 | `EmployeeEvaluationService.evaluate()`（user 主体，支持 `threadId` + `policyLayers` + 审计）；`evaluateSystemEmployeeRun()`（system 主体）；`resolveToolCapability()` | 无「user 主体 × 会话工具」入口 |
| 门禁 | `ToolExecutorService` 仅在 `kind === "employee_run" && tier !== "read"` 时走 `handleEmployeeRunGate` | `employee_chat` 零门禁 |
| 审批 | `handleEmployeeRunGate`（ask ⇒ `requestApproval` 建单 + `needsApproval` 挂起）、一次性单 consume、`linkEmployeeRunAuditApproval` / `backfillEmployeeRunAudit` | 两个 bridge 方法把 `principal_id` 写死为 `system:schedule` |
| 管理面 | 员工详情页有信息/版本/授权/审计四块 | 无使用情况面板、无 usage 接口 |

---

## 2. 冻结契约

### 2.1 白名单（唯一放开的例外）

`SESSION_TOOL_ALLOWLIST["employee_chat"] = [...READ_ONLY_TOOL_NAMES, "notify.send"]`。

- 只放 `notify.send`（受控外发，服务端决定渠道/收件人，工具不接受任何渠道/URL/收件人参数——见 `notify.send` 规格注释）。
- 其余写/外发/删除/部署/触发类工具**一律不放**；新增任何非只读工具都必须同时进 `TOOL_CAPABILITY_MAP`，否则 fail-closed。
- `employee_run` 白名单**不动**。

### 2.2 user 主体求值（新窄口）

在 `EmployeeEvaluationService` 新增一个**只读求值方法**，不动既有方法语义：

```ts
async evaluateUserEmployeeChatTool(params: {
  employeeId: string;      // session.contextJson.employeeId
  subject: string;         // session.createdBy，形如 "user:<id>"
  sessionId: string;       // 用 sessionId 反查 thread 取 S
  capabilityKey: string;   // resolveToolCapability 已映射的 key
  args?: unknown;          // 只做审计摘要，不落原值
}): Promise<EmployeeScopeEvaluation>
```

实现口径（逐条）：

1. `threadId` = `threadService.findBySessionId(sessionId)?.id ?? null`；thread 不存在 ⇒ 传 null（`evaluate()` 按「无 thread」处理，S 取显式/空集，**不 fail-open 成 E∩G 全量**——见 2.2-4）。
2. 能力策略：复用现有 `resolveSystemEmployeeCapabilityDecision(capabilityKey)`（**保持同一实现**，可抽成公共方法 `resolveCapabilityPolicy()` 供两条路径共用；system 路径行为必须逐字不变）。
3. `policyLayers = { managed: "allow", employee: policy.decision, grant: "allow", session: "allow" }`（与 R289 system 路径同口径）；`policySource` 归因写进 `details`。
4. `sessionCapabilities` / `sessionResourceScope` **必须**从 thread 持久化值取（employee_chat 的 thread 在建会话时就锁定了 `E∩G` 与 `project:<id>|global`），**不得**在缺 thread 时退回 `E∩G` 全量。
5. 调 `evaluate({ employeeId, subject, threadId, capabilityKey, resourceScope, policyLayers, args })`；`resourceScope` = thread 的 `sessionResourceScope ?? (projectId ? project:<id> : "global")`。
6. `evaluate()` 内部已写 `audit_action`（`principal_id = subject`、`decision`、`reason_code`、`args_hash`）——**不新增第二张表、不重复写行**。

### 2.3 门禁（executor 侧薄调用）

新增 `apps/admin-api/src/modules/employee/evaluation/employee-chat-gate.ts`，导出：

```ts
handleEmployeeChatGate(input: EmployeeChatGateInput): Promise<EmployeeChatGateOutcome>
```

由 `ToolExecutorService` 在 **`session.kind === "employee_chat" && verdict.spec.tier !== "read"`** 时调用（位置：紧邻既有 `employee_run` 分支之后、执行体之前）。

- `allow` ⇒ 返回 `null`，继续执行体；
- `deny` / 未映射 / 求值异常 / 缺 `employeeId` / 缺可解析 subject ⇒ **零执行** + `deniedRow` 台账（`tier`/脱敏参数/原因），返回 `【调用被拒绝】…`；
- `ask` ⇒ 复用 executor 的 `requestApproval` 端口建单（稳定 `approvalKey` 幂等 + awaiting 台账 + `markWaiting` + 通知），返回 `needsApproval: true`，**批准前绝不调用执行体**；
- 已有同键 `granted` 单 ⇒ 返回 `null` 复用（批准后重放只执行一次，依赖既有一次性单 `consume` 语义）；已有同键 `denied` 单 ⇒ deny；
- 策略指纹不可读 ⇒ fail-closed deny（与 `handleEmployeeRunGate` 同文案口径）。
- 本文件零 DB 依赖，全部 IO 走端口；`employee_run` 的 `handleEmployeeRunGate` **不得**被改写语义（允许把两者共用的纯函数抽出来，但必须保证 `employee_run` 单测/真栈 e2e 全绿）。

### 2.4 审计闭环（ask → success/rejected）

- `linkEmployeeRunAuditApproval` / `backfillEmployeeRunAudit` 增加**可选** `principalId?: string`，默认 `"system:schedule"`（`employee_run` 行为逐字不变）；`employee_chat` 传 `user:<id>`。
- `backfillEmployeeAuditOutcome` 的 kind 判定从 `employee_run` 扩为 `employee_run | employee_chat`，其余（capability 映射、resultStatus 映射）不动。
- 结果语义：允许后执行成功 ⇒ `result_status = success`；工具失败 ⇒ `failure`；deny / 人工拒绝 ⇒ `rejected`；`ask` 建单后 `approval_id` 桥接到本次求值审计行（一次求值只一条 `audit_action`，不 insert 新行）。

### 2.5 管理面 API（切片 E）

`GET /api/employees/:id/usage?limit=20`，`@Roles(ADMIN)`（写面口径同 `employee.controller.ts`）。

```json
{
  "employeeId": "uuid",
  "sessionCount": 12,
  "userCount": 3,
  "lastActiveAt": "2026-12-10T08:00:00.000Z",
  "decisionCounts": { "allow": 30, "ask": 4, "deny": 2 },
  "limit": 20,
  "sessions": [
    {
      "sessionId": "uuid",
      "threadId": "uuid",
      "userId": 7,
      "username": "alice",
      "title": "财务小美 · 帮我看一下本周失败的执行",
      "status": "succeeded",
      "createdAt": "2026-12-10T07:00:00.000Z",
      "lastActiveAt": "2026-12-10T08:00:00.000Z"
    }
  ]
}
```

语义（逐条）：

1. `sessionCount` = `agent_thread` 中 `employee_id = :id AND session_id IS NOT NULL` 的行数（**user 与 system 主体都算**——使用情况是员工维度的）。
2. `userCount` = 同谓词下 `principal_kind='user'` 的 `user_id` 去重计数。
3. `lastActiveAt` = 同谓词的 `max(last_active_at)`（无则 null）。
4. `decisionCounts` = `audit_action` 按 `employee_id = :id` 分组、`decision IN ('allow','ask','deny')` 的计数；**缺项补 0**，不允许出现未定义的 key。
5. `sessions` = 最近 `limit` 条（默认 20、上限 50、`clampPageSize` 口径），join `agent_sessions` 取 `title/status/createdAt`，`ORDER BY last_active_at DESC NULLS LAST`；`username` 由 `users` 表按 `user_id` 批量回填（缺行回落 null，不隐藏）。
6. 员工不存在 ⇒ 404 `EMPLOYEE_NOT_FOUND`。
7. **零新表、零迁移**；一条聚合 SQL + 一条列表 SQL + 一条分组 SQL 即可，禁止 N+1。

### 2.6 管理面前端（切片 E）

- `apps/admin-web/src/api/employees.ts` 追加 `fetchEmployeeUsage(employeeId, { limit? })`，类型**必须**从 `components['schemas']` 派生（`EmployeeUsageResponseDto` 等），禁止手写镜像。
- 新增 `apps/admin-web/src/pages/employee-detail/EmployeeUsagePanel.tsx`：KPI 三块（会话数 / 使用人数 / 最近使用时间）+ 决策分布（allow/ask/deny 三段条或标签 + 计数）+ 最近会话表（时间、用户、状态、标题）。
- `EmployeeDetailPage.tsx` 在审计卡片之后追加一张 `Card`（`empDetail.section.usage`），面板自取数据（props 只传 `employeeId`）。
- 三态必须齐：loading（`Skeleton` 或同等）/ 空态（`Empty` + 一句「该员工还没有人用过」）/ 错误态（`StateError` + 重试按钮）。
- i18n：`locales/groups/employeeDetail.zh.ts` / `employeeDetail.en.ts` **成对**新增（`empDetail.usage.*`），跑 `lint:i18n`。

### 2.7 演示种子与真栈旅程（切片 F）

- 新增 `scripts/demo-employee-desk-seed.mjs`（Node ≥18 原生零依赖，口径照 `scripts/demo-seed.mjs`）：
  - 登录（`--base-url` / `--username` / `--password`，env 别名同 demo-seed）；
  - **幂等**创建：能力（`notify.send`，若已有则复用）→ 员工（`demo-employee-` 前缀）→ 版本（能力集含 `notify.send` + 至少一个只读能力）→ 发布 → 授权（业务用户）→ 业务用户（若用户 API 不支持创建则如实报错并说明缺口）；
  - `--clean` 清理本次创建的对象（能清则清，清不掉的逐条列出）；
  - 最后一行必为机器可读摘要：`ACF_EMPLOYEE_DESK_SEED_SUMMARY {...}`；
  - 配 `scripts/demo-employee-desk-seed.selftest.mjs`（`--help`/缺参/幂等复用/摘要格式，不真连服务）。
- 新增 Playwright 真栈旅程（配置按仓库既有 `playwright.ux-real.config.ts` 口径；文件名 `apps/admin-web/e2e/employee-desk-real-stack.spec.ts`）：
  admin 建员工 + 授权 → 业务用户登录工作台 → 看到「我的员工」→ 点开开会话 → 让员工请求通知 → 管理员审批 → 审计可见；截图 desktop + narrow 落 `artifacts/verification/employee-desk-v2-*`。
- **降级条款**：若本机真实栈起不来（缺服务/缺种子/端口占用），如实降级为 route stub + 第 3 级真 PG 证据，把缺口逐条写进汇报；**不许把 stub 写成已验收的真栈旅程**。

---

## 3. 切片与文件边界（写域不重叠）

### 切片 D · 后端工具级治理（P0）

**拥有**：

- 新增 `apps/admin-api/src/modules/employee/evaluation/employee-chat-gate.ts`
- 新增 `apps/admin-api/src/modules/employee/evaluation/__tests__/employee-chat-gate.spec.ts`
- 新增 `apps/admin-api/test/employee-chat-governance-real-pg.e2e-spec.ts`
- 改 `apps/admin-api/src/modules/agent/tools/tool-registry.ts`（只改 `employee_chat` 条目 + 注释）
- 改 `apps/admin-api/src/modules/agent/tools/tool-executor.service.ts`（只加 `employee_chat` 薄调用分支；**不得重构既有分支**，注意 size baseline）
- 改 `apps/admin-api/src/modules/employee/evaluation/employee-evaluation.service.ts`（只新增方法 + 给两个 bridge 方法加可选 `principalId`；既有方法语义不变）
- 改 `apps/admin-api/src/modules/employee/evaluation/employee-run-tool-evaluator.ts`（只扩窄接口类型）
- 改 `apps/admin-api/src/modules/employee/evaluation/employee-run-ask-approval.ts`（只扩 `backfillEmployeeAuditOutcome` 的 kind 判定）

**不得触碰**：`employee-desk.*`（v1）、`employee-thread.service.ts`、`employee-usage.*`、`modules/workbench/**`、`modules/agent/runtime/**`、`apps/admin-web/**`、`scripts/**`。

### 切片 E · 管理面使用情况（P1）

**拥有**：

- 新增 `apps/admin-api/src/modules/employee/employee-usage.service.ts`
- 新增 `apps/admin-api/src/modules/employee/dto/employee-usage.dto.ts`
- 新增 `apps/admin-api/src/modules/employee/__tests__/employee-usage.service.spec.ts`
- 新增 `apps/admin-api/test/employee-usage-real-pg.e2e-spec.ts`
- 改 `apps/admin-api/src/modules/employee/employee.controller.ts`（只加一条 `@Get(":id/usage")`）
- 改 `apps/admin-api/src/modules/employee/employee.module.ts`（只加 provider）
- 改 `apps/admin-web/src/api/employees.ts`（只加 usage 函数与派生类型）
- 改 `apps/admin-web/src/pages/EmployeeDetailPage.tsx`（只加一张 Card）
- 改 `apps/admin-web/src/locales/groups/employeeDetail.zh.ts` / `employeeDetail.en.ts`
- 新增 `apps/admin-web/src/pages/employee-detail/EmployeeUsagePanel.tsx`
- 新增 `apps/admin-web/src/__tests__/employee-usage-panel.test.tsx`
- 生成物（命令生成）：`apps/admin-api/openapi.json`、`apps/admin-web/src/types/generated/api-types.ts`、`docs/api-reference.md`、`scripts/api-i18n/data/openapi-en-map.json`

**不得触碰**：`employee-desk.*`、`employee/evaluation/**`、`agent/tools/**`、`workbench/**`、`scripts/**`。

### 切片 F · 种子与真栈旅程（P1）

**拥有**：

- 新增 `scripts/demo-employee-desk-seed.mjs`
- 新增 `scripts/demo-employee-desk-seed.selftest.mjs`
- 新增 `apps/admin-web/e2e/employee-desk-real-stack.spec.ts`
- 证据目录 `artifacts/verification/employee-desk-v2-*`（已 gitignore）

**不得触碰**：任何 `apps/admin-api/src/**`、`apps/admin-web/src/**` 产品代码（只读）。

---

## 4. 验证矩阵（按 AGENTS.md §4.4 分级）

```bash
# D：单测 + 真栈
cd apps/admin-api && npm test -- src/modules/employee/evaluation/__tests__/employee-chat-gate.spec.ts
cd apps/admin-api && npm run test:e2e -- test/employee-chat-governance-real-pg.e2e-spec.ts

# E：单测 + 真栈 + 页面
cd apps/admin-api && npm test -- src/modules/employee/__tests__/employee-usage.service.spec.ts
cd apps/admin-api && npm run test:e2e -- test/employee-usage-real-pg.e2e-spec.ts
cd apps/admin-web && npx vitest run src/__tests__/employee-usage-panel.test.tsx

# F：种子自检 + 旅程
node scripts/demo-employee-desk-seed.selftest.mjs
cd apps/admin-web && npx playwright test --config=<真栈 config> e2e/employee-desk-real-stack.spec.ts

# 统一门 / 守卫（lead 收口时全跑）
make check FILES="<改动文件>"
npm run check:api-reference && npm run check:api-i18n && npm run check:web-type-drift
npm run check:error-i18n && npm run check:size-caps && node scripts/docs/check-docs.mjs
cd apps/admin-web && npm run lint:i18n
```

- 本机默认 `node` 是 v22（仓库 engines ≥24）跑 jest 会 ESM 失败：用 `PATH=/opt/homebrew/opt/node@26/bin:$PATH` 驱动；真 PG 是 `infra-postgres-1` @ `127.0.0.1:5432`，库 `autoflow_test`，独立 schema + 结束 `DROP SCHEMA ... CASCADE`。
- **反假绿（至少一组）**：删掉 `employee_chat` 门禁调用（或让 gate 恒返回 null）⇒ 「无 grant 时零发送」用例必须转红；还原后复跑全绿。

### D 的 e2e 至少覆盖

1. grant 含 `notify.send` ⇒ allow ⇒ 发送恰好一次（发送桩计数 + 审计 `result_status=success`）。
2. grant 不含该能力（或 E 不含）⇒ deny ⇒ 零发送 + `audit_action.decision='deny'` + `denied` 台账行。
3. 能力策略 ask ⇒ 建单 + 会话 `waiting_input` + 零发送 + 审计行 `approval_id` 桥接；批准后重放 ⇒ 发送恰好一次；人工拒绝 ⇒ `result_status='rejected'` 且零发送。
4. 跨用户：B 用 A 的会话/员工 ⇒ 拒绝，零发送。
5. `employee_run` 既有行为回归（既有真栈 e2e 仍绿，或本 spec 内补一条）。
6. 只读工具不加门禁：read 工具调用不产生 `audit_action`、不进求值。

---

## 5. 非目标 / 已知边界（写进汇报，不许伪装成已支持）

1. 只放开 `notify.send` 一个非只读工具；其他写/外发/删除/部署/触发类工具**不在本切片**。
2. `scope = {}` 不变 ⇒ 资源绑定工具仍一律拒绝；`notify.send` 本身不接受渠道/收件人参数，不构成资源越权。
3. 不做员工市场/目录、团队记忆、配额计量。
4. 使用情况只读、只 ADMIN；不做导出、不做按时间窗过滤（v2 只有 limit）。
5. 不新增依赖、不新增数据库迁移、不改 workbench 执行语义。
6. 真栈浏览器旅程只在 Chromium；Safari/Firefox 不承诺。

---

## 6. 汇报格式（每个切片返回时必须包含）

1. 改动文件清单（新增/修改）；
2. 实际执行的验证命令与结果（逐条 exit code / passed 数 / 耗时）；
3. **最高验收级别**（静态 / 单测 / 真栈 / 浏览器），不得越级；
4. 未覆盖边界与已知缺口；
5. 与冻结契约的偏差（有则显式列出并等 lead 裁决）。
