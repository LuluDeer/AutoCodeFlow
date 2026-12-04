<a name="english"></a>

# <img src="docs/assets/acf-fox-96.png" width="48" height="48" alt="" align="absmiddle"> AutoCodeFlow

<p align="center">
  <img src="docs/assets/banner-en.png" alt="AutoCodeFlow — the open-source automation runtime" width="100%">
</p>

**AutoCodeFlow gives AI agents hands on real desktops and leaves an auditable trail of what they did.** It is a self-hosted automation runtime shared by business people and technical teams: process owners bring recurring manual work to the **business-user workbench** as SOPs, while developer / ops engineers keep scheduled scripts and agent actions observable and verifiable on machines inside their own network.

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git && cd AutoCodeFlow && ./scripts/demo.sh
```

One command starts an isolated local stack (own `.env` untouched), seeds demo tasks and SOPs, triggers a run and prints the UI URL and admin password. First run builds images (~3–8 min). Details: [quickstart](docs/quickstart.md) · [positioning brief](docs/POSITIONING.md).

## What it is / What it is not

| It is (today) | It is not (yet) |
|---|---|
| A scheduler + executor fleet for scripts and desktop GUI actions, with logs, retries and an **auditable timeline** built from stored run timestamps | A step-by-step **replay** engine — the timeline maps created/start/end times, it does not reconstruct individual steps |
| A **deterministic plan-card scaffold**: goal + cadence produce a rule-checked SOP draft with acceptance `task_status=success` | An **AI planner** that autonomously designs an approach — `buildPreview` is template-based and calls no LLM |
| An admin-review workflow where a **commit creates a draft that an admin must publish** before it goes live | A self-publishing agent loop; nothing reaches production without a human publish step |
| A **business-user workbench** — the frontline path where process owners submit goals into the SOP pipeline (separate isolated desktop window + central `/workbench` web page) | A finished, standalone business-user SaaS — window and URL shipped; in-session capabilities are still being implemented |
| Structured `[trace]` logs with W3C `traceparent` propagated admin → executor → callback | A Jaeger-backed trace UI today — spans stay in-process; **OTLP export is planned**, not wired |

> Stable work to scripts, long-tail work to agents, every action auditable. The business-user workbench is a frontline path into the SOP pipeline — the window and URL are live, while in-session capabilities are still being implemented.

## 🧭 What it is

AutoCodeFlow is a **self-hosted automation runtime** that puts scheduled scripts, desktop actions and AI agents on one auditable scheduler:

- **Scheduled scripts** — cron / fixed rate / webhook / DAG, JS / Python / Shell; logs, retries, timeouts, concurrency gates and alerts.
- **Desktop automation** — Windows / Linux desktop executors with GUI + browser actions, for internal systems and employee PCs that have no API.
- **Agent execution** — an MCP server lets Claude / Cursor create, trigger and debug jobs; SOPs let an agent execute a "goal + acceptance" contract on a real machine and leave evidence behind.
- **Inside your network** — executors pull work (no inbound ports exposed), and private npm / PyPI dependencies install out of the box.

## 🔍 Find your entry point

| Your goal | Start here |
|---|---|
| Run the whole stack on one machine | `./scripts/demo.sh` → [quickstart](docs/quickstart.md) |
| Put it on your own servers | [deployment](docs/deployment.md) → [operations](docs/operations.md) |
| Automate an internal system that has no API | [desktop executor](docs/design/agent-and-deployment/07-executor-agent.md) → [executor roadmap](docs/design/agent-and-deployment/06-roadmap.md) |
| Let an agent actually finish the work | [SOP protocol](docs/design/agent-and-deployment/04-sop-protocol.md) → [MCP tools](docs/atlas/05-interfaces/mcp-tools.md) |
| Understand how one run is kept under control | [How it works](#how-it-works) → [security](SECURITY.md) |
| Integrate from your own code | [CLI](docs/atlas/05-interfaces/cli.md) → [SDK guide](docs/sdk-guide.md) |

## ⚡ One-command demo

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh
```

The script generates random secrets, starts an **isolated** local stack (it never touches your `.env`), seeds 3 demo tasks + 3 SOPs, triggers one run and waits for `SUCCESS`, then prints the UI URL and admin password. The first run builds images (~3–8 minutes depending on network); later starts take ~30 seconds:

- UI: **http://localhost:8088**
- API docs: http://127.0.0.1:3105/api/docs
- Stop: `./scripts/demo.sh --down`; reset: `./scripts/demo.sh --reset`

![AutoCodeFlow admin dashboard after running the one-command demo, showing seeded tasks, success rate KPIs and live executor status](docs/assets/screenshots/en/dashboard.png)

Create from a template → trigger → artifacts (no code required):

![Execution detail view of a task instantiated from a built-in template, showing live logs and generated artifacts](docs/assets/screenshots/en/demo-template-run.png)

**Task templates** — instantiate a runnable task without writing code:

![Built-in task templates gallery for instantiating scheduled backups, health checks and webhooks without writing code](docs/assets/screenshots/en/task-templates.png)

## 🖥️ Desktop Agent demo (Linux X11)

```bash
./scripts/demo-desktop-agent.sh   # no Docker, no LLM, no API key
```

It runs **SOP → plan → GUI actions → sandboxed trial → acceptance → delivered**: the control flow, gates, `X11GuiDriver`, workspace sandbox and acceptance path are production code. The plan is scripted by default (no key); set `ACF_LLM_API_KEY` / `ACF_LLM_BASE_URL` / `ACF_LLM_MODEL` to use a real OpenAI-compatible provider (verified with `deepseek-v4.1-flash-1017`). For a driver-only check, use `./scripts/demo-desktop-gui.sh`.

Headless executor (no Electron): `./scripts/demo-headless-agent.mjs` registers an executor, assigns a real SOP, and runs `AgentHost` → center LLM relay → sandboxed trial → acceptance → `completed` (AI provider required).

Multimodal: `/agent-collab/llm` accepts `text + image_url`. The executor attaches GUI screenshots as inline `data:image/png;base64` by default (verified: the provider reads real screenshots directly, no public media host needed); images over 1.5MB fall back to `ACF_MEDIA_BASE_URL`.

Screenshot-diagnosis loop: `./scripts/demo-desktop-agent-diagnose.sh` intentionally types `wrong-token`; the real model reads the screenshot, clears it, types the correct token, and reaches `delivered` (`ACF_LLM_*` required).

Center ops Agent: `node scripts/demo-ops-agent.mjs` — the real model calls `get_execution_stats`/`list_executions`/`get_execution_logs` in an `ops_watch` session and returns a readable analysis (AI provider required).

![Desktop Agent executing an SOP in a Linux X11 session, showing GUI actions, sandboxed trial and acceptance checks](docs/assets/screenshots/en/desktop-agent-sop.png)

## 🎯 Three ways to use it

| What you want | What to use | Where to start |
|---|---|---|
| Turn scattered crontabs into observable jobs | Scheduled scripts + executors | Tasks → New (or Task templates) |
| Automate an internal/desktop system with no API | Desktop executor + GUI/browser | Executors → Install wizard |
| Let an AI agent actually do the work | MCP server + SOPs | `acf` CLI / MCP / SOP page |

## 🆚 Why not…

| Option | It is good at | It does not cover |
|---|---|---|
| crontab / systemd timer | Single-machine scheduling | Fleet, logs, retries, audit, desktop |
| XXL-JOB / Kestra | Server-side script orchestration | Desktop GUI, browser, AI agents |
| n8n / Dify | SaaS / API workflows | Self-hosted executors, desktop, private registries |
| UiPath / Yingdao | Commercial RPA | Open source, self-hosting, code-first, script scheduling |
| **AutoCodeFlow** | Scripts + desktop + agents on one scheduler | Not a big-data engine, not managed SaaS |

## 🧑‍💻 Who it is for / not for

**For**: business people and process owners who want recurring manual work handed to AI through the workbench, plus developers and ops who can run Docker, have internal machines or employee desktops, and need logs / audit / self-hosting.
**Not for**: teams that want a managed SaaS, need Spark/Flink-scale data orchestration, or refuse to touch a terminal.

> Desktop GUI status: Linux X11/XWayland is verified on real machines; Windows GUI is beta (focus/click/type/screenshot + app allow-list); macOS is recon only. See the [executor agent roadmap](docs/design/agent-and-deployment/06-roadmap.md).

> **Status**: **v2.4.0** is the current platform release (2026-12-04); the desktop executor ships on an independent release line (`desktop-v1.12.2`, 2026-12-04, keeping GitHub Latest for desktop auto-updates). Self-hosted first — APIs may still change within 2.x, so pin a release tag for production. · **Last checked**: 2026-12-04

## 🖼️ Screenshots

<details>
<summary>Expand all screenshots (console + desktop executor)</summary>

> Captured on 2026-11-23 (v2.4.0 console). The console navigation was reorganised afterwards, so the sidebar in these shots differs from a current build; page content and features are unchanged.

### Admin console

> **The fox is the product mascot** — it marks the console itself (sidebar mark, sign-in page, 404, empty states) and the banner above.
> The hexagon mark is not gone: it stays the *state* vocabulary on the executor tray icon and in the architecture diagram.
> Two faces, one palette — see [design-system/brand/README.md](design-system/brand/README.md) §4.

**Dashboard** — task totals, success rate, execution trend, scheduler latency and executor resources.

![AutoCodeFlow admin dashboard displaying task totals, success rate, execution trends, scheduler latency and executor resources](docs/assets/screenshots/en/dashboard.png)

**Task scheduling** — cron / fixed-rate / manual tasks with status, next run and runtime.

![Task scheduling list showing cron, fixed-rate and manual tasks with run status, next fire time and runtime](docs/assets/screenshots/en/tasks.png)

**Execution history** — every run, filterable by status, executor and time window.

![Execution history table with filters by status, executor and time range](docs/assets/screenshots/en/executions.png)

**Execution detail** — logs, timeline, retry chain, parameters and artifacts.

![Execution detail page showing streaming logs, timeline, retry chain, parameters and downloadable artifacts](docs/assets/screenshots/en/execution-detail.png)

**Executors** — online state, CPU / memory / disk, heartbeat and task concurrency.

![Executor fleet overview displaying online status, CPU, memory, disk usage, heartbeat and task concurrency](docs/assets/screenshots/en/executors.png)

**Executor detail** — resource trend, success rate and token rotation.

![Executor detail page displaying resource trends, success rate metrics and token rotation controls](docs/assets/screenshots/en/executor-detail.png)

**Task detail** — glue script, dependency DAG, runs, version history and rollback.

![Task detail page showing glue script, dependency DAG, run history, version snapshots and rollback](docs/assets/screenshots/en/task-detail.png)

**Applications** — app versions, deployment state and bulk upgrade.

![Applications management view listing app versions, deployment status and bulk upgrade actions](docs/assets/screenshots/en/applications.png)

**SOPs** — declarative goal contracts with capability boundaries, immutable versions and agent assignments.

![SOP management page listing published Standard Operating Procedures with capability domains, versions and assignment status](docs/assets/screenshots/en/sops.png)

**Audit logs** — filterable operator trail across tasks, deployments, credentials and approvals.

![Audit logs page displaying filterable operation trails across tasks, deployments, credentials and approvals](docs/assets/screenshots/en/audit.png)

### Desktop executor

An Electron executor that installs on any machine, stays in the system tray, registers itself and receives scheduled work.

**Setup wizard** — five steps: connection, machine info, download source, confirmation.

![Desktop executor five-step setup wizard for Admin API connection, machine details and runtime mirror settings](docs/assets/screenshots/en/executor-desktop/wizard.png)

**Status** — online state, heartbeat, live run logs and recent failures.

![Desktop executor status monitor displaying online heartbeat, live task logs and recent failures](docs/assets/screenshots/en/executor-desktop/status-live.png)

**Run history** — runs grouped by task with failure reasons inline.

![Desktop executor run history grouped by task with inline failure reasons and durations](docs/assets/screenshots/en/executor-desktop/history.png)

**Local apps** — deployed apps, side-by-side versions, uninstall.

![Desktop executor local applications panel showing deployed versions, status and uninstall controls](docs/assets/screenshots/en/executor-desktop/apps-detail.png)

> Chinese UI screenshots live in `docs/assets/screenshots/zh/`.

</details>

## 🏗️ Architecture

<p align="center">
  <img src="docs/assets/architecture-en.png" alt="AutoCodeFlow architecture" width="100%">
</p>

The **control plane** (admin-api + admin-web + PostgreSQL + Redis) owns every scheduling decision, state transition and audit record.
The **execution plane** (executor-node / executor-python / executor-desktop) is stateless: it registers, heartbeats, claims work and reports back.

<details>
<summary>Plain-text topology (no image and no diagram renderer needed)</summary>

```text
Browser / CLI / MCP / SDK
        │  REST + SSE
        ▼
┌──────────────────────────────────────────────┐
│ admin-api (NestJS, :3105)                    │
│  · scheduler: cron / fixed-rate / DAG / manual│
│  · callbacks → runs / log chunks / artifacts  │
│  · RBAC / API keys / audit / notifications    │
└───────┬──────────────────┬───────────────────┘
        │                  │
   PostgreSQL 16       Redis 7 + BullMQ
   (metadata/audit)    (queues / cache / coordination)
        ▲
        │ register / heartbeat / claim / callback (pull)
        │
┌───────┴────────────┬───────────────────┬──────────────────┐
│ executor-node      │ executor-python   │ executor-desktop │
│ JS / Shell tasks   │ Python tasks      │ desktop automation│
│ :8002              │ :8001 · uv        │ Electron tray app │
└────────────────────┴───────────────────┴──────────────────┘
        │ pull dependencies on demand
        ▼
 Private registries: npm (Verdaccio) · PyPI
```

</details>

Per-module breakdowns live in the [Atlas](docs/atlas/README.md) and [ADRs](docs/adr/README.md).

<a name="how-it-works"></a>

## ⚙️ How it works

This is an interaction contract, not just a topology diagram: every arrow below leaves a record you can open, and every stop is a policy you can change.

```mermaid
flowchart LR
    IN["admin-web · acf CLI · MCP server · SDK"] -->|"REST + SSE"| CP["Control plane · admin-api<br/>scheduler · queue · records · audit"]
    CP -->|"register / heartbeat / claim"| EX["Execution plane<br/>node · python · desktop"]
    EX -->|"status · logs · artifacts"| CP
    CP --> AG["Agent session<br/>reason, tool, observe"]
    AG -->|"tool call with side effects"| GATE{"Approval gate"}
    GATE -->|"grant"| AG
    GATE -->|"deny, or nobody answers"| CP
```

| Component | Owns | What you actually see |
|---|---|---|
| **Control plane** (`admin-api`, `admin-web`) | scheduling decisions, queueing and concurrency gates, run records, audit, approvals, notifications | task state, run timeline, streaming logs, the list of things waiting for a decision |
| **Execution plane** (`executor-node` / `-python` / `-desktop`) | claim work, install dependencies, execute, report status / logs / artifacts | executor online + heartbeat, load, affinity-tag hits, desktop screenshots |
| **Agent sessions** | multi-round reason → tool → observe, a tool allowlist per session kind, clarifications | each step's kind and cost, and a tool call parked at the approval gate |
| **Storage** | PostgreSQL as the fact source, Redis for queues, artifacts on disk | an **auditable timeline**: the run record is the fact, the console is a projection of it (created/start/end times; no step replay) |

**Interaction paths**

- **Submitting a run** — the API returns an execution id immediately; logs stream over SSE while the run is live, and history stays pageable afterwards (`fromLine`), so a refresh never means the logs are gone.
- **Claiming work** — executors pull; nothing inbound is exposed. A missed heartbeat marks the executor offline and the run is handled by the block / misfire policy instead of silently disappearing.
- **Tool calls with side effects** — the session parks at the approval gate and waits for a per-call grant or deny. No answer is not consent.
- **Transient model failure** — the session goes to `waiting_for=auto_resume` and is resumed **at most once per session** (a conditional write, one winner across replicas); past that it stays parked for a human `resume`. Not an unbounded retry loop.
- **Long sessions** — context folding leaves a ledger (turn, tokens before/after, how many messages were folded, whether it converged), so "what did the model see at turn N" stays answerable. Folding never rewrites the original steps.
- **SOP clarification loop** — a question from an executor agent opens its own `sop_review` session (`parentSessionId` keeps the causal chain) and resolves as an answer, a new SOP version, or an escalation to a human; `maxRounds` forces the escalation.

<details>
<summary>Expand: what one run goes through</summary>

```text
create task
  └─ scheduler decides (cron / webhook / manual / DAG gate / maintenance window)
      └─ enqueue with block + concurrency policy applied
          └─ executor claims — a conditional write, so exactly one wins
              └─ pull script / install private npm or PyPI deps
                  └─ execute; logs stream as chunks over SSE
                      └─ report status + exit code + artifacts
                          └─ notify (WeCom / DingTalk / Slack / SMTP)
                              └─ optional AI root-cause on failure
```

</details>

## ✨ Features

<details>
<summary>Expand the full capability matrix</summary>

| Area | Highlights |
|---|---|
| **Scheduling** | Cron (5-field + timezone), fixed rate, manual, inbound webhook, dependency DAG, maintenance windows |
| **Execution policy** | Timeout + warning ratio, max retries with retryable-error allowlist, concurrency gates / mutex groups, block & misfire strategies, executor affinity tags |
| **Fleet** | Node.js / Python / Electron executors; self-registration, heartbeat liveness, load-aware dispatch, multi-instance consistency (outbox + claim) |
| **Code delivery** | Inline Glue scripts (online editor, starter templates), Git repos, application zips; private npm/PyPI dependency install |
| **Observability** | SSE live logs, execution trends, scheduler latency, Prometheus metrics, trace IDs propagated admin → executor → callback (opt-in `OTEL_ENABLED`, spans in in-process `[trace]` logs — no OTLP export yet, see [deployment](docs/deployment.md)), Loki log aggregation |
| **Alerting** | WeCom, DingTalk, Slack webhooks, SMTP email; rules, silences, HMAC-signed webhooks |
| **Security** | Project-scoped RBAC, scoped API keys, TOTP 2FA, OIDC SSO, audit logs, two-person deploy approval, optional bubblewrap sandbox for Python tasks (secure overlay) |
| **AI** | OpenAI / Ollama / Qwen for failure root-cause analysis, schedule suggestions and app health checks; MCP server for agents |
| **Tooling** | `acf` CLI (74 subcommands), Node/Python SDKs, MCP server (63 tools), VitePress docs site |

</details>

## 🚀 Quick start

> Want to see it first? `./scripts/demo.sh` starts an isolated, seeded stack on non-default ports (it never touches `.env`) in ~1–3 minutes. The options below are for custom deployments.

### Option 1 — Docker Compose (recommended for a trial)

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow

cp .env.example .env
# Required: INITIAL_ADMIN_PASSWORD (>= 8 chars; weak values are rejected at boot)
#           POSTGRES_PASSWORD / JWT_SECRET / JWT_REFRESH_SECRET / EXECUTOR_SECRET
# For a local trial you also need: ALLOW_LOOPBACK_CORS=true
#   (compose defaults to NODE_ENV=production + localhost CORS origins, and the
#    production guard rejects loopback origins unless this is explicitly set —
#    without it admin-api exits at boot. Use your real domain in production.)
vim .env

docker compose up -d
docker compose ps          # every service should be healthy
```

Open **http://localhost** and sign in with the admin account from `.env`. Change the password right after the first login.

### Option 2 — One-command deployment (production)

`deploy.sh` supports **source mode** and **Docker mode** with an 8-stage pipeline:
preflight → config → dependencies → build → infrastructure → migration (auto backup) → start → verify.

```bash
sudo ./deploy.sh --mode source --env production --i-know-its-production   # production, source mode
./deploy.sh --mode docker --env staging --build                          # staging
./deploy.sh doctor                                                       # pre-flight diagnosis
./deploy.sh doctor --json                                                # machine-readable diagnosis
```

### Option 3 — Local development

```bash
make infra-up                                  # PostgreSQL + Redis
make install                                   # install all dependencies
cd apps/admin-api && npm run migration:run && cd ../..
make dev                                       # admin-api + admin-web + both executors
```

### Seed demo data

```bash
make demo-seed    # demo-* tasks, executions and SOPs (requires a running admin-api)
```

### Endpoints

| Service | URL | Notes |
|---|---|---|
| Admin console | http://localhost | admin-web behind nginx in production |
| API docs | http://localhost:3105/api/docs | Swagger / OpenAPI |
| Health | http://localhost:3105/api/health/live · `/api/health/ready` | liveness / readiness |
| Prometheus metrics | http://localhost:3105/api/metrics | JWT required; disable with `METRICS_PROMETHEUS_ENABLED=false` |
| npm registry | http://localhost/npm/ | Verdaccio |
| PyPI registry | http://localhost/pypi/ | self-hosted FastAPI registry |
| Executors | :8001 (python) · :8002 (node) | bound to 127.0.0.1 by default |

> Observability is opt-in via profiles: `docker compose --profile monitoring up -d`
> (Prometheus :9090 · Grafana :3000 · Alertmanager :9093 · Loki :3100), `--profile jaeger` (Jaeger collector/UI :16686 — the container starts, but the platform exports no spans yet),
> `--profile backup`, `--profile rustfs`, `--profile replica`.
>
> On tracing: with `OTEL_ENABLED=true` a W3C `traceparent` is propagated admin → executor → callback and the execution page shows the trace ID; spans are kept in in-process `[trace]` logs only (no `@opentelemetry/sdk-*`, no OTLP exporter), so the Jaeger UI stays empty until a `TracerProvider` is mounted and `OTEL_EXPORTER_OTLP_ENDPOINT` points at `jaeger:4317`. Current state and upgrade path: [deployment → OTEL / Jaeger](docs/deployment.md).

## 🛠️ Clients & integrations

### CLI (`acf`)

```bash
npm install -g @autocodeflow/cli

acf login --url http://localhost:3105 --user admin        # interactive login (TOTP supported)
acf task list                                             # list tasks
acf task trigger <taskId> --wait                          # trigger and wait for a terminal state
acf task logs <execId> --tail 200                         # fetch execution logs
acf executor list                                         # list executors
acf app deploy <appId> --executor <id>                    # deploy an app to an executor
```

For CI, inject credentials through `ACF_API_URL` / `ACF_TOKEN` (nothing is persisted).

**API keys work with `acf` directly** — same `Bearer` channel, no login step:

```bash
ACF_API_URL=http://localhost:3105 ACF_TOKEN=acf_... acf task list
```

The key's scope decides which subcommands work (`readonly` reads / `trigger` adds single-task triggers / `manage` adds the remaining writes). Two limits: `/api-keys`, `auth`, `users` and `config` are **JWT-only**, so `acf login` and `acf apikey …` return 401 with an API key; and an API key has no refresh token, so a 401 makes the CLI clear its **locally saved** session (a `ACF_TOKEN` injected through the environment is unaffected).

Full command map: [CLI reference](docs/atlas/05-interfaces/cli.md).

### SDKs

```bash
npm install @autocodeflow/sdk     # Node.js
pip install autoflow-sdk          # Python
```

Inside an **SDK task**, import `ctx` explicitly (Glue scripts use the system runtime and do not install requirements; use an application package or a dependency channel when you need the SDK):

```js
// Node.js — declare @autocodeflow/sdk in the task dependencies
const { TaskContext } = require('@autocodeflow/sdk');
const ctx = TaskContext.fromEnv();
async function main() {
  const res = await ctx.http.get('/api/tasks?pageSize=5');
  ctx.logger.info('tasks fetched', { meta: { count: res.list.length } });
  return ctx.success('done', { count: res.list.length });
}
main().catch((err) => { ctx.logger.error(err.message); process.exitCode = 1; });
```

```python
# Python — install autoflow-sdk
from autoflow_sdk import TaskContext
ctx = TaskContext.from_env()
rows = load_rows()                      # your business code
ctx.log.info("rows=%d", len(rows))
ctx.report_success(summary="etl done", duration_ms=412)
```

Capability matrix and known divergences: [SDK guide](docs/sdk-guide.md). Runnable examples: [examples/](examples/README.md).

### MCP server (AI agents)

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://localhost:3105",
        "AUTOCODEFLOW_API_TOKEN": "acf_<your-api-key>"
      }
    }
  }
}
```

`AUTOCODEFLOW_API_TOKEN` accepts **either an API key or a user JWT**:

- **API key (recommended for a long-lived server)** — admin web → **System → Settings → API Keys → New API Key**, pick `readonly` / `trigger` / `manage`, and copy the `acf_…` plaintext **once** (only its hash is stored). Keys never expire unless you set a validity; revocation applies on the next call. An API key is a strict subset of a JWT, but no MCP tool touches the credential/user/config endpoints, so it is enough here.
- **User JWT (needed for ADMIN-only tools)** — there is no "copy my token" button in the web UI; run `acf login` and read `token` (15 min) from `~/.config/acf-cli/config.json`. Add `AUTOCODEFLOW_API_REFRESH_TOKEN` (the `refreshToken` field, 30 days) so the server refreshes on 401 instead of needing a restart.

63 tools cover tasks, executions, executors, app deployments, SOPs, audit and approvals; permissions are enforced server-side from the API-key scope or the JWT role.
See [packages/mcp-server/README.md](packages/mcp-server/README.md) and the [MCP tools map](docs/atlas/05-interfaces/mcp-tools.md).

## 📦 Tech stack

| Layer | Technology |
|---|---|
| **Control plane** | NestJS · TypeORM · PostgreSQL 16 · Redis 7 · BullMQ |
| **Admin console** | React 19 · Vite · Ant Design · TypeScript · Recharts |
| **Executors** | Node.js 24 (Express) · Python 3.12 (FastAPI) · Electron |
| **Private registries** | Verdaccio (npm) · self-hosted FastAPI (PyPI) |
| **CLI / SDK / MCP** | Commander.js · axios / httpx · MCP SDK |
| **Observability** | Prometheus · Grafana · Loki · OpenTelemetry API (spans not exported yet) · Alertmanager |
| **Deployment** | Docker Compose · source mode (systemd + nginx) · multi-instance HA |

## 🗂️ Repository layout

```text
AutoCodeFlow/
├── apps/
│   ├── admin-api/            control plane (REST + SSE + scheduler + audit)
│   ├── admin-web/            admin console SPA
│   ├── executor-node/        Node.js executor (:8002)
│   ├── executor-python/      Python executor (:8001, uv multi-version)
│   ├── executor-desktop/     Electron desktop executor (tray resident)
│   ├── registry-npm/         private npm registry config (Verdaccio)
│   └── registry-pypi/        private PyPI registry (FastAPI)
├── packages/
│   ├── acf-cli/              the acf command line tool (@autocodeflow/cli)
│   ├── mcp-server/           MCP server for AI agents (63 tools)
│   ├── autocodeflow-node-sdk/ Node.js SDK (@autocodeflow/sdk)
│   ├── autoflow-sdk/         Python SDK (autoflow-sdk)
│   ├── autocodeflow-ai/      Python AI helper library (0.3.2, frozen in-repo)
│   ├── autocodeflow-db/      Python DB helper library (0.3.2, unpublished)
│   ├── autocodeflow-http/    Python HTTP helper library (0.3.2, frozen in-repo)
│   ├── autocodeflow-notify/  Python notify helper library (0.3.2, frozen in-repo)
│   ├── contract-fixtures/    shared client envelope & serialization fixtures
│   ├── executor-protocol/    executor protocol contract (zod + pydantic schemas)
│   └── docs-site/            VitePress documentation site
├── deploy/                   frp / gost / local deployment overlays & runbooks
├── design-system/            brand assets (fox mascot, hexagon tray mark, tokens)
├── docs/                     documentation (entry: docs/README.md) · media: docs/assets/
├── examples/                 8 runnable official examples
├── infra/                    reverse proxy, monitoring, infrastructure compose
├── scripts/                  build, verification, self-test and guard scripts
└── deploy.sh                 one-command deployment (source / docker)
```

Only repository-level files live at the root (README / LICENSE / CHANGELOG / CONTRIBUTING / SECURITY / deployment scripts and compose files).
Everything else belongs under [`docs/`](docs/README.md), and one-off reports under [`docs/archive/`](docs/archive/README.md) —
enforced by the `DOC-GOV` CI guard (`scripts/docs/check-docs.mjs`: dead links / orphan docs / root hygiene).

## 📚 Documentation

| Document | Description |
|---|---|
| [**Documentation hub**](docs/README.md) | **Start here** — every doc indexed by role |
| [Upgrading guide](docs/UPGRADING.md) | v1.15 → v2.3 migration matrix, breaking changes and rollback |
| [Roadmap](docs/ROADMAP.md) | Current focus, P0–P2 and explicit non-goals |
| [Quick start](docs/quickstart.md) | First scheduled task in five minutes |
| [Deployment guide](docs/deployment.md) | Requirements, environment variables, upgrade and rollback |
| [Operations manual](docs/operations.md) | Day-2 operations, backup/restore, scaling, troubleshooting |
| [Development guide](docs/development.md) | Local setup, tests, conventions |
| [SDK guide](docs/sdk-guide.md) | Node / Python SDK capability matrix and usage |
| [API reference](docs/api-reference.md) | REST contracts, auth, error codes |
| [Architecture atlas](docs/atlas/README.md) | Complete structural breakdown of the project |
| [Tutorials](docs/tutorials/index.md) | Five tutorials in production order |
| [ADRs](docs/adr/README.md) | Read before changing the architecture |
| [Observability](docs/observability/README.md) | Metrics, logs and alerting |
| [Support](SUPPORT.md) · [Security](SECURITY.md) | Where to ask, how to report a vulnerability |

## 🔒 Security

- **RBAC** — project-scoped roles (owner / developer / viewer), route-level guards enforced in CI (`check-route-authz-matrix`).
- **Credentials** — scoped API keys, per-execution callback tokens, executor shared-token rotation, TOTP 2FA, OIDC SSO.
- **Isolation** — optional bubblewrap sandbox for Python tasks (secure overlay: user namespaces, read-only root, private tmp) and a child-process env allowlist.
- **Network** — all outbound requests go through an SSRF guard with DNS pinning (private ranges denied by default, opt-in per integration).
- **Audit** — full operation audit trail, two-person approval for deployments, auditable configuration history (no step replay).
- **Supply chain** — dependency review log, secret scanning (gitleaks), multi-arch image build gate, release hygiene audit.

Please report vulnerabilities privately per [SECURITY.md](SECURITY.md) instead of opening a public issue.

## 🤝 Contributing

1. Fork the repository and create a branch: `git checkout -b feat/your-feature`
2. Commit using [Conventional Commits](https://www.conventionalcommits.org/)
3. Run the relevant tests (`npm run test:api` / `test:web` / `test:python` …)
4. Open a pull request and fill in the checklist (see [CONTRIBUTING.md](CONTRIBUTING.md))

CI covers admin-api, admin-web, all executors, both SDKs, the CLI, the MCP server, deployment scripts and documentation guards.

## 📄 License

Since v1.4.0 AutoCodeFlow uses **component-based licensing**:

| Component | License |
|---|---|
| **Platform core** (`apps/*` + `packages/docs-site`) | [AGPL-3.0-only](LICENSE) |
| **Client SDKs & tools** (CLI, Node/Python SDKs, MCP server) | MIT |
| **Executor protocol** (third-party executor integration) | MIT |

Versions up to v1.3.0 remain MIT.

## 🙏 Acknowledgments

[NestJS](https://nestjs.com/) · [React](https://react.dev/) · [Ant Design](https://ant.design/) ·
[TypeORM](https://typeorm.io/) · [BullMQ](https://docs.bullmq.io/) · [Electron](https://www.electronjs.org/) ·
[Vite](https://vite.dev/) · [FastAPI](https://fastapi.tiangolo.com/) · [Verdaccio](https://verdaccio.org/)

---

<p align="center"><sub>© 2026 LuluDeer · built with ❤️ in TypeScript &amp; Python</sub></p>


---

📖 **[查看中文版](README.md#chinese) | View Chinese Version**
