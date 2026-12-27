/**
 * Unit tests for Wave 57 read-only enterprise MCP tools:
 *   - get_dependency_dag_graph
 *   - get_employee_skill_matrix
 *   - preflight_tool_call_sandbox
 *   - simulate_llm_failover_chaos
 *
 * Verifies:
 *   1. Registration surface, strict read-only annotations, descriptions,
 *      JWT-only (USER/ADMIN) / ADMIN only hints (matching backend `@Roles`),
 *      `JWT_OR_ADMIN_TOOL_NAMES` membership, access-policy classification
 *      (`TOOL_TIERS` + `withAccessGuard`), and `tool_search` discoverability;
 *   2. Exact HTTP method, path, query/body parameters, and Zod schema parity
 *      with backend admin-api DTOs (`DependencyDagGraphQueryDto`,
 *      `SkillMatrixQueryDto`, `PreflightToolCallDto`, `RunFallbackSimulationDto`,
 *      `SimulationWorkloadInputDto`, and `SimulationChainHopInputDto`);
 *   3. Two-layer redaction (`redactSensitive` + `redactUrlUserInfoDeep`) and
 *      64 KiB UTF-8 byte-bounded valid-JSON truncation;
 *   4. Structured error propagation via `withStructuredToolErrors`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

import {
  TOOL_TIERS,
  decideAccess,
  readAccessPolicy,
  withAccessGuard,
} from "../access-policy";
import { JWT_OR_ADMIN_TOOL_NAMES } from "../doctor";
import {
  registerWave57EnterpriseTools,
  withStructuredToolErrors,
} from "../tools";
import {
  SIMULATION_CHAIN_HOP_INPUT_ITEM,
  SIMULATION_WORKLOAD_INPUT_ITEM,
  WAVE57_CHAOS_HOP_COST_MAX_PER_1M,
  WAVE57_CHAOS_MAX_CHAIN_HOPS,
  WAVE57_CHAOS_MAX_DISABLED_PROVIDERS,
  WAVE57_CHAOS_MAX_LATENCY_PENALTY_MS,
  WAVE57_CHAOS_MAX_RATE_LIMITED_MODELS,
  WAVE57_CHAOS_MAX_WORKLOADS,
  WAVE57_CHAOS_MODEL_ID_MAX_LENGTH,
  WAVE57_CHAOS_PROVIDER_ID_MAX_LENGTH,
  WAVE57_CHAOS_STRATEGY_MAX_LENGTH,
  WAVE57_CHAOS_TRAFFIC_WEIGHT_MAX,
  WAVE57_CHAOS_TRAFFIC_WEIGHT_MIN,
  WAVE57_CHAOS_WORKLOAD_ID_MAX_LENGTH,
  WAVE57_CHAOS_WORKLOAD_MAX_LATENCY_MIN_MS,
  WAVE57_CHAOS_WORKLOAD_NAME_MAX_LENGTH,
  WAVE57_ENTERPRISE_TOOL_NAMES,
  WAVE57_MAX_OUTPUT_BYTES,
  WAVE57_SANDBOX_COMMAND_MAX_LENGTH,
  WAVE57_SANDBOX_ENV_MAX_LENGTH,
  WAVE57_SANDBOX_SCOPE_ID_MAX_LENGTH,
  WAVE57_SANDBOX_TOOL_NAME_MAX_LENGTH,
  WAVE57_SKILL_MATRIX_CAPABILITY_MAX_LENGTH,
  WAVE57_SKILL_MATRIX_OVERLAP_MAX_PCT,
  WAVE57_SKILL_MATRIX_OVERLAP_MIN_PCT,
} from "../tools/wave57-enterprise";

type ToolHandler = (
  args: Record<string, unknown>,
) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}>;

interface RegisteredTool {
  name: string;
  description: string;
  schema: Record<string, z.ZodTypeAny>;
  annotations?: ToolAnnotations;
  handler: ToolHandler;
}

function setup() {
  const tools = new Map<string, RegisteredTool>();
  const call = vi.fn().mockResolvedValue({ ok: true });
  const fakeServer = {
    tool: (
      name: string,
      description: string,
      schema: Record<string, z.ZodTypeAny>,
      fourth: ToolAnnotations | ToolHandler,
      fifth?: ToolHandler,
    ) => {
      tools.set(name, {
        name,
        description,
        schema,
        annotations: fifth ? (fourth as ToolAnnotations) : undefined,
        handler: (fifth ?? fourth) as ToolHandler,
      });
    },
  };
  registerWave57EnterpriseTools(fakeServer as never, call as never);
  return { tools, call };
}

let tools: Map<string, RegisteredTool>;
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  ({ tools, call } = setup());
  call.mockReset();
  call.mockResolvedValue({ ok: true });
});

const parse = (r: { content: Array<{ text: string }> }) =>
  JSON.parse(r.content[0]!.text);

/** Mirror production MCP SDK inbound Zod parsing before invoking handler. */
async function invoke(name: string, args: Record<string, unknown>) {
  const tool = tools.get(name)!;
  const parsed = z.object(tool.schema).parse(args) as Record<string, unknown>;
  return tool.handler(parsed);
}

describe("Wave 57 enterprise tools — registration, annotations, access policy & search", () => {
  it("registers exactly the 4 exported WAVE57_ENTERPRISE_TOOL_NAMES", () => {
    expect([...WAVE57_ENTERPRISE_TOOL_NAMES]).toEqual([
      "get_dependency_dag_graph",
      "get_employee_skill_matrix",
      "preflight_tool_call_sandbox",
      "simulate_llm_failover_chaos",
    ]);
    expect([...tools.keys()].sort()).toEqual(
      [...WAVE57_ENTERPRISE_TOOL_NAMES].sort(),
    );
  });

  it("declares strict read-only non-destructive idempotent closed-world annotations on all 4 tools", () => {
    for (const name of WAVE57_ENTERPRISE_TOOL_NAMES) {
      const tool = tools.get(name)!;
      expect(tool.annotations, name).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
  });

  it("provides rich descriptions on every tool and parameter, with accurate JWT-only / ADMIN-only hints", () => {
    for (const tool of tools.values()) {
      expect(tool.description.trim().length, tool.name).toBeGreaterThan(40);
      if (tool.name === "simulate_llm_failover_chaos") {
        // FallbackSimulatorController declares @Roles(UserRole.ADMIN)
        expect(
          tool.description.startsWith("ADMIN only."),
          `${tool.name} must start with ADMIN only.`,
        ).toBe(true);
      } else {
        // The other 3 backing controllers declare @Roles(UserRole.ADMIN, UserRole.USER):
        // RolesGuard rejects acf_* API keys (no .role) with 403, so they are JWT-only (USER/ADMIN), not ADMIN-only.
        expect(
          tool.description.startsWith("ADMIN only"),
          `${tool.name} should not be marked ADMIN only`,
        ).toBe(false);
        expect(
          tool.description.startsWith("JWT-only (USER/ADMIN)."),
          `${tool.name} must start with JWT-only (USER/ADMIN).`,
        ).toBe(true);
      }
      expect(JWT_OR_ADMIN_TOOL_NAMES).toContain(tool.name);
      for (const [param, field] of Object.entries(tool.schema)) {
        expect(
          field.description?.trim().length ?? 0,
          `${tool.name}.${param} description`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it("classifies all 4 tools as readonly in TOOL_TIERS and allows them under AUTOCODEFLOW_MCP_READONLY=1", async () => {
    const readonlyPolicy = readAccessPolicy({ AUTOCODEFLOW_MCP_READONLY: "1" });
    for (const name of WAVE57_ENTERPRISE_TOOL_NAMES) {
      expect(TOOL_TIERS[name], name).toBe("readonly");
      expect(decideAccess(name, TOOL_TIERS[name]!, readonlyPolicy)).toEqual({
        allowed: true,
        tier: "readonly",
      });
    }

    const guardedTools = new Map<string, ToolHandler>();
    const guardedCall = vi.fn().mockResolvedValue({
      nodes: [],
      edges: [],
      cycles: [],
      orphans: [],
      spofs: [],
    });
    const fakeServer = {
      tool: (
        name: string,
        _description: string,
        _schema: Record<string, unknown>,
        fourth: ToolAnnotations | ToolHandler,
        fifth?: ToolHandler,
      ) => {
        guardedTools.set(name, (fifth ?? fourth) as ToolHandler);
      },
    };
    const guarded = withAccessGuard(fakeServer as never, readonlyPolicy);
    registerWave57EnterpriseTools(guarded as never, guardedCall as never);

    const res = await guardedTools.get("get_dependency_dag_graph")!({});
    expect(res.isError).toBeUndefined();
    expect(parse(res)).toMatchObject({ nodes: [], cycles: [] });
    expect(guardedCall).toHaveBeenCalledTimes(1);
  });

  it("exposes all 4 tools through tool_search under read/readonly tags", async () => {
    const registered: Record<
      string,
      { description?: string; annotations?: ToolAnnotations }
    > = {};
    const handlers = new Map<string, ToolHandler>();
    const fakeServer = {
      _registeredTools: registered,
      tool: (
        name: string,
        description: string,
        _schema: Record<string, unknown>,
        fourth: ToolAnnotations | ToolHandler,
        fifth?: ToolHandler,
      ) => {
        const annotations = fifth ? (fourth as ToolAnnotations) : undefined;
        registered[name] = { description, annotations };
        handlers.set(name, (fifth ?? fourth) as ToolHandler);
      },
    };
    const wrapped = withStructuredToolErrors(fakeServer as never);
    registerWave57EnterpriseTools(wrapped as never, call as never);

    const search = handlers.get("tool_search")!;
    for (const [toolName, keyword] of [
      ["get_dependency_dag_graph", "dependency dag"],
      ["get_employee_skill_matrix", "skill matrix"],
      ["preflight_tool_call_sandbox", "sandbox preflight"],
      ["simulate_llm_failover_chaos", "failover chaos"],
    ] as const) {
      const res = await search({ keyword, tags: ["read"], limit: 10 });
      const rows = parse(res) as Array<{
        name: string;
        tags: string[];
        tier: string;
        allowed: boolean;
      }>;
      const hit = rows.find((r) => r.name === toolName);
      expect(hit, `${toolName} should match keyword "${keyword}"`).toBeDefined();
      expect(hit?.tags).toEqual(["read", "readonly"]);
      expect(hit?.tier).toBe("readonly");
      expect(hit?.allowed).toBe(true);
    }
  });
});

describe("get_dependency_dag_graph", () => {
  const validProjectUuid = "550e8400-e29b-41d4-a716-446655440010";

  it("calls GET /scheduler/dependency-dag/graph without query string when projectId is omitted", async () => {
    const payload = {
      nodes: [{ id: "task:1", kind: "task", label: "nightly-sync", status: "active" }],
      edges: [],
      cycles: [],
      orphans: [],
      spofs: [],
      summary: { totalNodes: 1, totalEdges: 0, cycleCount: 0, orphanCount: 0, spofCount: 0 },
      degradedSources: [],
      generatedAt: "2026-12-27T05:00:00.000Z",
    };
    call.mockResolvedValueOnce(payload);

    const res = await invoke("get_dependency_dag_graph", {});
    expect(call).toHaveBeenCalledWith("GET", "/scheduler/dependency-dag/graph");
    expect(parse(res)).toEqual(payload);
  });

  it("forwards valid RFC 4122 projectId query parameter", async () => {
    call.mockResolvedValueOnce({ nodes: [], edges: [], cycles: [] });
    await invoke("get_dependency_dag_graph", { projectId: validProjectUuid });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/scheduler/dependency-dag/graph?projectId=${validProjectUuid}`,
    );
  });

  it("enforces DependencyDagGraphQueryDto @IsUuidShape() parity", async () => {
    const schema = z.object(tools.get("get_dependency_dag_graph")!.schema);
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ projectId: validProjectUuid }).success).toBe(true);
    // DEFAULT_PROJECT_ID (8-4-4-4-12 UUID shape, version=0) accepted by @IsUuidShape()
    const defaultProjectId = "00000000-0000-0000-0000-000000000001";
    expect(schema.safeParse({ projectId: defaultProjectId }).success).toBe(true);
    call.mockResolvedValueOnce({ nodes: [], edges: [], cycles: [] });
    await invoke("get_dependency_dag_graph", { projectId: defaultProjectId });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/scheduler/dependency-dag/graph?projectId=${defaultProjectId}`,
    );
    expect(schema.safeParse({ projectId: "not-a-uuid" }).success).toBe(false);
    expect(schema.safeParse({ projectId: "../etc/passwd" }).success).toBe(false);
  });
});

describe("get_employee_skill_matrix", () => {
  const defaultProjectUuid = "00000000-0000-0000-0000-000000000001";
  const rfcProjectUuid = "550e8400-e29b-41d4-a716-446655440020";

  it("calls GET /employees/skill-matrix with no query string when called with {}", async () => {
    const payload = {
      summary: { totalEmployees: 4, spofCount: 1, overlapPairCount: 1 },
      rows: [],
      spofs: [],
      overlaps: [],
      gaps: [],
    };
    call.mockResolvedValueOnce(payload);

    const res = await invoke("get_employee_skill_matrix", {});
    expect(call).toHaveBeenCalledWith("GET", "/employees/skill-matrix");
    expect(parse(res)).toEqual(payload);
  });

  it("serializes all 6 optional SkillMatrixQueryDto query parameters cleanly", async () => {
    call.mockResolvedValueOnce({ rows: [], spofs: [] });

    await invoke("get_employee_skill_matrix", {
      environment: "prod",
      status: "all",
      capability: "k8s deploy",
      projectId: defaultProjectUuid,
      spofOnly: true,
      overlapThresholdPct: 75.5,
    });

    expect(call).toHaveBeenCalledTimes(1);
    const [method, path] = call.mock.calls[0]!;
    expect(method).toBe("GET");
    const parsedUrl = new URL(`http://local${path}`);
    expect(parsedUrl.pathname).toBe("/employees/skill-matrix");
    expect(parsedUrl.searchParams.get("environment")).toBe("prod");
    expect(parsedUrl.searchParams.get("status")).toBe("all");
    expect(parsedUrl.searchParams.get("capability")).toBe("k8s deploy");
    expect(parsedUrl.searchParams.get("projectId")).toBe(defaultProjectUuid);
    expect(parsedUrl.searchParams.get("spofOnly")).toBe("true");
    expect(parsedUrl.searchParams.get("overlapThresholdPct")).toBe("75.5");
  });

  it("enforces SkillMatrixQueryDto enums, UUID-shape, capability length, and overlapThresholdPct bounds", () => {
    const schema = z.object(tools.get("get_employee_skill_matrix")!.schema);

    expect(
      schema.safeParse({
        environment: "staging",
        status: "published",
        capability: "😀".repeat(WAVE57_SKILL_MATRIX_CAPABILITY_MAX_LENGTH),
        projectId: rfcProjectUuid,
        spofOnly: false,
        overlapThresholdPct: WAVE57_SKILL_MATRIX_OVERLAP_MIN_PCT,
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        overlapThresholdPct: WAVE57_SKILL_MATRIX_OVERLAP_MAX_PCT,
      }).success,
    ).toBe(true);

    expect(schema.safeParse({ environment: "qa" }).success).toBe(false);
    expect(schema.safeParse({ status: "deleted" }).success).toBe(false);
    expect(
      schema.safeParse({
        capability: "a".repeat(WAVE57_SKILL_MATRIX_CAPABILITY_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(schema.safeParse({ projectId: "not-a-uuid" }).success).toBe(false);
    expect(schema.safeParse({ overlapThresholdPct: 49.99 }).success).toBe(false);
    expect(schema.safeParse({ overlapThresholdPct: 100.01 }).success).toBe(false);
  });
});

describe("preflight_tool_call_sandbox", () => {
  it("POSTs minimal payload to /agent/tool-sandbox/preflight without undefined keys", async () => {
    const payload = {
      executed: false,
      dryRunOnly: true,
      toolName: "run_shell",
      governance: { finalVerdict: "allow", isReadOnly: true },
    };
    call.mockResolvedValueOnce(payload);

    const res = await invoke("preflight_tool_call_sandbox", {
      toolName: "run_shell",
    });
    expect(call).toHaveBeenCalledWith("POST", "/agent/tool-sandbox/preflight", {
      toolName: "run_shell",
    });
    expect(parse(res)).toEqual(payload);
  });

  it("forwards all 7 PreflightToolCallDto fields verbatim", async () => {
    call.mockResolvedValueOnce({ executed: false, dryRunOnly: true });

    await invoke("preflight_tool_call_sandbox", {
      toolName: "run_shell",
      args: { command: "git status --short", cwd: "/repo" },
      command: "git status --short",
      riskTier: "low",
      projectId: "proj-001",
      employeeId: "emp-001",
      environment: "staging",
    });

    expect(call).toHaveBeenCalledWith("POST", "/agent/tool-sandbox/preflight", {
      toolName: "run_shell",
      args: { command: "git status --short", cwd: "/repo" },
      command: "git status --short",
      riskTier: "low",
      projectId: "proj-001",
      employeeId: "emp-001",
      environment: "staging",
    });
  });

  it("enforces PreflightToolCallDto length and enum bounds verbatim", () => {
    const schema = z.object(tools.get("preflight_tool_call_sandbox")!.schema);

    expect(
      schema.safeParse({
        toolName: "a".repeat(WAVE57_SANDBOX_TOOL_NAME_MAX_LENGTH),
        command: "x".repeat(WAVE57_SANDBOX_COMMAND_MAX_LENGTH),
        riskTier: "critical",
        projectId: "p".repeat(WAVE57_SANDBOX_SCOPE_ID_MAX_LENGTH),
        employeeId: "e".repeat(WAVE57_SANDBOX_SCOPE_ID_MAX_LENGTH),
        environment: "v".repeat(WAVE57_SANDBOX_ENV_MAX_LENGTH),
      }).success,
    ).toBe(true);

    // Reject empty or over-limit toolName
    expect(schema.safeParse({ toolName: "" }).success).toBe(false);
    expect(
      schema.safeParse({
        toolName: "a".repeat(WAVE57_SANDBOX_TOOL_NAME_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    // Reject over-limit command, riskTier, projectId, employeeId, environment
    expect(
      schema.safeParse({
        toolName: "run_shell",
        command: "x".repeat(WAVE57_SANDBOX_COMMAND_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ toolName: "run_shell", riskTier: "extreme" }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        toolName: "run_shell",
        projectId: "p".repeat(WAVE57_SANDBOX_SCOPE_ID_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        toolName: "run_shell",
        employeeId: "e".repeat(WAVE57_SANDBOX_SCOPE_ID_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        toolName: "run_shell",
        environment: "v".repeat(WAVE57_SANDBOX_ENV_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });
});

describe("simulate_llm_failover_chaos", () => {
  it("POSTs {} to /admin/llm-gateway/fallback-simulator/run when all optional fields are omitted", async () => {
    const payload = {
      readOnly: true,
      configSource: "live",
      budgetMode: "balanced",
      resilienceScore: 92,
      survivingPct: 100,
      spofCount: 0,
      workloads: [],
      remediationHints: [],
    };
    call.mockResolvedValueOnce(payload);

    const res = await invoke("simulate_llm_failover_chaos", {});
    expect(call).toHaveBeenCalledWith(
      "POST",
      "/admin/llm-gateway/fallback-simulator/run",
      {},
    );
    expect(parse(res)).toEqual(payload);
  });

  it("forwards complete RunFallbackSimulationDto body including nested inline workloads and chain hops", async () => {
    call.mockResolvedValueOnce({ readOnly: true, resilienceScore: 68, spofCount: 1 });

    const body = {
      disabledProviders: ["openai"],
      rateLimitedModels: ["gpt-4o*", "anthropic/claude-opus-4-6"],
      latencyPenaltyByProviderMs: { anthropic: 1500, deepseek: 400 },
      budgetMode: "resilience_first",
      includeLiveWorkloads: false,
      workloads: [
        {
          id: "custom:prod-reasoning",
          name: "prod-reasoning",
          kind: "custom",
          chain: [
            {
              providerId: "openai",
              model: "gpt-4o",
              vendor: "openai",
              estimatedCostPer1M: 5.0,
              estimatedLatencyMs: 650,
              capabilityTierScore: 90,
              enabled: true,
            },
            {
              providerId: "anthropic",
              model: "claude-sonnet-4-6",
            },
          ],
          trafficWeight: 2.5,
          maxLatencyMs: 2500,
          critical: true,
          strategy: "weighted",
        },
      ],
    };

    await invoke("simulate_llm_failover_chaos", body);
    expect(call).toHaveBeenCalledWith(
      "POST",
      "/admin/llm-gateway/fallback-simulator/run",
      body,
    );
  });

  it("enforces RunFallbackSimulationDto, SimulationWorkloadInputDto & SimulationChainHopInputDto bounds verbatim", () => {
    const schema = z.object(tools.get("simulate_llm_failover_chaos")!.schema);

    // Upper-bound valid outer arrays
    expect(
      schema.safeParse({
        disabledProviders: Array.from(
          { length: WAVE57_CHAOS_MAX_DISABLED_PROVIDERS },
          (_, i) => `p${i}`,
        ),
        rateLimitedModels: Array.from(
          { length: WAVE57_CHAOS_MAX_RATE_LIMITED_MODELS },
          (_, i) => `m${i}`,
        ),
        latencyPenaltyByProviderMs: {
          openai: 0,
          anthropic: WAVE57_CHAOS_MAX_LATENCY_PENALTY_MS,
        },
        budgetMode: "cost_saver",
      }).success,
    ).toBe(true);

    // Reject over-limit disabledProviders (array size & item length)
    expect(
      schema.safeParse({
        disabledProviders: Array.from(
          { length: WAVE57_CHAOS_MAX_DISABLED_PROVIDERS + 1 },
          (_, i) => `p${i}`,
        ),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        disabledProviders: ["x".repeat(WAVE57_CHAOS_PROVIDER_ID_MAX_LENGTH + 1)],
      }).success,
    ).toBe(false);

    // Reject over-limit rateLimitedModels (array size & item length)
    expect(
      schema.safeParse({
        rateLimitedModels: Array.from(
          { length: WAVE57_CHAOS_MAX_RATE_LIMITED_MODELS + 1 },
          (_, i) => `m${i}`,
        ),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        rateLimitedModels: ["m".repeat(WAVE57_CHAOS_MODEL_ID_MAX_LENGTH + 1)],
      }).success,
    ).toBe(false);

    // Reject invalid latency penalty & budgetMode
    expect(
      schema.safeParse({ latencyPenaltyByProviderMs: { openai: -1 } }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        latencyPenaltyByProviderMs: {
          openai: WAVE57_CHAOS_MAX_LATENCY_PENALTY_MS + 1,
        },
      }).success,
    ).toBe(false);
    expect(schema.safeParse({ budgetMode: "cheapest_only" }).success).toBe(false);

    // Reject > 100 workloads
    const oneValidWorkload = {
      name: "w",
      chain: [{ providerId: "openai", model: "gpt-4o-mini" }],
    };
    expect(
      schema.safeParse({
        workloads: Array.from(
          { length: WAVE57_CHAOS_MAX_WORKLOADS + 1 },
          () => oneValidWorkload,
        ),
      }).success,
    ).toBe(false);

    // Nested SimulationWorkloadInputDto bounds
    expect(
      SIMULATION_WORKLOAD_INPUT_ITEM.safeParse({
        id: "i".repeat(WAVE57_CHAOS_WORKLOAD_ID_MAX_LENGTH),
        name: "n".repeat(WAVE57_CHAOS_WORKLOAD_NAME_MAX_LENGTH),
        kind: "cognitive_slot",
        chain: Array.from({ length: WAVE57_CHAOS_MAX_CHAIN_HOPS }, (_, i) => ({
          providerId: `p${i}`,
          model: `m${i}`,
        })),
        trafficWeight: WAVE57_CHAOS_TRAFFIC_WEIGHT_MIN,
        maxLatencyMs: WAVE57_CHAOS_WORKLOAD_MAX_LATENCY_MIN_MS,
        strategy: "s".repeat(WAVE57_CHAOS_STRATEGY_MAX_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      SIMULATION_WORKLOAD_INPUT_ITEM.safeParse({
        name: "",
        chain: [{ providerId: "openai", model: "gpt-4o-mini" }],
      }).success,
    ).toBe(false);
    expect(
      SIMULATION_WORKLOAD_INPUT_ITEM.safeParse({
        name: "empty-chain",
        chain: [],
      }).success,
    ).toBe(false);
    expect(
      SIMULATION_WORKLOAD_INPUT_ITEM.safeParse({
        name: "too-many-hops",
        chain: Array.from(
          { length: WAVE57_CHAOS_MAX_CHAIN_HOPS + 1 },
          (_, i) => ({ providerId: `p${i}`, model: `m${i}` }),
        ),
      }).success,
    ).toBe(false);
    expect(
      SIMULATION_WORKLOAD_INPUT_ITEM.safeParse({
        ...oneValidWorkload,
        trafficWeight: WAVE57_CHAOS_TRAFFIC_WEIGHT_MAX + 1,
      }).success,
    ).toBe(false);
    expect(
      SIMULATION_WORKLOAD_INPUT_ITEM.safeParse({
        ...oneValidWorkload,
        maxLatencyMs: WAVE57_CHAOS_WORKLOAD_MAX_LATENCY_MIN_MS - 1,
      }).success,
    ).toBe(false);
    expect(
      SIMULATION_WORKLOAD_INPUT_ITEM.safeParse({
        ...oneValidWorkload,
        unknownExtraField: true,
      }).success,
    ).toBe(false);

    // Nested SimulationChainHopInputDto bounds
    expect(
      SIMULATION_CHAIN_HOP_INPUT_ITEM.safeParse({
        providerId: "p",
        model: "m",
        estimatedCostPer1M: WAVE57_CHAOS_HOP_COST_MAX_PER_1M,
        estimatedLatencyMs: WAVE57_CHAOS_MAX_LATENCY_PENALTY_MS,
        capabilityTierScore: 100,
      }).success,
    ).toBe(true);
    expect(
      SIMULATION_CHAIN_HOP_INPUT_ITEM.safeParse({
        providerId: "",
        model: "m",
      }).success,
    ).toBe(false);
    expect(
      SIMULATION_CHAIN_HOP_INPUT_ITEM.safeParse({
        providerId: "p",
        model: "m",
        estimatedCostPer1M: WAVE57_CHAOS_HOP_COST_MAX_PER_1M + 1,
      }).success,
    ).toBe(false);
    expect(
      SIMULATION_CHAIN_HOP_INPUT_ITEM.safeParse({
        providerId: "p",
        model: "m",
        estimatedLatencyMs: 0,
      }).success,
    ).toBe(false);
    expect(
      SIMULATION_CHAIN_HOP_INPUT_ITEM.safeParse({
        providerId: "p",
        model: "m",
        capabilityTierScore: 101,
      }).success,
    ).toBe(false);
    expect(
      SIMULATION_CHAIN_HOP_INPUT_ITEM.safeParse({
        providerId: "p",
        model: "m",
        extra: "nope",
      }).success,
    ).toBe(false);
  });
});

describe("Wave 57 enterprise tools — redaction, 64 KiB bounding & structured errors", () => {
  it("redacts sensitive fields and URL credentials and truncates >64 KiB responses into valid JSON", async () => {
    const oversizedPayload = {
      nodes: Array.from({ length: 400 }, (_, i) => ({
        id: `task:${i}`,
        label: `job-${i}`,
        apiKey: `acf_live_secret_token_${i}`,
        webhookUrl: `https://ops:super_secret_pw_${i}@internal.example/hook/${i}`,
        detail: "D".repeat(300),
      })),
    };
    call.mockResolvedValueOnce(oversizedPayload);

    const res = await invoke("get_dependency_dag_graph", {});
    const raw = res.content[0]!.text;
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(
      WAVE57_MAX_OUTPUT_BYTES,
    );
    expect(raw).not.toContain("acf_live_secret_token_");
    expect(raw).not.toContain("super_secret_pw_");
    const parsed = JSON.parse(raw);
    expect(parsed._truncated).toBe(true);
    expect(parsed._truncation.maxBytes).toBe(WAVE57_MAX_OUTPUT_BYTES);
  });

  it("propagates structured backend errors via withStructuredToolErrors", async () => {
    const wrappedHandlers = new Map<string, ToolHandler>();
    const fakeServer = {
      _registeredTools: {},
      tool: (
        name: string,
        _description: string,
        _schema: Record<string, unknown>,
        fourth: ToolAnnotations | ToolHandler,
        fifth?: ToolHandler,
      ) => {
        wrappedHandlers.set(name, (fifth ?? fourth) as ToolHandler);
      },
    };
    const err = Object.assign(new Error("Forbidden"), {
      status: 403,
      errorCode: "API_KEY_JWT_ONLY_SURFACE",
      params: { path: "/agent/tool-sandbox/preflight" },
    });
    const failingCall = vi.fn().mockRejectedValueOnce(err);
    const wrapped = withStructuredToolErrors(fakeServer as never);
    registerWave57EnterpriseTools(wrapped as never, failingCall as never);

    const res = await wrappedHandlers.get("preflight_tool_call_sandbox")!({
      toolName: "run_shell",
    });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toMatchObject({
      errorCode: "API_KEY_JWT_ONLY_SURFACE",
      params: { path: "/agent/tool-sandbox/preflight" },
    });
  });
});
