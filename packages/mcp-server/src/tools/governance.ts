/**
 * Enterprise governance & diagnostics MCP tools (4 strictly read-only tools):
 *
 *   - explain_policy (ADMIN only)
 *       POST /governance/policy-explain
 *   - simulate_change_impact (ADMIN only)
 *       POST /governance/change-impact/simulate
 *   - check_maintenance_windows
 *       GET  /maintenance-windows/active?projectId=...&tags=...&at=...
 *   - get_delivery_diagnostics (ADMIN only)
 *       GET  /delivery-diagnostics/summary?windowHours=...
 *
 * Input constraints align verbatim with backend DTOs (this package does not import
 * admin-api directly; bounds are restated here and locked by unit tests in
 * `__tests__/governance-tools.test.ts`):
 *   - explain_policy: PolicyExplainRequestDto —
 *     toolName ≤120, command ≤16384, filePath ≤2048, targetHost ≤512,
 *     employeeId/projectId/executorId/sessionId/mcpServerId ≤128,
 *     sampleOutputText ≤65536, fileAccessMode ∈ {read, write},
 *     guardrailDirection ∈ {input, output};
 *   - simulate_change_impact: SimulateChangeImpactDto —
 *     targetKind ∈ {executor, mcp_server, ai_provider, kb_doc, employee, sop},
 *     targetId non-empty ≤160 (trimmed),
 *     proposedAction ∈ {disable, delete, deprecate, maintenance};
 *   - check_maintenance_windows: EvaluateActiveWindowQueryDto —
 *     projectId UUID_PATH_ID, tags array ≤50 items (each ≤64 chars, non-empty,
 *     no control characters), at ISO-8601 timestamp;
 *   - get_delivery_diagnostics: DeliveryDiagnosticsSummaryQueryDto —
 *     windowHours integer 1..720 (backend default 24).
 *
 * All outputs pass two-layer redaction (`redactSensitive` + `redactUrlUserInfoDeep`)
 * and UTF-8 byte-bounded truncation (`GOVERNANCE_MAX_OUTPUT_BYTES`, 64 KiB) that
 * always emits valid JSON.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { UUID_PATH_ID, textWithin } from "./shared";
import type { ApiCall } from "./shared";
import {
  WAVE48_MAX_OUTPUT_BYTES,
  boundedSanitizedJsonContent,
} from "./wave48-diagnostics";

/** Canonical names of the 4 read-only enterprise governance MCP tools. */
export const GOVERNANCE_TOOL_NAMES = [
  "explain_policy",
  "simulate_change_impact",
  "check_maintenance_windows",
  "get_delivery_diagnostics",
] as const;

export type GovernanceToolName = (typeof GOVERNANCE_TOOL_NAMES)[number];

/** Maximum UTF-8 byte budget for governance tool JSON outputs (64 KiB). */
export const GOVERNANCE_MAX_OUTPUT_BYTES = WAVE48_MAX_OUTPUT_BYTES;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isValidIsoTimestamp(value: string): boolean {
  if (hasControlChar(value)) return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  // Require ISO-8601 date prefix (YYYY-MM-DD) so loose strings like "2026" or "tomorrow" are rejected.
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(trimmed)) {
    return false;
  }
  return !Number.isNaN(Date.parse(trimmed));
}

// Inline .min/.max/textWithin/z.enum bounds directly in each tool registration so
// static DTO parity guards can inspect them without losing visibility across factories.
export function registerGovernanceTools(
  server: McpServer,
  call: ApiCall,
): void {
  // ---- explain_policy -------------------------------------------------------
  server.tool(
    "explain_policy",
    "ADMIN only. Trace why a proposed action, tool call, command, file path, target host, or output text is allowed, requires approval, or is denied across all 7 AutoCodeFlow governance layers (kill-switch, hard boundary, tool permission & employee approval policy, sandbox policy intersection, executor egress network policy, content guardrails, and durable approvals) via POST /governance/policy-explain. Strictly read-only with zero side effects: does not execute tools, write records, or consume approvals. Returns { evaluatedAt, effectiveVerdict, decidingLayer, summary, resolvedContext, trace, fixItHints }. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds aligned verbatim with PolicyExplainRequestDto (@MaxLength / @IsIn)
      toolName: textWithin(120)
        .optional()
        .describe(
          "Tool name to evaluate (built-in agent tool or external MCP remote tool name, max 120 chars)",
        ),
      command: textWithin(16384)
        .optional()
        .describe(
          "Shell/CLI command string to evaluate against destructive command boundaries and sandbox command denylists (max 16384 chars)",
        ),
      filePath: textWithin(2048)
        .optional()
        .describe(
          "File path to evaluate against path traversal, sensitive path boundaries, and sandbox read/write allowlists (max 2048 chars)",
        ),
      targetHost: textWithin(512)
        .optional()
        .describe(
          "Target hostname or URL to evaluate against sandbox network mode and executor egress network policy (max 512 chars)",
        ),
      employeeId: textWithin(128)
        .optional()
        .describe(
          "Digital employee ID used to resolve employee approval policy, tool permissions, and sandbox policy intersection (max 128 chars)",
        ),
      projectId: textWithin(128)
        .optional()
        .describe(
          "Project ID used to resolve project kill-switch, tool permissions, sandbox policy, and durable approval scope (max 128 chars)",
        ),
      executorId: textWithin(128)
        .optional()
        .describe(
          "Executor ID used to evaluate executor-level egress network policy overrides (max 128 chars)",
        ),
      sampleOutputText: textWithin(65536)
        .optional()
        .describe(
          "Sample output or input text evaluated read-only against content guardrails without persistence (max 65536 chars)",
        ),
      sessionId: textWithin(128)
        .optional()
        .describe(
          "Optional agent session ID (UUID) to load session kind, scope, and context read-only (max 128 chars)",
        ),
      mcpServerId: textWithin(128)
        .optional()
        .describe(
          "Optional external MCP server ID to verify enabled status and target host read-only (max 128 chars)",
        ),
      fileAccessMode: z
        .enum(["read", "write"])
        .optional()
        .describe(
          "Optional access direction for filePath: 'read' or 'write' (inferred from tool tier when omitted)",
        ),
      guardrailDirection: z
        .enum(["input", "output"])
        .optional()
        .describe(
          "Optional guardrail evaluation direction for sampleOutputText: 'input' or 'output' (backend default 'output')",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({
      toolName,
      command,
      filePath,
      targetHost,
      employeeId,
      projectId,
      executorId,
      sampleOutputText,
      sessionId,
      mcpServerId,
      fileAccessMode,
      guardrailDirection,
    }) => {
      const body: Record<string, unknown> = {
        ...(toolName !== undefined ? { toolName } : {}),
        ...(command !== undefined ? { command } : {}),
        ...(filePath !== undefined ? { filePath } : {}),
        ...(targetHost !== undefined ? { targetHost } : {}),
        ...(employeeId !== undefined ? { employeeId } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(executorId !== undefined ? { executorId } : {}),
        ...(sampleOutputText !== undefined ? { sampleOutputText } : {}),
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(mcpServerId !== undefined ? { mcpServerId } : {}),
        ...(fileAccessMode !== undefined ? { fileAccessMode } : {}),
        ...(guardrailDirection !== undefined ? { guardrailDirection } : {}),
      };
      const data = await call<unknown>(
        "POST",
        "/governance/policy-explain",
        body,
      );
      return boundedSanitizedJsonContent(data, GOVERNANCE_MAX_OUTPUT_BYTES);
    },
  );

  // ---- simulate_change_impact -----------------------------------------------
  server.tool(
    "simulate_change_impact",
    "ADMIN only. Simulate the blast radius before disabling, deleting, deprecating, or placing an enterprise asset into maintenance (POST /governance/change-impact/simulate). Strictly read-only: traverses dependent tasks, orchestration graphs, inbound triggers, duty charters, channel routes, LLM routing aliases, KB bindings, and grants without mutating state. Returns { simulatedAt, target, proposedAction, blastRadiusScore, riskLevel, summary, affectedGroups, remediationChecklist, degradedSources } including single-point-of-failure (SPOF) counts and ordered mitigation steps. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds & enums aligned verbatim with SimulateChangeImpactDto
      targetKind: z
        .enum([
          "executor",
          "mcp_server",
          "ai_provider",
          "kb_doc",
          "employee",
          "sop",
        ])
        .describe(
          "Target asset kind to simulate: 'executor' | 'mcp_server' | 'ai_provider' | 'kb_doc' | 'employee' | 'sop'",
        ),
      targetId: textWithin(160)
        .refine(
          (v) => v.trim().length > 0 && !hasControlChar(v),
          "targetId must be non-empty and must not contain control characters",
        )
        .describe(
          "Target asset identifier (UUID; for ai_provider accepts providerId or provider/model; executor, mcp_server, and sop also accept name or slug; max 160 chars)",
        ),
      proposedAction: z
        .enum(["disable", "delete", "deprecate", "maintenance"])
        .describe(
          "Proposed change action to simulate: 'disable' | 'delete' | 'deprecate' | 'maintenance'",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ targetKind, targetId, proposedAction }) => {
      const data = await call<unknown>(
        "POST",
        "/governance/change-impact/simulate",
        {
          targetKind,
          targetId: targetId.trim(),
          proposedAction,
        },
      );
      return boundedSanitizedJsonContent(data, GOVERNANCE_MAX_OUTPUT_BYTES);
    },
  );

  // ---- check_maintenance_windows --------------------------------------------
  server.tool(
    "check_maintenance_windows",
    "Check whether any enterprise maintenance window or change/deployment freeze is currently active (or active at a given ISO-8601 timestamp) before running mutations (GET /maintenance-windows/active). Evaluates applicable global and optional project-scoped windows plus optional task/resource tags (OR overlap) and returns the strictest effective policy (freeze_block > require_approval > advisory), active matching windows, and emergency override eligibility. Non-admin callers see global and member-project windows; ADMIN sees all. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      projectId: UUID_PATH_ID.optional().describe(
        "Optional project ID (UUID) to evaluate project-scoped and global maintenance windows; omit to evaluate global windows only",
      ),
      // Bounds aligned verbatim with EvaluateActiveWindowQueryDto (@ArrayMaxSize(50), @MaxLength(64, { each: true }))
      tags: z
        .array(
          z
            .string()
            .max(64)
            .refine(
              (v) => v.trim().length > 0 && !hasControlChar(v),
              "Each tag must be non-empty and must not contain control characters",
            ),
        )
        .max(50)
        .optional()
        .describe(
          "Optional task/resource tags matched by OR overlap against window taskTags (max 50 tags, each max 64 chars)",
        ),
      at: z
        .string()
        .refine(
          isValidIsoTimestamp,
          "at must be a valid ISO-8601 date or timestamp without control characters",
        )
        .optional()
        .describe(
          "Optional ISO-8601 timestamp (e.g. '2026-12-27T02:00:00Z') at which to evaluate active windows; defaults to now",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ projectId, tags, at }) => {
      const params = new URLSearchParams();
      if (projectId !== undefined) params.set("projectId", projectId);
      if (tags && tags.length > 0) {
        const cleaned = tags
          .map((t) => t.trim())
          .filter((t) => t.length > 0);
        if (cleaned.length > 0) {
          params.set("tags", cleaned.join(","));
        }
      }
      if (at !== undefined) params.set("at", at.trim());
      const qs = params.toString();
      if (qs) {
        const data = await call<unknown>(
          "GET",
          `/maintenance-windows/active?${qs}`,
        );
        return boundedSanitizedJsonContent(data, GOVERNANCE_MAX_OUTPUT_BYTES);
      }
      const data = await call<unknown>("GET", "/maintenance-windows/active");
      return boundedSanitizedJsonContent(data, GOVERNANCE_MAX_OUTPUT_BYTES);
    },
  );

  // ---- get_delivery_diagnostics ---------------------------------------------
  server.tool(
    "get_delivery_diagnostics",
    "ADMIN only. Retrieve the unified outbound delivery health summary across event subscriptions (webhooks), event outbox, notifications, approval IM cards, and A2A callbacks (GET /delivery-diagnostics/summary). Returns aggregate success rates, failure counts, p50/p95 latency metrics, per-source breakdowns, top failing channels/endpoints, dead-letter backlog counts, and graceful degradedSources notes. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds aligned verbatim with DeliveryDiagnosticsSummaryQueryDto (@Min(1)/@Max(720))
      windowHours: z
        .number()
        .int()
        .min(1)
        .max(720)
        .optional()
        .describe(
          "Lookback aggregation window in hours (1..720, backend default 24)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ windowHours }) => {
      const params = new URLSearchParams({
        ...(windowHours !== undefined
          ? { windowHours: String(windowHours) }
          : {}),
      });
      const qs = params.toString();
      if (qs) {
        const data = await call<unknown>(
          "GET",
          `/delivery-diagnostics/summary?${qs}`,
        );
        return boundedSanitizedJsonContent(data, GOVERNANCE_MAX_OUTPUT_BYTES);
      }
      const data = await call<unknown>("GET", "/delivery-diagnostics/summary");
      return boundedSanitizedJsonContent(data, GOVERNANCE_MAX_OUTPUT_BYTES);
    },
  );
}
