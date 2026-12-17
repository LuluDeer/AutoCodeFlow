<h1 align="center">
  <img src="docs/assets/acf-fox-96.png" width="48" height="48" alt="" align="absmiddle">
  AutoCodeFlow
</h1>

<p align="center">
  <b>Self-hosted automation &amp; digital-employee platform</b><br/>
  <sub>Scheduled scripts, cross-platform desktop executors, declarative SOPs, and governed AI employees on one auditable runtime</sub>
</p>

<p align="center">
  <a href="https://github.com/LuluDeer/AutoCodeFlow/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/LuluDeer/AutoCodeFlow/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/LuluDeer/AutoCodeFlow/actions/workflows/release.yml"><img alt="Release" src="https://github.com/LuluDeer/AutoCodeFlow/actions/workflows/release.yml/badge.svg"></a>
  <a href="https://github.com/LuluDeer/AutoCodeFlow/releases"><img alt="Version" src="https://img.shields.io/github/v/release/LuluDeer/AutoCodeFlow?include_prereleases&display_name=tag&sort=semver"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0 / MIT" src="https://img.shields.io/badge/License-AGPL--3.0%20%2F%20MIT-blue.svg"></a>
  <a href="https://www.npmjs.com/package/@autocodeflow/sdk"><img alt="npm" src="https://img.shields.io/npm/v/@autocodeflow/sdk.svg"></a>
  <a href="https://pypi.org/project/autoflow-sdk/"><img alt="PyPI" src="https://img.shields.io/pypi/v/autoflow-sdk.svg"></a>
  <a href="https://luludeer.github.io/AutoCodeFlow/"><img alt="Docs" src="https://img.shields.io/badge/docs-GitHub%20Pages-2ea44f.svg"></a>
</p>

<p align="center">
  <a href="#chinese"><b>中文</b></a> ·
  <a href="#english"><b>English</b></a> ·
  <a href="docs/README.md">Docs Hub</a> ·
  <a href="docs/quickstart.en.md">Quick Start</a> ·
  <a href="docs/deployment.md">Deployment</a> ·
  <a href="docs/ROADMAP.md#english">Roadmap</a>
</p>

---

<a name="english"></a>

# <img src="docs/assets/acf-fox-96.png" width="48" height="48" alt="" align="absmiddle"> AutoCodeFlow

<p align="center">
  <img src="docs/assets/banner-en.png" alt="AutoCodeFlow — self-hosted automation and digital-employee platform" width="100%">
</p>

**AutoCodeFlow is a self-hosted automation and digital-employee platform.** Scheduled script orchestration, cross-platform desktop executors, declarative SOPs, and governed AI digital employees share one auditable runtime—deployed entirely inside your private network so data, credentials, and execution never leave your perimeter.

> **Current baseline**: Platform `v2.6.0` (Pre-release, lockstep with `@autocodeflow/sdk`, `autoflow-sdk`, `@autocodeflow/cli`, `autocodeflow-mcp-server`) · Desktop Executor `desktop-v1.12.4` (Latest Release) · Python helper libs `0.3.5` · **Last checked**: 2026-12-17

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git && cd AutoCodeFlow && ./scripts/demo.sh
```

One command launches an isolated local stack (leaving your `.env` untouched), seeds demo tasks and SOPs, runs a first job, and prints the UI URL (`http://localhost:8088`), API docs (`http://127.0.0.1:3105/api/docs`), and admin password. Stop with `./scripts/demo.sh --down` or wipe with `--reset`. See [Quick Start](docs/quickstart.en.md) and [Positioning](docs/POSITIONING.md#english).

## Core Capabilities

AutoCodeFlow builds three layers on one execution and audit core, surfaced through a unified **workbench & admin console** (`admin-web`, including business conversation streams, executive cockpit `?view=cockpit`, and operations console):

| Layer | Maturity | What It Delivers |
|---|---|---|
| **Automation Scheduling Core** | Stable | Cron, fixed-rate, Webhook, API, and DAG dependency-chain scheduling; JS/TS, Python (`uv` multi-version isolation), and Shell; mutex groups and blocking policies; task templates, version snapshots & rollback; SSE live logs and artifact archiving; project-scoped default-deny RBAC, JWT + TOTP 2FA + OIDC SSO + scoped API keys + encrypted credential isolation; 6-channel alerting (WeCom, DingTalk, Feishu, Slack, Email, Webhook); built-in private npm (Verdaccio `:4873`) & FastAPI PyPI (`:8003`); full audit logs and Prometheus metrics. |
| **SOP & Agent Collaboration** | Stable | Declarative SOPs (goals, acceptance criteria, capability boundaries, versioned publishing); multimodal AI executor collaboration with screenshot diagnosis; human approval gates and session-scoped pre-approval grant governance; center ops-watch agent (`ops_watch`); workbench conversation-to-SOP draft flow; 63-tool MCP server and 74-command `acf` CLI. |
| **Digital Employees & Explicit Orchestration** | Core loop delivered | Employee entities & immutable versions; user authorization grants (batch grant/revoke, expiry, request approval, one-action offboarding); clones & isolation; master-brain adjudication (red-line / low-confidence human escalation); business objects, work items & resource leases (Fencing Token concurrency control); 3-tier quotas (user / employee / node); 4-domain memory (private / role / task / admin-promoted team memory); org hierarchy, L1/L2 manager approval chains, hierarchical budget allocation & cost reports; explicit orchestration graphs (`Orchestration`: Graph, Fork-Join, Checkpoints, human/machine gates, node-level pause/retry/takeover, reconciler & SLA escalation); desktop personal-node binding & audited read-only local file authorization. |

### How It Compares

| Option | Strong At | Where AutoCodeFlow Differs |
|---|---|---|
| `crontab` / systemd timers | Single-host scheduling | Adds fleet management, retries, streaming logs, RBAC, audit, and desktop execution |
| XXL-JOB / Kestra | Server-side job orchestration | Adds cross-platform desktop executors, browser/GUI automation, SOPs, and governed AI employees |
| n8n / Dify | SaaS & API workflow builders | Pull-mode private-network executors, private npm/PyPI registries, enterprise RBAC, and local-node isolation |
| Commercial RPA (UiPath, etc.) | Proprietary desktop RPA | Open source, self-hosted, code-first script scheduling + declarative SOPs on the same runtime |
| **AutoCodeFlow** | Unified automation & governed digital-employee runtime inside your network | Not managed SaaS and not a Spark/Flink-scale big-data engine |

## Scope & Known Boundaries

We keep platform boundaries explicit:

- **Distributed tracing**: W3C `traceparent` propagates end-to-end (control plane → executor → callback) with structured `[trace]` logs; OTLP/Jaeger export is not wired yet.
- **Desktop GUI driver**: Windows (PowerShell/Win32, Beta) and Linux X11/Xvfb are supported; Wayland and macOS do not advertise the `gui` capability yet (macOS still supports scripts, filesystem, HTTP, and optional browser automation).
- **Client-side local capabilities**: Personal-node device binding/isolation and OS-picker read-only local file authorization (with native secondary confirmation and audit logging) are shipped; general-purpose arbitrary local desktop capabilities for digital employees are still expanding.
- **Desktop installer size**: On-demand runtime archive extraction is not yet closed-loop, so desktop release packages still bundle Playwright Chromium (macOS `.dmg` cap: 240 MiB).

## Architecture

<p align="center">
  <img src="docs/assets/architecture-en.png" alt="AutoCodeFlow architecture" width="100%">
</p>

- **Control Plane**: `admin-api` (NestJS 12, TypeORM, PostgreSQL 16, Redis 7 / BullMQ, `:3105`, 39 modules) owns scheduling, explicit orchestration, digital-employee governance, approvals, and audit records; `admin-web` (React 19, Vite 8, Ant Design 6) serves both the business workbench and operations console.
- **Execution Plane (Pull mode)**: `executor-node` (`:8002`, Node `>=24`), `executor-python` (`:8001`, Python 3.12 + `uv` + optional `bwrap` sandbox), and `executor-desktop` (Electron tray app with embedded executor, Agent Worker, setup wizard, and standalone workbench window). Executors register, heartbeat, and pull tasks—no inbound ports are exposed on internal networks.

<details>
<summary>Expand plain-text topology &amp; tech stack</summary>

```text
Browser (Workbench / Cockpit / Console) · acf CLI (74 cmds) · MCP (63 tools) · SDKs
                                  │  REST + SSE
                                  ▼
┌──────────────────────────────────────────────────────────────────────┐
│ admin-api (NestJS 12 · :3105 · 39 modules)                           │
│  · Scheduler: Cron / Fixed-rate / Webhook / API / DAG / Mutex        │
│  · SOP & Agent Collab · Explicit Orchestration (Graph / Fork-Join)   │
│  · Digital Employees: Versions · Grants · Clones · Quotas · Memory   │
│  · Org / Budget · RBAC (default-deny) · 6-Channel Alerts · Audit     │
└──────────────┬──────────────────────────────────┬────────────────────┘
          PostgreSQL 16                    Redis 7 + BullMQ
               ▲
               │ register / heartbeat / claim / callback (Pull)
┌──────────────┴──────────┬───────────────────────┬────────────────────┐
│ executor-node (:8002)   │ executor-python (:8001)│ executor-desktop  │
│ JS/TS · Shell (Node 24) │ Python 3.12 · uv · bwrap│ Electron · Agent  │
└─────────────────────────┴───────────────────────┴────────────────────┘
               │ pull private packages on demand
               ▼
   Private npm (Verdaccio :4873) · Private PyPI (FastAPI :8003)
```

| Layer | Stack |
|---|---|
| Control Plane | NestJS 12 · TypeORM · PostgreSQL 16 · Redis 7 · BullMQ |
| Web Console & Workbench | React 19 · Vite 8 · Ant Design 6 · TypeScript |
| Executors | Node.js `>=24` · Python 3.12 + `uv` + optional `bwrap` · Electron |
| Private Registries | Verdaccio (npm `:4873`) · self-hosted FastAPI (PyPI `:8003`) |
| Tooling & Observability | Commander.js (`acf`) · MCP SDK · Prometheus · Grafana · Loki · Alertmanager |

</details>

## Screenshots

![AutoCodeFlow admin dashboard showing seeded tasks, success rate KPIs, and live executor status](docs/assets/screenshots/en/dashboard.png)

<details>
<summary>Expand full screenshot gallery (console &amp; desktop executor)</summary>

> Brand mark note: the fox mascot identifies the product across web surfaces and headers, while the hexagon icon remains the status vocabulary for executor tray icons and architecture diagrams—see [design-system/brand/README.md](design-system/brand/README.md).

### Workbench, Digital Employees & Orchestration

- **AI Agent Workbench & Executive Cockpit**
  ![AI Agent Workbench with My Employees sidebar, prompt-first session stream, and starter cards](docs/assets/screenshots/en/workbench.png)
  ![Workbench Cockpit displaying digital-employee clones, decisions, work items, and org hierarchy](docs/assets/screenshots/en/workbench-cockpit.png)
- **Digital Employees & Explicit Orchestration Graphs**
  ![Digital employees management page listing published employee versions and access requests](docs/assets/screenshots/en/employees.png)
  ![Explicit orchestration graphs overview listing active graph versions and deduplication keys](docs/assets/screenshots/en/orchestration-graphs.png)

### Admin Console

- **Tasks & Templates**
  ![Task scheduling list showing cron, fixed-rate, and manual tasks](docs/assets/screenshots/en/tasks.png)
  ![Built-in task templates gallery](docs/assets/screenshots/en/task-templates.png)
- **Executions & Live Detail**
  ![Execution history table](docs/assets/screenshots/en/executions.png)
  ![Execution detail page with streaming logs, timeline, and artifacts](docs/assets/screenshots/en/execution-detail.png)
- **Executors, Applications, SOPs & Audit**
  ![Executor fleet overview](docs/assets/screenshots/en/executors.png)
  ![Applications management view](docs/assets/screenshots/en/applications.png)
  ![SOP management page](docs/assets/screenshots/en/sops.png)
  ![Audit logs page](docs/assets/screenshots/en/audit.png)
- **Desktop Agent SOP Run**
  ![Desktop Agent executing an SOP in Linux X11](docs/assets/screenshots/en/desktop-agent-sop.png)

### Desktop Executor

![Desktop executor setup wizard](docs/assets/screenshots/en/executor-desktop/wizard.png)
![Desktop executor live status monitor](docs/assets/screenshots/en/executor-desktop/status-live.png)
![Desktop executor run history](docs/assets/screenshots/en/executor-desktop/history.png)
![Desktop executor local applications panel](docs/assets/screenshots/en/executor-desktop/apps-detail.png)

</details>

## Quick Start

### 1. Isolated One-Command Demo

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh          # UI: http://localhost:8088 · API docs: http://127.0.0.1:3105/api/docs
# ./scripts/demo.sh --down   (stop)  |  ./scripts/demo.sh --reset   (clean volumes)
```

Additional demos in `scripts/`:
- Employee workbench seed: `scripts/demo-employee-desk-seed.mjs`
- Linux X11 desktop agent & screenshot diagnosis: `scripts/demo-desktop-agent.sh`, `scripts/demo-desktop-agent-diagnose.sh`
- Center ops-watch agent: `scripts/demo-ops-agent.mjs`

### 2. Full Docker Compose or Production Deployment

```bash
cp .env.example .env
# Set strong INITIAL_ADMIN_PASSWORD (>= 8 chars), POSTGRES_PASSWORD, JWT_SECRET,
# JWT_REFRESH_SECRET, EXECUTOR_SECRET. For local trials also set ALLOW_LOOPBACK_CORS=true.
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d
```

For production source or Docker rollouts with pre-flight checks, automatic backups, and migrations, use `./deploy.sh` (`./deploy.sh doctor` to diagnose). See [Deployment Guide](docs/deployment.md).

### 3. Local Source Development

Prerequisites: Node.js `>=24`, Python 3.12 + `uv`, Docker (PostgreSQL 16 + Redis 7).

```bash
make install
make dev
```

### Default Endpoints

| Service | Default Endpoint | Notes |
|---|---|---|
| Admin Console / Workbench | `http://localhost` (demo: `:8088`) | Includes business workbench & `?view=cockpit` |
| Admin API & Swagger Docs | `http://127.0.0.1:3105/api/docs` | Health: `/api/health/live`, `/api/health/ready` |
| Prometheus Metrics | `http://127.0.0.1:3105/api/metrics` | JWT or `METRICS_SCRAPER_TOKEN` required; optional `--profile monitoring` stack |
| Private npm / PyPI | `:4873` (Verdaccio) · `:8003` (FastAPI) | Served under `/npm/` and `/pypi/` behind nginx |
| Executors | `:8001` (Python) · `:8002` (Node) | Loopback-bound by default; Pull mode to control plane |

## CLI, SDKs & MCP

### `acf` CLI (74 Commands)

```bash
npm install -g @autocodeflow/cli
acf login --url http://localhost:3105 --user admin
acf task list
acf task trigger <taskId> --wait
# CI / non-interactive with scoped API key:
ACF_API_URL=http://localhost:3105 ACF_API_KEY=acf_... acf task list
```

See the full [CLI Reference](docs/atlas/05-interfaces/cli.md).

### Node.js & Python SDKs

```bash
npm install @autocodeflow/sdk     # Node.js
pip install autoflow-sdk          # Python
```

> Inline Glue scripts run on the system runtime and do not install `requirements`; use a Git repository or Zip application package when you need third-party dependencies or the SDK. Always import `TaskContext` explicitly inside task code:

```ts
import { TaskContext } from '@autocodeflow/sdk';

const ctx = TaskContext.fromEnv();
async function main() {
  const res = await ctx.http.get('/api/tasks?pageSize=5');
  ctx.logger.info('tasks fetched', { count: res.list.length });
  return ctx.success('done', { count: res.list.length });
}
main().catch((err) => { ctx.logger.error(err.message); process.exitCode = 1; });
```

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
rows = load_rows()
ctx.log.info("rows=%d", len(rows))
ctx.report_success(summary="etl done", duration_ms=412)
```

Read the [SDK Guide](docs/sdk-guide.md), browse [8 runnable examples](examples/README.md), or visit the [SDK Documentation Site](https://luludeer.github.io/AutoCodeFlow/).

### MCP Server (63 Tools)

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

Use `AUTOCODEFLOW_API_KEY` for scoped API keys (`readonly` / `trigger` / `manage`), or `AUTOCODEFLOW_API_TOKEN` (with optional `AUTOCODEFLOW_API_REFRESH_TOKEN`) for user JWT auth. See [packages/mcp-server/README.md](packages/mcp-server/README.md#english) and [MCP Tools Reference](docs/atlas/05-interfaces/mcp-tools.md).

## Repository Layout & Docs

```text
AutoCodeFlow/
├── apps/       admin-api · admin-web · executor-{node,python,desktop} · registry-{npm,pypi}
├── packages/   acf-cli · mcp-server · autocodeflow-node-sdk · autoflow-sdk ·
│               autocodeflow-{ai,db,http,notify} (0.3.5) · contract-fixtures ·
│               executor-protocol · docs-site
├── deploy/     frp / gost / local overlays & runbooks
├── docs/       documentation hub (docs/README.md) · atlas · tutorials · ADRs
├── examples/   8 runnable official examples
├── infra/      nginx, monitoring & infrastructure compose configs
├── scripts/    demo, build, verification & CI guard scripts
└── deploy.sh   one-command source / Docker deployment
```

| Documentation | Purpose |
|---|---|
| [**Docs Hub**](docs/README.md) | Role-based index for all project documentation |
| [Quick Start](docs/quickstart.en.md) · [Tutorials](docs/tutorials/index.md) | Five-minute trial and end-to-end production walkthroughs |
| [Deployment](docs/deployment.md) · [Operations](docs/operations.md) · [Upgrading](docs/UPGRADING.md) | Installation, env vars, day-2 ops, backups, and upgrades |
| [Development](docs/development.md) · [Atlas](docs/atlas/README.md) · [ADRs](docs/adr/README.md) | Local dev setup, module architecture, and design decisions |
| [SDK Guide](docs/sdk-guide.md) · [API Reference](docs/api-reference.md) · [Observability](docs/observability/README.md) | Dual-SDK parity, REST contracts, Prometheus & alerting |
| [Digital Employees](docs/plan/digital-employee-program.md) · [SOP Protocol](docs/design/agent-and-deployment/04-sop-protocol.md) · [Roadmap](docs/ROADMAP.md#english) | Employee architecture, SOP contracts, and release direction |
| [Support](SUPPORT.md#english) · [Security](SECURITY.md#english) · [Contributing](CONTRIBUTING.md#english) | Getting help, reporting vulnerabilities, and contributing |

## Security, Contributing & License

- **Security**: Project-scoped default-deny RBAC, JWT + TOTP 2FA + OIDC SSO + scoped API keys, encrypted credential isolation, optional `bwrap` sandboxing for Python tasks, outbound SSRF guard with DNS pinning, employee grant narrowing, OS-confirmed read-only local file access, and full operation/approval audit logs. Report vulnerabilities privately via [SECURITY.md](SECURITY.md#english).
- **Contributing**: Follow [Conventional Commits](https://www.conventionalcommits.org/) and the checklist in [CONTRIBUTING.md](CONTRIBUTING.md#english).
- **License** (component-based since v1.4.0; v1.3.0 and earlier remain MIT):

| Component | License |
|---|---|
| **Platform core, executors & docs site** (`apps/*`, `packages/docs-site`) | [AGPL-3.0-only](LICENSE) |
| **SDKs, CLI, MCP, Python helper libs, protocol & fixtures** (`@autocodeflow/sdk`, `autoflow-sdk`, `@autocodeflow/cli`, `autocodeflow-mcp-server`, `autocodeflow-{ai,db,http,notify}`, `executor-protocol`, `contract-fixtures`) | MIT |

---

<p align="center"><sub>© 2026 LuluDeer · Built with TypeScript &amp; Python</sub></p>

<a name="chinese"></a>

# <img src="docs/assets/acf-fox-96.png" width="48" height="48" alt="" align="absmiddle"> AutoCodeFlow

<p align="center">
  <img src="docs/assets/banner-zh.png" alt="AutoCodeFlow — 自托管自动化与数字员工平台" width="100%">
</p>

**AutoCodeFlow 是自托管的自动化与数字员工平台。** 定时脚本调度、跨平台桌面执行器、声明式 SOP 与受控 AI 数字员工共用同一套可审计运行时——全部部署在你自己的私网内，数据、凭据与任务执行均不出内网。

> **当前发布基线**：平台 `v2.6.0`（GitHub Pre-release，与 `@autocodeflow/sdk`、`autoflow-sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server` 同步 lockstep）· 桌面执行器 `desktop-v1.12.4`（独立发版线 Latest Release）· Python 任务辅助库 `0.3.5` · **最后核对**：2026-12-17

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git && cd AutoCodeFlow && ./scripts/demo.sh
```

一条命令启动隔离本地栈（不修改已有 `.env`），自动注入演示任务与 SOP、执行首跑并打印管理界面（`http://localhost:8088`）、API 文档（`http://127.0.0.1:3105/api/docs`）与管理员口令。停止使用 `./scripts/demo.sh --down`，清理数据卷使用 `--reset`。详见[快速上手](docs/quickstart.md)与[产品定位](docs/POSITIONING.md#中文)。

## 核心能力

AutoCodeFlow 在同一套执行与审计底座上提供三层能力，并由**工作台与管理中台一体化壳层**（`admin-web`，融合业务工作台对话流、驾驶舱 `?view=cockpit` 与运维管理台）统一承载：

| 能力层 | 状态 | 核心能力 |
|---|---|---|
| **自动化调度核心** | 稳定 | Cron、固定间隔、Webhook、API 与 DAG 依赖链调度；支持 JS/TS、Python（`uv` 多版本隔离）与 Shell；互斥组与阻塞策略；任务模板、版本快照与一键回滚；SSE 实时日志流与产物归档；RBAC 与项目级缺省拒绝、JWT + TOTP 2FA + OIDC SSO + 限权 API Key + 凭据加密隔离；6 渠道告警通知（企微 / 钉钉 / 飞书 / Slack / Email / Webhook）；内置私有 npm（Verdaccio `:4873`）与自研 FastAPI 私有 PyPI（`:8003`）；全量审计日志与 Prometheus 指标。 |
| **SOP 与 Agent 协作** | 稳定 | 声明式 SOP（目标、验收标准、能力边界与版本发布）；AI 执行器多模态协作（含截图诊断闭环）；人工审批流与会话级免审授权治理；运营值守 Agent（`ops_watch`）；业务工作台对话转 SOP 草稿；63 工具 MCP Server 与 74 命令 `acf` CLI。 |
| **数字员工与显式编排层** | 已交付核心闭环 | 员工实体与不可变版本、用户授权 Grant（批量授权/撤销、到期控制、申请审批、离职一键回收）、分身（Clone）与隔离、主脑裁决（红线与低置信度自动转人工）；业务对象、工作项与资源租约（Fencing Token 防并发冲突）、三层配额（用户 / 员工 / 节点）、四域记忆（私人 / 岗位 / 任务 / 经审批升格的团队记忆）、组织架构与主管审批链（L1/L2）、层级预算分配与成本报表；显式编排图（`Orchestration`：Graph / Fork-Join / Checkpoint / 人工与机器闸门 / 节点级暂停·重试·接管 / Reconciler 与 SLA 升级通知）；客户端个人节点设备指纹绑定、个人节点隔离派发闸、独立工作台窗口，以及经系统文件选择器与原生二次确认的只读本地文件授权与审计留痕。 |

### 与同类方案对比

| 方案 | 擅长领域 | AutoCodeFlow 的差异 |
|---|---|---|
| `crontab` / systemd timer | 单机定时执行 | 补齐集群调度、重试超时、实时日志、RBAC、审计与桌面执行 |
| XXL-JOB / Kestra | 服务端脚本编排 | 补齐跨平台桌面执行器、浏览器/GUI 自动化、SOP 与受控数字员工 |
| n8n / Dify | SaaS 与 API 工作流 | 执行器 Pull 模式无需入站端口、内置私有 npm/PyPI、项目级缺省拒绝与本地个人节点隔离 |
| 商业 RPA（UiPath / 影刀等） | 商业桌面流程自动化 | 开源自托管、代码优先的脚本调度与声明式 SOP 运行在同一底座 |
| **AutoCodeFlow** | 内网自托管的自动化调度与受控数字员工统一运行时 | 非托管 SaaS，也不替代 Spark/Flink 级大数据计算引擎 |

## 边界与已知限制

以下边界按当前源码现状如实说明：

- **分布式追踪**：已全链路透传 W3C `traceparent` 并输出结构化 `[trace]` 日志，OTLP / Jaeger 外部上报尚未接入。
- **桌面 GUI 驱动**：Windows（PowerShell/Win32，Beta）与 Linux X11/Xvfb 可用；Wayland 与 macOS 暂不上报 `gui` 能力（macOS 仍完整支持脚本执行、文件系统、HTTP 与可选浏览器自动化）。
- **客户端本地能力**：已落地个人节点绑定/隔离与只读本地文件授权；面向数字员工的通用任意本地桌面能力仍在持续扩展中。
- **桌面安装包体积**：按需运行时下载的压缩包解压尚未闭环，当前发布包仍内置 Playwright Chromium（macOS `.dmg` 体积上限 240 MiB）。

## 系统架构

<p align="center">
  <img src="docs/assets/architecture-zh.png" alt="AutoCodeFlow 系统架构图" width="100%">
</p>

- **控制面（Control Plane）**：`admin-api`（NestJS 12 + TypeORM + PostgreSQL 16 + Redis 7 / BullMQ，默认 `:3105`，39 个模块）负责调度决策、显式编排、数字员工治理、审批与全量审计；`admin-web`（React 19 + Vite 8 + Ant Design 6）提供一体化的业务工作台、驾驶舱与管理控制台。
- **执行面（Execution Plane，Pull 模式）**：`executor-node`（`:8002`，Node `>=24`）、`executor-python`（`:8001`，Python 3.12 + `uv` + 可选 `bwrap` 沙箱）与 `executor-desktop`（Electron 桌面端，内嵌执行器与 Agent Worker，含系统托盘、安装向导与独立工作台窗口）。执行器主动注册、心跳并拉取任务，无需在内网开放入站端口。

<details>
<summary>展开纯文本拓扑与技术栈</summary>

```text
浏览器（业务工作台 / 驾驶舱 / 管理台）· acf CLI（74 命令）· MCP（63 工具）· 双 SDK
                                  │  REST + SSE
                                  ▼
┌──────────────────────────────────────────────────────────────────────┐
│ admin-api (NestJS 12 · :3105 · 39 个模块)                             │
│  · 调度核心：Cron / 固定间隔 / Webhook / API / DAG / 互斥组            │
│  · SOP 与 Agent 协作 · 显式编排图（Graph / Fork-Join / Checkpoint）    │
│  · 数字员工：版本 · 授权 · 分身 · 租约 · 三层配额 · 四域记忆            │
│  · 组织与预算 · RBAC 缺省拒绝 · 6 渠道告警 · 全量审计                  │
└──────────────┬──────────────────────────────────┬────────────────────┘
          PostgreSQL 16                    Redis 7 + BullMQ
               ▲
               │ 注册 / 心跳 / 领任务 / 回调（Pull 模式）
┌──────────────┴──────────┬───────────────────────┬────────────────────┐
│ executor-node (:8002)   │ executor-python (:8001)│ executor-desktop  │
│ JS/TS · Shell (Node 24) │ Python 3.12 · uv · bwrap│ Electron · Agent  │
└─────────────────────────┴───────────────────────┴────────────────────┘
               │ 按需拉取内网依赖
               ▼
   私有 npm（Verdaccio :4873）· 私有 PyPI（FastAPI :8003）
```

| 层级 | 技术栈 |
|---|---|
| 控制面 | NestJS 12 · TypeORM · PostgreSQL 16 · Redis 7 · BullMQ |
| Web 控制台与工作台 | React 19 · Vite 8 · Ant Design 6 · TypeScript |
| 执行器 | Node.js `>=24` · Python 3.12 + `uv` + 可选 `bwrap` · Electron |
| 私有包仓库 | Verdaccio（npm `:4873`）· 自研 FastAPI（PyPI `:8003`） |
| 工具链与可观测 | Commander.js（`acf`）· MCP SDK · Prometheus · Grafana · Loki · Alertmanager |

</details>

## 界面预览

![AutoCodeFlow 控制台仪表盘，展示预置演示任务、成功率指标与执行器在线状态](docs/assets/screenshots/zh/dashboard.png)

<details>
<summary>展开完整界面截图（管理中台与桌面执行器）</summary>

> 品牌视觉说明：狐狸形象作为产品吉祥物用于控制台、文档站与页头；六边形图形保留为执行器托盘状态语汇与架构图符号，详见 [design-system/brand/README.md](design-system/brand/README.md)。

### 工作台、数字员工与编排图

- **AI Agent 工作台与工作台驾驶舱**
  ![AI Agent 业务工作台，展示我的员工侧栏、对话协作流与起步快捷卡](docs/assets/screenshots/zh/workbench.png)
  ![工作台驾驶舱，展示分身台账、待裁决、工作项与组织树视图](docs/assets/screenshots/zh/workbench-cockpit.png)
- **数字员工管理与显式编排图**
  ![数字员工管理页面，展示已发布员工版本、角色与授权申请入口](docs/assets/screenshots/zh/employees.png)
  ![显式编排图列表页面，展示编排图版本、启用状态与去重键](docs/assets/screenshots/zh/orchestration-graphs.png)

### 管理中台

- **任务调度与内置模板**
  ![任务调度列表页面，展示 Cron、固定频率与手动任务](docs/assets/screenshots/zh/tasks.png)
  ![内置任务模板库页面](docs/assets/screenshots/zh/task-templates.png)
- **执行记录与实时详情**
  ![执行记录列表页面](docs/assets/screenshots/zh/executions.png)
  ![执行详情页面，展示实时日志流、时间线与产物下载](docs/assets/screenshots/zh/execution-detail.png)
- **执行器、应用部署、SOP 与审计**
  ![执行器集群列表页面](docs/assets/screenshots/zh/executors.png)
  ![应用管理与批量升级页面](docs/assets/screenshots/zh/applications.png)
  ![SOP 标准作业程序管理页面](docs/assets/screenshots/zh/sops.png)
  ![全量审计日志页面](docs/assets/screenshots/zh/audit.png)
- **桌面 Agent SOP 执行**
  ![桌面 Agent 在 Linux X11 会话中执行 SOP 的演示界面](docs/assets/screenshots/zh/desktop-agent-sop.png)

### 桌面执行器

![桌面执行器连接向导界面](docs/assets/screenshots/zh/executor-desktop/wizard.png)
![桌面执行器状态监控与实时日志界面](docs/assets/screenshots/zh/executor-desktop/status-live.png)
![桌面执行器执行历史界面](docs/assets/screenshots/zh/executor-desktop/history.png)
![桌面执行器本地应用管理界面](docs/assets/screenshots/zh/executor-desktop/apps-detail.png)

</details>

## 快速开始

### 1. 一键隔离体验

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh          # 界面：http://localhost:8088 · API 文档：http://127.0.0.1:3105/api/docs
# ./scripts/demo.sh --down  （停止）  |  ./scripts/demo.sh --reset  （清理数据卷）
```

`scripts/` 下另提供专项演示脚本：
- 数字员工工作台演示数据：`scripts/demo-employee-desk-seed.mjs`
- Linux X11 桌面 Agent 与截图诊断闭环：`scripts/demo-desktop-agent.sh`、`scripts/demo-desktop-agent-diagnose.sh`
- 中台运营值守 Agent：`scripts/demo-ops-agent.mjs`

### 2. Docker Compose 或生产部署

```bash
cp .env.example .env
# 必填强口令与密钥：INITIAL_ADMIN_PASSWORD（>= 8 位）、POSTGRES_PASSWORD、
# JWT_SECRET、JWT_REFRESH_SECRET、EXECUTOR_SECRET；本地试跑还需设置 ALLOW_LOOPBACK_CORS=true
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d
```

生产环境推荐使用 `./deploy.sh`（支持源码模式与 Docker 模式，自动执行预检、备份与数据库迁移；可执行 `./deploy.sh doctor` 提前体检）。详见[部署指南](docs/deployment.md)。

### 3. 本地源码开发

前置依赖：Node.js `>=24`、Python 3.12 + `uv`、Docker（提供 PostgreSQL 16 与 Redis 7）。

```bash
make install
make dev
```

### 默认服务端点

| 服务 | 默认地址 | 说明 |
|---|---|---|
| 管理后台与业务工作台 | `http://localhost`（演示模式 `:8088`） | 含工作台对话流与驾驶舱 `?view=cockpit` |
| Admin API 与 Swagger 文档 | `http://127.0.0.1:3105/api/docs` | 健康检查：`/api/health/live`、`/api/health/ready` |
| Prometheus 指标 | `http://127.0.0.1:3105/api/metrics` | 需 JWT 或 `METRICS_SCRAPER_TOKEN` 鉴权；可选 `--profile monitoring` 监控栈 |
| 私有 npm / PyPI 仓库 | `:4873`（Verdaccio）· `:8003`（FastAPI） | 经 nginx 反代暴露为 `/npm/` 与 `/pypi/` |
| 执行器 | `:8001`（Python）· `:8002`（Node） | 默认绑定回环地址，通过 Pull 模式连接控制面 |

## CLI、SDK 与 MCP

### `acf` CLI（74 个命令）

```bash
npm install -g @autocodeflow/cli
acf login --url http://localhost:3105 --user admin
acf task list
acf task trigger <taskId> --wait
# CI 或自动化脚本通过环境变量注入限权 API Key：
ACF_API_URL=http://localhost:3105 ACF_API_KEY=acf_... acf task list
```

完整子命令与选项见 [CLI 命令地图](docs/atlas/05-interfaces/cli.md)。

### Node.js 与 Python SDK

```bash
npm install @autocodeflow/sdk     # Node.js
pip install autoflow-sdk          # Python
```

> 说明：Glue 内联脚本运行在系统运行时中，不安装 `requirements`；如需第三方依赖或引入 SDK，请使用 Git 仓库或 Zip 应用包。任务脚本中需显式引入 `TaskContext`：

```ts
import { TaskContext } from '@autocodeflow/sdk';

const ctx = TaskContext.fromEnv();
async function main() {
  const res = await ctx.http.get('/api/tasks?pageSize=5');
  ctx.logger.info('tasks fetched', { count: res.list.length });
  return ctx.success('done', { count: res.list.length });
}
main().catch((err) => { ctx.logger.error(err.message); process.exitCode = 1; });
```

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
rows = load_rows()
ctx.log.info("rows=%d", len(rows))
ctx.report_success(summary="etl done", duration_ms=412)
```

详见 [SDK 使用指南](docs/sdk-guide.md)、[8 组官方可运行示例](examples/README.md) 以及 [SDK 在线文档站](https://luludeer.github.io/AutoCodeFlow/)。

### MCP Server（63 个工具）

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://localhost:3105",
        "AUTOCODEFLOW_API_KEY": "acf_<你的 API Key>"
      }
    }
  }
}
```

推荐使用 `AUTOCODEFLOW_API_KEY` 传入限权 API Key（`readonly` / `trigger` / `manage`），也可使用 `AUTOCODEFLOW_API_TOKEN`（配合可选的 `AUTOCODEFLOW_API_REFRESH_TOKEN`）传入用户 JWT。详见 [packages/mcp-server/README.md](packages/mcp-server/README.md#中文) 与 [MCP 工具地图](docs/atlas/05-interfaces/mcp-tools.md)。

## 仓库结构与文档

```text
AutoCodeFlow/
├── apps/       admin-api · admin-web · executor-{node,python,desktop} · registry-{npm,pypi}
├── packages/   acf-cli · mcp-server · autocodeflow-node-sdk · autoflow-sdk ·
│               autocodeflow-{ai,db,http,notify} (0.3.5) · contract-fixtures ·
│               executor-protocol · docs-site
├── deploy/     frp / gost / 本地部署配置与手册
├── docs/       文档中心（docs/README.md）· 架构图谱 · 教程 · ADR
├── examples/   8 组官方可运行示例
├── infra/      nginx、监控与基础设施 compose 配置
├── scripts/    演示、构建、校验与 CI 守卫脚本
└── deploy.sh   一键源码 / Docker 部署脚本
```

| 文档 | 说明 |
|---|---|
| [**文档中心**](docs/README.md) | 按角色索引全仓文档的主入口 |
| [快速上手](docs/quickstart.md) · [生产实战教程](docs/tutorials/index.md) | 5 分钟试跑与按上线顺序编排的 5 篇教程 |
| [部署指南](docs/deployment.md) · [运维手册](docs/operations.md) · [升级指南](docs/UPGRADING.md) | 环境要求、变量配置、日常运维、备份与版本升级 |
| [开发指南](docs/development.md) · [架构图谱](docs/atlas/README.md) · [架构决策（ADR）](docs/adr/README.md) | 本地开发、模块拆解与架构决策记录 |
| [SDK 指南](docs/sdk-guide.md) · [API 参考](docs/api-reference.md) · [可观测性](docs/observability/README.md) | 双语言 SDK 对照、REST 接口契约与监控告警 |
| [数字员工规划](docs/plan/digital-employee-program.md) · [SOP 协议](docs/design/agent-and-deployment/04-sop-protocol.md) · [路线图](docs/ROADMAP.md#中文) | 数字员工体系、SOP 契约与演进方向 |
| [获取帮助](SUPPORT.md#中文) · [安全策略](SECURITY.md#中文) · [贡献指南](CONTRIBUTING.md#中文) | 提问渠道、漏洞上报方式与协作规范 |

## 安全、贡献与许可证

- **安全机制**：项目级缺省拒绝 RBAC、JWT + TOTP 2FA + OIDC SSO + 限权 API Key、凭据加密隔离、Python 任务可选 `bwrap` 沙箱、出站 SSRF 防护与 DNS Pinning、数字员工授权收窄与原生二次确认的只读本地文件访问，以及全量操作与审批审计留痕。安全漏洞请按 [SECURITY.md](SECURITY.md#中文) 私下报告。
- **参与贡献**：请遵循 [Conventional Commits](https://www.conventionalcommits.org/) 规范并参阅 [CONTRIBUTING.md](CONTRIBUTING.md#中文)。
- **许可证**（自 v1.4.0 起采用分组件许可；v1.3.0 及更早版本保持 MIT）：

| 组件 | 许可证 |
|---|---|
| **平台核心、执行器与文档站**（`apps/*`、`packages/docs-site`） | [AGPL-3.0-only](LICENSE) |
| **客户端 SDK、CLI、MCP、Python 辅助库与协议夹具包**（`@autocodeflow/sdk`、`autoflow-sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server`、`autocodeflow-{ai,db,http,notify}`、`executor-protocol`、`contract-fixtures`） | MIT |

---

<p align="center"><sub>© 2026 LuluDeer · 使用 TypeScript 与 Python 构建</sub></p>
