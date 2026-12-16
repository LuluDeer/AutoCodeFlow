# 员工工位 v1 · 数字员工「可用闭环」切片任务书

> 状态：已交付（Round 338）· 契约存档（2026-12-16 核实）· 目标分支 `develop` · 上游：ADR-044 / ADR-047、
> [digital-employee-program.md](digital-employee-program.md) Phase 1
> **本文件由主会话冻结契约。子 agent 不得自行改契约；发现契约与代码冲突，先回报再由 lead 裁决。**

---

## 0. 我给自己定的目标（本程）

**G1：让「数字员工」从管理台资产变成业务人员真的能用的同事。**

一句话验收：**一个被授权的业务用户，在工作台里能看见「我的员工」，点开后能以该员工的身份开一场会话，得到岗位人设 + 能力收窄 + 私人记忆隔离的结果；无授权者既看不见也开不了，且会话起点有审计。**

本程只交付 G1 的第一个垂直切片（员工工位 v1）。后续切片（员工使用情况管理面、员工会话内的工具级求值审计、员工市场/目录）另开任务书。

---

## 1. 现状与缺口（已核实，不要再探索）

| 层 | 已有 | 缺 |
|---|---|---|
| 数据 | `employee` / `employee_version` / `employee_grant` / `agent_thread` / `audit_action` / `memory`（private）全部有迁移与实体 | — |
| 后端 | 员工 CRUD、版本发布、grant 管理、求值（E∩G∩S）、`employee_run` 无人值守执行、私人记忆、审计 | ① 面向使用者的「我的可用员工」读面；② 服务端强制的「员工会话」创建闸门；③ 我的员工会话列表 |
| 前端 | 员工管理页（列表/详情/版本/grant/审计面板）、工作台通用会话 | 工作台没有员工入口；无法以员工身份开会话；没有员工会话标识 |
| 安全 | `GET /employees` 任意登录用户可读全量；grant 只在 `employee_run` 工具副作用路径求值 | 普通用户开员工会话时 **零 grant 校验**（今天只能把 `employeeId` 塞进 `context.extra`，无人拦） |

结论：**能力都在，缺「使用者入口 + 服务端闸门」。** 本切片不新建大表、不引入新依赖。

---

## 2. 冻结契约（逐字执行）

### 2.1 新会话种类 `employee_chat`

- `AGENT_SESSION_KINDS` 追加 `"employee_chat"`（varchar(32)，无 DB enum、无迁移）。
- `SESSION_TOOL_ALLOWLIST["employee_chat"]` = **只读工具集**
  （`ALL_AGENT_TOOL_SPECS.filter(t => t.tier === "read")`），与 `plan` / `ops_watch` 同口径。
  v1 刻意不放任何写/外发/删除/部署/触发类工具——有人值守不等于有写权限；
  工具级 E∩G∩S 求值审计留到下一片（届时再接 `EmployeeEvaluationService.evaluate`）。
- 会话 `scopeJson = {}`（安全默认：资源绑定工具一律拒绝；非资源读工具可用）。
  这是 v1 的显式边界，写进文档，不假装「员工能操作一切」。
- `AGENT_KINDS`（metrics 标签）同步追加 `employee_chat`；`AGENT_SESSION_KINDS` 与其集合一致性测试必须绿。

### 2.2 API（新控制器 `@Controller("employee-desk")`，全局前缀 `/api`）

> 不用 `/employees/desk` 是为了避开 `EmployeeController` 的 `@Get(":id")` 路由吞噬。

#### A. `GET /api/employee-desk`

我的可用员工列表。`@Roles(ADMIN, USER)`。

- 只返回同时满足：
  1. `employee.status = 'published'`；
  2. 当前版本存在且 `status = 'published'`；
  3. 存在 `employee_grant`：`employee_id = e.id`、`user_id = 当前用户`、`principal_kind='user'`、`status='active'`、`expiry_at IS NULL OR expiry_at > now()`。
- 有效能力 `E ∩ G`：`G.capability_subset` 为空数组 ⇒ `G = E`；否则取交集。**交集为空 ⇒ 不出现在列表**（fail-closed，记 warn）。
- 返回形状（camelCase，DTO 从后端 OpenAPI 生成派生）：

```json
{
  "data": [
    {
      "employeeId": "uuid",
      "name": "财务小美",
      "title": "财务",
      "avatar": null,
      "currentVersion": { "id": "uuid", "version": 3, "publishedAt": "2026-12-01T00:00:00.000Z" },
      "grant": { "id": "uuid", "expiresAt": null },
      "capabilities": [{ "key": "report.daily", "label": "日报生成" }],
      "threadCount": 2,
      "lastActiveAt": "2026-12-10T08:00:00.000Z"
    }
  ],
  "total": 1,
  "page": 1,
  "pageSize": 50
}
```

- `capabilities` 的 `label` 来自 `capabilities` 表按 `key` 批量查；缺行时 `label = key`（不隐藏，便于诊断）。
- `threadCount` = 该员工 × 当前用户的 `agent_thread` 行数；`lastActiveAt` = 其中最大 `last_active_at`（无则 null）。
- 排序：`lastActiveAt DESC NULLS LAST`，再 `name ASC`。分页默认 50、上限 100。
- 查询实现建议：一条 SQL（`employee` JOIN `employee_grant` JOIN `employee_version` + 两个相关子查询）或两条查询在服务层合并；**不要 N+1**。

#### B. `POST /api/employee-desk/:employeeId/sessions`

以员工身份开一场会话。`@Roles(ADMIN, USER)`。

请求体（whitelist，`forbidNonWhitelisted`）：

```json
{ "prompt": "帮我看一下本周失败的执行", "title": "可选，≤120 字" }
```

成功 201：

```json
{
  "sessionId": "uuid",
  "threadId": "uuid",
  "status": "pending",
  "kind": "employee_chat",
  "employee": { "id": "uuid", "name": "财务小美", "version": 3 }
}
```

服务端顺序（**必须逐条实现**）：

1. 校验 `prompt` 非空、≤4000 字符；`title` ≤120（超长 400 `VALIDATION_FAILED`）。
2. 加载 employee；不存在 → 404 `EMPLOYEE_NOT_FOUND`；`status !== 'published'` → 409 新码 `EMPLOYEE_NOT_PUBLISHED`。
3. 加载 `employee.currentVersionId` 对应版本；不存在或 `status !== 'published'` → 409 `EMPLOYEE_NOT_PUBLISHED`。
4. 查 active grant（同 2.2A 的谓词）。无 → 403 新码 `EMPLOYEE_GRANT_MISSING`；过期 → 同码（不泄露细节差异）。
5. 计算 `effective = E ∩ G`（G 空 = E）。`effective.length === 0` → 403 新码 `EMPLOYEE_NO_EFFECTIVE_CAPABILITY`。
6. 校验 `effective` 的每个 key 在 `capabilities` 表存在；缺失 → 400 `EMPLOYEE_CAPABILITY_NOT_FOUND`（参数 `keys` 逗号分隔，复用现有码）。
7. 建会话：
   - `kind: "employee_chat"`、`triggerSource: "workbench"`、`createdBy: "user:<id>"`；
   - `title: dto.title ?? "<name> · <prompt 前 40 字>"`；
   - `context: { employeeId, versionId, persona: version.personaPrompt, instruction: prompt, capabilitySet: effective, grantId, projectId: employee.projectId ?? null }`；
   - `scope: {}`。
8. 建线程（**必须在入队前**，失败 fail-closed）：
   - `EmployeeThreadService.createForSession({ employeeId, userId, employeeVersionId: version.id, sessionId, principalKind: "user", sessionCapabilities: effective, sessionResourceScope: employee.projectId ? "project:<id>" : "global" })`；
   - 线程写入失败 ⇒ `sessions.finish(sessionId, "failed", {...})` 后抛原错（照抄 `EmployeeRunService` 的清理纪律）。
9. 写首条消息并入队：`AgentEventStreamService.sendMessageAndResume(sessionId, { content: prompt, mode: "followup", actor: "user:<id>" })`（唯一写入口，不手写 step、不重复入队）。
10. 审计（best-effort，失败只 warn）：`action = "employee.session.start"`，`resource = "employee"`，`resourceId = employeeId`，
    `detail = { actor: "employee:<id>", principal: "user:<id>", capability: "employee.session.start", sessionId, threadId, versionId, grantId }`。
11. 返回 201。

#### C. `GET /api/employee-desk/:employeeId/sessions?page&pageSize`

我的该员工会话历史。`@Roles(ADMIN, USER)`。

- 只看 `agent_thread`：`employee_id = :employeeId`、`user_id = 当前用户`、`principal_kind='user'`、`session_id IS NOT NULL`；
- join `agent_sessions` 取 `title/status/createdAt`；排序 `last_active_at DESC`；分页默认 20、上限 100；
- 行形状：`{ sessionId, threadId, title, status, createdAt, lastActiveAt }`；
- 员工不存在 → 404 `EMPLOYEE_NOT_FOUND`；**不要求当前仍有 grant**（自己的历史仍可读）。

### 2.3 错误码（`catalog/employee.ts` 追加，中文自足 + en 占位符一致）

| 码 | status | zh |
|---|---|---|
| `EMPLOYEE_NOT_PUBLISHED` | 409 | 员工 {{employeeId}} 未发布，不能发起会话 |
| `EMPLOYEE_GRANT_MISSING` | 403 | 当前用户没有员工 {{employeeId}} 的有效授权 |
| `EMPLOYEE_NO_EFFECTIVE_CAPABILITY` | 403 | 员工 {{employeeId}} 的授权未包含任何有效能力 |

追加后跑错误码 i18n 生成/校验（见 §4）。

### 2.4 前端（工作台「我的员工」入口）

- 新增 `apps/admin-web/src/api/employee-desk.ts`，类型**必须**从 `components['schemas']` 派生（禁止手写镜像；`check:web-type-drift` 会红）。
- `WorkbenchSessionRail` 新增「我的员工」区（仅当列表非空时渲染）：
  - 行：头像（无头像用首字圆形占位）、姓名、岗位、能力数徽标；
  - 点击行 ⇒ 进入「员工会话草稿」态（不立即建会话）；
  - 空态：不显示该区（不要新增一块空白）。
- `WorkbenchPage`：
  - 顶部/输入区显示「正在与 <员工名>（<岗位>）对话」chip，可点 × 退出员工态；
  - 员工态下提交 ⇒ 调 `POST /employee-desk/:id/sessions`（**不再**调通用 `chat-sessions`），成功后把返回的 `sessionId` 设为当前会话并沿用既有时间线；
  - 非员工态路径逐字不变；
  - 员工态下 `kind` 固定为 `employee_chat`，不要显示通用的「对话/起草 SOP/计划」选择。
- `kind` 文案/筛选：`employee_chat` 显示为「员工」（zh）/ “Employee”（en），加进 `KIND_FILTERS`。
- 审计页：`ACTION_LABEL_KEYS` 新增 `employee.session.start`，audit zh/en 各 +1（「发起员工会话」/“Start employee session”）。
- i18n 分片：`locales/groups/workbench.zh.ts` / `workbench.en.ts` 成对新增；跑 `npm run lint:i18n`。

### 2.5 生成物与文档（同批，不许留尾巴）

- OpenAPI：`apps/admin-api/openapi.json`、`apps/admin-web/src/types/generated/api-types.ts`、`docs/api-reference.md`、`openapi-en-map.json` 按仓库既有生成链重生成并 diff 自检。
- 文档：`docs/atlas/01-apps/admin-api/modules/employee.md` 增 `employee-desk` 控制器；`docs/plan/digital-employee-program.md` Phase 1 状态回写一句「员工工位 v1 已交付（切片范围/边界）」；`docs/AGENT_HANDOFF.md` 顶部新增本轮交接段；`docs/archive/reports/orchestration-ledger.md` 追加 Round 338。
- `docs/plan/employee-desk-v1.md`（本文件）保留为切片记录，不删。

---

## 3. 切片与文件边界（写域不重叠）

### 切片 A · 后端核心（一个 writer）

**拥有**：

- 新增 `apps/admin-api/src/modules/employee/employee-desk.controller.ts`
- 新增 `apps/admin-api/src/modules/employee/employee-desk.service.ts`
- 新增 `apps/admin-api/src/modules/employee/dto/employee-desk.dto.ts`
- 新增 `apps/admin-api/src/modules/employee/__tests__/employee-desk.service.spec.ts`
- 新增 `apps/admin-api/src/modules/employee/__tests__/employee-desk.controller.spec.ts`
- 修改 `apps/admin-api/src/modules/employee/employee.module.ts`（只加 controller/provider）
- 修改 `apps/admin-api/src/modules/employee/employee-grant.service.ts`（只加 `findActiveForUser` 只读方法 + 单测）
- 修改 `apps/admin-api/src/modules/employee/employee-thread.service.ts`（只加 `listMineForEmployee` 只读方法 + 单测；如选择服务层直查可不动本文件，但要在汇报中说明）
- 修改 `apps/admin-api/src/common/errors/catalog/employee.ts`（只加 §2.3 三码）
- 修改 `apps/admin-api/src/modules/agent/entities/agent-session.entity.ts`（只在 `AGENT_SESSION_KINDS` 加一行 + 注释）
- 修改 `apps/admin-api/src/modules/agent/tools/tool-registry.ts`（只在 `SESSION_TOOL_ALLOWLIST` 加 `employee_chat` 条目）
- 修改 `apps/admin-api/src/modules/metrics/**`（`AGENT_KINDS` 同步；跟随现有实现位置）
- 生成物：`openapi.json` / `api-types.ts` / `api-reference.md` / `openapi-en-map.json`（只跑生成命令，不手改）

**不得触碰**：`modules/workbench/**`、`modules/agent/runtime/**`、`modules/agent/tools/tool-executor.service.ts`、`modules/employee/evaluation/**`、`modules/employee/trigger/**`、其他页面/模块。

### 切片 B · 前端工位（一个 writer，可与 A 同时开工，按契约开发）

**拥有**：

- 新增 `apps/admin-web/src/api/employee-desk.ts`
- 新增 `apps/admin-web/src/__tests__/employee-desk-api.test.ts`
- 新增 `apps/admin-web/src/__tests__/workbench-employee-desk.test.tsx`
- 修改 `apps/admin-web/src/components/workbench/WorkbenchSessionRail.tsx`
- 修改 `apps/admin-web/src/pages/WorkbenchPage.tsx`
- 修改 `apps/admin-web/src/pages/workbench/*`（仅员工态所需的最小改动）
- 修改 `apps/admin-web/src/hooks/useWorkbenchSession.ts`（仅当必须；优先把员工态收在页面层，不改 hook）
- 修改 `apps/admin-web/src/pages/audit/index.tsx`（只加 action label 映射）
- 修改 `apps/admin-web/src/locales/groups/workbench.zh.ts` / `workbench.en.ts`
- 修改 `apps/admin-web/src/locales/groups/audit.zh.ts` / `audit.en.ts`

**不得触碰**：`apps/admin-api/**`、`pages/Employee*`、`pages/employee-detail/**`、`api/employees.ts`、其他页面。

### 切片 C · 验收（只写测试/证据，不改产品代码）

**拥有**：

- 新增 `apps/admin-api/test/employee-desk-real-pg.e2e-spec.ts`（独立 schema，跑真实迁移 209/210/211；真 Nest service+controller+HTTP）
- 新增 `apps/admin-web/e2e/ux-employee-desk-stub.spec.ts`（实际交付：route stub 下的 Chromium 旅程；全栈真后端旅程本片未做，原因与边界见 `docs/AGENT_HANDOFF.md` 本轮交接段）
- 证据目录 `artifacts/verification/employee-desk-*`（已 gitignore，不提交）
- 只读复核 A/B 的 diff；发现缺陷写进汇报，不直接改产品代码（除非 lead 授权）

**覆盖至少**：

1. desk 只列 granted/published/未过期；过期、revoked、未发布、无 grant 全部不出现；
2. 启动会话：session kind/createdBy/context/scope、thread 锁定版本与 `sessionCapabilities=E∩G`、`session_id` 回链、审计行 `employee.session.start` 真值；
3. 无 grant → 403 `EMPLOYEE_GRANT_MISSING`，且**零 session/thread/audit 行**；
4. 交集为空 → 403 `EMPLOYEE_NO_EFFECTIVE_CAPABILITY`；
5. 跨用户隔离：B 看不到 A 的 desk 条目与会话历史；
6. prompt 空/超长 → 400；能力 key 缺失 → 400 且零会话；
7. 迁移可重放（本切片无新迁移，验证既有 209/210/211 在独立 schema 可跑即可）。

---

## 4. 验证矩阵（按 AGENTS.md §4.4 分级，汇报必须注明最高一级）

```bash
# 后端单测（改动文件）
cd apps/admin-api && npm test -- src/modules/employee/__tests__/employee-desk.service.spec.ts src/modules/employee/__tests__/employee-desk.controller.spec.ts

# 真栈 e2e（第 3 级）
cd apps/admin-api && npm run test:e2e -- test/employee-desk-real-pg.e2e-spec.ts

# 前端页面测试（第 2 级）
cd apps/admin-web && npx vitest run src/__tests__/workbench-employee-desk.test.tsx src/__tests__/employee-desk-api.test.ts

# 统一门（改动收缩）
make check FILES="<改动文件逗号分隔>"

# 守卫/生成物（按需，全部必须 exit 0）
cd apps/admin-web && npm run lint:i18n
cd /Users/zou/project/AutoCodeFlow && npm run check:api-reference && npm run check:api-i18n && npm run check:web-type-drift
```

- 后端 `npm test` 必须带 `--node-options=--experimental-vm-modules`（`npm test` 已内置）。
- 真 PG：本机 `infra-postgres-1` 在 `127.0.0.1:5432`，库 `autoflow_test`；spec 用独立 schema，结束 `DROP SCHEMA ... CASCADE`。
- **反假绿**：至少做一次「删掉关键校验 ⇒ 对应用例红 ⇒ 还原绿」的反证（无 grant 403 / 交集为空 403 二选一）。

---

## 5. 非目标 / 已知边界（写进汇报，不许伪装成已支持）

1. `employee_chat` v1 **只有只读工具面**；写/外发/审批类工具与工具级 `audit_action` 求值留到下一片。
2. `scope = {}` ⇒ 资源绑定工具（按 task/application id 读）一律拒绝；员工只能用非资源读工具与对话。
3. 不做「员工使用情况管理面」（ADMIN 看谁用过）；本片只有使用者自己的会话历史。
4. 不做员工市场/目录、不做团队记忆、不做配额计量。
5. 只 Chromium 验收；Safari/Firefox 不承诺。
6. 不新增依赖、不新增数据库迁移。

---

## 6. 汇报格式（每个切片返回时必须包含）

1. 改动文件清单（按切片，标注新增/修改）；
2. 实际执行的验证命令与结果（逐条 exit code / passed 数 / 耗时）；
3. **最高验收级别**（静态 / 单测 / 真栈 / 浏览器）；
4. 未覆盖边界与已知缺口；
5. 与冻结契约的偏差（如有，必须显式说明并等 lead 裁决）。
