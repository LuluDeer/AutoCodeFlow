#!/usr/bin/env node
/**
 * AutoCodeFlow MCP Server
 * Exposes AutoCodeFlow task management to AI agents (Claude, Cursor, etc.)
 * via the Model Context Protocol.
 *
 * Usage:
 *   AUTOCODEFLOW_API_URL=http://localhost:3105 \
 *   AUTOCODEFLOW_API_KEY=acf_<key> \
 *   node dist/index.js
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { apiRequest, API_KEY_REFRESH_HINT, API_URL, hasApiCredential } from "./api";
import { readAccessPolicy, withAccessGuard } from "./access-policy";
import pkg from "../package.json";
import {
  withStructuredToolErrors,
  registerTaskTools,
  registerApplicationTools,
  registerMutexTools,
  registerDeploymentTools,
  registerExecutorTools,
  registerObservabilityTools,
  registerAuditTools,
  registerProjectTools,
  registerSopTools,
  registerTurnaroundTools,
  registerEmployeeTools,
  registerEnterpriseTools,
  registerWave48DiagnosticTools,
  registerGovernanceTools,
  registerWave55EnterpriseTools,
  registerWave56EnterpriseTools,
  registerWave57EnterpriseTools,
  registerWave58EnterpriseTools,
} from "./tools";
import { registerResources } from "./resources";
import { registerPrompts } from "./prompts";
import { runDoctor } from "./doctor";
import { redactUrlUserInfo } from "./redact";
import { sanitizeErrorText } from "./error-hints";

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
const server = new McpServer({
  name: "autocodeflow",
  version: pkg.version,
});

// R31-E2: 注册走 Proxy——handler 抛出的 admin-api 错误带 errorCode/params 时，
// 结果里补 structuredContent（text 逐字节不变）。Proxy 只用于注册，connect 等
// 其余方法照旧用真实 server。
const wrappedErrors = withStructuredToolErrors(server);
// PKG-03: 破坏性收敛闸包在最外层——拒绝时本地直接返回结构化错误，不发 HTTP。
const registering = withAccessGuard(wrappedErrors, readAccessPolicy());

registerTaskTools(registering, apiRequest);
registerApplicationTools(registering, apiRequest);
registerMutexTools(registering, apiRequest);
registerDeploymentTools(registering, apiRequest);
registerExecutorTools(registering, apiRequest);
registerObservabilityTools(registering, apiRequest);
registerAuditTools(registering, apiRequest);
registerProjectTools(registering, apiRequest);
registerSopTools(registering, apiRequest);
registerTurnaroundTools(registering, apiRequest);
registerEmployeeTools(registering, apiRequest);
registerEnterpriseTools(registering, apiRequest);
registerWave48DiagnosticTools(registering, apiRequest);
registerGovernanceTools(registering, apiRequest);
registerWave55EnterpriseTools(registering, apiRequest);
registerWave56EnterpriseTools(registering, apiRequest);
registerWave57EnterpriseTools(registering, apiRequest);
registerWave58EnterpriseTools(registering, apiRequest);

// Read-only MCP Resources (5 ResourceTemplates) and enterprise Prompts (4 templates).
// Resources are strictly read-only GET projections reusing apiRequest without adding privileges.
registerResources(server, apiRequest);
registerPrompts(server);

// ---------------------------------------------------------------------------
// CLI — argument handling for the bin entry (autocodeflow-mcp)
// ---------------------------------------------------------------------------
/** Server version, read from package.json (auto-synced). */
export const VERSION = pkg.version;

export interface CliDecision {
  /** 'run' starts the stdio MCP server; 'exit' prints `output` and exits; 'doctor' runs self-check. */
  action: "run" | "exit" | "doctor";
  /** Text to write to stdout when action === 'exit' (help / version). */
  output: string;
  /** Process exit code when action === 'exit'. */
  exitCode: number;
  /** Only populated when action === 'doctor': emit JSON output instead of text. */
  json?: boolean;
}

/**
 * Pure argv → decision mapping (no I/O, no process.exit) so it can be
 * unit-tested. Unknown / absent arguments keep the historical behaviour:
 * the server starts regardless of what it is passed.
 */
export function parseCliArgs(argv: string[]): CliDecision {
  const first = argv[0];
  if (first === "--help" || first === "-h") {
    return { action: "exit", exitCode: 0, output: helpText() };
  }
  if (first === "--version" || first === "-v") {
    return { action: "exit", exitCode: 0, output: `${VERSION}\n` };
  }
  if (
    first === "--doctor" ||
    (first === "--json" && argv.includes("--doctor"))
  ) {
    return {
      action: "doctor",
      output: "",
      exitCode: 0,
      json: argv.includes("--json"),
    };
  }
  return { action: "run", output: "", exitCode: 0 };
}

function helpText(): string {
  return [
    "autocodeflow-mcp — AutoCodeFlow MCP server (Model Context Protocol)",
    "",
    `Version: ${VERSION}`,
    "",
    "Runs as an MCP server over stdio (JSON-RPC on stdin/stdout). Start it",
    "without arguments and register it as an MCP server in your agent client",
    "(Claude Desktop, Cursor, ...) instead of invoking it manually.",
    "",
    "Usage:",
    "  autocodeflow-mcp                   Start the MCP server (stdio)",
    "  autocodeflow-mcp --doctor [--json] Check API connectivity, credential validity, and policy stats",
    "  autocodeflow-mcp --help            Show this help and exit",
    "  autocodeflow-mcp --version         Show version and exit",
    "",
    "Environment variables:",
    "  AUTOCODEFLOW_API_URL     Admin API base URL (default: http://localhost:3105)",
    "  AUTOCODEFLOW_API_KEY     API key (acf_..., recommended for long-lived MCP servers; sent as Authorization: Bearer)",
    "  AUTOCODEFLOW_API_TOKEN   JWT bearer token or API key (required if AUTOCODEFLOW_API_KEY is not set)",
    "  AUTOCODEFLOW_API_REFRESH_TOKEN  Optional (JWT only). Enables 401 self-heal: on access-token expiry the server refreshes once and replays the request (in-memory rotation for the process lifetime)",
    "  AUTOCODEFLOW_MCP_READONLY=1  Read-only mode: every write/destructive tool is refused; read-only tools stay available",
    "  AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE  Comma-separated allowlist of destructive tool names (\"*\" allows all). Destructive tools are disabled by default when this is unset",
    "  On 401: " + API_KEY_REFRESH_HINT + ".",
    "",
  ].join("\n");
}

/**
 * BUG-PLAT-06: Sanitize API URL for startup logs: scrub URL userinfo before
 * truncation and neutralize ANSI/control/newline characters.
 */
export function formatStartupApiUrl(apiUrl: string): string {
  return sanitizeErrorText(redactUrlUserInfo(apiUrl));
}

/**
 * BUG-PLAT-06: Safely extract and sanitize fatal error text for stderr output
 * (handles non-Error throws, scrubs URL userinfo before 256-char truncation,
 * and strips ANSI/control/newline sequences).
 */
export function formatFatalError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return sanitizeErrorText(redactUrlUserInfo(raw));
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
async function main() {
  // W-07: the missing-token check lives here (not api.ts module scope) so
  // --help/--version still work; since every tool call would 401 anyway, a
  // missing credential is fatal instead of a warning found at call time.
  if (!hasApiCredential()) {
    process.stderr.write(
      "[autocodeflow-mcp] ERROR: neither AUTOCODEFLOW_API_KEY nor AUTOCODEFLOW_API_TOKEN is set — every tool call would be rejected with 401. " +
        "Create an API key (acf_...) or get a JWT token (e.g. via acf login / POST /api/auth/login) and export it, then restart.\n",
    );
    process.exit(1);
  }
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(
    `[autocodeflow-mcp] Server started. API: ${formatStartupApiUrl(API_URL)}\n`,
  );
}

/**
 * Bin entry: resolve CLI args first (--help / --version / --doctor exit
 * before starting stdio transport), otherwise start the stdio server as before.
 */
export function runCli(argv: string[]): void {
  const decision = parseCliArgs(argv);
  if (decision.action === "exit") {
    process.stdout.write(decision.output);
    process.exit(decision.exitCode);
  }
  if (decision.action === "doctor") {
    runDoctor({ json: Boolean(decision.json) })
      .then((result) => {
        process.stdout.write(result.output);
        process.exit(result.exitCode);
      })
      .catch((err: unknown) => {
        process.stderr.write(
          `[autocodeflow-mcp] Doctor fatal: ${formatFatalError(err)}\n`,
        );
        process.exit(1);
      });
    return;
  }
  main().catch((err: unknown) => {
    process.stderr.write(`[autocodeflow-mcp] Fatal: ${formatFatalError(err)}\n`);
    process.exit(1);
  });
}

// Auto-run only when executed directly (node dist/index.js / ts-node);
// skipped under vitest so the module can be imported for unit tests.
if (
  !process.env.VITEST &&
  typeof require !== "undefined" &&
  typeof module !== "undefined" &&
  require.main === module
) {
  runCli(process.argv.slice(2));
}
