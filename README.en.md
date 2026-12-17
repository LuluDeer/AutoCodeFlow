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


---

📖 **[查看中文版](README.md#chinese) | View Chinese Version**
