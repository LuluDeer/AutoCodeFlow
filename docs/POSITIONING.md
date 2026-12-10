# AutoCodeFlow — Positioning

This is the external-facing pitch. The `docs/` tree also contains internal handoff/process logs (round notes, ADRs, agent handoffs); those are working records, not the product promise. Link to capability from here, do not quote internal logs as marketing.

## The one promise

**A self-hosted automation platform inside your network — scheduled scripts, desktop executors and SOPs on one auditable runtime. On the same runtime, an optional digital-employee layer adds governed AI workers: employees with a role, per-user grants, quotas and memory.**

The **automation core is the stable base and the primary product**. The **digital-employee layer is a preview** on top — additive, not a replacement. Start with cron / scripts / desktop / SOP today; when you need governed AI workers, the same scheduler, executors and audit trail are already underneath.

## Primary audience

Three audiences share the same runtime, in this order:

- **Ops and developers** — replace scattered crontabs with observable jobs, automate internal systems that have no API, and run SOPs on real machines with logs, retries and an audit trail. They can run Docker and use a terminal.
- **Admins / platform owners** — self-host the platform, manage executors, projects and RBAC; if they adopt the employee layer, they define employees, publish versions, issue grants, set quotas and read evaluation audit.
- **Business users / process owners** — submit goals through the workbench (partial: goal → plan card → approval → SOP evidence), and when the employee layer is adopted, discover published employees, request access, chat and keep private memory (preview). They do not author Cron expressions, UUIDs or Glue scripts.

## Four core paths

1. **Automation quick path (stable).** `./scripts/demo.sh` → instantiate a template → schedule it (cron / webhook) → failures land in the inbox → a read-only agent helps diagnose → fix. Success metric: TTFV median ≤ 10 minutes (instrumented). This is the shortest path to value and does not depend on the employee layer.
2. **SOP / desktop path (stable).** Draft a SOP from a screen recording or chat → human publish → assign to a real executor → the desktop agent executes on the real machine → clarifications and machine acceptance → audited timeline and artifacts → controlled revision.
3. **Business workbench path (partial).** Submit a goal in `/workbench` → deterministic plan card (AI suggestions are display-only) → four-eyes approval → execution through the SOP pipeline → auditable evidence. The direct workbench-session → SOP-assignment link is not wired yet, so goal-to-evidence still routes through the SOP publish/assign steps.
4. **Digital-employee path (preview).** Admin creates an employee → publishes a version (role/persona + capability set + memory policy) → grants it to people with quotas → a business user opens **My employees** in the web workbench → the employee answers or calls tools under `role ∩ grant ∩ session` → `notify.send` parks at the approval gate → an admin approves → the call is sent exactly once → private memory and evaluation audit remain. The client-side half of this path is not shipped yet (see below).

## Current capability matrix

Status is as of 2026-12-10 and reflects what is actually in the code.

### Automation core (stable)

| Capability | Status | What actually works today |
|---|---|---|
| Scheduler + executors | Shipped | Cron / fixed-rate / webhook / DAG scheduling; Node, Python and Electron executors pull work, report logs, status and artifacts. |
| Desktop automation | Shipped (Linux verified) | Windows / Linux desktop executors with GUI + browser actions; Linux X11/XWayland verified on real machines; Windows GUI beta; macOS recon only. |
| SOP pipeline | Shipped — full chain | Draft → publish gate → assign → desktop execution → clarification → machine acceptance → controlled revision. |
| Auditable timeline | Shipped | Run timeline is built from stored `createdAt` / `startTime` / `endTime` timestamps. It is **not** step-by-step replay. |
| MCP tool surface | Shipped | 63 registered tools (runtime baseline `EXPECTED_TOOL_COUNT = 63`). |
| Deterministic plan-card scaffold | Partial | `buildPreview` maps goal + cadence to a rule-checked plan card (whitelist, budget cap, acceptance `task_status=success`). Cards are deterministic by default; an optional AI enhancement exists behind the `useAi` flag (15 s timeout, falls back to deterministic, never enters card hash / eligibility) but has no UI entry yet. |
| Business-user workbench | Partial | A separate isolated desktop window plus the central `/workbench` page let business users submit goals, review deterministic plan cards and follow sessions. The direct workbench-session → SOP-assignment link is not wired yet — goal-to-evidence still routes through SOP publish/assign. |
| Approval / four-eyes | Partial | Two-person approval exists for deployments; `sop_publish` requires explicit approval (publish right = instruction-injection right); scope/policy engine and in-process gates are wired. |
| Cost / observability | Partial | Prometheus metrics, SSE logs, Loki aggregation, relative budget units (RU, no token prices). `traceparent` is propagated and spans stay in in-process `[trace]` logs; there is no OTLP export. |

### Digital-employee layer (preview)

| Capability | Status | What actually works today |
|---|---|---|
| Employee entity | Shipped — Phase 0 | Employee CRUD, versioned role/persona + capability set + memory/approval policy, draft → publish (publishing rebuilds `employee_trigger`), archive. Admin-only writes. |
| Employee web workbench | Shipped — v1–v3 | `/workbench` **My employees**, discover/apply/cancel access, favourites, employee chat, private-memory drawer (view/search/add/delete), admin-approved team-memory promotion, pending approvals. Employee chat is read-only tools + `notify.send`; `ask` parks at the approval gate and replays exactly once. |
| Grants & quotas | Shipped — v1/v2 + lifecycle | Per-user grants (narrow-only), single + batch grant/revoke (≤200), expiry, typed quotas (daily runs / monthly runs / max active), explicit fail-closed errors, evaluation audit. |
| Workforce governance | Shipped | User CSV import with one-time passwords, one-action offboarding (disable user + revoke grants + orphan nodes + close threads), personal/shared node register/heartbeat/orphan/revoke, usage stats + CSV export. |
| Employee triggers | Shipped — visibility + control | Cron triggers per published version, admin visibility (plan + recent runs), disable/enable/run-now, all audited. |
| Memory | Partial — Phase 1 + Phase 2 slice | Private memory is fully isolated by `(employee, owner, scope)` at the SQL layer; private → team promotion is admin-approved and `sensitive` never promotes. Role and task domains, `task_board` and vector recall are not shipped. |
| Client-side employee | **Not shipped** | No device binding / long-lived login, no personal-node auto-registration from the desktop app, no local capability grants, no native client employee list. `apps/executor-desktop` has zero `employee` references; the backend `POST /api/nodes/register` has no client caller. |

### Roadmap: client-side employee (C1–C4)

The desktop app already opens the central `/workbench` in an isolated window (ADR-044 Phase A), but it does not register a personal node or expose local capabilities. The next employee milestone moves the layer from the web console to the client, where the work actually happens:

1. **C1 — device binding + personal node**: long-lived login, stable device fingerprint, auto-register a `personal` node (idempotent), offline on lock/exit.
2. **C2 — client employee list**: the desktop workbench shows “general assistant + granted employees” and reuses the central `employee_chat` session.
3. **C3 — local capability per session**: a graded capability request (read-only files/directories first), explicit user confirmation, and an audit row per grant.
4. **C4 — isolation red team**: personal-node dispatch must reject other users' tasks (403), and A/B on the same device must see zero cross-user sessions or memory.

## The 5-minute first-run path (what actually works today)

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh
```

The script generates secrets, starts an isolated local stack (it never touches your `.env`), seeds demo tasks and SOPs, triggers one run and waits for `SUCCESS`, then prints the UI URL and admin password.

- First run builds images (~3–8 min depending on network); later starts ~30 s.
- UI: `http://localhost:8088`; API docs: `http://127.0.0.1:3105/api/docs`.
- Stop: `./scripts/demo.sh --down`; reset: `./scripts/demo.sh --reset`.
- Deeper walkthrough: [quickstart](quickstart.md).
- Employee seed (preview): `node scripts/demo-employee-desk-seed.mjs --base-url http://localhost:3105 --username admin --password '<admin password>'` → sign in as the printed demo user → **Workbench → My employees**.

This path exercises scheduler + executors + the auditable timeline; the employee seed exercises the web workbench + grant → session → read-only tool surface. It does **not** prove client-side employee capability (not shipped) or step replay (does not exist).

## Explicit non-goals

- Not a digital-employee-only product. The automation core is the stable base and the primary product; the employee layer is a preview on top.
- Not a managed SaaS or a multi-tenant employee marketplace. Self-hosted first; APIs may still change within 2.x.
- Not an autonomous org designer — employees, versions, grants and publishes are admin actions; the model never self-publishes or self-grants.
- Not “the employee can do anything” — its capability ceiling is the published role; grants only narrow; the current chat surface is read-only plus `notify.send`.
- Not a client-side employee today — device binding, personal-node auto-registration, local capability grants and a native client employee list are C1–C4, not shipped.
- Not a step-replay engine — the timeline reports timestamps, not reconstructed steps.
- Not an autonomous AI planner — plan cards are deterministic templates (AI suggestions are display-only); a human must publish.
- Not a general-purpose business cockpit or BI suite.
- Not a no-terminal product for teams that refuse to touch a CLI.
- Not an OTLP/Jaeger trace backend today — `traceparent` propagates, spans stay in in-process logs, and no OTLP export is wired.
- Not a big-data / Spark / Flink orchestration engine.

Internal process logs are not part of this external positioning; do not present them as product capability.
