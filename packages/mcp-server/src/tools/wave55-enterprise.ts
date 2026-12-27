/**
 * Wave 55 enterprise governance & operations MCP tools (4 strictly read-only / dry-run tools):
 *
 *   - run_control_plane_doctor (ADMIN only)
 *       GET  /health/doctor?checks=...
 *   - preview_doctor_fix (ADMIN only, strictly dryRun: true)
 *       POST /health/doctor/fix
 *   - preview_env_promotion (ADMIN only)
 *       POST /env-promotion/bundles/:id/preflight
 *   - list_orchestration_blueprints (JWT-only: USER/ADMIN)
 *       GET  /orchestration-blueprints?category=...
 *       (optional client-side `search` filter over the built-in catalog items)
 *
 * Input constraints align verbatim with backend DTOs (this package does not import
 * admin-api directly; bounds are restated here and locked by unit tests in
 * `__tests__/wave55-enterprise.test.ts`):
 *   - run_control_plane_doctor: DoctorQueryDto —
 *     checks optional subset of 7 canonical check IDs (serialized comma-separated);
 *   - preview_doctor_fix: DoctorFixRequestDto —
 *     dryRun unconditionally enforced to true (not exposed as a mutable input),
 *     actions optional subset of 4 canonical fix action IDs,
 *     resumeMarkerTtlHours integer 1..8760 (backend default 168);
 *   - preview_env_promotion: PreflightPromotionBundleDto —
 *     bundleId UUID_PATH_ID, targetEnv ∈ {dev, staging, prod};
 *   - list_orchestration_blueprints: ListOrchestrationBlueprintsQueryDto —
 *     category ∈ {incident_ops, release_qa, compliance_review, data_pipeline},
 *     plus optional local `search` substring filter (≤120 code points, no control chars).
 *
 * All outputs pass two-layer redaction (`redactSensitive` + `redactUrlUserInfoDeep`)
 * and UTF-8 byte-bounded truncation (`WAVE55_MAX_OUTPUT_BYTES`, 64 KiB) that always
 * emits valid JSON.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { UUID_PATH_ID, textWithin } from "./shared";
import type { ApiCall } from "./shared";
import {
  WAVE48_MAX_OUTPUT_BYTES,
  boundedSanitizedJsonContent,
} from "./wave48-diagnostics";

/** Canonical names of the 4 read-only / dry-run Wave 55 enterprise governance MCP tools. */
export const WAVE55_ENTERPRISE_TOOL_NAMES = [
  "run_control_plane_doctor",
  "preview_doctor_fix",
  "preview_env_promotion",
  "list_orchestration_blueprints",
] as const;

export type Wave55EnterpriseToolName =
  (typeof WAVE55_ENTERPRISE_TOOL_NAMES)[number];

/** Maximum UTF-8 byte budget for Wave 55 tool JSON outputs (64 KiB). */
export const WAVE55_MAX_OUTPUT_BYTES = WAVE48_MAX_OUTPUT_BYTES;

/** Canonical check IDs supported by `GET /health/doctor` (`DoctorQueryDto`). */
export const DOCTOR_CHECK_IDS = [
  "infra",
  "key_pools",
  "route_coverage",
  "pricing_coverage",
  "credentials",
  "mcp",
  "encryption",
] as const;

/** Canonical idempotent fix action IDs supported by `POST /health/doctor/fix`. */
export const DOCTOR_FIX_ACTION_IDS = [
  "expire_stale_im_pairings",
  "expire_stale_node_pairings",
  "clear_stale_resume_markers",
  "prune_expired_durable_approvals",
] as const;

/** Canonical promotion environments (`PreflightPromotionBundleDto`). */
export const PROMOTION_ENVIRONMENTS = ["dev", "staging", "prod"] as const;

/** Canonical orchestration blueprint categories (`ListOrchestrationBlueprintsQueryDto`). */
export const ORCHESTRATION_BLUEPRINT_CATEGORIES = [
  "incident_ops",
  "release_qa",
  "compliance_review",
  "data_pipeline",
] as const;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function collectBlueprintSearchableText(item: unknown): string {
  if (!item || typeof item !== "object" || Array.isArray(item)) return "";
  const rec = item as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["id", "slug", "name", "category", "description"]) {
    const val = rec[key];
    if (typeof val === "string" && val.length > 0) parts.push(val);
  }
  if (Array.isArray(rec.roleSlots)) {
    for (const slot of rec.roleSlots) {
      if (!slot || typeof slot !== "object" || Array.isArray(slot)) continue;
      const s = slot as Record<string, unknown>;
      for (const key of ["slotKey", "displayName", "responsibility"]) {
        const val = s[key];
        if (typeof val === "string" && val.length > 0) parts.push(val);
      }
      if (Array.isArray(s.requiredCapabilities)) {
        for (const cap of s.requiredCapabilities) {
          if (typeof cap === "string" && cap.length > 0) parts.push(cap);
        }
      }
    }
  }
  return parts.join(" ").toLowerCase();
}

function filterBlueprintsBySearch(data: unknown, rawSearch?: string): unknown {
  const query = rawSearch?.trim().toLowerCase() ?? "";
  if (query.length === 0) return data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const record = data as Record<string, unknown>;
  if (!Array.isArray(record.items)) return data;
  const filtered = record.items.filter((item) =>
    collectBlueprintSearchableText(item).includes(query),
  );
  return {
    ...record,
    items: filtered,
    total: filtered.length,
  };
}

// Inline .min/.max/textWithin/z.enum bounds directly in each tool registration so
// static DTO parity guards can inspect them without losing visibility across factories.
export function registerWave55EnterpriseTools(
  server: McpServer,
  call: ApiCall,
): void {
  // ---- run_control_plane_doctor ---------------------------------------------
  server.tool(
    "run_control_plane_doctor",
    "ADMIN only. Run a strictly read-only, zero-LLM-token control-plane health and configuration diagnostic check via GET /health/doctor. Evaluates up to 7 isolated checks (infra, key_pools, route_coverage, pricing_coverage, credentials, mcp, encryption) and returns { generatedAt, overallState, readOnly, configFingerprint, checksExecuted, counts, checks, summaryMarkdown } with zero database writes or state mutations. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      checks: z
        .array(
          z.enum([
            "infra",
            "key_pools",
            "route_coverage",
            "pricing_coverage",
            "credentials",
            "mcp",
            "encryption",
          ]),
        )
        .max(7)
        .optional()
        .describe(
          "Optional subset of diagnostic check IDs to run (infra, key_pools, route_coverage, pricing_coverage, credentials, mcp, encryption). Omit to run all 7 checks.",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ checks }) => {
      const deduped = checks ? Array.from(new Set(checks)) : [];
      const params = new URLSearchParams();
      if (deduped.length > 0) {
        params.set("checks", deduped.join(","));
      }
      const qs = params.toString();
      if (qs) {
        const data = await call<unknown>("GET", `/health/doctor?${qs}`);
        return boundedSanitizedJsonContent(data, WAVE55_MAX_OUTPUT_BYTES);
      }
      const data = await call<unknown>("GET", "/health/doctor");
      return boundedSanitizedJsonContent(data, WAVE55_MAX_OUTPUT_BYTES);
    },
  );

  // ---- preview_doctor_fix ---------------------------------------------------
  server.tool(
    "preview_doctor_fix",
    "ADMIN only. Dry-run preview recommended control-plane self-healing remediation actions via POST /health/doctor/fix with dryRun=true unconditionally enforced. Counts stale records that would be cleaned up across idempotent actions (expire_stale_im_pairings, expire_stale_node_pairings, clear_stale_resume_markers, prune_expired_durable_approvals) without executing any database writes or emitting audit mutations. Returns { dryRun: true, executedAt, actions: [{ actionId, status, affectedCount, summary }] }. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      actions: z
        .array(
          z.enum([
            "expire_stale_im_pairings",
            "expire_stale_node_pairings",
            "clear_stale_resume_markers",
            "prune_expired_durable_approvals",
          ]),
        )
        .max(4)
        .optional()
        .describe(
          "Optional subset of remediation action IDs to dry-run preview (expire_stale_im_pairings, expire_stale_node_pairings, clear_stale_resume_markers, prune_expired_durable_approvals). Omit to preview all 4 actions.",
        ),
      // Bounds aligned verbatim with DoctorFixRequestDto (@Min(1) / @Max(8760))
      resumeMarkerTtlHours: z
        .number()
        .int()
        .min(1)
        .max(8760)
        .optional()
        .describe(
          "Optional retention window in hours for clear_stale_resume_markers dry-run evaluation (1..8760, backend default 168 = 7 days)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ actions, resumeMarkerTtlHours }) => {
      const dedupedActions = actions ? Array.from(new Set(actions)) : [];
      // Strictly enforce dryRun=true so this read-only preview tool can never mutate state.
      const body: Record<string, unknown> = {
        dryRun: true,
        ...(dedupedActions.length > 0 ? { actions: dedupedActions } : {}),
        ...(resumeMarkerTtlHours !== undefined
          ? { resumeMarkerTtlHours }
          : {}),
      };
      const data = await call<unknown>("POST", "/health/doctor/fix", body);
      return boundedSanitizedJsonContent(data, WAVE55_MAX_OUTPUT_BYTES);
    },
  );

  // ---- preview_env_promotion ------------------------------------------------
  server.tool(
    "preview_env_promotion",
    "ADMIN only. Dry-run preview an environment promotion bundle's SHA-256 integrity, field-level configuration diff against local target entities, missing dependency warnings (credentials, executors, capabilities, employees), and low/medium/high risk gates via POST /env-promotion/bundles/:id/preflight without applying or mutating promoted configurations. Returns { checkedAt, contentHash, integrityValid, sourceEnv, targetEnv, riskLevel, riskReasons, summary, items, missingDependencies }. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      bundleId: UUID_PATH_ID.describe(
        "Environment promotion bundle ID (UUID) to dry-run preflight",
      ),
      // Enum aligned verbatim with PreflightPromotionBundleDto (@IsIn([...PROMOTION_ENVIRONMENTS]))
      targetEnv: z
        .enum(["dev", "staging", "prod"])
        .optional()
        .describe(
          "Optional target environment override for risk gate and dependency evaluation (dev | staging | prod; defaults to the bundle's targetEnv)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ bundleId, targetEnv }) => {
      const body: Record<string, unknown> = {
        ...(targetEnv !== undefined ? { targetEnv } : {}),
      };
      const data = await call<unknown>(
        "POST",
        `/env-promotion/bundles/${bundleId}/preflight`,
        body,
      );
      return boundedSanitizedJsonContent(data, WAVE55_MAX_OUTPUT_BYTES);
    },
  );

  // ---- list_orchestration_blueprints ----------------------------------------
  server.tool(
    "list_orchestration_blueprints",
    "JWT-only (USER/ADMIN). List governed built-in multi-agent orchestration blueprints (crew topologies, role slots, recommended cognitive slots, node/edge templates, and bounded replan policies) via GET /orchestration-blueprints. Supports server-side domain category filtering (incident_ops | release_qa | compliance_review | data_pipeline) and optional client-side keyword search over blueprint slugs, names, descriptions, and role slots. Returns { items, total }. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Enum aligned verbatim with ListOrchestrationBlueprintsQueryDto (@IsIn([...BLUEPRINT_CATEGORIES]))
      category: z
        .enum([
          "incident_ops",
          "release_qa",
          "compliance_review",
          "data_pipeline",
        ])
        .optional()
        .describe(
          "Optional blueprint domain category filter (incident_ops | release_qa | compliance_review | data_pipeline). Omit to list all categories.",
        ),
      search: textWithin(120)
        .refine(
          (v) => !hasControlChar(v),
          "search must not contain control characters",
        )
        .optional()
        .describe(
          "Optional case-insensitive keyword filter applied locally to blueprint slug, name, description, category, and role slots (max 120 chars)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ category, search }) => {
      const params = new URLSearchParams();
      if (category !== undefined) {
        params.set("category", category);
      }
      const qs = params.toString();
      const data = qs
        ? await call<unknown>("GET", `/orchestration-blueprints?${qs}`)
        : await call<unknown>("GET", "/orchestration-blueprints");
      const filtered = filterBlueprintsBySearch(data, search);
      return boundedSanitizedJsonContent(filtered, WAVE55_MAX_OUTPUT_BYTES);
    },
  );
}
