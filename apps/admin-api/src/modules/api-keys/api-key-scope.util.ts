import { ApiKeyScope } from "./entities/api-key.entity";

/**
 * AUTH-03: scope enforcement matrix — pure decision layer so tests can drive
 * every method × scope combination without HTTP.
 *
 * - `readonly`: all GET/HEAD/OPTIONS.
 * - `trigger`: readonly + POST task trigger endpoints
 *   (`/tasks/:id/trigger`, `/tasks/batch/trigger`).
 * - `manage`: everything else (all non-excluded writes).
 *
 * NF-01 / E-01 extended word list (`api_keys.scopes`, space-separated):
 * - `task:trigger` lifts the denial for single-task POST trigger paths only;
 * - `task:logs` is **required** (unless scope = manage) to read execution
 *   logs on the three read surfaces matched by `isExecutionLogReadPath`.
 *
 * Exclusions are enforced BEFORE the guard even runs: the ApiKey branch of
 * JwtAuthGuard refuses to authenticate on JWT-only surfaces (see
 * JWT_ONLY_API_KEY_PATHS in jwt-auth.guard.ts), so no scope here can ever
 * reach /api-keys management or /auth/* endpoints.
 */

/** Write methods an API Key may attempt at all (beyond read methods). */
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface ScopeRequest {
  method: string;
  /** Normalized request path with the global `api` prefix stripped
   *  (e.g. `tasks/<uuid>/trigger`). Query string must be removed. */
  path: string;
}

/** POST paths an API Key with `trigger` scope may call. */
export const TRIGGER_PATHS: readonly string[] = ["tasks/batch/trigger"];

/** True when path matches `tasks/<id>/trigger` (any task id shape). */
export function isTaskTriggerPath(path: string): boolean {
  // `batch` is not a task id — the batch trigger is whitelisted explicitly.
  return /^tasks\/(?!batch\b)[^/]+\/trigger$/.test(path);
}

/**
 * E-01（D-35）：执行日志读面路径识别。
 *
 * Matches exactly the two REST read surfaces and their SSE variant:
 *   - `tasks/<taskId>/executions/<execId>/logs[/stream]`
 *   - `tasks/executions/<execId>/logs[/stream]`（compat alias，无 taskId）
 *
 * The caller passes the result of `normalizeApiPath()` (global `api` prefix
 * already stripped). Case/leading/trailing slashes and any query string are
 * normalized here too, so this pure predicate is safe to call in isolation
 * (and a raw URL can never bypass the scope gate through its query string).
 *
 * Deliberately anchored per segment: extra path segments (`.../logs/extra`),
 * missing ids and lookalike paths are NOT matched — the scope gate must not
 * accidentally cover other GET surfaces.
 */
export function isExecutionLogReadPath(path: string): boolean {
  const normalized = path
    .split("?")[0]
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();
  return /^(?:tasks\/[^/]+\/executions\/[^/]+\/logs|tasks\/executions\/[^/]+\/logs)(?:\/stream)?$/.test(
    normalized,
  );
}

/**
 * True when path matches `mcp-hub/rpc/<profileSlug>` (Streamable-HTTP JSON-RPC 2.0).
 * JSON-RPC transports read-only calls (`initialize`, `ping`, `tools/list`, read-only
 * `tools/call`) over HTTP POST; `McpHubService.handleRpc` enforces `readonly` API-key
 * method and tool restrictions at the JSON-RPC layer.
 */
export function isMcpHubRpcPath(path: string): boolean {
  const normalized = path
    .split("?")[0]
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();
  return /^mcp-hub\/rpc\/[^/]+$/.test(normalized);
}

/**
 * Decide whether an API-Key-authenticated request is allowed by its scope.
 * Returns `true` (allow) or a Chinese denial reason carrying the required
 * scope (surfaced as the 403 message by the guard).
 */
export function scopeAllows(
  scope: ApiKeyScope,
  req: ScopeRequest,
): { allowed: boolean; reason?: string } {
  const method = req.method.toUpperCase();
  const path = req.path.replace(/^\/+|\/+$/g, "");

  // Read methods: every scope may pass.
  if (!WRITE_METHODS.has(method)) return { allowed: true };

  // From here on this is a write.
  if (scope === "manage") return { allowed: true };

  // Streamable-HTTP MCP Hub JSON-RPC 2.0 endpoint: POST is allowed across
  // readonly, trigger, and manage scopes (readonly method/tool gates are
  // enforced inside McpHubService.handleRpc).
  if (
    method === "POST" &&
    isMcpHubRpcPath(path) &&
    (scope === "readonly" || scope === "trigger")
  ) {
    return { allowed: true };
  }

  const isTriggerWrite =
    method === "POST" &&
    (TRIGGER_PATHS.includes(path) || isTaskTriggerPath(path));
  if (!isTriggerWrite) {
    // Non-trigger write.
    if (scope === "readonly") {
      return {
        allowed: false,
        reason: `当前 API Key scope 为 readonly（只读），不允许 ${method} 写操作；需要 manage 或 trigger（仅限任务触发）`,
      };
    }
    // trigger scope hitting a non-trigger write.
    return {
      allowed: false,
      reason: `当前 API Key scope 为 trigger（只读+任务触发），不允许 ${method} ${path} 写操作；需要 manage`,
    };
  }

  // Trigger write with trigger scope: allowed.
  if (scope === "trigger") return { allowed: true };

  // Trigger write with readonly scope.
  return {
    allowed: false,
    reason: `当前 API Key scope 为 readonly（只读），不允许 ${method} 写操作；需要 manage 或 trigger（仅限任务触发）`,
  };
}
