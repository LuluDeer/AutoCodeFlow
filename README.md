<h1 align="center">
  <img src="docs/assets/acf-fox-96.png" width="48" height="48" alt="" align="absmiddle">
  AutoCodeFlow
</h1>

<p align="center">
  <b>The open-source automation runtime</b><br/>
  <sub>Scripts, desktops and AI agents on one auditable scheduler</sub>
</p>

<p align="center">
  <a href="https://github.com/LuluDeer/AutoCodeFlow/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/LuluDeer/AutoCodeFlow/actions/workflows/ci.yml/badge.svg?branch=develop"></a>
  <a href="https://github.com/LuluDeer/AutoCodeFlow/actions/workflows/release.yml"><img alt="Release" src="https://github.com/LuluDeer/AutoCodeFlow/actions/workflows/release.yml/badge.svg"></a>
  <a href="https://github.com/LuluDeer/AutoCodeFlow/releases"><img alt="Version" src="https://img.shields.io/github/v/release/LuluDeer/AutoCodeFlow?display_name=tag&sort=semver"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg"></a>
  <a href="https://www.npmjs.com/package/@autocodeflow/sdk"><img alt="npm" src="https://img.shields.io/npm/v/@autocodeflow/sdk.svg"></a>
  <a href="https://pypi.org/project/autoflow-sdk/"><img alt="PyPI" src="https://img.shields.io/pypi/v/autoflow-sdk.svg"></a>
  <a href="https://luludeer.github.io/AutoCodeFlow/"><img alt="Docs" src="https://img.shields.io/badge/docs-GitHub%20Pages-2ea44f.svg"></a>
</p>

<p align="center">
  <a href="#chinese"><b>中文</b></a> ·
  <a href="#english"><b>English</b></a> ·
  <a href="docs/README.md">文档中心 / Docs hub</a> ·
  <a href="docs/quickstart.md">快速上手 / Quick start</a> ·
  <a href="docs/ROADMAP.md">路线图 / Roadmap</a> ·
  <a href="docs/deployment.md">部署指南 / Deployment</a>
</p>

---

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

<a name="chinese"></a>

# <img src="docs/assets/acf-fox-96.png" width="48" height="48" alt="" align="absmiddle"> AutoCodeFlow

<p align="center">
  <img src="docs/assets/banner-zh.png" alt="AutoCodeFlow — 开源的自动化执行运行时" width="100%">
</p>

**AutoCodeFlow 让 AI Agent 在真实桌面上动手，并留下可审计的行动证据。** 它是一个自托管的自动化执行运行时，由**业务人员、流程负责人与技术团队共用**：业务侧通过业务人员工作台把重复性工作写成 SOP 交给 Agent 执行，开发者 / 运维工程师则把定时脚本与 Agent 动作变得可观测、可核验，全部跑在用户自己的网络内。

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git && cd AutoCodeFlow && ./scripts/demo.sh
```

一条命令起一套隔离的本地栈（不动你的 `.env`），seed 演示任务与 SOP、触发一次运行并打印 UI 地址和管理员口令。首次构建镜像约 3–8 分钟。详见[快速上手](docs/quickstart.md) · [定位说明](docs/POSITIONING.md)。

## 是什么 / 还不是什么

| 现在是什么 | 现在还不是 |
|---|---|
| 脚本与桌面 GUI 动作的**调度器 + 执行器集群**，带日志、重试，以及基于落库时间戳的**可审计时间线** | 逐步**重放**引擎——时间线只映射创建/开始/结束时刻，不重建每一步操作 |
| **确定性的方案卡脚手架**：目标 + 周期经规则校验生成 SOP 草稿，验收条件为 `task_status=success` | **AI 自主规划器**——`buildPreview` 基于模板、不调用 LLM，不会自主设计方案 |
| 人工复核流程：**commit 只产生草稿，必须管理员发布**才生效 | Agent 自发布闭环——没有人工发布这一步，任何内容都不会上线 |
| **业务人员工作台**——业务人员把目标提交进 SOP 流水线的前台主线路径（独立的隔离桌面窗口 + 中台 `/workbench` 网页） | 成品级业务人员 SaaS——窗口与 URL 已落地，会话内能力仍在实现中 |
| 结构化 `[trace]` 日志，`traceparent` 贯穿 admin → 执行器 → 回调 | 现在就能用的 Jaeger 追踪界面——span 只在进程内，**OTLP 出站尚未实现** |

> 稳定的交给脚本，长尾的交给 Agent，所有动作可审计。业务人员工作台是把目标提交进 SOP 流水线的前台主线路径——窗口与 URL 已可用，会话内能力仍在实现中。

## 🧭 这是什么

AutoCodeFlow 是一个**自托管的自动化执行运行时**，把「散落在各台机器上的定时脚本、桌面操作和 AI Agent」收进同一张调度台：

- **定时脚本** — Cron / 固定频率 / Webhook / DAG，JS / Python / Shell；日志、重试、超时、并发闸、告警。
- **桌面自动化** — Windows / Linux 桌面执行器，GUI + 浏览器操作；适合没有 API 的内网系统与员工 PC。
- **Agent 执行面** — MCP Server 让 Claude / Cursor 直接创建、触发、排查任务；SOP 把「目标 + 验收」交给真实机器上的 Agent 执行，并留下证据。
- **跑在你的网里** — 执行器主动拉取任务（Pull），不需要对公网暴露入站端口；私有 npm / PyPI 依赖也能装。

## 🔍 先找到你要的入口

| 你要做的事 | 从这几篇开始 |
|---|---|
| 先在一台机器上把整套跑起来 | `./scripts/demo.sh` → [快速上手](docs/quickstart.md) |
| 部署到自己的服务器 | [部署指南](docs/deployment.md) → [运维手册](docs/operations.md) |
| 自动化一个没有 API 的内网系统 | [桌面执行器](docs/design/agent-and-deployment/07-executor-agent.md) → [执行器路线图](docs/design/agent-and-deployment/06-roadmap.md) |
| 让 Agent 真的把活干完 | [SOP 协议](docs/design/agent-and-deployment/04-sop-protocol.md) → [MCP 工具](docs/atlas/05-interfaces/mcp-tools.md) |
| 搞清楚一次执行是怎么被控住的 | [工作方式](#how-it-works-zh) → [安全策略](SECURITY.md) |
| 从自己的代码里接进来 | [CLI 用法](docs/atlas/05-interfaces/cli.md) → [SDK 指南](docs/sdk-guide.md) |

## ⚡ 一条命令跑起来

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh
```

脚本会生成随机口令、起一套**隔离的**本地栈（不碰你的 `.env`），seed 3 个 demo 任务 + 3 条 SOP，触发一次并等到 `SUCCESS`，最后打印 UI 地址与管理员口令。首次运行需要构建镜像（约 3–8 分钟，视网络），之后启动约 30 秒：

- UI：**http://localhost:8088**
- API 文档：http://127.0.0.1:3105/api/docs
- 停止：`./scripts/demo.sh --down`；重置：`./scripts/demo.sh --reset`

![一键 demo 启动后的 AutoCodeFlow 控制台仪表盘，展示预置演示任务、成功率指标与执行器状态](docs/assets/screenshots/zh/dashboard.png)

从模板创建 → 触发 → 产物（无需写代码）：

![从内置任务模板一键创建并触发后的执行详情页，展示实时日志与生成的产物文件](docs/assets/screenshots/zh/demo-template-run.png)

**任务模板** — 不写代码，直接实例化一个可运行任务：

![内置任务模板库页面，无需写代码即可一键实例化定时备份、健康巡检与 Webhook 探活任务](docs/assets/screenshots/zh/task-templates.png)

## 🖥️ 桌面 Agent 演示（Linux X11）

```bash
./scripts/demo-desktop-agent.sh   # 无需 Docker / LLM / API key
```

它跑通 **SOP → plan → GUI 动作 → 沙箱试跑 → acceptance → delivered**：控制流、闸门、`X11GuiDriver`、workspace 沙箱与验收都是生产代码。默认用脚本化 plan（无需 key）；设置 `ACF_LLM_API_KEY` / `ACF_LLM_BASE_URL` / `ACF_LLM_MODEL` 可换真实 OpenAI-compatible provider（已用 `deepseek-v4.1-flash-1017` 跑通）。只想过一遍 GUI 驱动可用 `./scripts/demo-desktop-gui.sh`。

无 Electron 的 **headless 执行器**：`./scripts/demo-headless-agent.mjs` 会注册一个执行器、把真实 SOP 指派给它，走 `AgentHost` → 中台 LLM relay → 沙箱试跑 → 验收 → `completed`（需先配好 AI provider）。

多模态：`/agent-collab/llm` 已支持 `text + image_url`。执行器默认把 GUI 截图作为 **inline `data:image/png;base64`** 附到下一轮（实测 provider 可直接识别真实截图，无需公网媒体 host）；超大图（>1.5MB）才回落到 `ACF_MEDIA_BASE_URL`。

截图诊断闭环：`./scripts/demo-desktop-agent-diagnose.sh` 先故意输入 `wrong-token`，真实模型看截图后清空并改成正确 token，最终 `delivered`（需 `ACF_LLM_*`）。

中台 ops Agent：`node scripts/demo-ops-agent.mjs`——真实模型在 `ops_watch` 会话里调 `get_execution_stats`/`list_executions`/`get_execution_logs`，对 demo 任务给出可读结论（需 AI provider）。

![桌面 Agent 在 Linux X11 会话中执行 SOP 的演示界面，展示 GUI 操作、沙箱试跑与验收闭环](docs/assets/screenshots/zh/desktop-agent-sop.png)

## 🎯 三种用法

| 你想做的事 | 用什么 | 从哪里开始 |
|---|---|---|
| 把散落的 crontab 收成可观测的任务 | 定时脚本 + 执行器 | 任务 → 新建（或任务模板） |
| 操作没有 API 的内网/桌面系统 | 桌面执行器 + GUI/浏览器 | 执行器 → 安装向导 |
| 让 AI Agent 真正“动手” | MCP Server + SOP | `acf` CLI / MCP / SOP 页面 |

## 🆚 为什么不是……

| 方案 | 它擅长 | 它不覆盖 |
|---|---|---|
| crontab / systemd timer | 单机定时 | 多机、日志、重试、审计、桌面 |
| XXL-JOB / Kestra | 服务端脚本编排 | 桌面 GUI、浏览器、AI Agent |
| n8n / Dify | SaaS / API 工作流 | 自托管执行器、桌面、私服依赖 |
| UiPath / 影刀 | 商业 RPA | 开源、自托管、代码优先、脚本调度 |
| **AutoCodeFlow** | 脚本 + 桌面 + Agent 同一张调度台 | 不是大数据引擎，也不是托管 SaaS |

## 🧑‍💻 适合谁 / 不适合谁

**适合**：业务人员与流程负责人（用工作台把重复性工作写成 SOP、交给 Agent 执行），以及能自己跑 Docker、有内网机器或员工桌面、需要日志/审计/自托管的开发者与运维。
**不适合**：想要开箱即用的托管 SaaS、需要 Spark/Flink 级数据编排、完全不想碰命令行的团队。

> 桌面 GUI 能力现状：Linux X11/XWayland 已真机验收；Windows GUI 为 beta（focus/click/type/screenshot + 应用白名单）；macOS 仅侦察。详见 [执行器 Agent 路线图](docs/design/agent-and-deployment/06-roadmap.md)。

> **Status**：当前平台版本为 **v2.4.0**（2026-12-04 发布）；桌面执行器独立发版（`desktop-v1.12.2`，2026-12-04，保留 GitHub Latest 以支持桌面端自动更新）。self-hosted first——2.x 内 API 仍可能变化，生产使用请钉 release tag。 · **最后核对**：2026-12-04

## 🖼️ 界面一览

<details>
<summary>展开全部截图（中台 + 执行器）</summary>

> 中台与执行器截图拍摄于 2026-12-04（v2.4.0，真栈 + `npm run demo:seed` 演示数据），侧边栏即当前的 IA-v2（工作台 / 执行中心 / SOP 与模板 / 资源 / 系统）。桌面端「配置向导 / 状态监控」同为 2026-12-04 重拍，历史与应用两页沿用 2026-11-23 的本地台账截图（临时实例没有本机历史）。
> 重拍：`node scripts/capture-docs-screenshots.mjs --password <admin 密码>`（中台 12 页 × 中英）；`node scripts/capture-desktop-screenshots.mjs --secret <EXECUTOR_SECRET>`（桌面端，需先 `cd apps/executor-desktop && npm run build`），见 [scripts 台账](docs/atlas/06-infra/scripts.md)。

### 中台（admin-web）

> **狐狸是产品吉祥物**：它标记「这就是我们的产品」——侧边栏标志位、登录页、404、空态，以及上面的首图。
> 六边形标志没有消失：它仍是**状态语汇**，留在执行器托盘图标与架构图里。
> 两套形象、同一套色板，理由见 [design-system/brand/README.md](design-system/brand/README.md) §4。

**控制台** — 任务总量、成功率、执行趋势、调度延迟与执行器资源。

![AutoCodeFlow 管理台控制台页面，展示任务总量、成功率、执行趋势、调度延迟与执行器资源](docs/assets/screenshots/zh/dashboard.png)

**任务调度** — Cron / 固定频率 / 手动任务，状态、下次执行与运行时一目了然。

![任务调度列表页面，展示 Cron、固定频率与手动任务的状态、下次执行时间与运行时](docs/assets/screenshots/zh/tasks.png)

**执行记录** — 全量执行历史，可按状态、执行器与时间窗口过滤。

![执行记录列表页面，支持按状态、执行器与时间窗口筛选历史运行](docs/assets/screenshots/zh/executions.png)

**执行详情** — 执行日志、时间线、重试链、参数与产物。

![执行详情页面，展示实时日志流、执行时间线、重试链、触发参数与可下载产物](docs/assets/screenshots/zh/execution-detail.png)

**执行器** — 在线状态、CPU / 内存 / 磁盘、心跳与任务并发。

![执行器集群列表页面，展示各节点在线状态、CPU、内存、磁盘、心跳与任务并发数](docs/assets/screenshots/zh/executors.png)

**执行器详情** — 资源趋势、成功率与令牌轮换。

![执行器详情页面，展示资源使用趋势、成功率统计与令牌轮换操作](docs/assets/screenshots/zh/executor-detail.png)

**任务详情** — Glue 脚本、依赖 DAG、执行记录、版本历史与回滚。

![任务详情页面，展示 Glue 脚本、依赖 DAG、执行记录、版本历史与一键回滚](docs/assets/screenshots/zh/task-detail.png)

**应用管理** — 应用版本、部署状态与批量升级。

![应用管理页面，展示应用版本、部署状态与批量升级操作](docs/assets/screenshots/zh/applications.png)

**SOP 管理** — 声明式目标契约、能力域边界、不可变版本与 Agent 指派追踪。

![SOP 管理页面，展示已发布的标准作业程序、能力域、不可变版本与 Agent 指派状态](docs/assets/screenshots/zh/sops.png)

**审计日志** — 任务、部署、凭据与审批的全量操作留痕与筛选检索。

![审计日志页面，展示任务、部署、凭据与审批全量操作记录及筛选条件](docs/assets/screenshots/zh/audit.png)

### 执行器（executor-desktop）

Electron 桌面执行器：装在任何一台机器上，常驻系统托盘，自动注册上线并接收调度任务。

**连接向导** — 5 步完成连接、本机信息、下载源与确认。

![桌面执行器五步连接向导界面，引导完成 Admin API 地址、本机信息与下载源配置](docs/assets/screenshots/zh/executor-desktop/wizard.png)

**状态监控** — 在线状态、心跳、实时运行日志与最近失败。

![桌面执行器状态监控界面，展示在线心跳、实时运行日志与最近失败记录](docs/assets/screenshots/zh/executor-desktop/status-live.png)

**执行历史** — 按任务分组的运行记录，失败原因直接可见。

![桌面执行器执行历史界面，按任务分组展示历史运行状态与失败原因](docs/assets/screenshots/zh/executor-desktop/history.png)

**本地应用** — 已部署应用、多版本并存与卸载。

![桌面执行器本地应用管理界面，展示已部署应用版本、运行状态与卸载入口](docs/assets/screenshots/zh/executor-desktop/apps-detail.png)

> 英文界面截图见 [English](README.md#english) 章节（`docs/assets/screenshots/en/`）。

</details>

## 🏗️ 系统架构

<p align="center">
  <img src="docs/assets/architecture-zh.png" alt="AutoCodeFlow 系统架构图" width="100%">
</p>

**控制面**（admin-api + admin-web + PostgreSQL + Redis）持有全部调度决策、状态与审计；
**执行面**（executor-node / executor-python / executor-desktop）无状态，主动注册、心跳、领任务、回调。

<details>
<summary>纯文本结构（不加载图片、不依赖图形渲染）</summary>

```text
浏览器 / CLI / MCP / SDK
        │  REST + SSE
        ▼
┌──────────────────────────────────────────────┐
│ admin-api (NestJS, :3105)                    │
│  · 调度器：Cron / fixed-rate / DAG / 手动     │
│  · 回调接收 → 执行记录 / 日志分片 / 产物       │
│  · RBAC / API Key / 审计 / 通知分发           │
└───────┬──────────────────┬───────────────────┘
        │                  │
   PostgreSQL 16       Redis 7 + BullMQ
   （元数据/审计）      （队列/缓存/多实例协调）
        ▲
        │ 注册 / 心跳 / 领任务 / 回调（Pull）
        │
┌───────┴────────────┬───────────────────┬──────────────────┐
│ executor-node      │ executor-python   │ executor-desktop │
│ JS / Shell 任务    │ Python 任务       │ 桌面 / 本地自动化 │
│ :8002              │ :8001 · uv 多版本 │ Electron 托盘常驻 │
└────────────────────┴───────────────────┴──────────────────┘
        │ 按需拉取依赖
        ▼
 私有仓库：npm (Verdaccio) · PyPI
```

</details>

细化到每个模块的拆解见 [架构图谱（Atlas）](docs/atlas/README.md) 与 [ADR](docs/adr/README.md)。

<a name="how-it-works-zh"></a>

## ⚙️ 工作方式

这张图是交互契约，不只是拓扑：下面每条箭头都会留下一条你能打开的记录，每个停点都是一项你能改的策略。

```mermaid
flowchart LR
    IN["admin-web · acf CLI · MCP Server · SDK"] -->|"REST + SSE"| CP["控制面<br/>admin-api<br/>调度 · 队列<br/>记录 · 审计"]
    CP -->|"注册 / 心跳 / 领任务"| EX["执行面<br/>node · python · desktop"]
    EX -->|"状态 · 日志 · 产物"| CP
    CP --> AG["Agent 会话<br/>推理 → 工具 → 观察"]
    AG -->|"有副作用的工具调用"| GATE{"审批门"}
    GATE -->|"grant"| AG
    GATE -->|"deny 或无人处理"| CP
```

| 组件 | 负责什么 | 你在界面上实际看到什么 |
|---|---|---|
| **控制面**（`admin-api`、`admin-web`） | 调度决策、入队与并发闸、执行记录、审计、审批、通知 | 任务状态、执行时间线、实时日志、等你处理的那一列 |
| **执行面**（`executor-node` / `-python` / `-desktop`） | 领任务、装依赖、真正执行、回报状态/日志/产物 | 执行器在线与心跳、负载、亲和标签命中、桌面截图 |
| **Agent 会话** | 多轮「推理 → 工具 → 观察」，按会话类型限定工具清单，处理澄清 | 每一步的类型和成本，以及卡在审批门的工具调用 |
| **存储** | PostgreSQL 是事实源，Redis 承载队列，产物落盘 | 可回放的时间线：执行记录是事实，界面只是它的投影 |

**交互路径**

- **提交一次执行** — 接口立即返回执行 id，运行期日志经 SSE 流式推送；事后仍可按 `fromLine` 分页补齐，刷新页面不等于日志消失。
- **领取任务** — 执行器主动拉取，不开放入站端口。心跳超时会判定离线，任务按阻塞 / misfire 策略处置，不会静默消失。
- **有副作用的工具调用** — 会话停在审批门，逐次 grant 或 deny；没人回答不等于放行。
- **模型瞬时失败** — 会话进入 `waiting_for=auto_resume`，**每个会话最多自动补一次**（条件写，多副本下只有一个赢家）；再失败就停在原处等人 `resume`，不是无限重试。
- **长会话** — 上下文折叠留账本（第几轮、折叠前后 token、折掉几条、是否收敛），「第 N 轮模型看到了什么」始终答得出来；折叠不改写原始 step。
- **SOP 澄清循环** — 执行器 Agent 提问会另开 `sop_review` 会话（`parentSessionId` 保住因果链），处置只有三种：直接答复 / 修订发新版本 / 升级人工；到 `maxRounds` 强制升级。

<details>
<summary>展开：一次任务从创建到通知经过什么</summary>

```text
创建任务
  └─ 调度器判定（Cron / Webhook / 手动 / DAG 前置 / 维护窗口）
      └─ 按阻塞与并发策略入队
          └─ 执行器领取 —— 领取是条件写，只会有一个赢家
              └─ 拉取脚本 / 安装私有 npm、PyPI 依赖
                  └─ 执行；日志按分片经 SSE 流出
                      └─ 回报状态 + 退出码 + 产物
                          └─ 通知（企业微信 / 钉钉 / Slack / SMTP）
                              └─ 失败时可叠加 AI 根因分析
```

</details>

## ✨ 核心能力

<details>
<summary>展开完整能力矩阵</summary>

| 能力 | 说明 |
|---|---|
| **调度** | Cron（5 段表达式 + 时区）、固定频率、手动触发、Webhook 入站、任务依赖 DAG、维护窗口 |
| **执行策略** | 超时与超时预警、最大重试与可重试错误白名单、并发闸/互斥组、阻塞策略、misfire 策略、执行器亲和/反亲和标签 |
| **多执行器** | Node.js / Python / Electron 桌面三类执行器；自动注册、心跳保活、负载感知分发、多实例一致性（outbox + claim） |
| **脚本形态** | 内置 Glue 脚本（在线编辑器、起步模板）、Git 仓库、应用 zip 包；私有 npm/PyPI 依赖安装 |
| **可观测** | SSE 实时日志、执行趋势与成功率、调度延迟、Prometheus 指标、traceId 全链贯穿（可选 `OTEL_ENABLED`，span 只在进程内 `[trace]` 日志输出，**尚未 OTLP 出站**，见[部署指南](docs/deployment.md)）、Loki 日志聚合 |
| **告警通知** | 企业微信、钉钉、Slack Webhook、SMTP 邮件；规则、静默期、HMAC 签名校验 |
| **安全** | RBAC（项目级角色）、作用域 API Key、TOTP 双因子、OIDC SSO、审计日志、部署第二人审批、Python 任务可选 bubblewrap 沙箱（secure overlay） |
| **AI** | OpenAI / Ollama / Qwen：失败根因分析、调度建议、应用健康分析；MCP Server 让 Agent 直接管理任务 |
| **交付** | `acf` CLI（74 个子命令）、Node/Python 双 SDK、MCP Server（63 个工具）、VitePress 文档站 |

</details>

## 🚀 快速开始

> 想先看效果？`./scripts/demo.sh` 会在隔离端口起一套带 seed 的本地栈（不碰 `.env`），约 1–3 分钟；下面是自定义配置的路径。

### 方式一：Docker Compose（推荐试跑）

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow

cp .env.example .env
# 必改：INITIAL_ADMIN_PASSWORD（>= 8 位，弱口令会被启动校验拒绝）
#      POSTGRES_PASSWORD / JWT_SECRET / JWT_REFRESH_SECRET / EXECUTOR_SECRET
# 本地试跑还需要：ALLOW_LOOPBACK_CORS=true
#   （compose 默认 NODE_ENV=production + localhost 的 CORS 来源，生产守卫会拒绝
#    loopback 来源，除非显式设置——不设则 admin-api 启动即退出。生产请用真实域名。）
vim .env

docker compose up -d
docker compose ps          # 全部 healthy 即启动完成
```

打开 **http://localhost**，用 `.env` 中的管理员账号登录。首次登录后请立即修改密码。

### 方式二：一键部署脚本（生产）

`deploy.sh` 支持**源码模式**与 **Docker 模式**，8 阶段流水线：
预检 → 配置 → 依赖 → 构建 → 基础设施 → 迁移（自动备份）→ 启动 → 验证。

```bash
sudo ./deploy.sh --mode source --env production --i-know-its-production   # 生产源码部署
./deploy.sh --mode docker --env staging --build                          # 试跑环境
./deploy.sh doctor                                                       # 部署前体检
./deploy.sh doctor --json                                                # 结构化体检（Agent 可用）
```

### 方式三：本地开发

```bash
make infra-up                                  # 仅启动 PostgreSQL + Redis
make install                                   # 安装全部依赖
cd apps/admin-api && npm run migration:run && cd ../..
make dev                                       # admin-api + admin-web + 两个执行器
```

### 造一套演示数据

```bash
make demo-seed    # 注入 demo- 前缀的任务、执行记录与 SOP（需 admin-api 已启动）
```

### 访问地址

| 服务 | 地址 | 说明 |
|---|---|---|
| 管理后台 | http://localhost | admin-web（生产由 nginx 托管） |
| API 文档 | http://localhost:3105/api/docs | Swagger / OpenAPI |
| 健康检查 | http://localhost:3105/api/health/live · `/api/health/ready` | 存活 / 就绪 |
| Prometheus 指标 | http://localhost:3105/api/metrics | 需 JWT；可用 `METRICS_PROMETHEUS_ENABLED=false` 关闭 |
| npm 私有仓库 | http://localhost/npm/ | Verdaccio |
| PyPI 私有仓库 | http://localhost/pypi/ | 自建 FastAPI 私服 |
| 执行器 | :8001（python）· :8002（node） | 默认仅绑定 127.0.0.1 |

> 监控栈为可选 profile：`docker compose --profile monitoring up -d`
> （Prometheus :9090 · Grafana :3000 · Alertmanager :9093 · Loki :3100）；Jaeger collector/UI `--profile jaeger`（:16686，容器可起，但**平台 span 尚未出站**）；
> 备份 `--profile backup`；对象存储（RustFS，S3 兼容）`--profile rustfs`；数据库副本 `--profile replica`。
>
> 追踪口径：`OTEL_ENABLED=true` 时 W3C `traceparent` 在 admin → 执行器 → 回调间贯穿、执行详情页展示 traceId；span 只在 admin-api 进程内以 `[trace]` 结构化日志输出（代码里只有 `@opentelemetry/api`，**无 `sdk-*`/exporter**），所以 Jaeger UI 暂时是空的——挂上 `TracerProvider` 并把 `OTEL_EXPORTER_OTLP_ENDPOINT` 指到 `jaeger:4317` 后才有数据。现状与升级路径见[部署指南·OTEL / Jaeger](docs/deployment.md)。

## 🛠️ 客户端与集成

### CLI（`acf`）

```bash
npm install -g @autocodeflow/cli

acf login --url http://localhost:3105 --user admin        # 交互式登录（支持 TOTP）
acf task list                                             # 任务列表
acf task trigger <taskId> --wait                          # 触发并等待终态（失败退出码 1）
acf task logs <execId> --tail 200                         # 拉取执行日志
acf executor list                                         # 执行器列表
acf app deploy <appId> --executor <id>                    # 部署应用到执行器
```

CI 场景推荐用环境变量注入凭证（不落盘）：`ACF_API_URL` / `ACF_TOKEN`。

**API Key 也能直接给 `acf` 用**——同一套 `Bearer` 通道，无需先登录：

```bash
ACF_API_URL=http://localhost:3105 ACF_TOKEN=acf_... acf task list
```

scope 决定能跑哪些子命令（`readonly` 只读 / `trigger` +单任务触发 / `manage` +其余写面）。两条边界：`/api-keys`、`auth`、`users`、`config` 是 **JWT-only 面**，所以 `acf login` / `acf apikey …` 用 API Key 会 401；且纯 API Key 没有 refresh token，401 时 CLI 会清掉**本地已保存**的登录态（env 注入的 `ACF_TOKEN` 不受影响）。

完整命令地图见 [CLI 命令地图](docs/atlas/05-interfaces/cli.md)。

### SDK

```bash
npm install @autocodeflow/sdk     # Node.js
pip install autoflow-sdk          # Python
```

在 **SDK 任务**里显式引入 `ctx`（Glue 脚本走系统运行时、不安装 requirements；需要 SDK 时用应用包或依赖渠道）：

```js
// Node.js —— 需在任务依赖里声明 @autocodeflow/sdk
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
# Python —— 需安装 autoflow-sdk
from autoflow_sdk import TaskContext
ctx = TaskContext.from_env()
rows = load_rows()                      # 你的业务代码
ctx.log.info("rows=%d", len(rows))
ctx.report_success(summary="etl done", duration_ms=412)
```

能力对照与差异裁定见 [SDK 指南](docs/sdk-guide.md)，可运行示例见 [examples/](examples/README.md)。

### MCP Server（AI Agent 集成）

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://localhost:3105",
        "AUTOCODEFLOW_API_TOKEN": "acf_<你的 API Key>"
      }
    }
  }
}
```

`AUTOCODEFLOW_API_TOKEN` **既接受 API Key，也接受用户 JWT**：

- **API Key（常驻 MCP 推荐）**——中台「系统 → 系统设置 → API Keys → 新建」，选 `readonly` / `trigger` / `manage`，弹窗里的 `acf_…` 明文**只显示一次**（服务端只存哈希）。可设有效期或永不过期，吊销下一次调用即生效。它是 JWT 的真子集，但 MCP 的 63 个工具都不碰凭证/用户/系统配置端点，所以够用。
- **用户 JWT（只有它能用 ADMIN-only 工具）**——中台前端没有「复制我的 token」入口，用 `acf login` 后从 `~/.config/acf-cli/config.json` 取 `token`（15 分钟）；再配 `AUTOCODEFLOW_API_REFRESH_TOKEN`（同文件的 `refreshToken`，30 天）才能在 401 时自动续期，否则每 15 分钟要重启进程换新 token。

63 个工具覆盖任务、执行、执行器、应用部署、SOP、审计与审批；权限由 **API Key scope 或 JWT 角色**在服务端强制。
详见 [packages/mcp-server/README.md](packages/mcp-server/README.md) 与 [MCP 工具地图](docs/atlas/05-interfaces/mcp-tools.md)。

## 📦 技术栈

| 层 | 技术 |
|---|---|
| **控制面** | NestJS · TypeORM · PostgreSQL 16 · Redis 7 · BullMQ |
| **管理台** | React 19 · Vite · Ant Design · TypeScript · Recharts |
| **执行器** | Node.js 24（Express）· Python 3.12（FastAPI）· Electron |
| **私有仓库** | Verdaccio（npm）· 自建 FastAPI（PyPI） |
| **CLI / SDK / MCP** | Commander.js · axios / httpx · MCP SDK |
| **可观测** | Prometheus · Grafana · Loki · OpenTelemetry API（span 未出站）· Alertmanager |
| **部署** | Docker Compose · 源码模式（systemd + nginx）· 多实例 HA |

## 🗂️ 仓库结构

```text
AutoCodeFlow/
├── apps/
│   ├── admin-api/            控制面后端（REST + SSE + 调度 + 审计）
│   ├── admin-web/            管理台 SPA
│   ├── executor-node/        Node.js 执行器（:8002）
│   ├── executor-python/      Python 执行器（:8001，uv 多版本）
│   ├── executor-desktop/     Electron 桌面执行器（托盘常驻）
│   ├── registry-npm/         私有 npm 仓库（Verdaccio 配置）
│   └── registry-pypi/        私有 PyPI 仓库（FastAPI）
├── packages/
│   ├── acf-cli/              acf 命令行工具（@autocodeflow/cli）
│   ├── mcp-server/           MCP Server（AI Agent 集成，63 个工具）
│   ├── autocodeflow-node-sdk/ Node.js SDK（@autocodeflow/sdk）
│   ├── autoflow-sdk/         Python SDK（autoflow-sdk）
│   ├── autocodeflow-ai/      Python AI 辅助库（0.3.2，仓内冻结）
│   ├── autocodeflow-db/      Python 数据库辅助库（0.3.2，暂未发公共 PyPI）
│   ├── autocodeflow-http/    Python HTTP 辅助库（0.3.2，仓内冻结）
│   ├── autocodeflow-notify/  Python 通知辅助库（0.3.2，仓内冻结）
│   ├── contract-fixtures/    四端共享响应信封与序列化契约向量
│   ├── executor-protocol/    执行器协议契约（zod + pydantic 双生成）
│   └── docs-site/            VitePress 文档站
├── deploy/                   frp / gost / 单机部署叠加配置与指南
├── design-system/            品牌资产（狐狸形象、六边形托盘、设计令牌）
├── docs/                     文档（入口：docs/README.md）· 展示图：docs/assets/
├── examples/                 8 组可运行的官方示例
├── infra/                    反向代理、监控、基础设施 compose
├── scripts/                  构建、校验、自检与守卫脚本
└── deploy.sh                 一键部署（源码 / Docker 双模）
```

根目录只放仓库级文件（README / LICENSE / CHANGELOG / CONTRIBUTING / SECURITY / 部署脚本与 compose），
其余文档一律进 [`docs/`](docs/README.md)，一次性报告进 [`docs/archive/`](docs/archive/README.md)——
由 CI 的 `DOC-GOV` 守卫（`scripts/docs/check-docs.mjs`：死链 / 孤儿文档 / 根目录洁癖）强制执行。

## 📚 文档

| 文档 | 说明 |
|---|---|
| [**文档中心**](docs/README.md) | **从这里开始**——按角色索引全部文档 |
| [升级指南](docs/UPGRADING.md) | v1.15 → v2.3 迁移矩阵、破坏性变更与回滚 |
| [路线图](docs/ROADMAP.md) | 当前重点、P0–P2 与明确不做清单 |
| [快速上手](docs/quickstart.md) | 5 分钟跑通第一条定时任务 |
| [部署指南](docs/deployment.md) | 系统要求、环境变量、升级与回滚 |
| [运维手册](docs/operations.md) | 日常运维、备份恢复、扩容、故障排查 |
| [开发指南](docs/development.md) | 本地开发、测试、代码规范 |
| [SDK 指南](docs/sdk-guide.md) | Node / Python 双 SDK 能力矩阵与用法 |
| [API 参考](docs/api-reference.md) | REST 端点契约、认证、错误码 |
| [架构图谱](docs/atlas/README.md) | 全项目结构 / 功能 / 关系彻底拆解 |
| [教程](docs/tutorials/index.md) | 按真实上线顺序编排的五篇教程 |
| [架构决策记录](docs/adr/README.md) | 改架构前必读的 ADR |
| [可观测性](docs/observability/README.md) | 指标、日志与告警配置 |
| [获取帮助](SUPPORT.md) · [安全策略](SECURITY.md) | 去哪提问、如何报告漏洞 |

## 🔒 安全

- **RBAC** — 项目级角色（owner / developer / viewer），路由级门控与 CI 守卫（`check-route-authz-matrix`）。
- **凭证** — 作用域 API Key、per-execution 回调令牌、执行器共享令牌轮换、TOTP 双因子、OIDC SSO。
- **隔离** — Python 任务可选 bubblewrap 沙箱（secure overlay：用户命名空间 + 只读根 + PrivateTmp）；子进程环境变量白名单。
- **网络** — 出站请求统一 SSRF 守卫 + DNS pin（私网默认拒绝，按集成按需开启）。
- **审计** — 全量操作审计日志、部署第二人审批、可回溯的配置历史。
- **供应链** — 依赖审计日志、密钥扫描（gitleaks）、镜像多架构构建闸、发布卫生审计。

安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告，不要开公开 issue。

## 🤝 贡献

1. Fork 本仓库并创建分支：`git checkout -b feat/your-feature`
2. 遵循 [Conventional Commits](https://www.conventionalcommits.org/) 提交
3. 跑对应测试（`npm run test:api` / `test:web` / `test:python` …）
4. 提交 PR 并填写检查清单（见 [CONTRIBUTING.md](CONTRIBUTING.md)）

CI 覆盖 admin-api、admin-web、三类执行器、双 SDK、CLI、MCP Server、部署脚本与文档守卫。

## 📄 许可证

AutoCodeFlow 自 v1.4.0 起采用**分组件许可**：

| 组件 | 许可证 |
|---|---|
| **平台核心**（`apps/*` + `packages/docs-site`） | [AGPL-3.0-only](LICENSE) |
| **客户端 SDK 与工具**（CLI、Node/Python SDK、MCP Server） | MIT |
| **执行器协议**（第三方执行器集成） | MIT |

v1.3.0 及更早版本继续以 MIT 提供。

## 🙏 致谢

[NestJS](https://nestjs.com/) · [React](https://react.dev/) · [Ant Design](https://ant.design/) ·
[TypeORM](https://typeorm.io/) · [BullMQ](https://docs.bullmq.io/) · [Electron](https://www.electronjs.org/) ·
[Vite](https://vite.dev/) · [FastAPI](https://fastapi.tiangolo.com/) · [Verdaccio](https://verdaccio.org/)

---

<p align="center"><sub>© 2026 LuluDeer · 用 ❤️ 与 TypeScript / Python 构建</sub></p>
