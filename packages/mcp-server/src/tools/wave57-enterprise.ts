/**
 * Wave 57 enterprise automation topology, digital-employee skill matrix,
 * tool-call dry-run sandbox & LLM failover chaos simulation MCP tools
 * (4 strictly read-only tools, 92 -> 96 total):
 *
 *   - get_dependency_dag_graph
 *       GET  /scheduler/dependency-dag/graph
 *   - get_employee_skill_matrix
 *       GET  /employees/skill-matrix
 *   - preflight_tool_call_sandbox
 *       POST /agent/tool-sandbox/preflight
 *   - simulate_llm_failover_chaos
 *       POST /admin/llm-gateway/fallback-simulator/run
 *
 * Input constraints align verbatim with backend admin-api DTOs (this package
 * does not import admin-api directly; bounds are restated here and locked by
 * unit tests in `__tests__/wave57-enterprise.test.ts` and static DTO parity
 * reconciliation in `scripts/check-mcp-admin-dto-reconcile.mjs`):
 *   - get_dependency_dag_graph: DependencyDagGraphQueryDto —
 *     optional UUID-shaped `projectId` (`@IsUuidShape()`, accepts standard
 *     8-4-4-4-12 UUIDs including `DEFAULT_PROJECT_ID`);
 *   - get_employee_skill_matrix: SkillMatrixQueryDto —
 *     optional `environment` (`dev` | `staging` | `prod`), optional `status`
 *     (`published` | `draft` | `archived` | `all`), optional `capability`
 *     (max 128 code points), optional UUID-shaped `projectId`, optional boolean
 *     `spofOnly`, optional number `overlapThresholdPct` (50..100);
 *   - preflight_tool_call_sandbox: PreflightToolCallDto —
 *     non-empty `toolName` (1..160 code points), optional `args` object,
 *     optional `command` (max 16384 code points), optional `riskTier`
 *     (`low` | `medium` | `high` | `critical`), optional `projectId` (max 128),
 *     optional `employeeId` (max 128), optional `environment` (max 64);
 *   - simulate_llm_failover_chaos: RunFallbackSimulationDto +
 *     SimulationWorkloadInputDto + SimulationChainHopInputDto —
 *     optional `disabledProviders` (max 64 items, each max 64 code points),
 *     optional `rateLimitedModels` (max 64 items, each max 128 code points),
 *     optional `latencyPenaltyByProviderMs` map (0..120000 ms), optional
 *     `budgetMode` (`balanced` | `cost_saver` | `performance` | `resilience_first`),
 *     optional `includeLiveWorkloads` boolean, optional `workloads` (max 100
 *     inline what-if workloads, each with `chain` 1..12 hops).
 *
 * Backing endpoint auth:
 *   - `get_dependency_dag_graph`, `get_employee_skill_matrix`, and
 *     `preflight_tool_call_sandbox` declare `@Roles(UserRole.ADMIN, UserRole.USER)`
 *     (JWT-only: `RolesGuard` rejects `acf_*` API keys with HTTP 403 because
 *     `ApiKeyUser` carries no `role`).
 *   - `simulate_llm_failover_chaos` (`POST /admin/llm-gateway/fallback-simulator/run`)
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

/** Canonical names of the 4 read-only Wave 57 enterprise MCP tools. */
export const WAVE57_ENTERPRISE_TOOL_NAMES = [
  "get_dependency_dag_graph",
  "get_employee_skill_matrix",
  "preflight_tool_call_sandbox",
  "simulate_llm_failover_chaos",
] as const;

export type Wave57EnterpriseToolName =
  (typeof WAVE57_ENTERPRISE_TOOL_NAMES)[number];

/** Maximum UTF-8 byte budget for Wave 57 tool JSON outputs (64 KiB). */
export const WAVE57_MAX_OUTPUT_BYTES = WAVE48_MAX_OUTPUT_BYTES;

/** Bounds for `get_employee_skill_matrix` (`SkillMatrixQueryDto`). */
export const WAVE57_SKILL_MATRIX_CAPABILITY_MAX_LENGTH = 128;
export const WAVE57_SKILL_MATRIX_OVERLAP_MIN_PCT = 50;
export const WAVE57_SKILL_MATRIX_OVERLAP_MAX_PCT = 100;

/** Bounds for `preflight_tool_call_sandbox` (`PreflightToolCallDto`). */
export const WAVE57_SANDBOX_TOOL_NAME_MAX_LENGTH = 160;
export const WAVE57_SANDBOX_COMMAND_MAX_LENGTH = 16_384;
export const WAVE57_SANDBOX_SCOPE_ID_MAX_LENGTH = 128;
export const WAVE57_SANDBOX_ENV_MAX_LENGTH = 64;

/** Bounds for `simulate_llm_failover_chaos` (`RunFallbackSimulationDto`). */
export const WAVE57_CHAOS_MAX_DISABLED_PROVIDERS = 64;
export const WAVE57_CHAOS_PROVIDER_ID_MAX_LENGTH = 64;
export const WAVE57_CHAOS_MAX_RATE_LIMITED_MODELS = 64;
export const WAVE57_CHAOS_MODEL_ID_MAX_LENGTH = 128;
export const WAVE57_CHAOS_MAX_LATENCY_PENALTY_MS = 120_000;
export const WAVE57_CHAOS_MAX_WORKLOADS = 100;
export const WAVE57_CHAOS_MAX_CHAIN_HOPS = 12;
export const WAVE57_CHAOS_WORKLOAD_ID_MAX_LENGTH = 128;
export const WAVE57_CHAOS_WORKLOAD_NAME_MAX_LENGTH = 128;
export const WAVE57_CHAOS_STRATEGY_MAX_LENGTH = 64;
export const WAVE57_CHAOS_TRAFFIC_WEIGHT_MIN = 0.01;
export const WAVE57_CHAOS_TRAFFIC_WEIGHT_MAX = 1_000;
export const WAVE57_CHAOS_WORKLOAD_MAX_LATENCY_MIN_MS = 50;
export const WAVE57_CHAOS_HOP_COST_MAX_PER_1M = 10_000;

/**
 * Inline failover chain hop schema aligned verbatim with `SimulationChainHopInputDto`
 * (`apps/admin-api/src/modules/llm-gateway/fallback-simulator/dto/fallback-simulator.dto.ts`).
 */
export const SIMULATION_CHAIN_HOP_INPUT_ITEM = z
  .object({
    providerId: textWithin(64)
      .refine((v) => v.length >= 1, "providerId must be non-empty (1..64 chars)")
      .describe(
        "Provider ID from registry or custom provider identifier (1..64 chars, e.g. 'openai')",
      ),
    model: textWithin(128)
      .refine((v) => v.length >= 1, "model must be non-empty (1..128 chars)")
      .describe("Target model identifier (1..128 chars, e.g. 'gpt-4o-mini')"),
    vendor: textWithin(64)
      .optional()
      .describe(
        "Optional model vendor override (max 64 chars; inferred automatically when omitted)",
      ),
    estimatedCostPer1M: z
      .number()
      .min(0)
      .max(10_000)
      .optional()
      .describe(
        "Optional explicit blended cost override in USD per 1M tokens (0..10000)",
      ),
    estimatedLatencyMs: z
      .number()
      .min(1)
      .max(120_000)
      .optional()
      .describe("Optional explicit baseline latency override in ms (1..120000)"),
    capabilityTierScore: z
      .number()
      .min(0)
      .max(100)
      .optional()
      .describe("Optional explicit capability tier score override (0..100)"),
    enabled: z
      .boolean()
      .optional()
      .describe("Optional hop enabled flag (default true)"),
  })
  .strict();

/**
 * Inline custom workload schema aligned verbatim with `SimulationWorkloadInputDto`
 * (`apps/admin-api/src/modules/llm-gateway/fallback-simulator/dto/fallback-simulator.dto.ts`).
 * Declared as a module-level `z.object(...)` constant so static DTO parity guards
 * resolve both outer `workloads` `.max(100)` (`maxItems`) and nested item bounds cleanly.
 */
export const SIMULATION_WORKLOAD_INPUT_ITEM = z
  .object({
    id: textWithin(128)
      .optional()
      .describe(
        "Optional stable workload identifier (max 128 chars, e.g. 'custom:prod-reasoning')",
      ),
    name: textWithin(128)
      .refine((v) => v.length >= 1, "name must be non-empty (1..128 chars)")
      .describe("Workload or alias display name (1..128 chars)"),
    kind: z
      .enum(["alias", "purpose", "cognitive_slot", "custom"])
      .optional()
      .describe(
        "Optional workload category ('alias' | 'purpose' | 'cognitive_slot' | 'custom'; backend default 'custom')",
      ),
    chain: z
      .array(SIMULATION_CHAIN_HOP_INPUT_ITEM)
      .min(1)
      .max(12)
      .describe(
        "Ordered failover chain (1..12 hops; index 0 is primary, indices 1..n are fallbacks)",
      ),
    trafficWeight: z
      .number()
      .min(0.01)
      .max(1_000)
      .optional()
      .describe("Relative traffic weight (0.01..1000; backend default 1)"),
    maxLatencyMs: z
      .number()
      .min(50)
      .max(120_000)
      .optional()
      .describe("Optional hard latency SLA threshold in ms (50..120000)"),
    critical: z
      .boolean()
      .optional()
      .describe(
        "Mark workload as mission/safety-critical (weighted 1.5x in resilience score; default false)",
      ),
    strategy: textWithin(64)
      .optional()
      .describe("Optional routing strategy label (max 64 chars, e.g. 'weighted')"),
  })
  .strict();

// Inline .min/.max/textWithin/z.enum bounds directly in each tool registration so
// static DTO parity guards can inspect them without losing visibility across factories.
export function registerWave57EnterpriseTools(
  server: McpServer,
  call: ApiCall,
): void {
  // ---- get_dependency_dag_graph ---------------------------------------------
  server.tool(
    "get_dependency_dag_graph",
    "JWT-only (USER/ADMIN). Build the unified cross-automation dependency and trigger topology DAG via GET /scheduler/dependency-dag/graph, detecting Tarjan strongly connected component (SCC) cycles, dangling or dead orphan triggers, and high-fan-out single points of failure (SPOFs) across scheduled tasks, inbound triggers, topic subscriptions, ops briefings, orchestrations, executors, and credentials. ADMIN scans the full cluster (or a specific projectId); USER is scoped to accessible projects and personal assets. Strictly read-only with zero mutations; sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Aligned verbatim with DependencyDagGraphQueryDto (@IsOptional() @IsUuidShape())
      projectId: UUID_PATH_ID.optional().describe(
        "Optional project UUID to filter the dependency DAG (accepts standard 8-4-4-4-12 UUIDs including DEFAULT_PROJECT_ID); omit to scan all accessible assets (ADMIN scans the entire cluster)",
      ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ projectId }) => {
      const params = new URLSearchParams();
      if (projectId !== undefined) {
        params.set("projectId", projectId);
      }
      const qs = params.toString();
      if (!qs) {
        const data = await call<unknown>(
          "GET",
          "/scheduler/dependency-dag/graph",
        );
        return boundedSanitizedJsonContent(data, WAVE57_MAX_OUTPUT_BYTES);
      }
      const data = await call<unknown>(
        "GET",
        `/scheduler/dependency-dag/graph?${qs}`,
      );
      return boundedSanitizedJsonContent(data, WAVE57_MAX_OUTPUT_BYTES);
    },
  );

  // ---- get_employee_skill_matrix --------------------------------------------
  server.tool(
    "get_employee_skill_matrix",
    "JWT-only (USER/ADMIN). Retrieve the digital employee capability x environment coverage matrix, bus-factor-1 single points of failure (SPOFs), Jaccard role overlap consolidation pairs, and zero-coverage capability gaps via GET /employees/skill-matrix. ADMIN views the full digital-employee fleet; USER views employees covered by active grants. Strictly read-only with zero mutations; sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds & enums aligned verbatim with SkillMatrixQueryDto
      environment: z
        .enum(["dev", "staging", "prod"])
        .optional()
        .describe(
          "Optional target runtime environment filter ('dev' | 'staging' | 'prod')",
        ),
      status: z
        .enum(["published", "draft", "archived", "all"])
        .optional()
        .describe(
          "Optional employee status filter ('published' | 'draft' | 'archived' | 'all'; backend default 'published')",
        ),
      capability: textWithin(128)
        .optional()
        .describe(
          "Optional case-insensitive substring filter on capability key or display name (max 128 chars)",
        ),
      projectId: UUID_PATH_ID.optional().describe(
        "Optional owning project UUID filter",
      ),
      spofOnly: z
        .boolean()
        .optional()
        .describe(
          "When true, return only digital employee rows with bus-factor-1 single points of failure (backend default false)",
        ),
      overlapThresholdPct: z
        .number()
        .min(50)
        .max(100)
        .optional()
        .describe(
          "Optional Jaccard capability/environment overlap alert threshold percentage (50..100; backend default 80)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({
      environment,
      status,
      capability,
      projectId,
      spofOnly,
      overlapThresholdPct,
    }) => {
      const params = new URLSearchParams();
      if (environment !== undefined) params.set("environment", environment);
      if (status !== undefined) params.set("status", status);
      if (capability !== undefined) params.set("capability", capability);
      if (projectId !== undefined) params.set("projectId", projectId);
      if (spofOnly !== undefined) params.set("spofOnly", String(spofOnly));
      if (overlapThresholdPct !== undefined) {
        params.set("overlapThresholdPct", String(overlapThresholdPct));
      }
      const qs = params.toString();
      if (!qs) {
        const data = await call<unknown>("GET", "/employees/skill-matrix");
        return boundedSanitizedJsonContent(data, WAVE57_MAX_OUTPUT_BYTES);
      }
      const data = await call<unknown>("GET", `/employees/skill-matrix?${qs}`);
      return boundedSanitizedJsonContent(data, WAVE57_MAX_OUTPUT_BYTES);
    },
  );

  // ---- preflight_tool_call_sandbox ------------------------------------------
  server.tool(
    "preflight_tool_call_sandbox",
    "JWT-only (USER/ADMIN). Run a strictly zero-execution, zero-write 4-layer dry-run pre-check for a candidate agent tool call via POST /agent/tool-sandbox/preflight. Evaluates Layer 1 parameter hygiene and plaintext secret-leak scanning, Layer 2 deep read-only shell command classification, Layer 3 deny-first governance policy evaluation (permission rules + auto-approval policies), and Layer 4 redacted audit preview. Never executes the tool or writes to the database (executed=false, dryRunOnly=true). Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds & enum aligned verbatim with PreflightToolCallDto
      toolName: textWithin(160)
        .refine(
          (v) => v.length >= 1,
          "toolName must be a non-empty tool name (1..160 chars)",
        )
        .describe(
          "Candidate tool name to preflight (1..160 chars, e.g. 'run_shell', 'read_file', 'http_post')",
        ),
      args: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          "Optional candidate tool-call argument object (backend default {}; scanned across all 4 hygiene/redaction layers without execution)",
        ),
      command: textWithin(16384)
        .optional()
        .describe(
          "Optional explicit shell command string (max 16384 chars; extracted from args.command/cmd/script for shell tools when omitted)",
        ),
      riskTier: z
        .enum(["low", "medium", "high", "critical"])
        .optional()
        .describe(
          "Optional risk tier hint ('low' | 'medium' | 'high' | 'critical')",
        ),
      projectId: textWithin(128)
        .optional()
        .describe(
          "Optional project scope ID used to match project-scoped permission and auto-approval rules (max 128 chars)",
        ),
      employeeId: textWithin(128)
        .optional()
        .describe(
          "Optional digital employee scope ID used to match employee-scoped permission and auto-approval rules (max 128 chars)",
        ),
      environment: textWithin(64)
        .optional()
        .describe(
          "Optional target runtime environment (max 64 chars, e.g. 'dev', 'staging', 'prod'; prod elevates non-read-only risk to at least high)",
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
      args,
      command,
      riskTier,
      projectId,
      employeeId,
      environment,
    }) => {
      const body: Record<string, unknown> = {
        toolName,
        ...(args !== undefined ? { args } : {}),
        ...(command !== undefined ? { command } : {}),
        ...(riskTier !== undefined ? { riskTier } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(employeeId !== undefined ? { employeeId } : {}),
        ...(environment !== undefined ? { environment } : {}),
      };
      const data = await call<unknown>(
        "POST",
        "/agent/tool-sandbox/preflight",
        body,
      );
      return boundedSanitizedJsonContent(data, WAVE57_MAX_OUTPUT_BYTES);
    },
  );

  // ---- simulate_llm_failover_chaos ------------------------------------------
  server.tool(
    "simulate_llm_failover_chaos",
    "ADMIN only. Run a 100% read-only multi-provider LLM failover chaos simulation via POST /admin/llm-gateway/fallback-simulator/run without mutating gateway configuration, affecting live traffic, or calling external LLMs. Injects provider outages, model HTTP 429 rate limits, latency spikes, and failover budget modes across live configured workloads and/or inline custom what-if topologies, returning resilience score (0..100), surviving/degraded/503 SPOF workload counts, projected latency/cost deltas, and remediation hints. Sensitive fields and URL credentials are redacted and oversized outputs are truncated to 64 KiB.",
    {
      // Bounds & enum aligned verbatim with RunFallbackSimulationDto + SimulationWorkloadInputDto
      disabledProviders: z
        .array(textWithin(64))
        .max(64)
        .optional()
        .describe(
          "Optional list of provider IDs or vendor names knocked offline in the chaos scenario (max 64 items, each max 64 chars, e.g. ['openai'])",
        ),
      rateLimitedModels: z
        .array(textWithin(128))
        .max(64)
        .optional()
        .describe(
          "Optional list of model IDs, 'provider/model', or wildcard globs simulating HTTP 429 rate limits (max 64 items, each max 128 chars, e.g. ['gpt-4o*'])",
        ),
      latencyPenaltyByProviderMs: z
        .record(z.string(), z.number().min(0).max(120_000))
        .optional()
        .describe(
          "Optional injected latency spikes in ms keyed by provider ID or vendor name (0..120000 ms, e.g. { anthropic: 1500 })",
        ),
      budgetMode: z
        .enum(["balanced", "cost_saver", "performance", "resilience_first"])
        .optional()
        .describe(
          "Optional failover selection preference when primary fails ('balanced' | 'cost_saver' | 'performance' | 'resilience_first'; backend default 'balanced')",
        ),
      includeLiveWorkloads: z
        .boolean()
        .optional()
        .describe(
          "Include live configured gateway aliases, AI purpose routes, and cognitive slots alongside any custom workloads (backend default true)",
        ),
      workloads: z
        .array(SIMULATION_WORKLOAD_INPUT_ITEM)
        .max(100)
        .optional()
        .describe(
          "Optional inline custom workloads for what-if failover topology testing (max 100 workloads, each with 1..12 failover chain hops)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({
      disabledProviders,
      rateLimitedModels,
      latencyPenaltyByProviderMs,
      budgetMode,
      includeLiveWorkloads,
      workloads,
    }) => {
      const body: Record<string, unknown> = {
        ...(disabledProviders !== undefined ? { disabledProviders } : {}),
        ...(rateLimitedModels !== undefined ? { rateLimitedModels } : {}),
        ...(latencyPenaltyByProviderMs !== undefined
          ? { latencyPenaltyByProviderMs }
          : {}),
        ...(budgetMode !== undefined ? { budgetMode } : {}),
        ...(includeLiveWorkloads !== undefined ? { includeLiveWorkloads } : {}),
        ...(workloads !== undefined ? { workloads } : {}),
      };
      const data = await call<unknown>(
        "POST",
        "/admin/llm-gateway/fallback-simulator/run",
        body,
      );
      return boundedSanitizedJsonContent(data, WAVE57_MAX_OUTPUT_BYTES);
    },
  );
}
