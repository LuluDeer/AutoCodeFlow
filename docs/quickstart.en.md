# Quick Start

> **English** · [中文](quickstart.md)
>
> **Audience**: Developers trying AutoCodeFlow locally or connecting to an existing service via CLI or MCP.
> **Status**: Stable · **Last checked**: 2026-12-28

Start a local demo and inspect a successful run, an **intentional failure**, and a task created from a template. No AI key is required. Already have a server? Skip to [CLI & MCP Integration](#cli--mcp-integration). For source changes or server setup, see the [Development Guide](development.md) or [Deployment Guide](deployment.md).

## Prerequisites

- Install Git, Bash, `curl`, and Node.js on the host. The demo script checks for Node.js ≥ 18 and needs no `npm install`. Use Node.js ≥ 24 if you also plan to develop from source.
- Start Docker. Check that `docker info` works and `docker compose version` reports Compose v2 or newer with [`!override`](https://docs.docker.com/reference/compose-file/merge/#replace-value) support. The [demo override](../docker-compose.demo.yml) uses it to replace ports and the environment file.
- The default loopback ports are `8088` (Web), `3105` (API), `8002` (Node executor), and `8001` (Python executor). The first run pulls images, builds services, and runs database migrations.

## Initialize the demo

Run these commands in order. If you already have a checkout, start in the repository root and skip the first two lines.

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh --status &&
  node -e 'const fs = require("node:fs"), file = ".env.demo";
    if (!/^SEC_SECRETS_KEY=/m.test(fs.readFileSync(file, "utf8")))
      fs.appendFileSync(file, "\nSEC_SECRETS_KEY=" + require("node:crypto").randomBytes(32).toString("hex") + "\n")' &&
  ./scripts/demo.sh
```

1. `--status` creates or reuses `.env.demo` and lists containers for the default Compose project, `acf-demo`, without starting services. An empty list is normal at first. The script leaves the root `.env` untouched.
2. The default demo runs with `NODE_ENV=production`. The API requires `SEC_SECRETS_KEY`, but the [demo script](../scripts/demo.sh) does not yet generate it. The Node command appends a random key only if the entry is missing. **Do not commit, share, or casually rotate these secrets.** Preserve the original key for existing data.
3. The last command starts the services, seeds sample data, and verifies task executions. For subsequent starts with the same configuration, run `./scripts/demo.sh` (or `make demo`).

If ports are busy, use free ones in the last command, for example `./scripts/demo.sh --port 8090 --api-port 3110 --executor-port 8102 --python-executor-port 8101`. Reuse those options on later starts and adjust the URLs below.

## Verify your first task

Wait for the script to finish. **Only exit code `0` indicates a complete demo.** Sign in to the [Web console](http://localhost:8088) with the `User` (default `admin`) and `Password` printed in the terminal. Search the task list by name and open the execution history:

| Task | Expected result | What to check |
|---|---|---|
| `demo-hello-fixed` | `success` | Look for `demo run complete` in the logs. This task keeps running at a fixed interval. |
| `demo-fragile` | `failed` by design | Check for a specific failure reason and `demo intentional failure` in the execution logs. |
| `demo-from-template` | `success` | The script creates or reuses this task from the `webhook_ping` template and runs it. |

The [seed script](../scripts/demo-seed.mjs) reports 3 tasks (`demo-hello-fixed`, `demo-cron-report`, and `demo-fragile`), 3 SOPs, and 1 application (`demo-app`) in `ACF_SEED_SUMMARY`. The later verification step creates `demo-from-template`, so it is not one of the 3 seeded tasks. Rerunning the demo reuses existing resources but creates new execution records.

Want to write your own task? Follow [Your First Scheduled Task](tutorials/01-first-scheduled-task.md) to create a separate task and preserve the examples for the next verification run.

## Inspect, stop, or reset the demo

```bash
./scripts/demo.sh --status    # List demo containers
./scripts/demo.sh --logs      # Follow logs; Ctrl+C stops watching only
```

- **Stop for now**: `./scripts/demo.sh --down` keeps the data volumes and `.env.demo`.
- **Reset**: Run `./scripts/demo.sh --reset` only if you no longer need the demo data. It attempts to remove the project's volumes and deletes `.env.demo`. Next time, [initialize the demo](#initialize-the-demo) again. Do not use reset for routine restarts.

## Troubleshooting

| Symptom | What to do |
|---|---|
| Blank page or `admin-api` not ready | Use `--status` and `--logs` above to inspect the correct Compose project. Run `curl -fsS http://127.0.0.1:3105/api/health/ready` to check API readiness. If logs mention a missing `SEC_SECRETS_KEY`, complete initialization first. |
| The printed `/api/docs` URL does not work | Swagger is disabled in the default production-mode demo. See the [API Reference](api-reference.md) or use Swagger in a [development environment](development.md). |
| No available executor | Check registration and heartbeat logs for `executor-node` and `executor-python`. Confirm an executor is online in the console before retrying. Containers use `http://admin-api:3105`, not the host loopback address. |
| `demo is ready` appears but the script exits nonzero | The UI may be available even when data is incomplete. Inspect failures or skips in `ACF_SEED_SUMMARY` and earlier errors, fix the cause, and rerun the startup command. `--no-seed` skips data creation but still checks the sample tasks; do not use it on an empty database. |
| Forgot the demo password | If unchanged, check `INITIAL_ADMIN_PASSWORD` in your local `.env.demo`. Otherwise run `./scripts/reset-admin-password.sh --demo` interactively against the running default demo stack. The reset does not update `.env.demo`; match the password there before rerunning the demo. |

## Customizable Docker Compose Trial

For custom domains, volumes, or production services, follow the [Deployment Guide](deployment.md) to prepare a separate root `.env`. Check the [required variables](deployment.md#必填环境变量), including `SEC_SECRETS_KEY`, `REGISTRY_PASS`, the advertised addresses of both executors, and CORS settings. Do not reuse `.env.demo`. The base Compose stack defaults to Web port `80` and also binds `127.0.0.1:3105`; stop the demo first if ports overlap.

### Optional: Seed Demo Data

Use a **dedicated test instance only**. This Bash example prompts for the admin password without echoing it and writes sample data to the specified instance. `--skip-trigger` skips explicit triggers by the seed script; it does not disable scheduled runs.

```bash
(
  read -rsp 'Admin password: ' ACF_PASSWORD || exit 1
  echo
  export ACF_PASSWORD
  npm run demo:seed -- --base-url http://127.0.0.1:3105 --username admin --skip-trigger
)
```

To try the digital-employee workbench instead, replace the `npm run` line with `node scripts/demo-employee-desk-seed.mjs --base-url http://127.0.0.1:3105 --username admin`. Append `--clean` to revoke demo grants, archive the demo employee, and remove the demo user while keeping shared capabilities.

## CLI & MCP Integration

The examples use the default demo API URL. Substitute your actual server URL for other deployments and use HTTPS for remote connections.

### CLI (`@autocodeflow/cli`)

Use Node.js ≥ 22.12.0. Enter the password when prompted. If TOTP is enabled, append `--code` followed by your current code to the login command.

```bash
npm install -g @autocodeflow/cli
acf login --url http://127.0.0.1:3105 --user admin
acf task list --keyword demo-hello-fixed --json
```

Copy the full task ID from the JSON output (the default table shows only a prefix). Enter it when prompted, then enter the ID of the new execution:

```bash
read -rp 'Task ID: ' task_id
acf task trigger "$task_id" --wait
read -rp 'Execution ID: ' exec_id
acf task logs "$exec_id" --tail 200
```

Use `acf task create --file` or `--body` to create tasks. The CLI currently spans **38 command domains and 145+ subcommands** (161 leaf actions across tasks, executors, approvals, LLM gateway, ops diagnostics, and digital employees). Check the [Examples Library](../examples/README.md) for entrypoint and parameter requirements, and see the [CLI Guide](../packages/acf-cli/README.md) and [CLI Command Map](atlas/05-interfaces/cli.md) for additional options.

### MCP Server (`autocodeflow-mcp-server`)

Use Node.js ≥ 20.19 and an MCP client with stdio support. Start with a read-only API key from the console. Replace the placeholder in the client's private configuration; do not commit credentials to a repository.

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://127.0.0.1:3105",
        "AUTOCODEFLOW_API_KEY": "acf_<your-api-key>",
        "AUTOCODEFLOW_MCP_READONLY": "1"
      }
    }
  }
}
```

Restart the client and call `list_tasks` to verify the connection. The MCP server currently exposes **100 tools** across 27 domains (plus 5 read-only Resources and 7 built-in Prompts), supports on-demand discovery via `tool_search`, and enforces read-only mode when `AUTOCODEFLOW_MCP_READONLY=1` (destructive tools remain disabled by default unless explicitly allowlisted). If `AUTOCODEFLOW_API_KEY` is unset, supply `AUTOCODEFLOW_API_TOKEN`; JWT mode also accepts `AUTOCODEFLOW_API_REFRESH_TOKEN`. See the [MCP Guide](../packages/mcp-server/README.md) and [MCP Tools Catalog](atlas/05-interfaces/mcp-tools.md) for configuration and access policies.

| Goal | Read-only tools |
|---|---|
| Inspect tasks | `list_tasks`, `get_task` |
| Inspect executions and logs | `list_executions`, `get_execution`, `get_execution_logs` |
| Discover more tools | `tool_search` |

## Other Demos & Enabling AI Capabilities

Workbench AI sessions, failure analysis, and video-to-SOP drafting need a model provider. As an administrator, open **Settings → AI Configuration** (`/settings?tab=ai`), enable a provider, and route the relevant use cases to it. Without a route, AI sessions may return `route_unavailable`; this does not affect the task demo above.

On Linux with `xvfb xfwm4 xdotool xprop ffmpeg python3-tk` installed, prepare dependencies per the [Desktop Executor Guide](../apps/executor-desktop/README.md), then choose a demo:

```bash
./scripts/demo-desktop-gui.sh               # X11 GUI driver
./scripts/demo-desktop-agent.sh             # Scripted planning, GUI actions, and verification
./scripts/demo-desktop-agent-diagnose.sh    # Screenshot diagnosis and correction with simulated responses by default
```

The last two scripts can use a real model via `ACF_LLM_API_KEY`, `ACF_LLM_BASE_URL`, and `ACF_LLM_MODEL`. Check that you may send demo content and screenshots to that service before enabling it.

## Next Steps

- [Tutorials](tutorials/index.md) and [Examples](../examples/README.md): scheduled tasks, private registries, multiple executors, and alerts.
- [SDK Guide](sdk-guide.md) and [API Reference](api-reference.md): use the Node.js or Python SDK in tasks or integrate external systems.
- [Deployment Guide](deployment.md), [Deployment Assets](../deploy/README.md), and [Operations Guide](operations.md): deploy, back up, upgrade, and troubleshoot.
- [Positioning](POSITIONING.md#english) and [Roadmap](ROADMAP.md#english): current capabilities and planned work.
