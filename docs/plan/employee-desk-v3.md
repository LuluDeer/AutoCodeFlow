# 员工工位 v3 · 审批闭环上 L4 + 可用性收尾（M3 切片任务书）

> 状态：已交付（Round 340）· 契约存档（2026-12-16 核实）· 目标分支 `develop` · 上游：[employee-desk-v2.md](employee-desk-v2.md)（已交付，Round 339）、
> [employee-desk-v1.md](employee-desk-v1.md)（Round 338）、[digital-employee-program.md](digital-employee-program.md) Phase 1
> **本文件由主会话冻结契约。子 agent 不得自行改契约；发现契约与代码冲突，先回报再由 lead 裁决。**

---

## 0. 本程目标（G3）

**G3：把 v2 留下最大的缺口（`employee_chat` 的 ask → 批准 → 重放只到第 3 级真 PG）在**不依赖真实大模型**的前提下推到第 4 级浏览器验收；同时收掉 v1 起的可用性尾巴，并给管理面使用情况补时间窗与导出。**

一句话验收：
**① 真栈（真 admin-api + 真 PG + 真 Redis + 真 Chromium）里，业务用户让员工发通知 → 能力策略 ask ⇒ 审批单 pending、零发送 → 管理员批准 → 自动恢复重放 ⇒ 恰好发送一次（接收端计数=1）→ `audit_action` 的 `result_status`/`approval_id` 正确；策略 deny ⇒ 零发送、无审批单；两态都有截图与 evidence JSON。**
**② 窄屏 rail 抽屉的 header 开关一键开/关（`aria-expanded` 同步）；员工草稿态能看到「我与该员工的历史会话」并点击恢复；三个员工错误码显示为业务文案而非原始码。**
**③ 员工使用情况可按时间窗（默认近 30 天）过滤，并能导出 CSV（上限 10000 行、公式注入转义、截断走响应头），导出写审计 `employee.usage.export`。**

---

## 1. 现状与缺口（已核实，不要再探索）

| 层 | 已有 | 缺（本程补） |
|---|---|---|
| 员工会话执行 | admin-api 进程内 `AgentRuntimeService` 循环 → `AiService.chatMultimodal`（OpenAI 兼容 `POST {baseUrl}/chat/completions`）→ `ToolExecutorService` → v2 门禁 | 本机无 chat 模型（`AI_PROVIDER=disabled`，LM Studio 只有 embedding/语音）⇒ 会话在模型调用步失败，审批 UI 与重放从未在真栈走通 |
| AI 出站 | `assertAndPinHttpUrl` + `ai.allowPrivateNetwork`（`AI_ALLOW_PRIVATE_NETWORK`，默认 `false`） | **loopback（`127.0.0.1` / `::1` / `localhost`）在任何开关状态下都恒拒**（ADR-029/ADR-032 契约 `loopback.allowedUnderPrivateNetwork=false`）⇒ mock provider **不能**绑 127.0.0.1 |
| provider 注册 | DB `system_configs.ai.providers`（JSON 数组，不含密钥）、密钥 `ai.providers.<id>.apiKey`、路由 `ai.routes.agent.provider` / `ai.routes.agent.model` | 无「指向本地 mock」的注册/恢复脚本 |
| notify.send | 服务端决定渠道：`eligibleNotifyChannels(projectId)`；**`projectId` 非空时返回 `[]`**（fail-closed） | 演示员工若挂 project 就永远没有可用渠道 ⇒ 旅程必须用**全局员工**（`projectId=null`） |
| 窄屏 rail | `WorkbenchShell` 的 header 开关 `onClick={onOpenRail}`（只开不关），`aria-expanded={railOpen}` 已接 | 一键开/关 + 断言 |
| 员工历史 | `fetchEmployeeSessions(employeeId)` 已封装（`GET /employee-desk/:id/sessions`），UI 未接线 | 草稿态历史列表 / 恢复会话 / 三态 |
| 错误文案 | `utils/error.ts` 的 `translateByErrorCode` 已能把 `errorCode` 映射到 `err.<CODE>`；三个员工错误码在 `locales/generated/error-codes.{zh,en}.ts` 已有词条 | 工位提交失败仍显示固定 `failureMessage`，未按码解析 |
| 使用情况 | `GET /api/employees/:id/usage`（v2）：会话数 / 使用人数 / 决策分布 / 最近会话 | 时间窗、CSV 导出、导出审计 |

---

## 2. 冻结契约

### 2.1 切片 A：L4 审批闭环（不依赖真实大模型）

**A-1 mock LLM 服务 `scripts/mock-llm-server.mjs`（零依赖，Node 内置 `http`）**

必须**先读真实请求/响应契约再实现**（`apps/admin-api/src/modules/ai/ai.service.ts` 的 `MultimodalRequest`/`MultimodalResponse`/`callCompatible`）：

- 监听：绑定**本机私网 IPv4**（`os.networkInterfaces()` 取第一个非内部 IPv4；`MOCK_LLM_HOST` 可覆盖），端口 `MOCK_LLM_PORT`（默认 0 = 随机，启动后打印实际端口）。**不得绑 127.0.0.1 作为被测端点**（交付说明里写清原因）。
- 端点：
  - `POST /v1/chat/completions`（同时接受 `/chat/completions`）— OpenAI 兼容。
  - `POST /hook` — 通知接收端，只累加计数并回 `204`。
  - `GET /__stats` — 返回 `{ chatCalls, hookHits, phases: [...], lastRequestBody }`，供断言。
  - `POST /__reset` — 清零计数（旅程开始前调用）。
- 两段确定性响应（**按请求内容判阶段，不按时间/随机**）：
  - 请求 `messages` 里**不存在** `role:"tool"` 的消息 ⇒ 返回 `tool_calls:[{id, type:"function", function:{name:"notify.send", arguments: JSON.stringify({title, content})}}]`，`content` 为空串，`finish_reason:"tool_calls"`；
  - 存在 `role:"tool"` 的消息 ⇒ 返回最终答复文本（`finish_reason:"stop"`），**不再**产生 `tool_calls`。
- 响应必须含 `choices[0].message.{content, tool_calls}` 与 `usage.{prompt_tokens, completion_tokens}`；`content` 用字符串形态（数组形态由 `normalizeAssistantContent` 兼容，mock 不必制造）。
- 请求体形状断言：实现前先用 `console.log` 打印一次真实请求体并据此校准（字段名、`tools` 形态、`tool_choice`），**不许猜协议**；不匹配时返回 400 并在日志里打出差异，不允许静默返回错误阶段。
- 不引入任何 npm 依赖。

**A-2 真栈装配（全部只在测试进程内，生产姿态不变）**

- API 进程环境（仅该 Playwright config 的 `webServer.env`）：`AI_ALLOW_PRIVATE_NETWORK=true`、`EVENT_WEBHOOK_ALLOW_PRIVATE_NETWORK=true`。**不得**改仓库 `.env`、**不得**改默认值 `false`、**不得**改 `safe-http.util.ts` 的 loopback 恒拒。
- provider 注册（真栈入口，二选一由 A 决定并在汇报里说明）：admin HTTP API（`POST /api/ai/providers` 等）或直接写 `system_configs`；条目形如
  `{id:"mock-llm", label:"Mock LLM", baseUrl:"http://<lan-ip>:<port>/v1", transport:"openai", model:"mock-1", enabled:true}`，
  路由 `ai.routes.agent.provider = "mock-llm"`、`ai.routes.agent.model = "mock-1"`。
  旅程结束**必须恢复**原值（记录 before，`afterAll` 里写回；密钥行同理）。
- 通知接收端：配置一个**启用的 webhook 渠道**指向 `http://<lan-ip>:<port>/hook`（走既有通知渠道配置接口/表），旅程后恢复。
- 演示数据必须含：
  - 一名**全局员工**（无 `projectId`；否则 `eligibleNotifyChannels` 恒空、`notify.send` 必然失败）+ 已发布版本 + 能力 `notify.send`（**策略 `ask`**）+ 只读能力 ≥1；
  - 业务用户 + active 授权；
  - 第二个员工（同能力但策略 **`deny`**）用于拒绝分支。
- 允许新增 `scripts/demo-employee-desk-approval-seed.mjs`（幂等、`--clean`、末行 `ACF_EMPLOYEE_DESK_APPROVAL_SEED_SUMMARY`）；**不得修改** v2 的 `scripts/demo-employee-desk-seed.mjs`。

**A-3 旅程 `apps/admin-web/e2e/employee-desk-approval-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-desk-approval.config.ts`**

L4 断言（全部落**行级副作用**，不许只看 2xx / 文案）：
1. 业务用户 UI 登录 → 我的员工 → 选择 ask 员工 → 提交「给值班人发一条通知」；
2. 会话挂起：`agent_approvals` 存在 1 张 `pending` 单（`toolName="notify.send"`）、`agent_tool_calls` 台账 `awaiting_approval`、mock `/__stats.hookHits === 0`；
3. 管理员在审批页批准 → 自动恢复 → 重放：`hookHits === 1`（**恰好一次**）、审批单 `status="consumed"`、台账终态 `ok`、`audit_action` 该能力行 `approval_id` = 该审批单 id 且 `result_status="success"`；
4. 再刷新/重放不产生第二次发送（`hookHits` 仍为 1）；
5. deny 员工：提交同 prompt ⇒ `hookHits === 0`、无新审批单、审计 `result_status="rejected"`、会话内出现拒绝文案（不含原始错误码）；
6. 双视口 desktop 1440×900 + narrow 390×844；截图 ≤ 8 张（建议 4+4），evidence JSON 记录 `chatCalls`、`hookHits`、审批单 id/状态、审计行、`phase` 序列；
7. 真栈起不来 ⇒ 按 §4 降级条款，**如实写缺口，不许标已验收**。

### 2.2 切片 B：可用性收尾（纯前端）

**B-1 窄屏 rail 抽屉一键开/关**

- `WorkbenchShell` 的 `workbench-rail-toggle` 点击语义改为 toggle：`railOpen ? onCloseRail() : onOpenRail()`；`aria-expanded={railOpen}` 保持同步；`aria-controls`、焦点回还（关闭后焦点回到该按钮）不得回退。
- 补断言：**点开 → 点同一按钮关闭**（单测可用 `WorkbenchShell` 直渲染，或补一条窄屏 Playwright stub 用例，二选一由 B 定，汇报里说明覆盖到哪一级）。

**B-2 员工历史接线**

- 在员工草稿态（选中员工、尚未建会话）展示「我与该员工的历史会话」：`fetchEmployeeSessions(employeeId, {pageSize:20})`，列表行显示 `title` / `status` / `lastActiveAt`（相对时间或绝对时间均可，须可读），点击一行 ⇒ 恢复该会话（把 `sessionId` 交给页面既有的 restore 路径），并退出草稿态。
- 三态齐全：加载（骨架或 loading 文案）、空态（无历史）、错误态（加载失败 + 重试按钮）。
- 不得改变已交付的「选中员工 → 草稿 → 提交建会话」主路径语义；历史加载失败**不得**阻塞提交。

**B-3 三个错误码映射为业务文案**

- 提交/开场失败时用 `translateByErrorCode(err?.response?.data)`（或既有等价封装）按 `errorCode` 取 `err.EMPLOYEE_NOT_PUBLISHED` / `err.EMPLOYEE_GRANT_MISSING` / `err.EMPLOYEE_NO_EFFECTIVE_CAPABILITY`；取不到才回落到既有通用 `failureMessage`。**不得**向用户渲染原始码（如 `EMPLOYEE_GRANT_MISSING`）。
- 若这三个码的 zh/en 词条存在但语义与 UI 位置不匹配，可按现有 `err.*` 口径微调文案，但**不得新增/删除键**（`check:error-i18n` 管着）。

### 2.3 切片 C：管理面时间窗 + 导出

**C-1 查询契约扩展（`GET /api/employees/:id/usage`）**

- 新增查询参数 `from` / `to`（ISO 日期或 `YYYY-MM-DD`），语义：`last_active_at ∈ [from, to]`（左闭右闭，`to` 落在当天 23:59:59.999）。
- 缺省：`to` = 现在，`from` = `to - 30 天`；**只给一个时另一个按缺省补齐**。
- 非法值（不可解析、`from > to`、跨度过大 > 366 天）⇒ **400 `VALIDATION_FAILED`**（复用既有错误码，不新增码）。
- 响应新增 `from` / `to`（实际生效的窗口，ISO 字符串），既有字段语义不变（`sessionCount`/`userCount`/`decisionCounts`/`sessions` 全部**受窗口过滤**）。

**C-2 CSV 导出 `GET /api/employees/:id/usage/export`**

- 权限：`@Roles(UserRole.ADMIN)`；查询参数同上（`from`/`to`/`limit` 语义一致，`limit` 默认 10000、上限 10000）。
- 复用 `apps/admin-api/src/common/utils/csv-export.util.ts` 的 `toCsvRow` / `escapeCsvCell`（公式注入 `= + - @ \t \r` 前缀转义由工具负责，不许绕过）；表头中文，列：`会话ID,线程ID,用户ID,用户名,标题,状态,创建时间,最近活跃时间`。
- 响应头：`Content-Type: text/csv; charset=utf-8`、`Content-Disposition: attachment; filename="employee-usage-<employeeId>-<from>-<to>.csv"`、`X-Result-Truncated: 0|1`、`X-Result-Limit: 10000`（`main.ts` 已 expose 这两个头，不要改 CORS 配置）。
- 存在第 10001 行 ⇒ `X-Result-Truncated: 1` 且只返回前 10000 行（**禁止**静默截断而不置头）。
- 导出写审计：动作 `employee.usage.export`，资源 `employee`，detail 仅含 `employeeId`、`from`、`to`、`rowCount`、`limit`、`truncated`、`exportedBy`（**不含**行内容、不含 username 列表）；审计失败不阻塞下载（warn + `X-Audit-Recorded: 0|1` 可选）。
- 零新表、零迁移、零新依赖。

**C-3 面板**

- `EmployeeUsagePanel` 增加时间窗筛选（两个日期选择器 + 快捷「近 30 天」）与「导出 CSV」按钮；导出后若 `X-Result-Truncated=1` 显示 warning（文案沿用既有「仅前 N 行」口径）。
- 既有 KPI / 决策分布 / 会话表 / 三态不得回退；新增文案 zh/en 成对。

---

## 3. 切片与文件边界（写域不重叠）

**A（L4 审批闭环）拥有**
- 新增：`scripts/mock-llm-server.mjs`、`scripts/demo-employee-desk-approval-seed.mjs`、`apps/admin-web/e2e/employee-desk-approval-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-desk-approval.config.ts`
- 产出：`artifacts/verification/employee-desk-v3-*`（截图 + evidence JSON + 运行日志）
- 不得改：任何 `apps/**/src/**` 产品代码、`docs/plan/*`、`scripts/demo-employee-desk-seed.mjs`、`.env`、`docker-compose*`、`safe-http.util.ts`

**B（可用性收尾）拥有**
- `apps/admin-web/src/pages/workbench/WorkbenchShell.tsx`
- `apps/admin-web/src/pages/WorkbenchPage.tsx`（仅 rail toggle 与员工历史回调接线）
- `apps/admin-web/src/components/workbench/WorkbenchEmployeeSection.tsx`
- `apps/admin-web/src/pages/workbench/useEmployeeDesk.ts`
- `apps/admin-web/src/components/workbench/WorkbenchComposer.tsx`（**仅当**错误文案需要从页面传入时；能不改就不改）
- 相关 locale group（`workbench*` zh/en 成对）
- 新增/扩展测试：`apps/admin-web/src/__tests__/workbench-employee-history.test.tsx`、`workbench-employee-desk*.test.tsx`、`workbench-shell-rail-toggle.test.tsx`
- 不得改：`apps/admin-api/**`、`api/employee-desk.ts`（历史 API 已存在）、`utils/error.ts`、`locales/generated/**`

**C（管理面）拥有**
- `apps/admin-api/src/modules/employee/employee-usage.service.ts`、`dto/employee-usage.dto.ts`、`employee.controller.ts`（只动 usage 两条路由）、`employee.module.ts`
- `apps/admin-api/test/employee-usage-real-pg.e2e-spec.ts`（扩展用例）
- `apps/admin-web/src/pages/employee-detail/EmployeeUsagePanel.tsx`、`src/api/employees.ts`、`src/locales/groups/employeeDetail.{zh,en}.ts`、`src/__tests__/employee-usage-panel.test.tsx`
- 生成物：`apps/admin-api/openapi.json`、`apps/admin-web/src/types/generated/api-types.ts`、`docs/api-reference.md`、`scripts/api-i18n/data/openapi-en-map.json`（按生成链重跑，不手改）
- 不得改：`employee-chat-gate.ts`、`employee-run-*`、`agent/tools/**`、`Workbench*`

**公共纪律**：只改自己声明拥有的文件；`git status --short` 里不是自己的改动一律不动、不 stage；`AGENTS.md` / `Makefile`（用户工作区）永不 stage；不新增依赖、不新增迁移、不改 `employee_run` 语义、不改 size-caps 基线。

---

## 4. 验证矩阵（按 AGENTS.md §4.4 分级）

| 切片 | 必须做到 | 证据要求 |
|---|---|---|
| A | **第 4 级（真栈浏览器）**：真 admin-api + 真 PG（`autoflow`）+ 真 Redis + 真 Chromium + 真 HTTP mock provider | Playwright 2 passed（desktop/narrow）；`/__stats` 计数（`hookHits` 0→1、deny 分支恒 0）；审批单状态机；`audit_action` `result_status`/`approval_id`；截图 ≤8 + evidence JSON + 运行日志 |
| B | 第 2 级（页面/组件单测）+ 若做窄屏 Playwright 则记第 3.5/4 级 | 新测试全绿；`lint:i18n`、`i18n-orphans` 绿；明确写「覆盖到哪一级」 |
| C | 第 3 级（真 PG 进程内集成）+ 第 2 级（页面） | e2e 断言真实行数与 CSRF 无关副作用：窗口过滤后计数、10001 行截断头、CSV 单元格转义、审计行 `employee.usage.export`、非法窗口 400；面板测试覆盖筛选/导出/截断 warning |

**反假绿（每片至少一条）**：
- A：把 mock 的第一段改成直接返回最终答复（不产生 tool_call）⇒ 审批单/发送相关断言必须转红；或把批准后的重放路径短路 ⇒ `hookHits` 仍为 0 而断言要求 1 ⇒ 转红。恢复后逐字还原（`diff` 证明）。
- B：把 toggle 改回 `onOpenRail` ⇒ 关闭断言必须转红。
- C：把 `X-Result-Truncated` 恒置 `0` ⇒ 截断用例必须转红；或去掉 `escapeCsvCell` ⇒ 公式注入用例转红。

**门禁**：`make check FILES="<本切片文件>"`、`check:size-caps`、`check:api-reference`、`check:api-i18n`、`check:web-type-drift`、`check:error-i18n`、`cd apps/admin-web && npm run lint:i18n`、`node scripts/docs/check-docs.mjs`、`cd apps/admin-api && npm run check:route-authz`。本机 jest 需 `PATH=/opt/homebrew/opt/node@26/bin:$PATH`；全量 jest 需 `--experimental-vm-modules --max-old-space-size=10240`（6G 会 OOM）。

---

## 5. 非目标 / 已知边界（写进汇报，不许伪装成已支持）

1. 不改 SSRF 姿态：**loopback 恒拒**是 ADR-029/ADR-032 的契约格，本程不碰；mock provider 走私网地址 + 测试进程内开关。
2. 不修「project 员工 `eligibleNotifyChannels` 恒空」这一设计现状（要改属 notify 语义变更），只在汇报里登记为已知限制 + 后续候选。
3. 不做真实第三方渠道（企微/飞书/邮件）投递验证；webhook 接收端是本地 mock。
4. 不改 `employee_run` 语义、不扩 `employee_chat` 白名单（仍只有 `notify.send` 一个非只读工具）。
5. 使用情况不做配额计量、不做跨员工聚合、不做导出分页/断点续传。
6. 仅 Chromium；不证明终端执行产物。

---

## 6. 汇报格式（每个切片返回时必须包含）

1. 改动/新增文件清单（绝对路径，标注「新增/修改」）；
2. 每条验证命令的 exit code / passed 数 / 耗时；
3. **最高验收级别**（第 1–4 级之一，按 §4.4 口径写明证明了什么、没证明什么）；
4. 未覆盖边界与已知缺口（尤其 A：栈是否真起来、是否降级、哪条断言没跑）；
5. 与冻结契约的偏差（没有就写「无」，有就逐条说明原因与替代方案）。
