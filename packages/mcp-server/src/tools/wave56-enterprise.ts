/**
 * Wave 56 enterprise safety, cron governance, capability surface & BM25 search
 * MCP tools (4 strictly read-only tools, 88 -> 92 total):
 *
 *   - classify_shell_readonly
 *       POST /agent/safety/classify-shell
 *   - inspect_cron_fleet_clashes
 *       GET  /scheduler/cron-governance/fleet-clashes
 *   - inspect_capability_surface
 *       GET  /capabilities/surface/:key/inspect
 *   - search_mcp_tools_bm25
 *       POST /agent/context-tools/search-bm25
 *
 * Input constraints align verbatim with backend admin-api DTOs (this package
 * does not import admin-api directly; bounds are restated here and locked by
 * unit tests in `__tests__/wave56-enterprise.test.ts` and static DTO parity
 * reconciliation in `scripts/check-mcp-admin-dto-reconcile.mjs`):
 *   - classify_shell_readonly: ClassifyShellDto —
 *     `command` non-empty string, 1..16384 code points;
 *   - inspect_cron_fleet_clashes: FleetClashesQueryDto —
 *     optional integer `windowHours` in 1..168 (backend default 168);
 *   - inspect_capability_surface: CapabilitySurfaceController.inspect —
 *     path param `key`, non-empty string of at most 128 code points without
 *     control characters, URL-encoded with `encodeURIComponent`;
 *   - search_mcp_tools_bm25: SearchToolsBm25Dto + Bm25CatalogToolInputDto —
 *     `query` (max 500), optional `serverId` (max 128), optional integer
 *     `limit` (1..30, default 8), optional `tools` array (max 500 items, each
 *     with `name` 1..200, optional `serverId` max 128, optional nullable
 *     `serverName` max 200, optional nullable `description` max 4000, optional
 *     nullable `inputSchema` object, optional `readOnlyHint` boolean).
 *
 * All 4 backing endpoints declare `@Roles(UserRole.ADMIN, UserRole.USER)` with
 * zero write side effects (JWT-only: `RolesGuard` rejects `acf_*` API keys with
 * HTTP 403 because `ApiKeyUser` carries no `role`). All outputs pass two-layer
 * redaction (`redactSensitive` + `redactUrlUserInfoDeep`) and 64 KiB UTF-8
 * byte-bounded valid-JSON truncation (`boundedSanitizedJsonContent`).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { textWithin } from "./shared";
import type { ApiCall } from "./shared";
import {
  WAVE48_MAX_OUTPUT_BYTES,
  boundedSanitizedJsonContent,
} from "./wave48-diagnostics";

/** Canonical names of the 4 read-only Wave 56 enterprise MCP tools. */
export const WAVE56_ENTERPRISE_TOOL_NAMES = [
  "classify_shell_readonly",
  "inspect_cron_fleet_clashes",
  "inspect_capability_surface",
  "search_mcp_tools_bm25",
] as const;

export type Wave56EnterpriseToolName =
  (typeof WAVE56_ENTERPRISE_TOOL_NAMES)[number];

/** Maximum UTF-8 byte budget for Wave 56 tool JSON outputs (64 KiB). */
export const WAVE56_MAX_OUTPUT_BYTES = WAVE48_MAX_OUTPUT_BYTES;

/** Maximum code-point length for `classify_shell_readonly.command` (`ClassifyShellDto`). */
export const WAVE56_SHELL_COMMAND_MAX_LENGTH = 16_384;

/** Lookahead window bounds in hours for `inspect_cron_fleet_clashes` (`FleetClashesQueryDto`). */
export const WAVE56_CRON_WINDOW_MIN_HOURS = 1;
export const WAVE56_CRON_WINDOW_MAX_HOURS = 168;

/** Maximum code-point length for `inspect_capability_surface.key` (`CapabilitySurfaceService`). */
export const WAVE56_CAPABILITY_KEY_MAX_LENGTH = 128;

/** Bounds for `search_mcp_tools_bm25` (`SearchToolsBm25Dto` / `Bm25CatalogToolInputDto`). */
export const WAVE56_BM25_QUERY_MAX_LENGTH = 500;
export const WAVE56_BM25_SERVER_ID_MAX_LENGTH = 128;
export const WAVE56_BM25_LIMIT_MIN = 1;
export const WAVE56_BM25_LIMIT_MAX = 30;
export const WAVE56_BM25_MAX_INLINE_TOOLS = 500;
export const WAVE56_BM25_TOOL_NAME_MAX_LENGTH = 200;
export const WAVE56_BM25_SERVER_NAME_MAX_LENGTH = 200;
export const WAVE56_BM25_TOOL_DESCRIPTION_MAX_LENGTH = 4_000;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Inline tool catalog item schema aligned verbatim with `Bm25CatalogToolInputDto`
 * (`apps/admin-api/src/modules/agent/tool-search-microcompact/dto/tool-search-microcompact.dto.ts`).
 * Declared as a module-level `z.object(...)` constant so static DTO parity guards
 * resolve both outer `tools` `.max(500)` (`maxItems`) and nested item bounds cleanly.
 */
export const BM25_CATALOG_TOOL_ITEM = z
  .object({
    name: textWithin(200)
      .refine((v) => v.length >= 1, "tool name must be non-empty")
      .describe(
        "Tool name (supports camelCase, snake_case, hyphenated, and CJK tokens; 1..200 chars)",
      ),
    serverId: textWithin(128)
      .optional()
      .describe(
        "Optional owning MCP server ID (max 128 chars; defaults to 'inline' on the server)",
      ),
    serverName: textWithin(200)
      .nullable()
      .optional()
      .describe("Optional human-readable MCP server name (max 200 chars)"),
    description: textWithin(4000)
      .nullable()
      .optional()
      .describe("Optional tool description indexed by BM25 (max 4000 chars)"),
    inputSchema: z
      .record(z.string(), z.unknown())
      .nullable()
      .optional()
      .describe(
        "Optional tool parameter JSON Schema (property names and descriptions are recursively indexed up to depth 5)",
      ),
    readOnlyHint: z
      .boolean()
      .optional()
      .describe("Optional flag declaring whether the tool is read-only"),
  })
  .strict();

// Inline .min/.max/textWithin bounds directly in each tool registration so
// static DTO parity guards can inspect them without losing visibility across factories.
export function registerWave56EnterpriseTools(
  server: McpServer,
  call: ApiCall,
): void {
  // ---- classify_shell_readonly ----------------------------------------------
  server.tool(
    "classify_shell_readonly",
    "JWT-only (USER/ADMIN). Offline, zero-execution safety classifier for shell commands via POST /agent/safety/classify-shell. Parses compound pipelines, quotes, redirects, dangerous environment overrides, command substitutions, and subcommand/flag allowlists plus the non-overridable destructive denylist to classify whether a command is read_only_safe, requires_approval, or hard_denied. Performs zero I/O and never executes the command. Returns { verdict, segments: [{ raw, command, verdict, reason }], summary, hardDenyCategory? }. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds aligned verbatim with ClassifyShellDto (@MinLength(1) / @MaxLength(SHELL_CLASSIFIER_MAX_COMMAND_LENGTH=16384))
      command: textWithin(16384)
        .refine(
          (v) => v.length >= 1,
          "command must be a non-empty shell command string (1..16384 chars)",
        )
        .describe(
          "Raw shell command string to classify offline without execution (1..16384 chars, e.g. 'git log -n 20 --oneline | head -n 20')",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ command }) => {
      const data = await call<unknown>("POST", "/agent/safety/classify-shell", {
        command,
      });
      return boundedSanitizedJsonContent(data, WAVE56_MAX_OUTPUT_BYTES);
    },
  );

  // ---- inspect_cron_fleet_clashes -------------------------------------------
  server.tool(
    "inspect_cron_fleet_clashes",
    "JWT-only (USER/ADMIN). Scan enabled scheduled tasks and personal automations visible to the caller for top-of-hour (:00), half-hour (:30), and high-concurrency thundering-herd cron clashes via GET /scheduler/cron-governance/fleet-clashes. Computes before/after peak concurrency under deterministic per-job SHA-256 stagger offsets and returns peak minute clusters plus per-job staggerWindowMs recommendations without mutating any schedules. Returns { analyzedAt, analysisWindowHours, totalJobsScanned, validCronJobs, invalidCronJobsSkipped, topOfHourJobCount, halfHourJobCount, peakConcurrencyBefore, peakConcurrencyAfter, peakReductionCount, peakReductionPercent, peakSlotBeforeAt, peakSlotAfterAt, sourcesScanned, peakClusters, recommendations }. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds aligned verbatim with FleetClashesQueryDto (@IsInt() / @Min(1) / @Max(168))
      windowHours: z
        .number()
        .int()
        .min(1)
        .max(168)
        .optional()
        .describe(
          "Optional fleet clash analysis lookahead window in hours (integer 1..168; backend default 168 = 7 days)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ windowHours }) => {
      const params = new URLSearchParams();
      if (windowHours !== undefined) {
        params.set("windowHours", String(windowHours));
      }
      const qs = params.toString();
      if (qs) {
        const data = await call<unknown>(
          "GET",
          `/scheduler/cron-governance/fleet-clashes?${qs}`,
        );
        return boundedSanitizedJsonContent(data, WAVE56_MAX_OUTPUT_BYTES);
      }
      const data = await call<unknown>(
        "GET",
        "/scheduler/cron-governance/fleet-clashes",
      );
      return boundedSanitizedJsonContent(data, WAVE56_MAX_OUTPUT_BYTES);
    },
  );

  // ---- inspect_capability_surface -------------------------------------------
  server.tool(
    "inspect_capability_surface",
    "JWT-only (USER/ADMIN). Inspect the canonical 7-dimension declared permission surface (tools, egressHosts, hooks, mcpServers, envKeys, fsScopes, dangerousFlags) and deterministic SHA-256 surface hash of any installed capability visible to the caller via GET /capabilities/surface/:key/inspect. Strictly read-only with zero mutations; returns { key, version, declaredSurface, declaredSurfaceHash }. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Aligned with CapabilitySurfaceService.inspectCapability (non-empty, max 128 chars)
      key: textWithin(128)
        .refine(
          (v) => v.trim().length > 0 && !hasControlChar(v),
          "key must be a non-empty capability key of at most 128 chars without control characters",
        )
        .describe(
          "Installed capability key to inspect (e.g. 'browser', 'filesystem'; 1..128 chars, URL-encoded on the wire)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ key }) => {
      const trimmed = key.trim();
      const data = await call<unknown>(
        "GET",
        `/capabilities/surface/${encodeURIComponent(trimmed)}/inspect`,
      );
      return boundedSanitizedJsonContent(data, WAVE56_MAX_OUTPUT_BYTES);
    },
  );

  // ---- search_mcp_tools_bm25 ------------------------------------------------
  server.tool(
    "search_mcp_tools_bm25",
    "JWT-only (USER/ADMIN). Run zero-dependency Okapi BM25 relevance search (k1=1.2, b=0.75) over registered external MCP client cached tools or an optional inline tool catalog via POST /agent/context-tools/search-bm25. Indexes camelCase, snake_case, hyphenated, and CJK bigram tokens across tool names, descriptions, and nested JSON Schema properties (up to depth 5), and returns bounded Levenshtein nearest-match typo suggestions. Strictly read-only with zero side effects; returns { query, totalIndexed, matches: [{ name, serverId, score, matchedTokens, description, inputSchema }], nearestSuggestion }. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds aligned verbatim with SearchToolsBm25Dto (@MaxLength(500), @MaxLength(128), @Min(1)/@Max(30), @ArrayMaxSize(500))
      query: textWithin(500).describe(
        "BM25 search query supporting camelCase, snake_case, hyphenated, and CJK bigram matching (max 500 chars)",
      ),
      serverId: textWithin(128)
        .optional()
        .describe(
          "Optional MCP server ID filter; omit to search across all enabled servers or all inline tools (max 128 chars)",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(30)
        .optional()
        .describe(
          "Optional maximum number of ranked tool matches to return (integer 1..30; backend default 8)",
        ),
      tools: z
        .array(BM25_CATALOG_TOOL_ITEM)
        .max(500)
        .optional()
        .describe(
          "Optional custom inline tool catalog to index and search instead of cached MCP server tools (max 500 tools)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ query, serverId, limit, tools }) => {
      const body: Record<string, unknown> = {
        query,
        ...(serverId !== undefined ? { serverId } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(tools !== undefined ? { tools } : {}),
      };
      const data = await call<unknown>(
        "POST",
        "/agent/context-tools/search-bm25",
        body,
      );
      return boundedSanitizedJsonContent(data, WAVE56_MAX_OUTPUT_BYTES);
    },
  );
}
