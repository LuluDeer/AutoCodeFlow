# autocodeflow-mcp-server

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Package**: `autocodeflow-mcp-server` (command: `autocodeflow-mcp`) · **Source version**: [package.json](package.json) · **License**: `MIT` · **Runtime**: Node.js `>= 20.19`

## English

The official AutoCodeFlow MCP (Model Context Protocol) server connects AI clients to AutoCodeFlow over `stdio`. Use it to inspect tasks and executions, manage deployments, or work with digital employees. See the [MCP Tools Catalog](../../docs/atlas/05-interfaces/mcp-tools.md) for parameters.

### Quick Setup

#### Option 1: Run via `npx` (Recommended)

No clone or local build required. Run `npx -y autocodeflow-mcp-server --version` to check the package without starting the server. Then configure your client to launch it without `--version`. Start with a read-only key, replace the placeholder locally, and keep credentials out of version control.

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

### Environment Variables & Access Policy

| Variable | Default | Description |
| --- | --- | --- |
| `AUTOCODEFLOW_API_URL` | `http://localhost:3105` | Admin API base URL (automatically appends `/api` when omitted) |
| `AUTOCODEFLOW_API_KEY` | empty | Scoped API Key (`acf_...`, recommended for persistent MCP; sent via `Authorization: Bearer`) |
| `AUTOCODEFLOW_API_TOKEN` | empty | User JWT or API Key; **required** if `AUTOCODEFLOW_API_KEY` is unset (exits on startup if both are empty) |
| `AUTOCODEFLOW_API_REFRESH_TOKEN` | empty | Optional for JWT mode only; single-flight in-memory refresh on `401` for non-`/auth/*` requests with one automatic replay |
| `AUTOCODEFLOW_MCP_READONLY` | empty | Set to `1` to enable read-only mode: allows all read-only tools and locally rejects all mutating and destructive tools |
| `AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE` | empty | Comma-separated allowlist of destructive tool names, or `*` / `all` to allow all; **destructive tools are disabled by default when unset** |

#### Obtaining Credentials

- **Scoped API Key (recommended for persistent MCP)**: Create a key in Admin Web under **Settings → API Keys** with the desired scope (`readonly`, `trigger`, or `manage`), then place the `acf_...` token in `AUTOCODEFLOW_API_KEY` (or `AUTOCODEFLOW_API_TOKEN`). API Keys never expire by default and can be revoked anytime, but cannot invoke `ADMIN`-only tools requiring an admin JWT (such as deployment approvals and mutex group writes).
- **User JWT (required for `ADMIN`-only tools)**: Run `acf login --url http://localhost:3105 --user <you>`, inspect the `0600` local config path reported by `acf config show`, and copy `token` (15-minute TTL) and `refreshToken` (30-day TTL) into `AUTOCODEFLOW_API_TOKEN` and `AUTOCODEFLOW_API_REFRESH_TOKEN`.

### Available tools

Check `tools/list` in your MCP client for the running server's actual tool set. The [source access policy](src/access-policy.ts) classifies tools as `readonly`, `mutating`, or `destructive`:

| Domain | Count | Tools |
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

> In addition to local access-policy guards (read-only mode and destructive allowlist), every tool call is enforced by control-plane authorization: API Keys are checked by scope, and JWTs are checked by user role and project member role.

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

AutoCodeFlow 官方 MCP（Model Context Protocol）服务端通过 `stdio` 连接 AI 客户端与 AutoCodeFlow，供客户端查询任务和执行记录、管理部署或与数字员工协作。详细参数见 [MCP 工具目录](../../docs/atlas/05-interfaces/mcp-tools.md)。

### 快速配置

#### 方式一：通过 `npx` 直接运行（推荐）

无需克隆仓库或本地编译。先运行 `npx -y autocodeflow-mcp-server --version` 核对版本，此命令不会启动服务。随后让客户端按下方配置启动，不要在启动参数中保留 `--version`。建议先用只读密钥，在本地替换占位符，不要将真实凭据提交到版本库。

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

### 环境变量与访问策略

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `AUTOCODEFLOW_API_URL` | `http://localhost:3105` | Admin API 基地址（未带 `/api` 尾段时自动补全） |
| `AUTOCODEFLOW_API_KEY` | 空 | 作用域 API Key（`acf_...`，常驻 MCP 推荐，经 `Authorization: Bearer` 发送） |
| `AUTOCODEFLOW_API_TOKEN` | 空 | 用户 JWT 或 API Key；未设 `AUTOCODEFLOW_API_KEY` 时**必填**，两者皆空进程启动即退出 |
| `AUTOCODEFLOW_API_REFRESH_TOKEN` | 空 | 仅 JWT 模式可选；非 `/auth/*` 请求遇 `401` 时在内存中单飞刷新并重放原请求一次 |
| `AUTOCODEFLOW_MCP_READONLY` | 空 | 设为 `1` 开启只读模式：放行全部只读工具，本地直接拒绝所有写与破坏性工具 |
| `AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE` | 空 | 破坏性工具白名单（逗号分隔工具名，或 `*` / `all` 放行全部）；**未设置时默认禁用破坏性工具** |

#### 获取凭据

- **作用域 API Key（常驻 MCP 推荐）**：在管理台「设置 → API Keys」新建密钥并选择权限范围（`readonly` 只读、`trigger` 含手动触发、`manage` 含读写），将 `acf_...` 明文填入 `AUTOCODEFLOW_API_KEY`（或 `AUTOCODEFLOW_API_TOKEN`）。API Key 默认永不过期且可随时撤销，但不适用于需要管理员 JWT 的 `ADMIN`-only 工具（如部署审批、互斥组写操作）。
- **用户 JWT（需调用 `ADMIN`-only 工具时）**：通过 `acf login --url http://localhost:3105 --user <you>` 登录，从 `acf config show` 指向的本地配置文件（`0600` 权限）读取 `token`（15 分钟）与 `refreshToken`（30 天）分别填入 `AUTOCODEFLOW_API_TOKEN` 与 `AUTOCODEFLOW_API_REFRESH_TOKEN`。

### 可用工具

在 MCP 客户端通过 `tools/list` 确认运行中服务的工具清单。[源码访问策略](src/access-policy.ts)将工具分为 `readonly`、`mutating` 与 `destructive` 三档：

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

> 除本地访问策略守卫（只读开关与破坏性工具白名单）外，所有工具均受控制面服务端鉴权约束：API Key 按 scope 校验，JWT 按用户角色与项目成员角色校验。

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
