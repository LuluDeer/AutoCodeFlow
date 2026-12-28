# @autocodeflow/cli

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Package**: `@autocodeflow/cli` (command: `acf`) · **Source version**: [package.json](package.json) · **License**: `MIT` · **Runtime**: Node.js `>= 22.12.0`

## English

Use the official AutoCodeFlow CLI to manage tasks, inspect runs, and automate deployments from a terminal or CI pipeline.

### Installation & Quick Start

```bash
npm install -g @autocodeflow/cli
acf --version
acf --help
```

Choose one way to list tasks:

```bash
# Option 1: Interactive login (local credentials saved with 0600 permissions)
acf login
acf task list --status active
```

```bash
# Option 2: have CI inject ACF_API_KEY as a scoped secret before this step
ACF_API_URL=http://localhost:3105 acf task list
```

To run a task intentionally, replace the placeholders in `acf task trigger <taskId> --wait` and `acf exec tail <execId>` with the task ID and the resulting execution ID, respectively.

> **Automatic API URL Normalization**: All `admin-api` business routes are mounted under `/api`. `--api-url`, `ACF_API_URL`, and `acf login` automatically append `/api` when missing and preserve URLs that already end with `/api`.

Every command supports `acf <command> --help` for full option lists and copyable examples.

### Command Groups Overview

The table describes the [source command tree](src/index.ts). New commands may not be published yet. Check `acf --help` for your installed version and the [CLI Command Map](../../docs/atlas/05-interfaces/cli.md) for examples.

| Domain | Top-Level Commands / Groups | Key Capabilities |
| --- | --- | --- |
| Auth & Config | `login`, `whoami`, `logout`, `config` | Interactive/non-interactive login (with TOTP support), current identity inspection, logout, and local config management |
| Tasks & Templates | `task`, `template` | Task CRUD, trigger with parameter overrides, skip next scheduled fire point, version diff & rollback, import/export, webhook & Glue script updates, template instantiation |
| Executions & Artifacts | `exec`, `artifact` | Live log streaming (`exec tail`), artifact listing, bounded text preview, and SHA-256 verified downloads |
| Apps & Deployments | `app`, `deploy`, `approval`, `mutex` | App package upload, deployment (`scheduled` / `once` / `daemon`), canary/rolling upgrades, deployment approval workflow, and app mutex group management |
| Infrastructure & Access | `executor`, `apikey`, `project`, `audit` | Executor inspection & token rotation, scoped API Key management, projects & member roles, and audit log queries |
| SOP & Agent | `sop`, `agent` | SOP listing/details/assignment inspection, Agent session inspection and tracking |
| Digital Employees | `employee` | My employees & published directory, start chat sessions, session history, read-only task board, pending tool-approval queue with grant/deny (ADMIN-only server-side today) |
| Interactive terminal | `chat`, `plan`, `watch` | Chat with an employee, review a session plan, or monitor approvals, sessions, and executor health |

### Exit Code Contract

| Exit Code | Meaning | Typical Scenarios & Handling |
| --- | --- | --- |
| `0` | Success | Completed normally, `--help` / `--version`, or user canceled an interactive confirmation prompt |
| `1` | Runtime failure | Server returned 4xx/5xx; `--wait` reached a failed terminal state or timed out; partial batch failures; `acf task lint` found syntax errors |
| `2` | Usage / argument error | Missing argument, unknown option, invalid JSON/file content, or destructive command missing `-y/--yes` in non-interactive mode |
| `3` | Authentication failure | HTTP 401 with token refresh failure; run `acf login` again or verify `ACF_API_KEY` |
| `4` | Network failure | Host unreachable, timeout, DNS failure, or unexpected SSE stream disconnect |
| `130` | User interrupt | Received `SIGINT` (Ctrl+C) |

> **CI Note**: Besides hard failures, exit code `1` also covers two cases you should inspect from output: (1) `--wait` timed out (default 600s, configurable via `--wait-timeout <s>`) while the task is still running — follow up with `acf exec tail <execId>`; (2) `acf task batch` / `acf app upgrade-all` partially succeeded and partially failed — parse stdout or per-item status via `--json`.

#### Destructive Confirmation in Non-Interactive Mode (`-y/--yes`)

When `stdin` is not a TTY (CI, pipes, or automation scripts), destructive commands never proceed silently — they exit with code `2` unless `-y` or `--yes` is explicitly provided:

| Category | Commands |
| --- | --- |
| Resource deletion | `app delete` / `task delete` / `task batch delete` / `deploy remove` / `mutex delete` |
| Key & credential mutations | `executor rotate` / `apikey revoke` / `task webhook enable\|rotate\|disable` |
| Runtime interruption | `task kill` / `deploy stop` / `app upgrade-all` (non-canary full rolling upgrades) |

### Machine-Readable Output (`--json`)

- All read-only commands and key write commands (`app upload`, `app upgrade-all`, `task webhook`, `task export`, `task batch`, `apikey create`) support `--json`, emitting raw backend responses without stripping fields.
- On error under `--json`, stderr outputs a single-line structured JSON object while stdout stays clean for piping into `jq`:

```json
{"ok":false,"scope":"Failed to fetch task","code":404,"errorCode":"TASK_NOT_FOUND","category":"not_found","params":{"taskId":"t1"},"message":"任务不存在","exitCode":1}
```

### Authentication, Environment Variables & Local Config

Inspect your local config file path via `acf config show`; credentials are saved with `0600` permissions. Environment variables and per-invocation CLI flags are never persisted to disk:

| Variable / Flag | Description |
| --- | --- |
| `ACF_API_URL` / `--api-url` | Admin API base URL |
| `ACF_API_KEY` / `--api-key` | Long-lived scoped API Key (`acf_...`, preferred for CI/automation; takes precedence over JWT and never triggers refresh) |
| `ACF_TOKEN` / `--token` | User access token (JWT only) |
| `ACF_REFRESH_TOKEN` | Refresh token (automatically refreshes and replays once on JWT `401`) |
| `ACF_PASSWORD` | Non-interactive login password (preferred over interactive prompt; `--password` is deprecated) |

Accounts with TOTP two-factor authentication enabled can authenticate non-interactively via `acf login --user <name> --code <6-digit-code>`.

### Common Workflow Highlights

- **Application deployment modes**: `acf app deploy <appId>` defaults to `-m scheduled` (pushes code only; triggered by the scheduler). Passing `once` (single run) or `daemon` (persistent auto-restart) prints an immediate-start notice before executing.
- **Application mutex groups**: Create with `acf mutex create --name <name> [--max-concurrent 1..100] [--scope device|global]` (`device` for per-host serialization, `global` for platform-wide serialization) and bind via `acf app update <appId> --body '{"mutexGroupId":"<id>"}'`.
- **Per-run parameter overrides & fire-point consumption**: `acf task trigger <id> --params '{"KEY":"value"}'` overrides task default parameters (strings are injected raw into `AUTOFLOW_<KEY>`, full typed values pass through `AUTOFLOW_PARAMS_JSON`). Cron tasks support `--consume-next-fire-point` to run immediately and skip only the next scheduled fire point.
- **Canary rollouts & approvals**: `acf app upgrade-all <appId> --strategy canary --percentage 50` starts an asynchronous server-side canary upgrade. When deployment approvals are enabled, a second operator approves via `acf approval approve <id>`.

### Development & Testing

```bash
cd packages/acf-cli
npm install
npm test          # Vitest unit tests
npm run typecheck # tsc --noEmit
npm run lint      # ESLint check
npm run build     # tsc output to dist/
```

### Related Documentation

- [CLI Command Map](../../docs/atlas/05-interfaces/cli.md)
- [SDK Guide](../../docs/sdk-guide.md)
- [Shared Contract Fixtures](../contract-fixtures/README.md)

---

## 中文

使用 AutoCodeFlow 官方命令行工具，在终端或 CI 流程中管理任务、查看执行记录和自动化部署应用。

### 安装与快速开始

```bash
npm install -g @autocodeflow/cli
acf --version
acf --help
```

任选一种方式查询任务：

```bash
# 方式一：交互式登录（本地凭据以 0600 权限落盘）
acf login
acf task list --status active
```

```bash
# 方式二：提前由 CI 的机密变量注入最小权限的 ACF_API_KEY
ACF_API_URL=http://localhost:3105 acf task list
```

确认可以触发任务后，把 `acf task trigger <taskId> --wait` 中的占位符换成任务 ID；要跟踪日志，把 `acf exec tail <execId>` 中的占位符换成本次执行 ID。

> **API 地址自动规范化**：`admin-api` 所有业务路由挂载于 `/api` 前缀下。`--api-url`、`ACF_API_URL` 与 `acf login` 对未带 `/api` 尾段的地址会在请求时自动补全 `/api`；已含 `/api` 的地址保持原样。

所有命令均支持 `acf <command> --help` 查看完整参数表与可直接复制的示例。

### 命令分组总览

下表对应[源码中的命令树](src/index.ts)。新命令可能尚未发布，已安装版本支持哪些命令请看 `acf --help`，用法示例见 [CLI 命令地图](../../docs/atlas/05-interfaces/cli.md)。

| 领域 | 顶层命令 / 组 | 主要能力 |
| --- | --- | --- |
| 认证与配置 | `login`、`whoami`、`logout`、`config` | 交互/非交互登录（支持 TOTP）、查看当前身份、登出与本地配置管理 |
| 任务与模板 | `task`、`template` | 任务增删改查、触发/覆盖参数、跳过下一计划点、版本对比与回滚、导入导出、Webhook 与 Glue 脚本更新、模板实例化 |
| 执行与产物 | `exec`、`artifact` | 实时日志流跟踪（`exec tail`）、产物列表、有界文本预览与带 SHA-256 校验下载 |
| 应用与部署 | `app`、`deploy`、`approval`、`mutex` | 应用包上传、部署（`scheduled` / `once` / `daemon`）、灰度/滚动升级、部署审批流、应用互斥组管理 |
| 基础设施与权限 | `executor`、`apikey`、`project`、`audit` | 执行器查看与令牌轮换、作用域 API Key 管理、项目与成员角色、审计日志查询 |
| SOP 与 Agent | `sop`、`agent` | SOP 列表/详情/指派查看、Agent 会话查看与跟踪 |
| 数字员工 | `employee` | 我的员工与已发布目录、发起会话、会话历史、只读任务板、待审批队列与批准/拒绝（服务端当前 ADMIN-only） |
| 交互式终端 | `chat`、`plan`、`watch` | 与员工对话、查看并审批会话计划、监控审批队列与会话和执行器状态 |

### 退出码契约

| 退出码 | 含义 | 典型场景与处置 |
| --- | --- | --- |
| `0` | 成功 | 正常完成、`--help` / `--version`、用户主动取消交互确认 |
| `1` | 运行失败 | 服务端返回 4xx/5xx；`--wait` 终态失败或轮询超时；批量操作部分目标失败；`acf task lint` 检出语法错误 |
| `2` | 用法 / 参数错误 | 缺参、未知选项、非法 JSON/文件内容、非交互模式下破坏性操作缺少 `-y/--yes` |
| `3` | 认证失败 | 401 且自动刷新令牌失败，请重新运行 `acf login` 或检查 `ACF_API_KEY` |
| `4` | 网络失败 | 连接不可达、超时、DNS 失败或 SSE 流异常中断 |
| `130` | 用户中断 | 收到 `SIGINT`（Ctrl+C） |

> **CI 注意事项**：退出码 `1` 除明确失败外，也涵盖两种需按输出细分的场景：① `--wait` 超时（默认 600s，可用 `--wait-timeout <s>` 调整），此时任务仍在运行，请用 `acf exec tail <execId>` 跟进；② `acf task batch` / `acf app upgrade-all` 部分成功、部分被拒，请解析 stdout 或 `--json` 中的逐项状态。

#### 非交互环境的破坏性确认（`-y/--yes`）

当 `stdin` 非 TTY（CI、管道或自动化脚本）时，破坏性命令不会静默放行，而是以退出码 `2` 拒绝，必须显式传入 `-y` 或 `--yes`：

| 操作类别 | 涉及命令 |
| --- | --- |
| 删除资源 | `app delete` / `task delete` / `task batch delete` / `deploy remove` / `mutex delete` |
| 密钥与凭据变更 | `executor rotate` / `apikey revoke` / `task webhook enable\|rotate\|disable` |
| 中断运行态 | `task kill` / `deploy stop` / `app upgrade-all`（非 canary 全量滚动升级） |

### 机器可读输出（`--json`）

- 全部只读命令与主要写命令（`app upload`、`app upgrade-all`、`task webhook`、`task export`、`task batch`、`apikey create`）均支持 `--json`，原样输出后端响应体且不裁剪字段。
- 在 `--json` 模式下发生错误时，stderr 输出单行结构化 JSON（stdout 保持洁净，便于管道对接 `jq`）：

```json
{"ok":false,"scope":"Failed to fetch task","code":404,"errorCode":"TASK_NOT_FOUND","category":"not_found","params":{"taskId":"t1"},"message":"任务不存在","exitCode":1}
```

### 认证、环境变量与本地配置

本地配置路径可通过 `acf config show` 查询，凭据文件以 `0600` 权限落盘。环境变量与单次命令行选项均不落盘：

| 变量 / 选项 | 说明 |
| --- | --- |
| `ACF_API_URL` / `--api-url` | Admin API 基地址 |
| `ACF_API_KEY` / `--api-key` | 长期作用域 API Key（`acf_...`，CI / 自动化推荐；优先于 JWT，不触发刷新） |
| `ACF_TOKEN` / `--token` | 访问令牌（仅用于用户 JWT） |
| `ACF_REFRESH_TOKEN` | 刷新令牌（JWT 过期 401 时自动换发并重放一次请求） |
| `ACF_PASSWORD` | 非交互登录密码（优先于交互输入；`--password` 参数已弃用） |

启用 TOTP 两步验证的账号在非交互场景下通过 `acf login --user <name> --code <6位动态码>` 完成认证。

### 高频工作流要点

- **应用部署运行模式**：`acf app deploy <appId>` 默认 `-m scheduled`（仅下发代码、由中台调度触发）；传 `once`（单次运行）或 `daemon`（常驻自动拉起）前会打印立即启动提示。
- **应用互斥组**：`acf mutex create --name <name> [--max-concurrent 1..100] [--scope device|global]`；`device` 为单机串行、`global` 为全平台串行；通过 `acf app update <appId> --body '{"mutexGroupId":"<id>"}'` 绑定。
- **按次覆盖参数与跳过计划点**：`acf task trigger <id> --params '{"KEY":"value"}'` 覆盖任务默认参数（字符串按裸值注入 `AUTOFLOW_<KEY>`，完整类型通过 `AUTOFLOW_PARAMS_JSON` 传递）；Cron 任务支持 `--consume-next-fire-point` 立即运行并仅跳过下一个计划触发点。
- **灰度发布与审批流**：`acf app upgrade-all <appId> --strategy canary --percentage 50` 触发服务端异步灰度升级；启用部署审批后由第二人经 `acf approval approve <id>` 放行。

### 开发与测试

```bash
cd packages/acf-cli
npm install
npm test          # Vitest 单元测试
npm run typecheck # tsc --noEmit
npm run lint      # ESLint 检查
npm run build     # tsc 输出至 dist/
```

### 相关文档

- [CLI 命令地图](../../docs/atlas/05-interfaces/cli.md)
- [SDK 使用指南](../../docs/sdk-guide.md)
- [共享契约测试向量（contract-fixtures）](../contract-fixtures/README.md)
