/**
 * `--doctor [--json]` self-check for AutoCodeFlow MCP Server.
 *
 * Verifies:
 *   1. `AUTOCODEFLOW_API_URL` connectivity (`GET /health/ready`, fallback `GET /health`)
 *   2. Active credential identity & validity (`GET /presence/overview` for API keys,
 *      `GET /auth/profile` with fallback to `/presence/overview` for JWTs)
 *   3. Effective `AccessPolicy` and `readonly / mutating / destructive` tool counts
 *      plus registered MCP Resources & Prompts counts.
 *
 * Security invariant: NEVER prints, serializes, or reflects raw tokens, API keys,
 * refresh tokens, or URL userinfo in either text or JSON output.
 */
import pkg from "../package.json";
import {
  API_KEY_PREFIX,
  API_KEY_REFRESH_HINT,
  normalizeApiBase,
  unwrap,
} from "./api";
import {
  TOOL_TIERS,
  decideAccess,
  readAccessPolicy,
  type AccessPolicy,
  type ToolTier,
} from "./access-policy";
import { sanitizeErrorText } from "./error-hints";
import { PROMPT_CATALOG } from "./prompts";
import { redactUrlUserInfo } from "./redact";
import { RESOURCE_TEMPLATES } from "./resources";

export const DEFAULT_DOCTOR_TIMEOUT_MS = 10_000;

/**
 * Registered MCP tools whose backing admin-api endpoints require a user JWT
 * and/or ADMIN role (API keys receive 401 API_KEY_JWT_ONLY_SURFACE or 403).
 * Verified against registered tool descriptions by `doctor.test.ts`.
 */
export const JWT_OR_ADMIN_TOOL_NAMES: readonly string[] = [
  "create_application",
  "update_application",
  "delete_application",
  "analyze_application",
  "create_mutex_group",
  "update_mutex_group",
  "delete_mutex_group",
  "upgrade_deployment",
  "stop_deployment",
  "list_pending_approvals",
  "approve_deployment",
  "reject_deployment",
  "cancel_deployment",
  "sop_list",
  "sop_get",
  "sop_assignments_pending",
  "agent_session_list",
  "agent_session_get",
  "sop_clarification_reply",
  "send_agent_message",
  "cancel_agent_session",
  "decide_agent_approval",
  "get_event_subscriptions_health",
  "list_expiring_credentials",
  "search_mcp_cached_tools",
  "verify_evidence_pack",
  "probe_mcp_server",
  "get_ops_briefing",
  "preflight_employee",
  "explain_policy",
  "simulate_change_impact",
  "get_delivery_diagnostics",
  "run_control_plane_doctor",
  "preview_doctor_fix",
  "preview_env_promotion",
  "list_orchestration_blueprints",
  "classify_shell_readonly",
  "inspect_cron_fleet_clashes",
  "inspect_capability_surface",
  "search_mcp_tools_bm25",
  "get_dependency_dag_graph",
  "get_employee_skill_matrix",
  "preflight_tool_call_sandbox",
  "simulate_llm_failover_chaos",
  "list_mcp_hub_profiles",
  "list_employee_roundtables",
  "get_kb_index_health",
  "get_traffic_lanes_status",
] as const;

export type CredentialSource =
  | "AUTOCODEFLOW_API_KEY"
  | "AUTOCODEFLOW_API_TOKEN"
  | null;

export type CredentialKind = "api_key" | "jwt" | null;

export interface DoctorConnectivityCheck {
  ok: boolean;
  reachable: boolean;
  endpoint: string;
  statusCode: number | null;
  serverStatus: string | null;
  latencyMs: number;
  error?: string;
}

export interface DoctorIdentitySummary {
  userId?: string;
  username?: string;
  role?: string;
}

export interface DoctorPresenceSummary {
  degraded?: boolean;
  employees?: number;
  activeSessions?: number;
  executorsOnline?: number;
}

export interface DoctorAuthCheck {
  ok: boolean;
  configured: boolean;
  source: CredentialSource;
  credentialKind: CredentialKind;
  hasRefreshToken: boolean;
  endpoint: string | null;
  statusCode: number | null;
  latencyMs: number | null;
  skipped?: boolean;
  identity?: DoctorIdentitySummary;
  presenceSummary?: DoctorPresenceSummary;
  error?: string;
  hint?: string;
}

export interface TierToolStats {
  total: number;
  enabled: number;
  blocked: number;
}

export interface DoctorPolicyReport {
  readonlyMode: boolean;
  allowDestructiveMode: "none" | "allowlist" | "all";
  allowDestructiveCount: number;
  allowDestructiveList: string[];
  tools: {
    total: number;
    enabled: number;
    blocked: number;
    readonly: TierToolStats;
    mutating: TierToolStats;
    destructive: TierToolStats;
  };
  resources: number;
  prompts: number;
}

export interface DoctorReport {
  ok: boolean;
  version: string;
  apiUrl: string;
  apiBase: string;
  connectivity: DoctorConnectivityCheck;
  auth: DoctorAuthCheck;
  policy: DoctorPolicyReport;
  warnings: string[];
}

export interface DoctorOptions {
  json?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  version?: string;
}

export interface DoctorRunResult {
  report: DoctorReport;
  output: string;
  exitCode: 0 | 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * BUG-PLAT-06: Scrub explicit env secrets, URL userinfo, Bearer tokens, `acf_*`
 * API keys, and `eyJ*` JWTs BEFORE running `sanitizeErrorText` (which truncates
 * at 256 chars). Scrubbing prior to truncation ensures credentials straddling
 * the 256-char boundary are completely replaced rather than sliced into an
 * unmatchable plaintext prefix.
 */
export function scrubSecrets(
  text: string,
  secrets: readonly string[],
  maxLength?: number,
): string {
  let out = text;
  const sortedSecrets = [...secrets]
    .filter((s) => s.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const secret of sortedSecrets) {
    if (out.includes(secret)) {
      out = out.split(secret).join("[redacted]");
    }
  }
  out = redactUrlUserInfo(out);
  out = out.replace(
    /\b(Bearer)[ \t]+(\[redacted\]|[^\s"',;)\]}>]+)/gi,
    (whole: string, scheme: string, token: string) =>
      token === "[redacted]" ? whole : `${scheme} [redacted]`,
  );
  out = out.replace(/\bacf_[A-Za-z0-9._-]{3,}[A-Za-z0-9_-]/g, "[redacted]");
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{3,}\.[A-Za-z0-9_-]{6,}(?![A-Za-z0-9_-])/g,
    "[redacted]",
  );
  return sanitizeErrorText(out, maxLength);
}

function resolveEnvCredential(env: NodeJS.ProcessEnv): {
  token: string;
  configured: boolean;
  source: CredentialSource;
  credentialKind: CredentialKind;
  hasRefreshToken: boolean;
  secretsToScrub: string[];
} {
  const apiKey = (env.AUTOCODEFLOW_API_KEY ?? "").trim();
  const apiToken = (env.AUTOCODEFLOW_API_TOKEN ?? "").trim();
  const refreshToken = (env.AUTOCODEFLOW_API_REFRESH_TOKEN ?? "").trim();
  const secretsToScrub = [apiKey, apiToken, refreshToken].filter(
    (s) => s.length > 0,
  );

  if (apiKey) {
    return {
      token: apiKey,
      configured: true,
      source: "AUTOCODEFLOW_API_KEY",
      credentialKind: "api_key",
      hasRefreshToken: false,
      secretsToScrub,
    };
  }
  if (apiToken) {
    const isApiKey = apiToken.startsWith(API_KEY_PREFIX);
    return {
      token: apiToken,
      configured: true,
      source: "AUTOCODEFLOW_API_TOKEN",
      credentialKind: isApiKey ? "api_key" : "jwt",
      hasRefreshToken: !isApiKey && refreshToken.length > 0,
      secretsToScrub,
    };
  }
  return {
    token: "",
    configured: false,
    source: null,
    credentialKind: null,
    hasRefreshToken: false,
    secretsToScrub,
  };
}

/**
 * Pure computation of effective tool counts by tier under `policy`.
 */
export function computePolicyReport(policy: AccessPolicy): DoctorPolicyReport {
  const tiers: Record<ToolTier, TierToolStats> = {
    readonly: { total: 0, enabled: 0, blocked: 0 },
    mutating: { total: 0, enabled: 0, blocked: 0 },
    destructive: { total: 0, enabled: 0, blocked: 0 },
  };

  for (const [toolName, tier] of Object.entries(TOOL_TIERS)) {
    const bucket = tiers[tier];
    bucket.total += 1;
    if (decideAccess(toolName, tier, policy).allowed) {
      bucket.enabled += 1;
    } else {
      bucket.blocked += 1;
    }
  }

  const total =
    tiers.readonly.total + tiers.mutating.total + tiers.destructive.total;
  const enabled =
    tiers.readonly.enabled + tiers.mutating.enabled + tiers.destructive.enabled;
  const blocked = total - enabled;

  let allowDestructiveMode: "none" | "allowlist" | "all";
  let allowDestructiveList: string[];
  let allowDestructiveCount: number;

  if (policy.allowDestructive === "*") {
    allowDestructiveMode = "all";
    allowDestructiveList = [];
    allowDestructiveCount = tiers.destructive.total;
  } else if (policy.allowDestructive.size > 0) {
    allowDestructiveMode = "allowlist";
    allowDestructiveList = [...policy.allowDestructive].sort();
    allowDestructiveCount = allowDestructiveList.length;
  } else {
    allowDestructiveMode = "none";
    allowDestructiveList = [];
    allowDestructiveCount = 0;
  }

  return {
    readonlyMode: policy.readonlyMode,
    allowDestructiveMode,
    allowDestructiveCount,
    allowDestructiveList,
    tools: {
      total,
      enabled,
      blocked,
      readonly: tiers.readonly,
      mutating: tiers.mutating,
      destructive: tiers.destructive,
    },
    resources: RESOURCE_TEMPLATES.length,
    prompts: PROMPT_CATALOG.length,
  };
}

interface ProbeResponse {
  ok: boolean;
  reachable: boolean;
  statusCode: number | null;
  latencyMs: number;
  payload: unknown;
  errorText?: string;
}

async function probeGet(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  secretsToScrub: readonly string[],
): Promise<ProbeResponse> {
  const started = Date.now();
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers,
      signal,
    });
    const latencyMs = Math.max(0, Date.now() - started);
    const rawText = await res.text();
    let payload: unknown = null;
    if (rawText.trim().length > 0) {
      try {
        payload = unwrap<unknown>(JSON.parse(rawText));
      } catch {
        payload = null;
      }
    }
    if (res.ok) {
      return {
        ok: true,
        reachable: true,
        statusCode: res.status,
        latencyMs,
        payload,
      };
    }
    const detail = extractErrorMessage(payload, rawText);
    return {
      ok: false,
      reachable: true,
      statusCode: res.status,
      latencyMs,
      payload,
      errorText: scrubSecrets(detail || `HTTP ${res.status}`, secretsToScrub),
    };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - started);
    if (signal.aborted) {
      return {
        ok: false,
        reachable: false,
        statusCode: null,
        latencyMs,
        payload: null,
        errorText: `Request timed out after ${timeoutMs}ms`,
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    const cause =
      err instanceof Error &&
      (err as Error & { cause?: unknown }).cause instanceof Error
        ? ((err as Error & { cause: Error }).cause.message ?? "")
        : "";
    const combined = cause && !msg.includes(cause) ? `${msg} (${cause})` : msg;
    return {
      ok: false,
      reachable: false,
      statusCode: null,
      latencyMs,
      payload: null,
      errorText: scrubSecrets(combined || "Network request failed", secretsToScrub),
    };
  }
}

function extractErrorMessage(payload: unknown, rawText: string): string {
  if (isRecord(payload)) {
    if (typeof payload.message === "string" && payload.message.trim()) {
      return payload.message;
    }
    if (Array.isArray(payload.message) && payload.message.length > 0) {
      return payload.message.map(String).join("; ");
    }
    if (typeof payload.error === "string" && payload.error.trim()) {
      return payload.error;
    }
  }
  return rawText.trim();
}

async function checkConnectivity(
  fetchImpl: typeof fetch,
  apiBase: string,
  timeoutMs: number,
  secretsToScrub: readonly string[],
): Promise<DoctorConnectivityCheck> {
  const endpoints = ["/health/ready", "/health"] as const;
  let lastEndpoint: string = endpoints[0];
  let lastProbe: ProbeResponse | null = null;

  for (let i = 0; i < endpoints.length; i += 1) {
    const endpoint = endpoints[i];
    lastEndpoint = endpoint;
    const probe = await probeGet(
      fetchImpl,
      `${apiBase}${endpoint}`,
      { Accept: "application/json" },
      timeoutMs,
      secretsToScrub,
    );
    lastProbe = probe;

    if (
      !probe.ok &&
      (probe.statusCode === 404 || probe.statusCode === 405) &&
      i < endpoints.length - 1
    ) {
      continue;
    }
    break;
  }

  const probe = lastProbe!;
  const serverStatus =
    isRecord(probe.payload) && typeof probe.payload.status === "string"
      ? scrubSecrets(probe.payload.status, secretsToScrub, 64)
      : null;

  if (
    probe.ok &&
    serverStatus !== "unhealthy" &&
    serverStatus !== "not_ready"
  ) {
    return {
      ok: true,
      reachable: true,
      endpoint: lastEndpoint,
      statusCode: probe.statusCode,
      serverStatus: serverStatus ?? "ok",
      latencyMs: probe.latencyMs,
    };
  }

  const error =
    probe.errorText ??
    (serverStatus
      ? `Admin API reported status "${serverStatus}"`
      : `Health probe failed (HTTP ${probe.statusCode ?? "unknown"})`);

  return {
    ok: false,
    reachable: probe.reachable,
    endpoint: lastEndpoint,
    statusCode: probe.statusCode,
    serverStatus,
    latencyMs: probe.latencyMs,
    error,
  };
}

function extractIdentity(
  payload: unknown,
  secretsToScrub: readonly string[],
): DoctorIdentitySummary | undefined {
  if (!isRecord(payload)) return undefined;
  const identity: DoctorIdentitySummary = {};
  if (typeof payload.id === "number" || typeof payload.id === "string") {
    identity.userId = scrubSecrets(String(payload.id), secretsToScrub);
  }
  if (typeof payload.username === "string" && payload.username.trim()) {
    identity.username = scrubSecrets(payload.username, secretsToScrub);
  }
  if (typeof payload.role === "string" && payload.role.trim()) {
    identity.role = scrubSecrets(payload.role, secretsToScrub);
  }
  return Object.keys(identity).length > 0 ? identity : undefined;
}

function extractPresenceSummary(
  payload: unknown,
): DoctorPresenceSummary | undefined {
  if (!isRecord(payload)) return undefined;
  const summary: DoctorPresenceSummary = {};
  if (typeof payload.degraded === "boolean") {
    summary.degraded = payload.degraded;
  }
  if (Array.isArray(payload.employees)) {
    summary.employees = payload.employees.length;
  }
  if (Array.isArray(payload.activeSessions)) {
    summary.activeSessions = payload.activeSessions.length;
  }
  if (
    isRecord(payload.executors) &&
    typeof payload.executors.online === "number"
  ) {
    summary.executorsOnline = payload.executors.online;
  }
  return Object.keys(summary).length > 0 ? summary : undefined;
}

async function checkAuth(
  fetchImpl: typeof fetch,
  apiBase: string,
  cred: ReturnType<typeof resolveEnvCredential>,
  connectivityReachable: boolean,
  timeoutMs: number,
): Promise<DoctorAuthCheck> {
  if (!cred.configured) {
    return {
      ok: false,
      configured: false,
      source: null,
      credentialKind: null,
      hasRefreshToken: false,
      endpoint: null,
      statusCode: null,
      latencyMs: null,
      error:
        "Neither AUTOCODEFLOW_API_KEY nor AUTOCODEFLOW_API_TOKEN is set.",
      hint: API_KEY_REFRESH_HINT,
    };
  }

  if (!connectivityReachable) {
    return {
      ok: false,
      configured: true,
      source: cred.source,
      credentialKind: cred.credentialKind,
      hasRefreshToken: cred.hasRefreshToken,
      endpoint: null,
      statusCode: null,
      latencyMs: null,
      skipped: true,
      error: "Skipped credential check because Admin API is unreachable.",
    };
  }

  // On admin-api, `/auth/profile` is JWT-only (API keys receive 401 API_KEY_JWT_ONLY_SURFACE),
  // whereas `/presence/overview` accepts both API keys (any scope) and JWTs.
  const endpoints: readonly string[] =
    cred.credentialKind === "jwt"
      ? ["/auth/profile", "/presence/overview"]
      : ["/presence/overview", "/auth/profile"];

  let usedEndpoint = endpoints[0];
  let probe: ProbeResponse | null = null;

  for (let i = 0; i < endpoints.length; i += 1) {
    const endpoint = endpoints[i];
    usedEndpoint = endpoint;
    probe = await probeGet(
      fetchImpl,
      `${apiBase}${endpoint}`,
      {
        Accept: "application/json",
        Authorization: `Bearer ${cred.token}`,
      },
      timeoutMs,
      cred.secretsToScrub,
    );
    if (
      !probe.ok &&
      (probe.statusCode === 404 || probe.statusCode === 405) &&
      i < endpoints.length - 1
    ) {
      continue;
    }
    break;
  }

  const finalProbe = probe!;
  if (finalProbe.ok) {
    const identity =
      usedEndpoint === "/auth/profile"
        ? extractIdentity(finalProbe.payload, cred.secretsToScrub)
        : undefined;
    const presenceSummary =
      usedEndpoint === "/presence/overview"
        ? extractPresenceSummary(finalProbe.payload)
        : undefined;

    return {
      ok: true,
      configured: true,
      source: cred.source,
      credentialKind: cred.credentialKind,
      hasRefreshToken: cred.hasRefreshToken,
      endpoint: usedEndpoint,
      statusCode: finalProbe.statusCode,
      latencyMs: finalProbe.latencyMs,
      ...(identity ? { identity } : {}),
      ...(presenceSummary ? { presenceSummary } : {}),
    };
  }

  const hint =
    finalProbe.statusCode === 401
      ? API_KEY_REFRESH_HINT
      : finalProbe.statusCode === 403
        ? "Credential authenticated but lacked permission for the probe endpoint."
        : undefined;

  return {
    ok: false,
    configured: true,
    source: cred.source,
    credentialKind: cred.credentialKind,
    hasRefreshToken: cred.hasRefreshToken,
    endpoint: usedEndpoint,
    statusCode: finalProbe.statusCode,
    latencyMs: finalProbe.latencyMs,
    error:
      finalProbe.errorText ??
      `Authentication check failed (HTTP ${finalProbe.statusCode ?? "unknown"})`,
    ...(hint ? { hint } : {}),
  };
}

/**
 * Run all `--doctor` checks and return the structured, fully sanitized report.
 */
export async function diagnoseMcpServer(
  options: DoctorOptions = {},
): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DOCTOR_TIMEOUT_MS;
  const version = options.version ?? pkg.version;

  const rawApiUrl =
    (env.AUTOCODEFLOW_API_URL ?? "").trim() || "http://localhost:3105";
  const rawApiBase = normalizeApiBase(rawApiUrl);
  const cred = resolveEnvCredential(env);
  const policy = computePolicyReport(readAccessPolicy(env));

  const connectivity = await checkConnectivity(
    fetchImpl,
    rawApiBase,
    timeoutMs,
    cred.secretsToScrub,
  );
  const auth = await checkAuth(
    fetchImpl,
    rawApiBase,
    cred,
    connectivity.reachable,
    timeoutMs,
  );

  const warnings: string[] = [];
  if (auth.credentialKind === "api_key") {
    warnings.push(
      `API key credential detected (${auth.source ?? "AUTOCODEFLOW_API_KEY"}): ` +
        `${JWT_OR_ADMIN_TOOL_NAMES.length} of ${policy.tools.total} registered tools require a user JWT and/or ADMIN role ` +
        `(they will return 401/403 when called with an API key). Use AUTOCODEFLOW_API_TOKEN with a user JWT ` +
        `(and optionally AUTOCODEFLOW_API_REFRESH_TOKEN) to access ADMIN or JWT-only tools.`,
    );
  }

  return {
    ok: connectivity.ok && auth.ok,
    version,
    apiUrl: redactUrlUserInfo(rawApiUrl),
    apiBase: redactUrlUserInfo(rawApiBase),
    connectivity,
    auth,
    policy,
    warnings,
  };
}

/** Format a human-readable diagnostic summary (strictly free of secret material). */
export function formatDoctorText(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push(`AutoCodeFlow MCP Doctor (v${report.version})`);
  lines.push(`API URL: ${report.apiUrl} (base: ${report.apiBase})`);
  lines.push("");

  // Connectivity
  const conn = report.connectivity;
  if (conn.ok) {
    lines.push(
      `[PASS] Connectivity: ${conn.endpoint} → HTTP ${conn.statusCode} (${conn.serverStatus ?? "ok"}, ${conn.latencyMs}ms)`,
    );
  } else {
    const codePart = conn.statusCode !== null ? `HTTP ${conn.statusCode}` : "unreachable";
    lines.push(
      `[FAIL] Connectivity: ${conn.endpoint} → ${codePart} (${conn.latencyMs}ms)${conn.error ? ` — ${conn.error}` : ""}`,
    );
  }

  // Auth
  const auth = report.auth;
  if (auth.ok) {
    const kindLabel = auth.credentialKind ?? "unknown";
    const sourceLabel = auth.source ?? "none";
    const details: string[] = [];
    if (auth.identity?.username) {
      details.push(
        auth.identity.role
          ? `${auth.identity.username} (${auth.identity.role})`
          : auth.identity.username,
      );
    }
    if (auth.presenceSummary) {
      const parts: string[] = [];
      if (auth.presenceSummary.executorsOnline !== undefined) {
        parts.push(`executorsOnline=${auth.presenceSummary.executorsOnline}`);
      }
      if (auth.presenceSummary.employees !== undefined) {
        parts.push(`employees=${auth.presenceSummary.employees}`);
      }
      if (auth.presenceSummary.activeSessions !== undefined) {
        parts.push(`activeSessions=${auth.presenceSummary.activeSessions}`);
      }
      if (auth.presenceSummary.degraded !== undefined) {
        parts.push(`degraded=${auth.presenceSummary.degraded}`);
      }
      if (parts.length > 0) details.push(parts.join(", "));
    }
    if (auth.hasRefreshToken) {
      details.push("refresh=enabled");
    }
    const detailSuffix = details.length > 0 ? ` [${details.join("; ")}]` : "";
    lines.push(
      `[PASS] Credential: ${sourceLabel} (${kindLabel}) verified via ${auth.endpoint} (HTTP ${auth.statusCode}, ${auth.latencyMs}ms)${detailSuffix}`,
    );
  } else if (!auth.configured) {
    lines.push(`[FAIL] Credential: not configured — ${auth.error ?? "missing credential"}`);
    if (auth.hint) {
      lines.push(`       Hint: ${auth.hint}`);
    }
  } else if (auth.skipped) {
    lines.push(
      `[FAIL] Credential: ${auth.source} (${auth.credentialKind}) — ${auth.error ?? "skipped"}`,
    );
  } else {
    const codePart = auth.statusCode !== null ? `HTTP ${auth.statusCode}` : "error";
    lines.push(
      `[FAIL] Credential: ${auth.source} (${auth.credentialKind}) via ${auth.endpoint ?? "n/a"} → ${codePart}${auth.error ? ` — ${auth.error}` : ""}`,
    );
    if (auth.hint) {
      lines.push(`       Hint: ${auth.hint}`);
    }
  }

  // Policy & Capabilities
  const pol = report.policy;
  const modeDesc = pol.readonlyMode
    ? "readonly (AUTOCODEFLOW_MCP_READONLY=1)"
    : pol.allowDestructiveMode === "all"
      ? "full (AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE=*)"
      : pol.allowDestructiveMode === "allowlist"
        ? `standard + destructive allowlist (${pol.allowDestructiveCount})`
        : "standard (destructive disabled by default)";
  lines.push("");
  lines.push(`[INFO] Access Policy: ${modeDesc}`);
  lines.push(
    `       Tools: ${pol.tools.enabled}/${pol.tools.total} enabled (${pol.tools.blocked} blocked)`,
  );
  lines.push(
    `         - readonly:    ${pol.tools.readonly.enabled}/${pol.tools.readonly.total}`,
  );
  lines.push(
    `         - mutating:    ${pol.tools.mutating.enabled}/${pol.tools.mutating.total}`,
  );
  lines.push(
    `         - destructive: ${pol.tools.destructive.enabled}/${pol.tools.destructive.total}`,
  );
  lines.push(
    `       Resources: ${pol.resources} read-only templates | Prompts: ${pol.prompts} enterprise templates`,
  );

  if (report.warnings.length > 0) {
    lines.push("");
    for (const warning of report.warnings) {
      lines.push(`[WARN] ${warning}`);
    }
  }

  lines.push("");
  lines.push(
    report.ok
      ? "Status: OK — MCP server is ready."
      : "Status: FAILED — resolve connectivity or credential errors above.",
  );

  return `${lines.join("\n")}\n`;
}

/**
 * Execute `--doctor [--json]` and return formatted output + process exit code (`0` or `1`).
 */
export async function runDoctor(
  options: DoctorOptions = {},
): Promise<DoctorRunResult> {
  const report = await diagnoseMcpServer(options);
  const output = options.json
    ? `${JSON.stringify(report, null, 2)}\n`
    : formatDoctorText(report);
  return {
    report,
    output,
    exitCode: report.ok ? 0 : 1,
  };
}
