# autocodeflow-mcp-server

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Package**: `autocodeflow-mcp-server` (command: `autocodeflow-mcp`) · **Source version**: [package.json](package.json) · **License**: `MIT` · **Runtime**: Node.js `>= 20.19`

## English

The official AutoCodeFlow MCP (Model Context Protocol) server connects AI clients to AutoCodeFlow over `stdio`. It exposes **100 tools across 27 domains**, **5 read-only MCP Resources**, and **7 enterprise ops MCP Prompts** for inspecting tasks and executions, governing deployments, diagnosing the control plane, and collaborating with digital employees. See the [MCP Tools Catalog](../../docs/atlas/05-interfaces/mcp-tools.md) for full parameter details.

### Quick Setup

#### Option 1: Run via `npx` (Recommended)

No clone or local build required. Run `npx -y autocodeflow-mcp-server --version` to verify the package without starting the server, or run `--doctor` (see below) to validate connectivity and credentials. Then configure your client to launch it without CLI flags. Start with a read-only key, replace the placeholder locally, and keep credentials out of version control.

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://localhost:3105",
        "AUTOCODEFLOW_API_KEY": "acf_<your-api-key>"
      }
    }
  }
}
```

- **Claude Desktop** (macOS): Save to `~/Library/Application Support/Claude/claude_desktop_config.json`.
- **Cursor**: Paste into your project's `.cursor/mcp.json` or global MCP settings.

#### Option 2: Build and Run from Source

```bash
cd packages/mcp-server
npm install
npm run build
```

Point your MCP client configuration to the built `dist/index.js`:

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "node",
      "args": ["/path/to/packages/mcp-server/dist/index.js"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://localhost:3105",
        "AUTOCODEFLOW_API_KEY": "acf_<your-api-key>"
      }
    }
  }
}
```

### CLI Self-Check (`--doctor`)

Before connecting an IDE or agent client, validate your endpoint, credentials, and effective access policy from the shell without starting the stdio transport:

```bash
# Human-readable diagnostic report
AUTOCODEFLOW_API_URL=http://localhost:3105 AUTOCODEFLOW_API_KEY=acf_<your-api-key> \
  autocodeflow-mcp --doctor

# Machine-readable JSON output (also works via npx -y autocodeflow-mcp-server --doctor --json)
autocodeflow-mcp --doctor --json
```

`--doctor` verifies:

1. **Connectivity**: Probes `GET /health/ready` (fallback `GET /health`) against `AUTOCODEFLOW_API_URL` and reports status code and latency.
2. **Credential & Identity**: Checks `AUTOCODEFLOW_API_KEY` or `AUTOCODEFLOW_API_TOKEN` validity (`GET /presence/overview` for API keys; `GET /auth/profile` with `/presence/overview` fallback for JWTs) and warns if JWT-only/admin tools are unavailable under an API key.
3. **Effective Access Policy**: Prints enabled vs. blocked tool counts by tier (`readonly` / `mutating` / `destructive`) along with registered Resource (`5`) and Prompt (`7`) counts.

Raw tokens, API keys, refresh tokens, and URL userinfo are never printed or serialized in either text or JSON output. Exit code is `0` when all checks pass and `1` otherwise.

### Environment Variables & Access Policy

| Variable | Default | Description |
| --- | --- | --- |
| `AUTOCODEFLOW_API_URL` | `http://localhost:3105` | Admin API base URL (automatically appends `/api` when omitted) |
| `AUTOCODEFLOW_API_KEY` | empty | Scoped API Key (`acf_...`, recommended for persistent MCP; sent via `Authorization: Bearer`) |
| `AUTOCODEFLOW_API_TOKEN` | empty | User JWT or API Key; **required** if `AUTOCODEFLOW_API_KEY` is unset (exits on startup if both are empty) |
| `AUTOCODEFLOW_API_REFRESH_TOKEN` | empty | Optional for JWT mode only; single-flight in-memory refresh on `401` for non-`/auth/*` requests with one automatic replay |
| `AUTOCODEFLOW_MCP_READONLY` | empty | Set to `1` to enable read-only mode: allows all 66 `readonly` tools and locally rejects all 15 `mutating` and 19 `destructive` tools |
| `AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE` | empty | Comma-separated allowlist of destructive tool names, or `*` / `all` to allow all; **destructive tools are disabled by default when unset** |

#### Obtaining Credentials

- **Scoped API Key (recommended for persistent MCP)**: Create a key in Admin Web under **Settings → API Keys** with the desired scope (`readonly`, `trigger`, or `manage`), then place the `acf_...` token in `AUTOCODEFLOW_API_KEY` (or `AUTOCODEFLOW_API_TOKEN`). API Keys never expire by default and can be revoked anytime, but cannot invoke `ADMIN`-only or JWT-only tools requiring a user JWT (such as deployment approvals, mutex group writes, credential expiry audits, orchestration blueprints, and enterprise governance/diagnostic endpoints).
- **User JWT (required for `ADMIN`-only / JWT-only tools)**: Run `acf login --url http://localhost:3105 --user <you>`, inspect the `0600` local config path reported by `acf config show`, and copy `token` (15-minute TTL) and `refreshToken` (30-day TTL) into `AUTOCODEFLOW_API_TOKEN` and `AUTOCODEFLOW_API_REFRESH_TOKEN`.

### Available Tools (100 Tools across 27 Domains)

Check `tools/list` in your MCP client for the running server's actual tool set. The [source access policy](src/access-policy.ts) classifies all **100 tools** across **27 registration domains** into three tiers: **`readonly` (66)**, **`mutating` (15)**, and **`destructive` (19)**.

| Capability Area | Count | Tools |
| --- | --- | --- |
| On-demand discovery | 1 | `tool_search` (dynamically searches registered tools by keyword/tag without flooding context with all schemas) |
| Task management | 15 | `list_tasks`, `get_task`, `create_task`, `update_task`, `delete_task`, `trigger_task`, `pause_task`, `resume_task`, `list_task_templates`, `create_task_from_template`, `export_task`, `import_task`, `list_task_versions`, `rollback_task_version`, `compare_task_versions` |
| Executions & artifacts | 9 | `list_executions`, `get_execution`, `get_execution_logs`, `kill_execution`, `retry_execution`, `analyze_execution`, `get_execution_stats`, `get_execution_timeline`, `list_artifacts` |
| Schedule suggestion | 1 | `suggest_schedule` |
| Application management | 6 | `list_applications`, `get_application`, `create_application`, `update_application`, `delete_application`, `analyze_application` |
| App mutex groups | 4 | `list_mutex_groups`, `create_mutex_group`, `update_mutex_group`, `delete_mutex_group` |
| Deployments & approvals | 9 | `list_deployments`, `deploy_application`, `deploy_app`, `upgrade_deployment`, `stop_deployment`, `list_pending_approvals`, `approve_deployment`, `reject_deployment`, `cancel_deployment` |
| Executors & dead letters | 4 | `list_executors`, `get_executor`, `get_executor_metrics`, `list_dead_letters` |
| System health & audit | 2 | `get_scheduler_health`, `list_audit_logs` |
| Projects & roles | 3 | `list_projects`, `get_project_members`, `get_my_project_roles` |
| SOP & Agent collaboration | 9 | `sop_list`, `sop_get`, `sop_assignments_pending`, `sop_clarification_reply`, `agent_session_list`, `agent_session_get`, `send_agent_message`, `cancel_agent_session`, `decide_agent_approval` |
| Digital employees | 4 | `employee_list`, `employee_chat_start`, `employee_sessions`, `employee_task_board` |
| Enterprise ops, credentials & MCP federation | 9 | `get_presence_overview`, `export_session_markdown`, `list_prompt_snippets`, `render_prompt_snippet`, `get_event_subscriptions_health`, `list_expiring_credentials`, `search_mcp_cached_tools`, `probe_mcp_server`, `verify_evidence_pack` |
| Execution diff, briefing & preflight | 4 | `compare_task_executions`, `get_ops_briefing`, `preflight_employee`, `diff_sop_versions` |
| Governance, maintenance & delivery diagnostics | 4 | `explain_policy`, `simulate_change_impact`, `check_maintenance_windows`, `get_delivery_diagnostics` |
| Control-plane doctor, promotion & blueprints | 4 | `run_control_plane_doctor`, `preview_doctor_fix`, `preview_env_promotion`, `list_orchestration_blueprints` |
| Shell safety, cron governance, capability surface & BM25 | 4 | `classify_shell_readonly`, `inspect_cron_fleet_clashes`, `inspect_capability_surface`, `search_mcp_tools_bm25` |
| Dependency DAG, skill matrix, tool sandbox & chaos failover | 4 | `get_dependency_dag_graph`, `get_employee_skill_matrix`, `preflight_tool_call_sandbox`, `simulate_llm_failover_chaos` |
| Virtual MCP Hub, roundtables, KB index health & traffic lanes | 4 | `list_mcp_hub_profiles`, `list_employee_roundtables`, `get_kb_index_health`, `get_traffic_lanes_status` |

> In addition to local access-policy guards (`readonly` 66 / `mutating` 15 / `destructive` 19), every tool call is enforced by control-plane authorization: API Keys are checked by scope, and JWTs are checked by user role and project member role.

### Read-Only MCP Resources (5)

All 5 resource templates ([`src/resources.ts`](src/resources.ts)) are read-only (`application/json`), reuse caller credentials/RBAC without elevating privileges, and pass responses through defense-in-depth secret/URL redaction:

| URI Template | Backing Endpoint | Description |
| --- | --- | --- |
| `acf://sops/{slug}` | `GET /sop/by-slug/:slug` | Enterprise SOP contract (front-matter capabilities, acceptance criteria, constraints, clarification policy) and Markdown body |
| `acf://employees/{employeeId}/profile` | `GET /employees/:employeeId` | Digital employee profile, status, published version metadata, persona summary, and capability/approval/trigger overview |
| `acf://executions/{executionId}/timeline` | `GET /tasks/executions/:executionId` | Task execution details and structured triage summary (oversized raw logs stripped; use `get_execution_logs` to page raw logs) |
| `acf://kb/{docId}` | `GET /kb-docs/:docId` | Sanitized read-only view of a knowledge base document visible to the current principal |
| `acf://orchestration/runs/{runId}` | `GET /orchestration-runs/:runId` | Multi-agent orchestration run state, node run progress, and waiting-node overview |

### Enterprise Ops MCP Prompts (7)

All 7 reusable prompts ([`src/prompts.ts`](src/prompts.ts)) guide structured, read-first operational workflows without auto-executing destructive actions:

| Prompt Name | Required Args | Optional Args | Purpose |
| --- | --- | --- | --- |
| `triage_execution_failure` | `executionId` | — | Structured root-cause investigation and remediation for failed, timed-out, or abnormal task executions |
| `author_sop_from_context` | `goal` | `targetSystem` | Draft a publish-ready SOP with strict YAML front-matter (`capabilities`, `acceptance`, `constraints`, `clarification`) |
| `review_pending_approvals` | — | — | Audit pending deployment approvals, SOP clarifications, and agent approval gates with a structured decision rubric |
| `distill_incident_to_asset` | `sessionId` | — | Convert a resolved incident or troubleshooting agent session into a sanitized SOP draft or automation rule |
| `diagnose_control_plane_health` | — | `windowHours` | Read-only SRE control-plane health assessment combining ops briefing, delivery diagnostics, dead letters, and maintenance windows |
| `assess_change_blast_radius` | `targetKind`, `targetId` | `proposedAction`, `projectId` | Evaluate downstream dependencies, SPOFs, freeze/maintenance windows, and governance policy verdicts before mutating an asset |
| `investigate_delivery_failures` | — | `windowHours` | Correlate unified outbound delivery diagnostics, webhook subscription health, and executor callback dead-letter backlogs |

### Error Response Semantics

When a backend request fails or is rejected by local access policy, the tool returns `isError: true`: the text message preserves the original server error along with actionable guidance for known error codes, and `structuredContent` forwards `errorCode` and `params` for machine branching.

### Development & Verification

```bash
cd packages/mcp-server
npm install
npm test          # Vitest unit tests
npm run typecheck # tsc --noEmit
npm run lint      # ESLint check
npm run build     # tsc output to dist/
```

After building, run `npm run test:mcp-tool-surface` from the repository root to verify the real stdio handshake and tool surface.

### Related Documentation

- [MCP Tools Catalog (Full Parameter Reference)](../../docs/atlas/05-interfaces/mcp-tools.md)
- [CLI Tool (`@autocodeflow/cli`)](../acf-cli/README.md)
- [Shared Contract Fixtures](../contract-fixtures/README.md)

---

## 中文

AutoCodeFlow 官方 MCP（Model Context Protocol）服务端通过 `stdio` 连接 AI 客户端与 AutoCodeFlow，提供 **100 个工具（27 个分域）**、**5 个只读 MCP Resources** 与 **7 个企业运维 MCP Prompts**，覆盖任务与执行查询、部署治理、控制面诊断及数字员工协作。详细参数见 [MCP 工具目录](../../docs/atlas/05-interfaces/mcp-tools.md)。

### 快速配置

#### 方式一：通过 `npx` 直接运行（推荐）

无需克隆仓库或本地编译。可先运行 `npx -y autocodeflow-mcp-server --version` 核对版本，或用 `--doctor`（见下）自检连通性与凭据；这些参数不会启动 stdio 服务。随后让客户端按下方配置启动，不要在启动参数中保留 `--version` 或 `--doctor`。建议先用只读密钥，在本地替换占位符，不要将真实凭据提交到版本库。

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://localhost:3105",
        "AUTOCODEFLOW_API_KEY": "acf_<your-api-key>"
      }
    }
  }
}
```

- **Claude Desktop**（macOS）：写入 `~/Library/Application Support/Claude/claude_desktop_config.json`。
- **Cursor**：在项目 `.cursor/mcp.json` 或全局 MCP 设置中粘贴上述 JSON。

#### 方式二：从源码构建运行

```bash
cd packages/mcp-server
npm install
npm run build
```

客户端配置指向构建产物 `dist/index.js`：

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "node",
      "args": ["/path/to/packages/mcp-server/dist/index.js"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://localhost:3105",
        "AUTOCODEFLOW_API_KEY": "acf_<your-api-key>"
      }
    }
  }
}
```

### CLI 自检诊断（`--doctor`）

接入 IDE 或 Agent 客户端前，可在终端直接运行 `--doctor` 校验连通性、凭据有效性与访问策略统计（不启动 stdio 传输）：

```bash
# 人类可读诊断报告
AUTOCODEFLOW_API_URL=http://localhost:3105 AUTOCODEFLOW_API_KEY=acf_<your-api-key> \
  autocodeflow-mcp --doctor

# 机器可读 JSON 输出（亦可通过 npx -y autocodeflow-mcp-server --doctor --json 运行）
autocodeflow-mcp --doctor --json
```

`--doctor` 依次核查三项：

1. **控制面连通性**：向 `AUTOCODEFLOW_API_URL` 探测 `GET /health/ready`（回退 `GET /health`），输出状态码与耗时。
2. **凭据与身份**：校验 `AUTOCODEFLOW_API_KEY` 或 `AUTOCODEFLOW_API_TOKEN`（API Key 走 `GET /presence/overview`；JWT 走 `GET /auth/profile` 并回退 `/presence/overview`），并在使用 API Key 时提示哪些 JWT-only / 管理员工具不可调用。
3. **生效访问策略统计**：输出当前生效的 `readonly` / `mutating` / `destructive` 三档放行与拦截计数，以及已注册的 Resources（`5`）和 Prompts（`7`）数量。

文本与 JSON 输出均严格脱敏，绝不回显令牌明文、API Key、刷新令牌或 URL userinfo。全部通过返回退出码 `0`，否则返回 `1`。

### 环境变量与访问策略

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `AUTOCODEFLOW_API_URL` | `http://localhost:3105` | Admin API 基地址（未带 `/api` 尾段时自动补全） |
| `AUTOCODEFLOW_API_KEY` | 空 | 作用域 API Key（`acf_...`，常驻 MCP 推荐，经 `Authorization: Bearer` 发送） |
| `AUTOCODEFLOW_API_TOKEN` | 空 | 用户 JWT 或 API Key；未设 `AUTOCODEFLOW_API_KEY` 时**必填**，两者皆空进程启动即退出 |
| `AUTOCODEFLOW_API_REFRESH_TOKEN` | 空 | 仅 JWT 模式可选；非 `/auth/*` 请求遇 `401` 时在内存中单飞刷新并重放原请求一次 |
| `AUTOCODEFLOW_MCP_READONLY` | 空 | 设为 `1` 开启只读模式：放行全部 66 个 `readonly` 工具，本地直接拒绝 15 个 `mutating` 与 19 个 `destructive` 工具 |
| `AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE` | 空 | 破坏性工具白名单（逗号分隔工具名，或 `*` / `all` 放行全部）；**未设置时默认禁用破坏性工具** |

#### 获取凭据

- **作用域 API Key（常驻 MCP 推荐）**：在管理台「设置 → API Keys」新建密钥并选择权限范围（`readonly` 只读、`trigger` 含手动触发、`manage` 含读写），将 `acf_...` 明文填入 `AUTOCODEFLOW_API_KEY`（或 `AUTOCODEFLOW_API_TOKEN`）。API Key 默认永不过期且可随时撤销，但不适用于需要管理员或用户 JWT 的工具（如部署审批、互斥组写操作、凭据到期巡检、编排蓝图及部分企业治理与诊断端点）。
- **用户 JWT（需调用 `ADMIN`-only / JWT-only 工具时）**：通过 `acf login --url http://localhost:3105 --user <you>` 登录，从 `acf config show` 指向的本地配置文件（`0600` 权限）读取 `token`（15 分钟）与 `refreshToken`（30 天）分别填入 `AUTOCODEFLOW_API_TOKEN` 与 `AUTOCODEFLOW_API_REFRESH_TOKEN`。

### 可用工具（100 个工具，27 个分域）

在 MCP 客户端通过 `tools/list` 确认运行中服务的工具清单。[源码访问策略](src/access-policy.ts)将 **27 个注册分域**下的 **100 个工具**按访问策略分为三档：**`readonly` 66 个 / `mutating` 15 个 / `destructive` 19 个**。

| 能力域 | 数量 | 工具清单 |
| --- | --- | --- |
| 工具按需检索 | 1 | `tool_search`（按关键字/标签动态检索已注册工具，避免一次性塞入全部 Schema） |
| 任务管理 | 15 | `list_tasks`、`get_task`、`create_task`、`update_task`、`delete_task`、`trigger_task`、`pause_task`、`resume_task`、`list_task_templates`、`create_task_from_template`、`export_task`、`import_task`、`list_task_versions`、`rollback_task_version`、`compare_task_versions` |
| 执行与产物 | 9 | `list_executions`、`get_execution`、`get_execution_logs`、`kill_execution`、`retry_execution`、`analyze_execution`、`get_execution_stats`、`get_execution_timeline`、`list_artifacts` |
| 调度建议 | 1 | `suggest_schedule` |
| 应用管理 | 6 | `list_applications`、`get_application`、`create_application`、`update_application`、`delete_application`、`analyze_application` |
| 应用互斥组 | 4 | `list_mutex_groups`、`create_mutex_group`、`update_mutex_group`、`delete_mutex_group` |
| 部署与审批流 | 9 | `list_deployments`、`deploy_application`、`deploy_app`、`upgrade_deployment`、`stop_deployment`、`list_pending_approvals`、`approve_deployment`、`reject_deployment`、`cancel_deployment` |
| 执行器与死信 | 4 | `list_executors`、`get_executor`、`get_executor_metrics`、`list_dead_letters` |
| 系统健康与审计 | 2 | `get_scheduler_health`、`list_audit_logs` |
| 项目与角色 | 3 | `list_projects`、`get_project_members`、`get_my_project_roles` |
| SOP 与 Agent 协作 | 9 | `sop_list`、`sop_get`、`sop_assignments_pending`、`sop_clarification_reply`、`agent_session_list`、`agent_session_get`、`send_agent_message`、`cancel_agent_session`、`decide_agent_approval` |
| 数字员工 | 4 | `employee_list`、`employee_chat_start`、`employee_sessions`、`employee_task_board` |
| 企业运维、凭据与外部 MCP 联邦 | 9 | `get_presence_overview`、`export_session_markdown`、`list_prompt_snippets`、`render_prompt_snippet`、`get_event_subscriptions_health`、`list_expiring_credentials`、`search_mcp_cached_tools`、`probe_mcp_server`、`verify_evidence_pack` |
| 执行对比、运行简报与发版预检 | 4 | `compare_task_executions`、`get_ops_briefing`、`preflight_employee`、`diff_sop_versions` |
| 策略治理、维护窗口与投递诊断 | 4 | `explain_policy`、`simulate_change_impact`、`check_maintenance_windows`、`get_delivery_diagnostics` |
| 控制面自检、晋升预览与编排蓝图 | 4 | `run_control_plane_doctor`、`preview_doctor_fix`、`preview_env_promotion`、`list_orchestration_blueprints` |
| Shell 安全分类、Cron 错峰、权限面与 BM25 检索 | 4 | `classify_shell_readonly`、`inspect_cron_fleet_clashes`、`inspect_capability_surface`、`search_mcp_tools_bm25` |
| 依赖 DAG、技能矩阵、工具沙箱预检与混沌演练 | 4 | `get_dependency_dag_graph`、`get_employee_skill_matrix`、`preflight_tool_call_sandbox`、`simulate_llm_failover_chaos` |
| 虚拟 MCP Hub、圆桌会议、知识库索引与三泳道状态 | 4 | `list_mcp_hub_profiles`、`list_employee_roundtables`、`get_kb_index_health`、`get_traffic_lanes_status` |

> 除本地访问策略守卫（`readonly` 66 / `mutating` 15 / `destructive` 19）外，所有工具均受控制面服务端鉴权约束：API Key 按 scope 校验，JWT 按用户角色与项目成员角色校验。

### 只读 MCP Resources（5 个）

全部 5 个资源模板（[`src/resources.ts`](src/resources.ts)）均为只读（`application/json`），复用调用方凭据与后端 RBAC/归属权限边界且不做提权，响应经纵深脱敏过滤：

| URI 模板 | 对应后端端点 | 说明 |
| --- | --- | --- |
| `acf://sops/{slug}` | `GET /sop/by-slug/:slug` | 企业 SOP 契约（front-matter 能力域、验收锚点、约束与澄清策略）及 Markdown 正文 |
| `acf://employees/{employeeId}/profile` | `GET /employees/:employeeId` | 数字员工档案、状态、发布版本元数据、人设摘要与授权能力/审批/触发器概览 |
| `acf://executions/{executionId}/timeline` | `GET /tasks/executions/:executionId` | 任务执行详情与结构化排障摘要（已剥离超大原始日志，需分页查看日志请调用 `get_execution_logs`） |
| `acf://kb/{docId}` | `GET /kb-docs/:docId` | 当前主体可见的知识库文档脱敏只读视图 |
| `acf://orchestration/runs/{runId}` | `GET /orchestration-runs/:runId` | 多智能体编排运行态、节点进度与等待节点概览 |

### 企业运维 MCP Prompts（7 个）

全部 7 个预置运维 Prompt（[`src/prompts.ts`](src/prompts.ts)）引导结构化、先读后判的运维分析流程，不自动执行破坏性写操作：

| Prompt 名称 | 必填参数 | 可选参数 | 用途 |
| --- | --- | --- | --- |
| `triage_execution_failure` | `executionId` | — | 结合执行时间线、分页日志、任务定义与 SOP 契约定位失败/超时根因并给出处置建议 |
| `author_sop_from_context` | `goal` | `targetSystem` | 按严格 YAML front-matter 规范（能力域、验收、约束、澄清）起草可发布的 SOP |
| `review_pending_approvals` | — | — | 审查待处理部署审批、SOP 澄清与 Agent 工具审批门，标注高风险写操作并输出决策清单 |
| `distill_incident_to_asset` | `sessionId` | — | 将已解决的排障/故障 Agent 会话沉淀为脱敏、参数化的 SOP 草稿或个人自动化规则 |
| `diagnose_control_plane_health` | — | `windowHours` | 综合值班简报、出站投递诊断、执行器死信积压与维护窗口输出只读 SRE 控制面健康评估 |
| `assess_change_blast_radius` | `targetKind`、`targetId` | `proposedAction`、`projectId` | 在停用、删除或维护企业资产前评估下游依赖、单点风险、维护冻结窗与治理策略结论 |
| `investigate_delivery_failures` | — | `windowHours` | 关联出站投递诊断、Webhook 订阅健康与执行器回调死信，无副作用定位投递退化原因 |

### 错误返回语义

后端调用失败或被本地访问策略拦截时，工具返回 `isError: true`：文本消息保留服务端原始报错，对已知错误码附带处置建议，并在 `structuredContent` 中透传 `errorCode` 与 `params`，便于客户端做机器分支判断。

### 开发与校验

```bash
cd packages/mcp-server
npm install
npm test          # Vitest 单元测试
npm run typecheck # tsc --noEmit
npm run lint      # ESLint 检查
npm run build     # tsc 输出至 dist/
```

构建后可在仓库根目录运行 `npm run test:mcp-tool-surface` 执行真实 stdio 握手与工具面校验。

### 相关文档

- [MCP 工具目录（完整参数参考）](../../docs/atlas/05-interfaces/mcp-tools.md)
- [CLI 工具（@autocodeflow/cli）](../acf-cli/README.md)
- [共享契约测试向量（contract-fixtures）](../contract-fixtures/README.md)
