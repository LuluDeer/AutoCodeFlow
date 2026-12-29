# @autocodeflow/cli

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Package**: `@autocodeflow/cli` (command: `acf`) · **Source version**: [package.json](package.json) · **License**: `MIT` · **Runtime**: Node.js `>= 22.12.0`

## English

Use the official AutoCodeFlow CLI to manage tasks, inspect executions, operate the control plane, run declarative promotions, and collaborate with digital employees from a terminal or CI pipeline.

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
# Option 2: Have CI inject ACF_API_KEY as a scoped secret before this step
ACF_API_URL=http://localhost:3105 acf task list
```

To run a task intentionally, replace the placeholders in `acf task trigger <taskId> --wait` and `acf exec tail <execId>` with the task ID and the resulting execution ID, respectively.

> **Automatic API URL Normalization**: All `admin-api` business routes are mounted under `/api`. `--api-url`, `ACF_API_URL`, and `acf login` automatically append `/api` when missing and preserve URLs that already end with `/api`.

Every command supports `acf <command> --help` for full option lists and copyable examples.

### Command Groups Overview

The source command tree ([`src/index.ts`](src/index.ts)) registers **56 top-level commands/groups and 161 leaf commands** (38 command domains / 145 subcommands). New commands may not be published yet; check `acf --help` for your installed version and the [CLI Command Map](../../docs/atlas/05-interfaces/cli.md) for detailed flag tables.

| Domain | Top-Level Commands / Groups | Key Capabilities |
| --- | --- | --- |
| Auth, Config & Multi-Env Productivity | `login`, `whoami`, `logout`, `config`, `profile`, `completion`, `snippets` | Interactive/non-interactive login (with TOTP), identity check, local config, named environment profiles (`list`/`add`/`use`/`show`/`remove`), shell completion (`zsh`/`bash`/`fish`), and prompt snippet library (`list`/`render`) |
| Tasks & Templates | `task`, `template` | Task CRUD, trigger with parameter overrides, skip next scheduled fire point, version diff & rollback, import/export, batch actions, webhook & Glue script updates, local Glue lint, and template instantiation |
| Executions, Watches & Artifacts | `exec` (`tail`, `watch`), `exec-diff`, `trace`, `artifact` | Live SSE log tailing (`exec tail`) and status watching (`exec watch`), execution regression diff (`exec-diff`), GenAI OpenTelemetry trace listing/waterfall/export (`trace`), and SHA-256 verified artifact preview/download |
| Apps, Deployments & Approvals | `app`, `deploy`, `approval` (`list`, `approve`, `reject`, `cancel`, `watch`), `mutex` | App package upload, deployment (`scheduled` / `once` / `daemon`), canary/rolling upgrades, split version rollback, deployment approvals with live queue watcher (`approval watch`), and app mutex groups |
| Infrastructure & Access | `executor`, `apikey`, `project`, `audit` | Executor inspection, token rotation & offline marking, scoped API Key management, projects & member roles, and audit log queries |
| Control-Plane Ops & Diagnostics | `doctor` (`--fix`, `bundle`), `radar`, `init-ci`, `briefing`, `drift`, `profile-session`, `presence`, `subscriptions`, `delivery`, `maintenance` | 7-domain control-plane self-check, auto-remediation (`--fix`) & redacted diagnostic archive (`doctor bundle`); ops radar & CI workflow scaffolding (`radar`, `init-ci`); admin ops briefing; 6-domain config drift check/compare; session flamegraph profiling; workspace presence; webhook subscription health/replay; unified outbound delivery diagnostics; maintenance windows & freeze calendar |
| Declarative Change, Policy & Governance | `diff`, `apply` (incl. `--rollback`), `policy` (`explain`), `evidence`, `agent` (`sessions`, `export`, `open`, `kill-switch`), `sop` | Declarative environment bundle diff/apply/rollback, 7-layer governance policy trace (`policy explain`), tamper-evident compliance evidence packs (`list`/`create`/`verify`), SOP contract validation/pull, and Agent session export, deep-link open, and emergency `kill-switch` (`status`/`pause`/`resume`) |
| Headless CI Execution, Replay & Drills | `run`, `replay`, `incident`, `pack`, `chaos`, `gateway`, `orch`, `trigger` (incl. `--spool` / `flush`) | Headless SOP execution for CI (`run`), execution replay fixture export & offline/policy verification (`replay`), incident war-room tickets & postmortem export (`incident`), runbook pack catalog/install (`pack`), LLM failover chaos simulation (`chaos`), LLM gateway routing dry-run (`gateway`), multi-agent orchestration graphs (`orch`), and signed inbound triggers with durable offline spooling (`trigger` / `trigger flush`) |
| Digital Employees, AI Collaboration & MCP | `employee`, `employee-preflight`, `arena`, `session-share`, `roundtable`, `shift`, `mcp`, `mcp-hub`, `chat`, `plan`, `watch` | Digital employee directory/chat/ask/sessions/board/approvals, release preflight (`employee-preflight`), multi-model arena comparison (`arena`), redacted session share links (`session-share`), multi-employee roundtables (`roundtable`), 7x24 shift coverage & handoff (`shift`), external MCP probing/tools/OAuth (`mcp`), virtual MCP Hub inspection (`mcp-hub`), and interactive terminal commands (`chat`, `plan`, `watch`) |

### Exit Code Contract

| Exit Code | Meaning | Typical Scenarios & Handling |
| --- | --- | --- |
| `0` | Success | Completed normally, `--help` / `--version`, or user canceled an interactive confirmation prompt |
| `1` | Runtime failure | Server returned 4xx/5xx; `--wait` reached a failed terminal state or timed out; partial batch failures; `acf task lint` found syntax errors; `acf doctor` reported a `problem` state; `acf drift check --fail-on-drift` detected drift |
| `2` | Usage / argument error | Missing argument, unknown option, invalid JSON/file content, or destructive command missing `-y/--yes` in non-interactive mode |
| `3` | Authentication failure | HTTP 401 with token refresh failure; run `acf login` again or verify `ACF_API_KEY` |
| `4` | Network failure | Host unreachable, timeout, DNS failure, or unexpected SSE stream disconnect |
| `130` | User interrupt | Received `SIGINT` (Ctrl+C) |

> **CI Note**: Besides hard failures, exit code `1` also covers two cases you should inspect from output: (1) `--wait` timed out (default 600s, configurable via `--wait-timeout <s>`) while the task is still running — follow up with `acf exec tail <execId>` or `acf exec watch <execId>`; (2) `acf task batch` / `acf app upgrade-all` partially succeeded and partially failed — parse stdout or per-item status via `--json`.

#### Destructive Confirmation in Non-Interactive Mode (`-y/--yes`)

When `stdin` is not a TTY (CI, pipes, or automation scripts), destructive commands never proceed silently — they exit with code `2` unless `-y` or `--yes` is explicitly provided:

| Category | Commands |
| --- | --- |
| Resource deletion | `app delete` / `task delete` / `task batch delete` / `deploy remove` / `mutex delete` |
| Key & credential mutations | `executor rotate` / `apikey revoke` / `task webhook enable\|rotate\|disable` / `mcp oauth-revoke` |
| Runtime & control-plane mutations | `task kill` / `deploy stop` / `app upgrade-all` (non-canary full rolling upgrades) / `doctor --fix` (non-dry-run) / `apply` (medium/high-risk or `--rollback`) |

### Machine-Readable Output (`--json`)

- Read-only commands, diagnostics, and key write commands (`app upload`, `app upgrade-all`, `task webhook`, `task export`, `task batch`, `apikey create`, `doctor`, `diff`, `apply`, `run`, `drift`, etc.) support `--json` (and streaming commands like `run` / `approval watch` also support `--ndjson`).
- On error under `--json`, stderr outputs a single-line structured JSON object while stdout stays clean for piping into `jq`:

```json
{"ok":false,"scope":"Failed to fetch task","code":404,"errorCode":"TASK_NOT_FOUND","category":"not_found","params":{"taskId":"t1"},"message":"任务不存在","exitCode":1}
```

- If `acf run --json` receives a valid execution ID from the trigger but then stops because it cannot read the run's status, the same stderr error object includes an optional top-level `executionId`. It identifies the accepted run, not its outcome. With `--ndjson`, use the ID from the existing `triggered` event.

### Authentication, Environment Variables & Local Config

Inspect your local config file path via `acf config show`; credentials are saved with `0600` permissions. Environment variables and per-invocation CLI flags are never persisted to disk:

| Variable / Flag | Description |
| --- | --- |
| `ACF_API_URL` / `--api-url` | Admin API base URL |
| `ACF_API_KEY` / `--api-key` | Long-lived scoped API Key (`acf_...`, preferred for CI/automation; takes precedence over JWT and never triggers refresh) |
| `ACF_TOKEN` / `--token` | User access token (JWT only) |
| `ACF_REFRESH_TOKEN` | Refresh token (automatically refreshes and replays once on JWT `401`) |
| `ACF_PASSWORD` | Non-interactive login password (preferred over interactive prompt; `--password` is deprecated) |
| `ACF_PROFILE` / `--profile` | Named environment profile from `~/.config/autocodeflow/profiles.json` for the current invocation |
| `ACF_CONFIG_DIR` | Override local CLI config directory (absolute path; useful for tests or read-only/air-gapped CI environments) |
| `ACF_TRIGGER_SECRET` | Signing secret for `acf trigger` / `acf trigger flush` (HMAC-SHA256 / token verification; never written to spool files) |
| `ACF_TRIGGER_SPOOL_DIR` | Override durable offline trigger spool directory (default: `~/.acf/trigger-spool`) |

Accounts with TOTP two-factor authentication enabled can authenticate non-interactively via `acf login --user <name> --code <6-digit-code>`.

### Common Workflow Highlights

- **Multi-environment profiles & shell completion**: Register environments with `acf profile add staging --url http://staging:3105 --use`, inspect active config with `acf profile show`, and install tab completion via `acf completion zsh --install-hint`.
- **Application deployment & canary rollouts**: `acf app deploy <appId>` defaults to `-m scheduled` (pushes code only; triggered by the scheduler). Use `acf app upgrade-all <appId> --strategy canary --percentage 50` for canary upgrades and `acf approval approve <id>` (or `acf approval watch --interval 3`) to process deployment approvals.
- **Application mutex groups**: Create with `acf mutex create --name <name> --max-concurrent 1 --scope device` (`device` for per-host serialization, `global` for platform-wide serialization) and bind via `acf app update <appId> --body '{"mutexGroupId":"<id>"}'`.
- **Per-run parameter overrides & fire-point consumption**: `acf task trigger <id> --params '{"KEY":"value"}'` overrides task default parameters (strings are injected raw into `AUTOFLOW_<KEY>`, full typed values pass through `AUTOFLOW_PARAMS_JSON`). Cron tasks support `--consume-next-fire-point` to run immediately and skip only the next scheduled fire point.
- **Control-plane self-check, drift & declarative promotion**: Run `acf doctor --fix --dry-run` to preview remediation, `acf doctor bundle -o diag.json` to export a redacted SHA-256 verified diagnostic archive, `acf drift check --fail-on-drift` for CI configuration drift gating, and `acf diff -f bundle.json --target-env prod` followed by `acf apply -f bundle.json --dry-run` (or `acf apply --rollback <bundleId> -y`) for controlled promotions.
- **Headless CI SOP runs & offline trigger spooling**: Execute SOPs in CI via `acf run <sopIdOrName> --param key=val --timeout 600 --fail-on-approval`, and deliver signed inbound triggers resiliently across disconnects with `acf trigger <triggerId> "deploy ok" --idempotency-key <key> --spool` and `acf trigger flush`.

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

使用 AutoCodeFlow 官方命令行工具，在终端或 CI 流程中管理任务、跟踪执行、运维诊断控制面、执行声明式晋升以及与数字员工协作。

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

源码命令树（[`src/index.ts`](src/index.ts)）共注册 **56 个顶层命令/组、161 个叶子命令**（38 个命令域 / 145 个子命令）。新命令可能尚未发布，已安装版本支持哪些命令请看 `acf --help`，完整选项表见 [CLI 命令地图](../../docs/atlas/05-interfaces/cli.md)。

| 领域 | 顶层命令 / 组 | 主要能力 |
| --- | --- | --- |
| 认证、多环境与终端效率 | `login`、`whoami`、`logout`、`config`、`profile`、`completion`、`snippets` | 交互/非交互登录（支持 TOTP）、身份自检、本地配置、多环境配置档案（`list`/`add`/`use`/`show`/`remove`）、Shell 自动补全（`zsh`/`bash`/`fish`）与提示词片段库（`list`/`render`） |
| 任务与模板 | `task`、`template` | 任务增删改查、触发与参数覆盖、跳过下一计划点、版本对比与回滚、导入导出、批量动作、Webhook 与 Glue 脚本更新、本地语法检查、模板实例化 |
| 执行、监控与产物 | `exec`（`tail`、`watch`）、`exec-diff`、`trace`、`artifact` | SSE 实时日志流（`exec tail`）与执行轮询监控（`exec watch`）、执行回归对比（`exec-diff`）、GenAI OpenTelemetry Trace 列表/瀑布图/导出（`trace`）、产物列表/预览与 SHA-256 校验下载 |
| 应用、部署与审批 | `app`、`deploy`、`approval`（`list`、`approve`、`reject`、`cancel`、`watch`）、`mutex` | 应用包上传、部署（`scheduled` / `once` / `daemon`）、灰度/滚动升级、拆分式版本回滚、部署审批与实时队列监听（`approval watch`）、应用互斥组管理 |
| 基础设施与权限 | `executor`、`apikey`、`project`、`audit` | 执行器查看/令牌轮换/标记离线、作用域 API Key 管理、项目与成员角色、审计日志查询 |
| 控制面运维与诊断 | `doctor`（含 `--fix`、`bundle`）、`radar`、`init-ci`、`briefing`、`drift`、`profile-session`、`presence`、`subscriptions`、`delivery`、`maintenance` | 控制面 7 域自检、自愈清理（`--fix`）与脱敏诊断归档导出（`doctor bundle`）；运行态势雷达与 CI 模板脚手架（`radar`、`init-ci`）；值班简报；6 维配置漂移审计与基线对比；Agent 会话火焰图剖析；实时在席总览；事件订阅健康与重放；统一出站投递诊断；维护窗口与发布冻结日历 |
| 声明式变更、策略与治理 | `diff`、`apply`（含 `--rollback`）、`policy`（`explain`）、`evidence`、`agent`（`sessions`、`export`、`open`、`kill-switch`）、`sop` | 环境晋升包对比/应用/回滚、7 层治理策略只读溯源解释（`policy explain`）、防篡改合规证据包（`list`/`create`/`verify`）、SOP 本地校验与拉取、Agent 会话导出/深链打开与紧急熔断开关（`kill-switch status`/`pause`/`resume`） |
| CI 无头执行、回放与演练 | `run`、`replay`、`incident`、`pack`、`chaos`、`gateway`、`orch`、`trigger`（含 `--spool` / `flush`） | CI 无头执行 SOP（`run`）、执行回放夹具导出与离线策略校验（`replay`）、事件战情室工单与复盘报告导出（`incident`）、Runbook 模板包目录与安装（`pack`）、多 Provider LLM 故障混沌演练（`chaos`）、LLM 网关路由干跑（`gateway`）、多智能体编排图管理（`orch`）、带本地持久离线暂存的签名入站触发器（`trigger` / `trigger flush`） |
| 数字员工、AI 协作与 MCP | `employee`、`employee-preflight`、`arena`、`session-share`、`roundtable`、`shift`、`mcp`、`mcp-hub`、`chat`、`plan`、`watch` | 数字员工目录/对话/流式派活/会话历史/任务板/审批、发版预检（`employee-preflight`）、多模型竞技场对比（`arena`）、会话脱敏快照分享（`session-share`）、多员工技术圆桌（`roundtable`）、7×24 值班覆盖与交接（`shift`）、外部 MCP 探测/工具检索/OAuth 管理（`mcp`）、虚拟 MCP Hub 检查（`mcp-hub`）及交互式终端命令（`chat`、`plan`、`watch`） |

### 退出码契约

| 退出码 | 含义 | 典型场景与处置 |
| --- | --- | --- |
| `0` | 成功 | 正常完成、`--help` / `--version`、用户主动取消交互确认 |
| `1` | 运行失败 | 服务端返回 4xx/5xx；`--wait` 终态失败或轮询超时；批量操作部分目标失败；`acf task lint` 检出语法错误；`acf doctor` 检出 `problem`；`acf drift check --fail-on-drift` 发现漂移 |
| `2` | 用法 / 参数错误 | 缺参、未知选项、非法 JSON/文件内容、非交互模式下破坏性操作缺少 `-y/--yes` |
| `3` | 认证失败 | 401 且自动刷新令牌失败，请重新运行 `acf login` 或检查 `ACF_API_KEY` |
| `4` | 网络失败 | 连接不可达、超时、DNS 失败或 SSE 流异常中断 |
| `130` | 用户中断 | 收到 `SIGINT`（Ctrl+C） |

> **CI 注意事项**：退出码 `1` 除明确失败外，也涵盖两种需按输出细分的场景：① `--wait` 超时（默认 600s，可用 `--wait-timeout <s>` 调整），此时任务仍在运行，请用 `acf exec tail <execId>` 或 `acf exec watch <execId>` 跟进；② `acf task batch` / `acf app upgrade-all` 部分成功、部分被拒，请解析 stdout 或 `--json` 中的逐项状态。

#### 非交互环境的破坏性确认（`-y/--yes`）

当 `stdin` 非 TTY（CI、管道或自动化脚本）时，破坏性命令不会静默放行，而是以退出码 `2` 拒绝，必须显式传入 `-y` 或 `--yes`：

| 操作类别 | 涉及命令 |
| --- | --- |
| 删除资源 | `app delete` / `task delete` / `task batch delete` / `deploy remove` / `mutex delete` |
| 密钥与凭据变更 | `executor rotate` / `apikey revoke` / `task webhook enable\|rotate\|disable` / `mcp oauth-revoke` |
| 运行态与控制面变更 | `task kill` / `deploy stop` / `app upgrade-all`（非 canary 全量滚动升级）/ `doctor --fix`（非 `--dry-run`）/ `apply`（中高风险晋升或 `--rollback`） |

### 机器可读输出（`--json`）

- 全部只读命令、诊断命令与主要写命令（`app upload`、`app upgrade-all`、`task webhook`、`task export`、`task batch`、`apikey create`、`doctor`、`diff`、`apply`、`run`、`drift` 等）均支持 `--json`（流式监听命令如 `run` / `approval watch` 同时支持 `--ndjson`）。
- 在 `--json` 模式下发生错误时，stderr 输出单行结构化 JSON（stdout 保持洁净，便于管道对接 `jq`）：

```json
{"ok":false,"scope":"Failed to fetch task","code":404,"errorCode":"TASK_NOT_FOUND","category":"not_found","params":{"taskId":"t1"},"message":"任务不存在","exitCode":1}
```

- 若 `acf run --json` 触发后拿到有效执行 ID，却因无法读取状态而结束等待，原 stderr 错误对象会多一个可选的顶层 `executionId`。它标识已接受的执行，不表示执行结果。`--ndjson` 模式仍从原有的 `triggered` 事件取 ID。

### 认证、环境变量与本地配置

本地配置路径可通过 `acf config show` 查询，凭据文件以 `0600` 权限落盘。环境变量与单次命令行选项均不落盘：

| 变量 / 选项 | 说明 |
| --- | --- |
| `ACF_API_URL` / `--api-url` | Admin API 基地址 |
| `ACF_API_KEY` / `--api-key` | 长期作用域 API Key（`acf_...`，CI / 自动化推荐；优先于 JWT，不触发刷新） |
| `ACF_TOKEN` / `--token` | 访问令牌（仅用于用户 JWT） |
| `ACF_REFRESH_TOKEN` | 刷新令牌（JWT 过期 401 时自动换发并重放一次请求） |
| `ACF_PASSWORD` | 非交互登录密码（优先于交互输入；`--password` 参数已弃用） |
| `ACF_PROFILE` / `--profile` | 单次调用使用的命名环境档案（读取 `~/.config/autocodeflow/profiles.json`） |
| `ACF_CONFIG_DIR` | 覆盖本地 CLI 配置目录（绝对路径；适用于自动化测试、只读挂载或离线 CI 环境） |
| `ACF_TRIGGER_SECRET` | `acf trigger` / `acf trigger flush` 使用的签名密钥（HMAC-SHA256 / 令牌校验；绝不落盘至 spool 文件） |
| `ACF_TRIGGER_SPOOL_DIR` | 覆盖入站触发器离线暂存目录（默认 `~/.acf/trigger-spool`） |

启用 TOTP 两步验证的账号在非交互场景下通过 `acf login --user <name> --code <6位动态码>` 完成认证。

### 高频工作流要点

- **多环境档案与自动补全**：通过 `acf profile add staging --url http://staging:3105 --use` 维护多套环境，用 `acf profile show` 查看当前生效配置，用 `acf completion zsh --install-hint` 安装终端补全脚本。
- **应用部署、灰度与审批**：`acf app deploy <appId>` 默认 `-m scheduled`（仅下发代码、由中台调度触发）；`acf app upgrade-all <appId> --strategy canary --percentage 50` 触发服务端异步灰度升级；启用部署审批后由第二人经 `acf approval approve <id>` 放行，或用 `acf approval watch --interval 3` 持续监听队列。
- **应用互斥组**：`acf mutex create --name <name> --max-concurrent 1 --scope device`（`device` 为单机串行、`global` 为全平台串行），再通过 `acf app update <appId> --body '{"mutexGroupId":"<id>"}'` 绑定。
- **按次覆盖参数与跳过计划点**：`acf task trigger <id> --params '{"KEY":"value"}'` 覆盖任务默认参数（字符串按裸值注入 `AUTOFLOW_<KEY>`，完整类型通过 `AUTOFLOW_PARAMS_JSON` 传递）；Cron 任务支持 `--consume-next-fire-point` 立即运行并仅跳过下一个计划触发点。
- **控制面诊断、漂移门禁与声明式晋升**：运行 `acf doctor --fix --dry-run` 预览清理动作、`acf doctor bundle -o diag.json` 导出带 SHA-256 校验的脱敏诊断归档、`acf drift check --fail-on-drift` 接入 CI 配置漂移门禁，以及 `acf diff -f bundle.json --target-env prod` 配合 `acf apply -f bundle.json --dry-run`（或 `acf apply --rollback <bundleId> -y`）完成受控环境晋升。
- **CI 无头执行 SOP 与离线触发暂存**：在流水线中用 `acf run <sopIdOrName> --param key=val --timeout 600 --fail-on-approval` 无头运行 SOP；弱网或跨网段场景下用 `acf trigger <triggerId> "deploy ok" --idempotency-key <key> --spool` 落盘暂存，待网络恢复后运行 `acf trigger flush` 重投。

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
