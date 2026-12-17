# Quick Start

> 🌐 **Language**: **English** · [中文](quickstart.md)
> **Audience**: Developers trying AutoCodeFlow locally or integrating via CLI / MCP.
> **Status**: Stable · **Last checked**: 2026-12-17
> Three onboarding paths: a one-command local demo, a customizable Docker Compose trial, and direct CLI / MCP access. For local source development, see the [Development Guide](development.md).

## Prerequisites

| Tool | Requirement | Notes |
|---|---|---|
| Docker + Docker Compose | Compose `>= 2.24.3` | Compose overrides use `!override` / `!reset` syntax |
| Node.js | `>= 24` | Required by root `package.json`; demo seed scripts run with zero dependencies |
| `curl` | System built-in | Used by the one-command demo to poll service health checks |
| Python + `uv` | Python `3.12` | Only needed for local source development of the Python executor |

---

## Option A: One-Command Local Demo (Recommended)

No manual `.env` edits and no `:80` port conflicts — ideal for seeing the full loop on your first run (~3–8 minutes on initial build, ~30 seconds afterwards):

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh          # equivalent to: make demo
```

The script automatically:

1. Generates `.env.demo` with strong random passwords (**leaves your `.env` untouched**);
2. Starts an isolated Compose project bound to `127.0.0.1` only (default UI `http://localhost:8088`, API docs `http://127.0.0.1:3105/api/docs`);
3. Seeds 3 sample tasks (`demo-hello-fixed`, `demo-cron-report`, `demo-fragile`), 3 demo SOPs, and 1 sample application (`demo-app`);
4. Triggers `demo-hello-fixed`, waits for execution `SUCCESS`, and prints the UI URL and admin password.

Common subcommands and options:

```bash
./scripts/demo.sh --status        # Inspect container status
./scripts/demo.sh --logs          # Tail live logs
./scripts/demo.sh --port 8090     # Use another UI port to avoid conflicts
./scripts/demo.sh --build         # Rebuild images after code changes
./scripts/demo.sh --down          # Stop services while keeping data volumes
./scripts/demo.sh --reset         # Stop services and delete volumes + .env.demo
```

> To connect an OpenAI-compatible model during initial `.env.demo` generation, pass environment variables before launching:
> `ACF_LLM_API_KEY=... ACF_LLM_BASE_URL=... ACF_LLM_MODEL=... ./scripts/demo.sh`

---

## Option B: Customizable Docker Compose Trial

Use this path when you want custom ports, domains, or persistent configuration:

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
cp .env.example .env
```

Edit `.env` and update at least these two settings before starting:

- `INITIAL_ADMIN_PASSWORD`: set a strong password of at least 8 characters (`admin-api` rejects template placeholders on startup);
- Add `ALLOW_LOOPBACK_CORS=true` for local loopback trials; **do not** enable it on real domain deployments — set `CORS_ORIGINS=https://<your-domain>` instead.

Start the stack and verify service health:

```bash
docker compose up -d
docker compose ps          # Ready when all core services report STATUS: healthy
```

Open `http://localhost`, sign in as `admin` with your `INITIAL_ADMIN_PASSWORD`, then open **System → User Management** and click **Reset Password** on the `admin` row to rotate the initial password.

### Optional: Seed Demo Data

Run the idempotent seed scripts if you want realistic data in the console right away:

```bash
# Seed 3 sample tasks + 3 SOPs + 1 sample application (append `-- --skip-trigger` to skip auto-trigger)
ACF_PASSWORD='<ADMIN_PASSWORD>' npm run demo:seed

# Seed digital-employee workbench data (employees, capabilities, business users, grants; append `--clean` to remove)
node scripts/demo-employee-desk-seed.mjs \
  --base-url http://localhost:3105 \
  --username admin \
  --password '<ADMIN_PASSWORD>'
```

### Run Your First Task Manually

1. **Create an application**: Go to **Applications → Application Management**, click **New Application**, enter a name, and save.
2. **Create a task**: Go to **Tasks → Task Scheduling**, click **New Task**, select the application, schedule (e.g. `Cron` `*/5 * * * *`), and script runtime (`JavaScript` / `Python`), paste the snippet, and click **Save & Enable**:

```javascript
const msg = `Hello from AutoCodeFlow! Time: ${new Date().toISOString()}`;
console.log(msg);
return { message: msg, success: true };
```

3. **Trigger immediately**: Click **Run Now** on the task detail page, then switch to **Execution History** to watch live logs and results.
4. **Inspect executors**: Check built-in executor health under **Executors → Executor List**; click **Install Wizard** to generate onboarding commands for another host.

---

## CLI & MCP Integration

Once the stack is healthy, manage tasks and executions directly from the terminal or your AI client without clicking through the browser.

### CLI (`@autocodeflow/cli`)

Installing the package exposes the `acf` command-line tool (74 subcommands):

```bash
npm install -g @autocodeflow/cli
acf login --url http://localhost:3105 --user admin                 # Add --code <6-digits> when TOTP is enabled
acf task create --file examples/daily-report/task.example.json     # Create a task from an example JSON file
acf task trigger <taskId> --wait                                   # Trigger immediately and wait for completion
acf task logs <execId> --tail 200                                  # Tail execution logs
# Non-interactive / CI usage (API key is never persisted to disk and takes precedence over JWT):
ACF_API_URL=http://localhost:3105 ACF_API_KEY=acf_<your-api-key> acf task list
```

> `acf task create` accepts `--file <path>` or `--body <json>` (there is no `-f` short flag). Run `acf --help` and `acf task create --help` to inspect all subcommands and options; see the [Examples Library](../examples/README.md) for more task payloads.

### MCP Server (`autocodeflow-mcp-server`)

The MCP Server exposes 63 tools over stdio for Claude Desktop, Cursor, and other MCP clients. Use `npx` for zero-build setup:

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

When debugging from local source, build `packages/mcp-server` with `npm ci && npm run build`, then point `"command"` to `"node"` and `"args"` to `["/path/to/packages/mcp-server/dist/index.js"]`.

MCP environment variables (matching `packages/mcp-server/src/api.ts`):

| Variable | Required | Description |
|---|---|---|
| `AUTOCODEFLOW_API_URL` | No | Admin API base URL; defaults to `http://localhost:3105` (`/api` prefix added automatically) |
| `AUTOCODEFLOW_API_KEY` | One of two | Recommended for long-lived MCP servers (`acf_...`), sent as a Bearer credential |
| `AUTOCODEFLOW_API_TOKEN` | One of two | User JWT or API key; required when `AUTOCODEFLOW_API_KEY` is unset |
| `AUTOCODEFLOW_API_REFRESH_TOKEN` | No | JWT mode only; refreshes and replays once on HTTP 401 |
| `AUTOCODEFLOW_MCP_READONLY` | No | Set to `1` to reject all write/destructive tools and allow read-only queries only |
| `AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE` | No | Comma-separated allowlist of destructive tools (`*` enables all); disabled by default |

Frequently used tools (discover the rest on demand with `tool_search`):

| Tool | Purpose |
|---|---|
| `list_tasks` / `get_task` / `trigger_task` | List tasks, inspect details, and trigger runs manually |
| `list_executions` / `get_execution` / `get_execution_logs` | Inspect execution records, details, and paginated logs |
| `list_applications` / `analyze_application` | List applications and trigger AI health analysis |
| `tool_search` | Search registered tools by keyword without flooding client context |

---

## Other Demos & Enabling AI Capabilities

### Desktop GUI & Agent Demos (Linux X11/Xvfb, No Docker)

On a Linux host with `xvfb xfwm4 xdotool xprop ffmpeg python3-tk` installed, you can run the desktop automation chain directly (install dependencies under `apps/executor-desktop` on first run):

```bash
./scripts/demo-desktop-gui.sh               # Verify the X11 GUI driver
./scripts/demo-desktop-agent.sh             # SOP → plan → GUI actions → sandbox trial run → acceptance (scripted planner by default)
./scripts/demo-desktop-agent-diagnose.sh    # Invalid input → screenshot diagnosis → LLM fix (requires ACF_LLM_*)
```

To try the console ops Agent or the headless executor Agent (requires a configured AI Provider), run `node scripts/demo-ops-agent.mjs` or `node scripts/demo-headless-agent.mjs`.

### Enabling AI Capabilities

AI workbench sessions, failure log analysis, and video-to-SOP draft conversion are disabled by default (`AI_PROVIDER=disabled`; sessions created while unconfigured terminate with `route_unavailable` by design). Enable AI using either method:

1. **Console settings (recommended)**: Sign in as admin, open **Settings → AI Configuration** (`/settings?tab=ai`), add and enable an OpenAI-compatible provider, then bind it to the target routes (`analysis` / `agent` / `video`).
2. **Environment variables**: Set `AI_PROVIDER=openai | qwen | ollama` and the corresponding credentials in `.env` (see `.env.example`), then restart `admin-api`.

---

## Troubleshooting

### Blank page after startup?

Ingress traffic is proxied by the nginx instance inside `admin-web`. Check both container logs first:

```bash
docker compose logs admin-web
docker compose logs admin-api
```

### "No available executor" when triggering a task?

1. Run `docker compose ps executor-node` and `docker compose logs executor-node` to verify the executor is online;
2. Inside containers, `ADMIN_API_URL` must use the service hostname `http://admin-api:3105`, never `localhost`;
3. Allow 10–15 seconds after initial registration for the first heartbeat sync, then retry.

### Forgot the admin password?

Reset it with the bundled script (generates a bcrypt hash via Postgres `pgcrypto` and revokes old sessions):

```bash
./scripts/reset-admin-password.sh                 # Interactive reset for the production .env stack
./scripts/reset-admin-password.sh --demo          # Reset password for the local demo stack
./scripts/reset-admin-password.sh --dry-run       # Print SQL only (for non-Docker databases)
```

---

## Next Steps

- [Tutorials: From Zero to Production](tutorials/index.md) — scheduled tasks, private registries, multi-executor scaling, alerting, and SOP demos
- [Examples Library](../examples/README.md) — 8 self-contained runnable task examples
- [Deployment Guide](deployment.md) & [Deployment Assets](../deploy/README.md) — production rollout, dual-mode scripts, HTTPS, and intranet tunnels
- [Development Guide](development.md) — local source environment, test gates, and coding conventions
- [SDK Guide](sdk-guide.md) — Node.js / Python SDKs and private package registries
- [API Reference](api-reference.md) — REST contracts and external system integration
- [Positioning](POSITIONING.md#english) & [Roadmap](ROADMAP.md#english) — capability boundaries and upcoming milestones
