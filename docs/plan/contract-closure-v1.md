# 契约收口 v1 · MCP 审批 scope 透传 + API 文档中文化（R349 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop`
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G12）

**两笔长期挂账的契约债一次收口，让 `test:guards:chain` 从 144/146 到 146/146：**

1. **MCP `decide_agent_approval` 无法传审批 scope**：后端 `grantApproval` 已有 `AgentApprovalGrantDto.scope=once|session`（R295），但 MCP 工具 schema 仍是旧「无 body」形态，`check:mcp-admin-dto-reconcile` 因此红；MCP 客户端无法让管理员选择「仅本次」而非「本会话免审」。
2. **API 文档中文化欠账 54 处**：`check:user-facing-language` 仍报 46 处 schema + 8 处 path/param/response/catalog/web-copy 英文正文（`AgentGrantInventory*` / `AgentSessionGrantRevoke*` 等 DTO 描述与 `/agent/grants*` 操作描述）。企业产品要求所有面向用户的 API/UI 文案中文；本轮全部翻译，`check:user-facing-language` 清零。

**一句话验收：`check:mcp-admin-dto-reconcile` 与 `check:user-facing-language` 主跑均 exit 0，`test:guards:chain` **146/146**；MCP 批准 `scope` 真透传、拒绝不发 body 或忽略；全量回归保持绿。**

---

## 1. 现状与缺口（已核实）

| 项 | 现状 | 缺 |
|---|---|---|
| MCP 审批 | `decide_agent_approval` schema 只有 sessionId/approvalKey/decision；提交 `/grant` 或 `/deny` 无 body | 缺 `scope`；映射表写 `kind:"noBody"`，后端 `grantApproval` 有 `@Body() AgentApprovalGrantDto` ⇒ 守卫红 |
| 后端拒绝 | `denyApproval` 无 `@Body()` | 为让同一映射覆盖 grant/deny，补可选 `@Body() body?: AgentApprovalGrantDto`（忽略 scope） |
| API 文档 | 54 处英文正文（schema/path/param/response/catalog/web-copy） | 全部中文；en-map 补英文映射；`check:user-facing-language` 清零 |
| 验收 | 两守卫各自红 | 146/146 + 全量回归 |

---

## 2. 冻结契约

### 2.1 切片 A：MCP 审批 scope

- `packages/mcp-server/src/tools/turnaround-tools.ts` 的 `decide_agent_approval`：
  - schema 增加 `scope: z.enum(["once","session"]).optional().describe("Grant scope: once = this call only; session = same-args approvals for this session (default)")`（英文工具描述保持 MCP 面惯例，不要求中文）。
  - grant：`call("POST", path, scope ? { scope } : {})`；deny：不发送 body（`call("POST", path)`）。
  - 工具描述删掉「这些端点不接受请求体」的旧句，改为说明 grant 可带 `scope`、deny 不接受 scope。
- 后端 `apps/admin-api/src/modules/agent/agent.controller.ts` 的 `denyApproval` 增加 `@Body() body?: AgentApprovalGrantDto`（忽略 scope），使 grant/deny 两个 method 的 `@Body()` 类型一致。
- `scripts/mcp-admin-dto-map.json`：`decide_agent_approval` 从 `kind:"noBody"` 改为 `kind:"body", dto:"AgentApprovalGrantDto"`；`localParams:["decision"]` 保留；`why` 更新为「decision 选端点，scope 进 grant body」。
- 更新 MCP 测试：`packages/mcp-server/src/__tests__/agent-tool-contract.test.ts`、`tool-schema-fidelity.test.ts`、`tools.test.ts` 中「无 body/no note」旧断言；新增/改断言：
  - `scope:'once'` grant ⇒ POST `/grant` body `{scope:"once"}`；
  - 无 scope grant ⇒ body `{}`；
  - deny ⇒ 不带 body；
  - schema 含 `scope` enum 且无 `note`。
- `check:mcp-admin-dto-reconcile` 主跑 + selftest 绿。

### 2.2 切片 B：API 文档中文化（54 处）

以 `node scripts/check-user-facing-language.mjs --report` 的实时清单为准，逐条翻译（保留技术标识/HTTP 词/代码片段；不改变任何 DTO 字段、类型、默认值）：
- `apps/admin-api/src/modules/agent/dto/agent-grant-inventory.dto.ts`（约 23 处）
- `apps/admin-api/src/modules/agent/dto/agent-session-grant-revoke.dto.ts` / `agent-session-grant-revoke-reason.dto.ts` / `agent-session-grant-revoke-stale.dto.ts`（约 12 处）
- `apps/admin-api/src/modules/agent/agent.controller.ts` 的 `/agent/grants`、`/agent/grants/export` 的 `@ApiOperation` summary/description 与 `@ApiQuery` 描述（约 8 处）
- `apps/admin-api/src/common/errors/catalog/application.ts` 两条 Git 凭据错误文案（把 `use GIT_ASKPASS / a credential helper instead` 改成中文，保留技术词）
- `apps/admin-web/src/pages/NotificationSettingsPage.tsx:865` 的裸 `Webhook`（改为中文）
- `apps/admin-api/src/modules/registry/...` 的 `RegistryNpmPackagesResponseDto.packages` / `RegistryPackagesResponseDto.packages`、`TaskTemplateResponseDto.category` 等剩余 schema 描述
- 每翻一条中文，在 `scripts/api-i18n/data/openapi-en-map.json` 以「中文原文 → 原英文」补映射；`npm run openapi:export` 会重写 `openapi.json` 后由 `inject` 注入 `x-i18n-en`。
- 生成链：`npm run openapi:export` → `gen:api-types` → `gen:api-reference`；二次运行逐字节一致；`check:api-i18n` 必须绿。
- 不得为通过守卫而改 `check-user-facing-language` 的基线上限/EXEMPT_TOKENS（只在确属品牌/技术名词时按脚本既有机制处理并说明）。

### 2.3 切片 C：验收

- `npm run check:user-facing-language` 主跑 0 处新增、0 处命中；`npm run check:mcp-admin-dto-reconcile` 主跑 0 findings。
- `npm run test:guards:chain` **146/146**（lead 独立跑）。
- `packages/mcp-server` 相关测试全绿（`agent-tool-contract` / `tool-schema-fidelity` / `tools`）。
- `apps/admin-api` typecheck + `apps/admin-web` typecheck；`check:docs`、`check:api-i18n`、`check:api-reference`、`check:audit-doc`、`check:interface-maps`、`check:size-caps` 绿。
- 全量 admin-api `jest --runInBand` 与 admin-web `vitest run` 均 exit 0（lead 跑）。

---

## 3. 文件边界（写域互斥）

**A（MCP）**：`packages/mcp-server/src/tools/turnaround-tools.ts`、`packages/mcp-server/src/__tests__/{agent-tool-contract,tool-schema-fidelity,tools}.test.ts`、`scripts/mcp-admin-dto-map.json`、`apps/admin-api/src/modules/agent/agent.controller.ts`（仅 deny `@Body` 一行 + import 已存在）。**不得改**前端、其它 DTO、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、`scripts/source-size-baseline.json`。

**B（中文化）**：`apps/admin-api/src/modules/agent/dto/agent-grant-inventory.dto.ts`、`agent-session-grant-revoke.dto.ts`、`agent-session-grant-revoke-reason.dto.ts`、`agent-session-grant-revoke-stale.dto.ts`、`apps/admin-api/src/modules/agent/agent.controller.ts`（仅 `@ApiOperation`/`@ApiQuery` 描述文本，不得改路由/逻辑）、`apps/admin-api/src/common/errors/catalog/application.ts`、`apps/admin-api/src/modules/registry/**`（仅 DTO 描述）、`apps/admin-api/src/modules/task-template/dto/**`（仅 `TaskTemplateResponseDto.category` 描述）、`apps/admin-web/src/pages/NotificationSettingsPage.tsx`（仅 `Webhook` 文案）、`scripts/api-i18n/data/openapi-en-map.json`、生成物 `openapi.json` / `api-types.ts` / `api-reference.md`。**不得改**其它前端、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、`scripts/source-size-baseline.json`。

**公共纪律**：只改自己写域；别人改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖/迁移。

---

## 4. 验证矩阵（AGENTS.md §4.4）

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（MCP 工具单测）+ 守卫 | scope 透传/deny 无体/schema 形状；`check:mcp-admin-dto-reconcile` 0 findings |
| B | 第 1 级（静态生成/守卫）+ typecheck | 54 处全部中文；en-map 补齐；`check:user-facing-language` 0、`check:api-i18n` 0；生成链二次 sha256 一致 |
| C | 守卫链 + 全量回归 | `test:guards:chain` **146/146**；admin-api/web 全量 exit 0 |

---

## 5. 非目标 / 边界

1. 不改变任何 API 行为、DTO 字段、默认值、路由；只改文案与 MCP scope 透传。
2. 不改 `check-user-facing-language` 的基线/豁免来「关灯」；确属品牌/技术名词仅在脚本机制内处理并在报告说明。
3. MCP 只补 `scope`；不新增 note、不改变 deny 语义；deny 后端 body 仅为映射一致而可选接收（忽略）。
4. 不新增 UI/e2e 浏览器旅程（本轮是契约/文档收口）；MCP 协议测试为准。

---

## 6. 汇报格式（每切片）

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
