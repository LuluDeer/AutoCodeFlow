/**
 * Wave 58 enterprise virtual MCP Hub profiles, multi-digital-employee
 * roundtables, knowledge-base chunk index health & runtime traffic-lane
 * bulkhead status MCP tools (4 strictly read-only tools, 96 -> 100 total):
 *
 *   - list_mcp_hub_profiles
 *       GET /mcp-hub/profiles
 *   - list_employee_roundtables
 *       GET /roundtables
 *   - get_kb_index_health
 *       GET /kb-batch/index-health
 *   - get_traffic_lanes_status
 *       GET /runtime-ops/traffic-lanes/status
 *
 * Input constraints align verbatim with backend admin-api DTOs (this package
 * does not import admin-api directly; bounds are restated here and locked by
 * unit tests in `__tests__/wave58-enterprise.test.ts` and static DTO parity
 * reconciliation in `scripts/check-mcp-admin-dto-reconcile.mjs`):
 *   - list_mcp_hub_profiles: ListMcpHubProfilesQueryDto —
 *     optional boolean `enabled`, optional UUID-shaped `projectId`
 *     (`@IsUuidShape()`, accepts standard 8-4-4-4-12 UUIDs including
 *     `DEFAULT_PROJECT_ID`);
 *   - list_employee_roundtables: ListRoundtableRoomsQueryDto —
 *     optional `status` (`active` | `concluded` | `archived`), optional
 *     UUID-shaped `projectId` (`@IsUuidShape()`, accepts standard 8-4-4-4-12
 *     UUIDs including `DEFAULT_PROJECT_ID`), optional `moderatorMode`
 *     (`mention` | `round_robin` | `debate`), optional integer `limit`
 *     (1..200; backend default 50);
 *   - get_kb_index_health: KbIndexHealthQueryDto —
 *     optional `folderPath` (max 500 code points), optional `visibility`
 *     (`private` | `project` | `authenticated`);
 *   - get_traffic_lanes_status: TrafficLanesController.getStatus —
 *     zero input parameters.
 *
 * Backing endpoint auth:
 *   - `list_mcp_hub_profiles`, `list_employee_roundtables`, and
 *     `get_kb_index_health` declare `@Roles(UserRole.ADMIN, UserRole.USER)`
 *     (JWT-only: `RolesGuard` rejects `acf_*` API keys with HTTP 403 because
 *     `ApiKeyUser` carries no `role`).
 *   - `get_traffic_lanes_status` (`GET /runtime-ops/traffic-lanes/status`)
 *     declares `@Roles(UserRole.ADMIN)` (ADMIN only).
 * All 4 endpoints have zero write side effects. All outputs pass two-layer
 * redaction (`redactSensitive` + `redactUrlUserInfoDeep`) and 64 KiB UTF-8
 * byte-bounded valid-JSON truncation (`boundedSanitizedJsonContent`).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { UUID_PATH_ID, textWithin } from "./shared";
import type { ApiCall } from "./shared";
import {
  WAVE48_MAX_OUTPUT_BYTES,
  boundedSanitizedJsonContent,
} from "./wave48-diagnostics";

/** Canonical names of the 4 read-only Wave 58 enterprise MCP tools. */
export const WAVE58_ENTERPRISE_TOOL_NAMES = [
  "list_mcp_hub_profiles",
  "list_employee_roundtables",
  "get_kb_index_health",
  "get_traffic_lanes_status",
] as const;

export type Wave58EnterpriseToolName =
  (typeof WAVE58_ENTERPRISE_TOOL_NAMES)[number];

/** Maximum UTF-8 byte budget for Wave 58 tool JSON outputs (64 KiB). */
export const WAVE58_MAX_OUTPUT_BYTES = WAVE48_MAX_OUTPUT_BYTES;

/** Bounds for `list_employee_roundtables` (`ListRoundtableRoomsQueryDto`). */
export const WAVE58_ROUNDTABLE_LIMIT_MIN = 1;
export const WAVE58_ROUNDTABLE_LIMIT_MAX = 200;

/** Bounds for `get_kb_index_health` (`KbIndexHealthQueryDto`). */
export const WAVE58_KB_FOLDER_PATH_MAX_LENGTH = 500;

// Inline .min/.max/textWithin/z.enum bounds directly in each tool registration so
// static DTO parity guards can inspect them without losing visibility across factories.
export function registerWave58EnterpriseTools(
  server: McpServer,
  call: ApiCall,
): void {
  // ---- list_mcp_hub_profiles ------------------------------------------------
  server.tool(
    "list_mcp_hub_profiles",
    "JWT-only (USER/ADMIN). List controlled virtual MCP Hub profiles with real-time projected tool counts, namespace routing rules, glob filters, and progressive BM25 discovery status via GET /mcp-hub/profiles. Optionally filter by enabled state or projectId. Strictly read-only with zero mutations; sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Aligned verbatim with ListMcpHubProfilesQueryDto (@IsOptional() @IsBoolean() / @IsUuidShape())
      enabled: z
        .boolean()
        .optional()
        .describe(
          "Optional enabled state filter (true for active profiles, false for disabled profiles)",
        ),
      projectId: UUID_PATH_ID.optional().describe(
        "Optional associated project UUID filter (accepts standard 8-4-4-4-12 UUIDs including DEFAULT_PROJECT_ID)",
      ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ enabled, projectId }) => {
      const params = new URLSearchParams();
      if (enabled !== undefined) params.set("enabled", String(enabled));
      if (projectId !== undefined) params.set("projectId", projectId);
      const qs = params.toString();
      if (!qs) {
        const data = await call<unknown>("GET", "/mcp-hub/profiles");
        return boundedSanitizedJsonContent(data, WAVE58_MAX_OUTPUT_BYTES);
      }
      const data = await call<unknown>("GET", `/mcp-hub/profiles?${qs}`);
      return boundedSanitizedJsonContent(data, WAVE58_MAX_OUTPUT_BYTES);
    },
  );

  // ---- list_employee_roundtables --------------------------------------------
  server.tool(
    "list_employee_roundtables",
    "JWT-only (USER/ADMIN). List visible multi-digital-employee structured technical roundtable decision rooms via GET /roundtables with participant seats, dispatch mode, round progress, and minutes digest metadata. ADMIN sees all rooms; USER sees rooms they created or belong to via project membership. Strictly read-only with zero mutations; sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds & enums aligned verbatim with ListRoundtableRoomsQueryDto
      status: z
        .enum(["active", "concluded", "archived"])
        .optional()
        .describe(
          "Optional room lifecycle status filter ('active' | 'concluded' | 'archived')",
        ),
      projectId: UUID_PATH_ID.optional().describe(
        "Optional project scope filter (accepts standard 8-4-4-4-12 UUIDs including DEFAULT_PROJECT_ID)",
      ),
      moderatorMode: z
        .enum(["mention", "round_robin", "debate"])
        .optional()
        .describe(
          "Optional moderator dispatch mode filter ('mention' | 'round_robin' | 'debate')",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe(
          "Optional maximum number of roundtable rooms to return (integer 1..200; backend default 50)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ status, projectId, moderatorMode, limit }) => {
      const params = new URLSearchParams();
      if (status !== undefined) params.set("status", status);
      if (projectId !== undefined) params.set("projectId", projectId);
      if (moderatorMode !== undefined) {
        params.set("moderatorMode", moderatorMode);
      }
      if (limit !== undefined) params.set("limit", String(limit));
      const qs = params.toString();
      if (!qs) {
        const data = await call<unknown>("GET", "/roundtables");
        return boundedSanitizedJsonContent(data, WAVE58_MAX_OUTPUT_BYTES);
      }
      const data = await call<unknown>("GET", `/roundtables?${qs}`);
      return boundedSanitizedJsonContent(data, WAVE58_MAX_OUTPUT_BYTES);
    },
  );

  // ---- get_kb_index_health --------------------------------------------------
  server.tool(
    "get_kb_index_health",
    "JWT-only (USER/ADMIN). Inspect knowledge-base document chunking coverage and stale-index health statistics via GET /kb-batch/index-health, returning totalDocs, indexedDocs, unchunkedDocs, staleChunkDocs, coveragePct, totalChunks, and avgChunksPerDoc scoped to caller visibility (ADMIN sees all; USER sees visible docs). Fails open with degraded=true if storage is unavailable. Strictly read-only with zero mutations; sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds & enum aligned verbatim with KbIndexHealthQueryDto
      folderPath: textWithin(500)
        .optional()
        .describe(
          "Optional folder path prefix filter matching that folder or its descendants (max 500 chars)",
        ),
      visibility: z
        .enum(["private", "project", "authenticated"])
        .optional()
        .describe(
          "Optional document visibility filter ('private' | 'project' | 'authenticated')",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ folderPath, visibility }) => {
      const params = new URLSearchParams();
      if (folderPath !== undefined) params.set("folderPath", folderPath);
      if (visibility !== undefined) params.set("visibility", visibility);
      const qs = params.toString();
      if (!qs) {
        const data = await call<unknown>("GET", "/kb-batch/index-health");
        return boundedSanitizedJsonContent(data, WAVE58_MAX_OUTPUT_BYTES);
      }
      const data = await call<unknown>("GET", `/kb-batch/index-health?${qs}`);
      return boundedSanitizedJsonContent(data, WAVE58_MAX_OUTPUT_BYTES);
    },
  );

  // ---- get_traffic_lanes_status ---------------------------------------------
  server.tool(
    "get_traffic_lanes_status",
    "ADMIN only. Retrieve real-time runtime traffic-lane bulkhead concurrency, lane utilization percentages, admitted vs HTTP 429 shed request counters, and diagnostic hang-snapshot buffer counts across control, interactive, and background_data lanes via GET /runtime-ops/traffic-lanes/status. Strictly read-only with zero mutations; sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {},
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async () => {
      const data = await call<unknown>(
        "GET",
        "/runtime-ops/traffic-lanes/status",
      );
      return boundedSanitizedJsonContent(data, WAVE58_MAX_OUTPUT_BYTES);
    },
  );
}
