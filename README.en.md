<a name="english"></a>

# <img src="docs/assets/acf-fox-96.png" width="48" height="48" alt="" align="absmiddle"> AutoCodeFlow

<p align="center">
  <img src="docs/assets/banner-en.png" alt="AutoCodeFlow — the self-hosted automation platform" width="100%">
</p>

**AutoCodeFlow is a self-hosted automation platform, with a digital-employee layer on top.** Scheduled scripts, desktop executors, SOPs and governed AI employees share one execution and audit core. Ops and developers keep their scheduler; business users get a workbench for goal-to-evidence SOP work today, and for granted employees in the preview layer. All of it runs inside your own network.

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git && cd AutoCodeFlow && ./scripts/demo.sh
```

One command starts an isolated local stack (own `.env` untouched), seeds demo tasks and SOPs, triggers a run and prints the UI URL and admin password. First run builds images (~3–8 min). Details: [quickstart](docs/quickstart.md) · [positioning brief](docs/POSITIONING.md).

## Two layers, one runtime

| Layer | What it does | Status |
|---|---|---|
| **Automation scheduling core** | Cron / webhook / DAG scripts, Node / Python / desktop executors, SOPs, MCP, artifacts, audit | **Stable — v2.5.0** |
| **Digital-employee layer** | Employee + versions, per-user grants, quotas, private/team memory, employee web workbench, evaluation audit | **Preview — Phase 0/1** (control plane + web; client-side not shipped) |

Start with the automation core if you need scheduled scripts, desktop automation or SOP execution today. The employee layer is the upgrade path: it turns the same runtime into governed AI workers, without giving up the scheduler, logs or audit trail underneath.

## What it is / What it is not

| It is (today) | It is not (yet) |
|---|---|
| A scheduler + executor fleet for scripts and desktop GUI actions, with logs, retries and an **auditable timeline** built from stored run timestamps | A step-by-step **replay** engine — the timeline maps created/start/end times, it does not reconstruct individual steps |
| A **deterministic plan-card scaffold** and SOP pipeline: commit creates a draft an admin must publish before it goes live | An **AI planner** that autonomously designs an approach; nothing reaches production without a human publish step |
| A **business-user workbench (partial)**: the desktop window and `/workbench` let process owners submit goals, review deterministic plan cards and follow sessions; the direct session → SOP-assignment link is not wired yet | A finished standalone business cockpit — goal-to-evidence still routes through SOP publish/assign |
| A **digital-employee layer (preview)**: employee + immutable versions, per-user grants that only narrow, typed quotas, private/team memory and a web workbench | A finished **client-side** digital employee — device binding, personal-node auto-registration, local capability grants and a native client employee list are not shipped |
| **Governed delegation (preview)** — expiry/revocation, batch grant/revoke, offboarding, and team memory promoted under admin approval | “The employee can do anything” — employee chat is read-only plus `notify.send`; arbitrary local desktop capability is still pending |
| Structured `[trace]` logs with W3C `traceparent` propagated admin → executor → callback | A Jaeger-backed trace UI today — spans stay in-process; **OTLP export is planned**, not wired |

> The scheduling platform is the stable base: scripts, desktops, SOPs and audit already work today. The employee layer is an additive product on the same runtime — not a replacement for the base, and not yet a client-side employee.

## 🧭 What it is

AutoCodeFlow has one execution and audit core, with two product layers on top:

- **Automation scheduling core (stable)** — cron / fixed rate / webhook / DAG, JS / Python / Shell; logs, retries, timeouts, concurrency gates and alerts; Windows/Linux desktop executors for internal systems; SOPs for goal + acceptance execution; MCP server, CLI and SDK entry points for agents and code.
- **Business workbench (partial)** — the central `/workbench` and the isolated desktop window: submit goals, review deterministic plan cards and follow sessions and approvals; the direct session → SOP-assignment link is still being wired.
- **Digital-employee layer (preview)** — employee + immutable published versions (role/persona, capability set, memory and approval policy); per-user grants that only narrow; typed quotas (daily runs / monthly runs / max active); private memory plus admin-approved team memory; cron triggers, usage stats and per-call evaluation audit.
- **Employee workbench (preview)** — **My employees**, discover/apply/cancel access, employee chat, private memory drawer, favourites and pending approvals. Business users never touch Cron expressions, UUIDs or glue scripts.
- **Governed delegation (preview)** — batch grant and revoke, expiry, one-action offboarding (revoke grants + orphan nodes + close threads), CSV user import, personal/shared node lifecycle, and the `(employee, principal, capability)` audit triple.
- **Inside your network** — executors pull work (no inbound ports exposed), and private npm/PyPI dependencies install out of the box.

## 🔍 Find your entry point

| Your goal | Start here |
|---|---|
| Run the whole stack on one machine | `./scripts/demo.sh` → [quickstart](docs/quickstart.md) |
| Replace scattered crontabs with observable jobs | Tasks → New (or **Task templates**) |
| Understand how one run is kept under control | [How it works](#how-it-works) → [security](SECURITY.md) |
| Automate an internal system that has no API | [desktop executor](docs/design/agent-and-deployment/07-executor-agent.md) → [executor roadmap](docs/design/agent-and-deployment/06-roadmap.md) |
| Let an agent actually finish SOP work | [SOP protocol](docs/design/agent-and-deployment/04-sop-protocol.md) → [MCP tools](docs/atlas/05-interfaces/mcp-tools.md) |
| Try the employee layer (preview) | `node scripts/demo-employee-desk-seed.mjs …` → `/workbench` → **My employees** |
| Define employees, grants and quotas (preview) | `/employees` → employee detail (versions / grants / usage / memory promotions / triggers) |
| Put it on your own servers | [deployment](docs/deployment.md) → [operations](docs/operations.md) |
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

## 🧑‍💼 Digital-employee demo (preview, workbench)

With the stack running, seed a complete employee loop:

```bash
node scripts/demo-employee-desk-seed.mjs \
  --base-url http://localhost:3105 --username admin --password '<admin password>'
```

The script is idempotent: it registers the `notify.send` + `report.daily` capabilities, creates and publishes a demo employee (`demo-employee-notify-desk`), creates a business user, and grants that user access. Sign in as the printed demo user (`demo-employee-user-1`, password `Demo@123456` unless you passed `--user-password`), open **Workbench → My employees**, and start a chat. `--clean` rolls the demo back.

For the ask → approve → replay loop (a `notify.send` call parked at the approval gate, approved by an admin and sent exactly once), use `node scripts/demo-employee-desk-approval-seed.mjs` with a local OpenAI-compatible mock provider — see the script header for the required `MOCK_LLM_BASE_URL` and channel setup.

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

## 🎯 Five ways to use it

| What you want | What to use | Where to start |
|---|---|---|
| Turn scattered crontabs into observable jobs | Scheduled scripts + executors | Tasks → New (or Task templates) |
| Automate an internal/desktop system with no API | Desktop executor + GUI/browser | Executors → Install wizard |
| Let an AI agent execute a SOP end to end | MCP server + SOPs | `acf` CLI / MCP / SOP page |
| Hand recurring work to a governed AI employee (preview) | Employee + grant + workbench | **Workbench → My employees** |
| Run a fleet of AI employees for a team (preview) | Employees, versions, grants, quotas | `/employees` → create → publish → grant |

## 🆚 Why not…

| Option | It is good at | It does not cover |
|---|---|---|
| crontab / systemd timer | Single-machine scheduling | Fleet, logs, retries, audit, desktop |
| XXL-JOB / Kestra | Server-side script orchestration | Desktop GUI, browser, AI agents |
| n8n / Dify | SaaS / API workflows | Self-hosted executors, desktop, private registries |
| UiPath / Yingdao | Commercial RPA | Open source, self-hosting, code-first, script scheduling |
| ChatGPT / Claude + RPA scripts | Conversational help and one-off automation | Governed employee identity, per-user grants, quotas, memory isolation, audit trail |
| **AutoCodeFlow** | Automation scheduling platform + a governed employee layer on one runtime | Not a big-data engine, not managed SaaS, not a multi-tenant employee marketplace |

## 🧑‍💻 Who it is for / not for

**For**: ops and developers who need scheduled scripts, desktop automation, SOP execution and an audit trail on machines inside their own network; plus business users who submit goals through the workbench (partial), and admins who want to add a governed employee layer on top (preview).
**Not for**: teams that want a managed SaaS or a multi-tenant employee marketplace, need Spark/Flink-scale data orchestration, or refuse to touch a terminal.

> Desktop GUI status: Linux X11/XWayland is verified on real machines; Windows GUI is beta (focus/click/type/screenshot + app allow-list); macOS is recon only. See the [executor agent roadmap](docs/design/agent-and-deployment/06-roadmap.md).

> **Status**: **v2.5.0** is the current platform release (2026-12-07); the desktop executor ships on an independent release line (`desktop-v1.12.3`, 2026-12-07). The **automation core is stable**; the **digital-employee layer is Preview** — Phase 0 shipped, Phase 1 shipped in the control plane and web workbench, Phase 2 partial, Phase 3 not started. **Client-side employee is not shipped**: device binding, personal-node auto-registration, local capability grants and a native client employee list remain open. Self-hosted first — APIs may still change within 2.x, so pin a release tag for production. · **Last checked**: 2026-12-10

### 🔭 Next: client-side employee (C1–C4)

The next employee milestone moves the layer from the web console to the client, where the work actually happens:

1. **C1 — device binding + personal node**: long-lived login, stable device fingerprint, auto-register a `personal` node (idempotent), offline on lock/exit.
2. **C2 — client employee list**: the desktop workbench shows “general assistant + granted employees” and reuses the central `employee_chat` session.
3. **C3 — local capability per session**: a graded capability request (read-only files/directories first), explicit user confirmation, and an audit row per grant.
4. **C4 — isolation red team**: personal-node dispatch must reject other users' tasks (403), and A/B on the same device must see zero cross-user sessions or memory.

## 🖼️ Screenshots

<details>
<summary>Expand all screenshots (console + desktop executor)</summary>

> Captured on 2026-12-04 (v2.4.0 console, IA-v2 navigation). The digital-employee pages (`/employees`, the workbench **My employees** desk, memory drawer and grant-request queue) shipped after these shots and are not pictured yet; the pages below are unchanged.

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

The **control plane** (admin-api + admin-web + PostgreSQL + Redis) owns every scheduling decision, state transition and audit record. Its **digital-employee domain (preview)** adds employees and immutable versions, per-user grants, quotas, personal/shared nodes, threads, private/team memory and the `(employee, principal, capability)` evaluation audit — on top of the same scheduler and audit core.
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
│  · employees (preview): versions · grants · quotas│
│  · memory (preview) · nodes · threads         │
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
    WB["Workbench<br/>my employees · private memory"] -->|"employee chat"| CP
    CP --> EMP["Employee domain (preview)<br/>version · grant · quota · memory"]
    EMP --> AG["Agent session<br/>reason, tool, observe"]
    CP -->|"register / heartbeat / claim"| EX["Execution plane<br/>node · python · desktop"]
    EX -->|"status · logs · artifacts"| CP
    AG -->|"tool call with side effects"| GATE{"Approval gate"}
    GATE -->|"grant"| AG
    GATE -->|"deny, or nobody answers"| CP
```

| Component | Owns | What you actually see |
|---|---|---|
| **Control plane** (`admin-api`, `admin-web`) | scheduling decisions, queueing and concurrency gates, run records, employee versions/grants/quotas, memory, audit, approvals, notifications | task state, run timeline, streaming logs, the employee roster, the list of things waiting for a decision |
| **Digital-employee domain (preview)** | employee version snapshot (role/persona, capability ceiling), grant narrowing, quota verdicts, node lifecycle, private/team memory isolation, per-call evaluation | the effective capability set, quota remaining, a tool call parked at the approval gate, the `(employee, principal, capability)` audit row |
| **Execution plane** (`executor-node` / `-python` / `-desktop`) | claim work, install dependencies, execute, report status / logs / artifacts | executor online + heartbeat, load, affinity-tag hits, desktop screenshots |
| **Agent sessions** | multi-round reason → tool → observe, a tool allowlist per session kind, clarifications | each step's kind and cost, and a tool call parked at the approval gate |
| **Storage** | PostgreSQL as the fact source, Redis for queues, artifacts on disk | an **auditable timeline**: the run record is the fact, the console is a projection of it (created/start/end times; no step replay) |

**Interaction paths**

- **Submitting a run** — the API returns an execution id immediately; logs stream over SSE while the run is live, and history stays pageable afterwards (`fromLine`), so a refresh never means the logs are gone.
- **Claiming work** — executors pull; nothing inbound is exposed. A missed heartbeat marks the executor offline and the run is handled by the block / misfire policy instead of silently disappearing.
- **Employee tool calls** — the session resolves the employee version (capability ceiling E), the user's active grant (G) and session grants (S), then evaluates each tool as `E ∩ G ∩ S` plus policy. `employee_chat` is read-only plus `notify.send`; an `ask` parks at the approval gate and an approved call is replayed **exactly once**, while `deny` leaves an evaluation row and no side effect.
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
| **Security (core)** | Project-scoped RBAC, scoped API keys, TOTP 2FA, OIDC SSO, audit logs, two-person deploy approval, optional bubblewrap sandbox for Python tasks (secure overlay) |
| **AI** | OpenAI / Ollama / Qwen for failure root-cause analysis, schedule suggestions and app health checks; MCP server for agents |
| **Tooling** | `acf` CLI (74 subcommands), Node/Python SDKs, MCP server (63 tools), VitePress docs site |
| **Digital-employee layer (preview)** | Employee + immutable published versions (role/persona, capability set, memory & approval policy); publish/archive; `employee_trigger` cron; usage stats + CSV export; per-call evaluation audit |
| **Workbench & memory (preview)** | My employees, discover/apply/cancel access, employee chat, private memory (view/search/add/delete), admin-approved team-memory promotion, favourites, pending-approval inbox |
| **Workforce governance (preview)** | Per-user grants that only narrow the role; batch grant/revoke (≤200); expiry; typed quotas (daily runs / monthly runs / max active); one-action offboarding; CSV user import; personal/shared node lifecycle (orphan/revoke) |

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
│   ├── admin-api/            control plane (REST + SSE + scheduler + audit; employee domain preview)
│   ├── admin-web/            admin console + business workbench SPA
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
| [Digital-employee program](docs/plan/digital-employee-program.md) | Positioning, decision log, domain model and phase plan |
| [ADR-046](docs/adr/adr-046-digital-employee-identity.md) · [ADR-047](docs/adr/adr-047-digital-employee-phase1-evaluation-and-grants.md) | Employee identity/permission model and Phase 1 schema |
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
- **Employee layer (preview)** — grants can only narrow a published role; effective capability = role ∩ grant ∩ session, evaluated at the tool-call boundary. Private memory is filtered by `(employee, owner, scope)` in SQL, and `sensitive` memory can never be promoted to team memory. Typed per-grant quotas fail closed; offboarding revokes grants, orphans personal nodes and closes threads in one audited action.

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
