<a name="english"></a>

# <img src="docs/assets/acf-fox-96.png" width="48" height="48" alt="" align="absmiddle"> AutoCodeFlow

<p align="center">
  <img src="docs/assets/banner-en.png" alt="AutoCodeFlow — self-hosted automation and digital-employee platform" width="100%">
</p>

**AutoCodeFlow is a self-hosted platform for running scripts and managing AI digital employees.** Schedule a report on a server, run a browser task on a desktop, or pause a workflow for approval. The console shows which executor ran each task, what it logged, and why it failed.

[Quick Start](docs/quickstart.en.md) · [Deployment](docs/deployment.md) · [Development](docs/development.md) · [SDK examples](examples/README.md) · [Docs Hub](docs/README.md)

## Quick Start

For the isolated local demo, install Git, Bash, curl, Node.js 18+ and Docker with a Compose version that supports `!override`. Start Docker first. No `npm install` or AI provider is needed.

1. **[Clone the repo, initialize and start the demo](docs/quickstart.en.md#initialize-the-demo)**. The setup commands add the required `SEC_SECRETS_KEY` to `.env.demo` before starting the API. Check that `./scripts/demo.sh` exits successfully, not just that it prints `ready`.
2. Open [the console](http://localhost:8088) and sign in as `admin` with the password printed in the terminal. In **Executions**, `demo-hello-fixed` and `demo-from-template` should have succeeded. `demo-fragile` fails **on purpose**: open its logs and look for `demo intentional failure`.
3. [Schedule your first task](docs/tutorials/01-first-scheduled-task.md) or stop the demo with `./scripts/demo.sh --down` to keep its data. **`./scripts/demo.sh --reset` deletes the demo volumes and `.env.demo`**. The script leaves `.env` untouched.

> **Last updated**: 2026-12-26 · [Platform source version](version.txt) · [Releases and desktop installers](https://github.com/LuluDeer/AutoCodeFlow/releases) · [Roadmap](docs/ROADMAP.md#english)

## Core Capabilities

| Goal | What you can do | Start here |
|---|---|---|
| Run scheduled jobs | Trigger JS/TS, Python or Shell by schedule, webhook, API or dependency. Inspect live logs, retries and artifacts. | [Task lifecycle](docs/atlas/04-flows/task-lifecycle.md) |
| Automate a desktop | Connect a personal node and run scripts or browser tasks where the applications are installed. | [Desktop executor](apps/executor-desktop/README.md) |
| Standardize a procedure | Define a standard operating procedure (SOP) with goals, allowed actions, acceptance criteria and human approvals. | [SOP tutorial](docs/tutorials/05-sop-agent-demo.md) |
| Govern AI work | Grant access to versioned digital employees, set quotas and budgets, and pause or retry individual workflow steps. | [Product capabilities](docs/POSITIONING.md#english) |

### How It Compares

| Option | Strong At | Where AutoCodeFlow Differs |
|---|---|---|
| `crontab` / systemd timers | Single-host scheduling | Adds fleet management, retries, streaming logs, RBAC, audit, and desktop execution |
| XXL-JOB / Kestra | Server-side job orchestration | Adds cross-platform desktop executors, browser/GUI automation, SOPs, and governed AI employees |
| n8n / Dify | SaaS & API workflow builders | Pull-mode private-network executors, private npm/PyPI registries, enterprise RBAC, and local-node isolation |
| Commercial RPA (UiPath, etc.) | Proprietary desktop RPA | Open source, self-hosted, code-first script scheduling + declarative SOPs on the same runtime |
| **AutoCodeFlow** | Unified automation & governed digital-employee runtime inside your network | Not managed SaaS and not a Spark/Flink-scale big-data engine |

## Scope & Known Boundaries

- **Network boundaries**: You choose where to run the control plane and executors. AI sessions require a model provider. Check where model requests, webhooks and task traffic go before using sensitive data.
- **Desktop automation**: Native GUI actions require a working driver and an allowlisted application on Windows (Beta) or Linux X11/Xvfb. Native Wayland and macOS windows are not supported. Browser automation is a separate capability.
- **Tracing**: When enabled, the control plane propagates W3C `traceparent` and can export API traces over OTLP/HTTP to a collector you provide. This does not guarantee a trace for every step. See [Observability](docs/observability/README.md).

## Architecture

<p align="center">
  <img src="docs/assets/architecture-en.png" alt="AutoCodeFlow architecture" width="100%">
</p>

- **Control plane**: `admin-web` hosts the workbench and console. `admin-api` schedules tasks, checks permissions, records approvals and stores execution history.
- **Execution plane**: Node.js, Python and desktop executors run tasks and report results. In Pull mode, executors request work from the API, so the control plane does not need to open a connection to each executor.

<details>
<summary>Expand plain-text topology &amp; tech stack</summary>

```text
Browser → admin-web · acf CLI · MCP · SDKs
                      ↓
              admin-api (:3105) → PostgreSQL · Redis / BullMQ
                      ↑ register / heartbeat / claim / callback (Pull)
executor-node (:8002) · executor-python (:8001) · executor-desktop
                      ↓ install dependencies
              Private npm · Private PyPI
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

### Governance, Knowledge & Operations

- **Approval Center & Content Guardrails**
  ![Unified approval center with cross-source pending items, grant requests and SLA escalation tabs](docs/assets/screenshots/en/approval-center.png)
  ![Content safety guardrails with built-in secret and PII redaction policies](docs/assets/screenshots/en/guardrails.png)
- **Team Knowledge Base & Shift Roster**
  ![Team knowledge base with category tree, tags and retrieval diagnostics](docs/assets/screenshots/en/knowledge-base.png)
  ![7×24 shift roster with weekly coverage grid, employee load and handoff briefs](docs/assets/screenshots/en/shift-roster.png)
- **Automation Rules, Runbook Packs & Ops Briefing**
  ![Automation recipes and event rules with approval gates and storm suppression](docs/assets/screenshots/en/automation-rules.png)
  ![Enterprise runbook packs directory with SHA-256 verified built-in automation packs](docs/assets/screenshots/en/runbook-packs.png)
  ![Automated operations briefing with health score, task pass rate and priority actions](docs/assets/screenshots/en/ops-briefing.png)
- **Incident War Room**
  ![Incident war room with SEV board, lifecycle timeline and postmortem export](docs/assets/screenshots/en/incident-war-room.png)

### Desktop Executor

![Desktop executor setup wizard](docs/assets/screenshots/en/executor-desktop/wizard.png)
![Desktop executor live status monitor](docs/assets/screenshots/en/executor-desktop/status-live.png)
![Desktop executor run history](docs/assets/screenshots/en/executor-desktop/history.png)
![Desktop executor local applications panel](docs/assets/screenshots/en/executor-desktop/apps-detail.png)
![Desktop local AI workbench showing workspace sessions and agent task conversation](docs/assets/screenshots/en/executor-desktop/workbench.png)
![Desktop digital-employee node showing employee list, device connection and heartbeat status](docs/assets/screenshots/en/executor-desktop/employee-mode.png)
![Desktop model provider settings with local LM Studio provider and per-model parameters](docs/assets/screenshots/en/executor-desktop/settings-models.png)
![Workstation Doctor drawer with seven-dimension diagnostics and encrypted backup vault](docs/assets/screenshots/en/executor-desktop/doctor-drawer.png)

</details>

## Beyond the demo

- **Check the API**: Open the [readiness endpoint](http://127.0.0.1:3105/api/health/ready) on the default demo port. The demo uses production mode, so Swagger at `/api/docs` is disabled even if the script prints its URL. See the [API Reference](docs/api-reference.md).
- **Deploy for a team**: Use the [Deployment Guide](docs/deployment.md) to configure a separate environment, secrets, allowed origins and executor addresses. Do not reuse `.env.demo` in production.
- **Work on the platform**: Follow [Development](docs/development.md) for Node.js 24+, database setup, migrations and tests. Stop the demo first if ports overlap.

## CLI, SDKs & MCP

### `acf` CLI

Use Node.js 22.12+ in an interactive terminal. Enter the password when prompted.

```bash
npm install -g @autocodeflow/cli
acf login --url http://127.0.0.1:3105 --user admin
acf task list
```

To run a task, replace `TASK_ID` in `acf task trigger TASK_ID --wait` with an ID from the list. For CI, inject `ACF_API_URL` and a scoped `ACF_API_KEY` through your secret store. See the [CLI Reference](docs/atlas/05-interfaces/cli.md).

### Node.js & Python SDKs

```bash
npm install @autocodeflow/sdk     # Node.js
pip install autoflow-sdk          # Python
```

> Inline Glue scripts run on the system runtime and do not install `requirements`; use a Git repository or Zip application package when you need third-party dependencies or the SDK. Always import `TaskContext` explicitly inside task code:

```ts
import { TaskContext } from '@autocodeflow/sdk';

const ctx = TaskContext.fromEnv();
ctx.logger.info('Hello from Node.js', { executionId: ctx.executionId });
```

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
ctx.log.info("Hello from Python, execution=%s", ctx.execution_id)
```

Both snippets write the execution ID to the task log. For complete tasks, see the [SDK Guide](docs/sdk-guide.md), [runnable examples](examples/README.md) or [SDK Documentation Site](https://luludeer.github.io/AutoCodeFlow/).

### MCP Server

Use Node.js 20.19+ and a scoped API key. Replace the placeholder in your MCP client's local configuration and keep it out of version control.

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://127.0.0.1:3105",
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
│               autocodeflow-{ai,db,http,notify} · contract-fixtures ·
│               executor-protocol · docs-site
├── deploy/     frp / gost / local overlays & runbooks
├── docs/       documentation hub (docs/README.md) · atlas · tutorials · ADRs
├── examples/   Runnable example tasks
├── infra/      nginx, monitoring & infrastructure compose configs
├── scripts/    demo, build, verification & CI guard scripts
└── deploy.sh   one-command source / Docker deployment
```

| Documentation | Purpose |
|---|---|
| [**Docs Hub**](docs/README.md) | Role-based index for all project documentation |
| [Quick Start](docs/quickstart.en.md) · [Tutorials](docs/tutorials/index.md) | Local demo and production walkthroughs |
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

## Community

- [LINUX DO](https://linux.do) — community friend link; this project is shared there under the community's open-source promotion rules.
- **QQ group**: `140441528` — user chat and feedback.

---

<p align="center"><sub>© 2026 LuluDeer · Built with TypeScript &amp; Python</sub></p>


---

📖 **[查看中文版](README.md#chinese) | View Chinese Version**
