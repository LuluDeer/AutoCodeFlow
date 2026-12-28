/**
 * Enterprise governance read-only MCP tools unit tests (4 tools):
 *   - explain_policy              (POST /governance/policy-explain, ADMIN only)
 *   - simulate_change_impact      (POST /governance/change-impact/simulate, ADMIN only)
 *   - check_maintenance_windows   (GET  /maintenance-windows/active)
 *   - get_delivery_diagnostics    (GET  /delivery-diagnostics/summary, ADMIN only)
 *
 * Every invocation runs through `z.object(tool.schema).parse(args)` to mirror
 * the production MCP SDK inbound parsing path (stripping undeclared keys and
 * enforcing all Zod refinements/bounds). Also verifies read-only annotations,
 * parameter descriptions, ADMIN-only hints, two-layer output redaction, and
 * 64 KiB UTF-8 byte-bounded truncation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import {
  GOVERNANCE_MAX_OUTPUT_BYTES,
  GOVERNANCE_TOOL_NAMES,
  registerGovernanceTools,
} from "../tools/governance";
import { utf8ByteLength } from "../tools/shared";

type ToolHandler = (
  args: Record<string, unknown>,
) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

interface RegisteredTool {
  name: string;
  description: string;
  schema: Record<string, z.ZodTypeAny>;
  annotations?: ToolAnnotations;
  handler: ToolHandler;
}

const RFC_UUID = "123e4567-e89b-42d3-a456-426614174000";
const V0_UUID_SHAPE = "00000000-0000-0000-0000-000000000001";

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
  registerGovernanceTools(fakeServer as never, call as never);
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
  JSON.parse(r.content[0].text);

/** Mirror production MCP SDK inbound parsing before calling handler. */
async function invoke(name: string, args: Record<string, unknown>) {
  const tool = tools.get(name)!;
  const parsed = z.object(tool.schema).parse(args) as Record<string, unknown>;
  return tool.handler(parsed);
}

describe("governance tools registration surface & annotations", () => {
  it("registers exactly the 4 exported GOVERNANCE_TOOL_NAMES", () => {
    expect([...GOVERNANCE_TOOL_NAMES]).toEqual([
      "explain_policy",
      "simulate_change_impact",
      "check_maintenance_windows",
      "get_delivery_diagnostics",
    ]);
    expect([...tools.keys()].sort()).toEqual([...GOVERNANCE_TOOL_NAMES].sort());
  });

  it("declares strict read-only non-destructive closed-world annotations on every tool", () => {
    for (const name of GOVERNANCE_TOOL_NAMES) {
      const tool = tools.get(name)!;
      expect(tool.annotations, name).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
  });

  it("provides clear descriptions on every tool and every parameter, plus ADMIN-only hints", () => {
    const adminOnly = new Set([
      "explain_policy",
      "simulate_change_impact",
      "get_delivery_diagnostics",
    ]);
    for (const tool of tools.values()) {
      expect(tool.description.trim().length, tool.name).toBeGreaterThan(40);
      if (adminOnly.has(tool.name)) {
        expect(
          tool.description.startsWith("ADMIN only."),
          `${tool.name} must start with ADMIN only.`,
        ).toBe(true);
      } else {
        expect(
          tool.description.startsWith("ADMIN only"),
          `${tool.name} should not be marked ADMIN only`,
        ).toBe(false);
      }
      for (const [param, field] of Object.entries(tool.schema)) {
        expect(
          field.description?.trim().length ?? 0,
          `${tool.name}.${param} description`,
        ).toBeGreaterThan(0);
      }
    }
  });
});

describe("explain_policy", () => {
  it("posts empty body {} when invoked with no arguments", async () => {
    call.mockResolvedValueOnce({
      evaluatedAt: "2026-12-26T00:00:00.000Z",
      effectiveVerdict: "allow",
      decidingLayer: "default_allow",
      trace: [],
      fixItHints: [],
    });

    const res = await invoke("explain_policy", {});
    expect(call).toHaveBeenCalledWith("POST", "/governance/policy-explain", {});
    expect(parse(res)).toMatchObject({
      effectiveVerdict: "allow",
      decidingLayer: "default_allow",
    });
  });

  it("forwards all supported governance explain fields and strips undeclared keys", async () => {
    call.mockResolvedValueOnce({
      effectiveVerdict: "deny",
      decidingLayer: "sandbox_policy",
      summary: "Blocked by sandbox command denylist",
      trace: [{ layerKey: "sandbox_policy", verdict: "deny" }],
    });

    const res = await invoke("explain_policy", {
      toolName: "run_shell",
      command: "rm -rf /var/data",
      filePath: "/workspace/app/index.ts",
      targetHost: "api.github.com",
      employeeId: RFC_UUID,
      projectId: V0_UUID_SHAPE,
      executorId: "exec-prod-01",
      sampleOutputText: "Deployment finished.",
      sessionId: RFC_UUID,
      mcpServerId: V0_UUID_SHAPE,
      fileAccessMode: "write",
      guardrailDirection: "output",
      unknownFieldShouldBeStripped: "ignored",
    });

    expect(call).toHaveBeenCalledWith("POST", "/governance/policy-explain", {
      toolName: "run_shell",
      command: "rm -rf /var/data",
      filePath: "/workspace/app/index.ts",
      targetHost: "api.github.com",
      employeeId: RFC_UUID,
      projectId: V0_UUID_SHAPE,
      executorId: "exec-prod-01",
      sampleOutputText: "Deployment finished.",
      sessionId: RFC_UUID,
      mcpServerId: V0_UUID_SHAPE,
      fileAccessMode: "write",
      guardrailDirection: "output",
    });
    expect(parse(res).effectiveVerdict).toBe("deny");
  });

  it("enforces PolicyExplainRequestDto code-point max lengths and enum sets", () => {
    const schema = z.object(tools.get("explain_policy")!.schema);

    // Exact code-point boundary passes (including astral emoji)
    expect(() =>
      schema.parse({
        toolName: "\u{1F600}".repeat(120),
        command: "a".repeat(16384),
        filePath: "p".repeat(2048),
        targetHost: "h".repeat(512),
        employeeId: "e".repeat(128),
        projectId: "p".repeat(128),
        executorId: "x".repeat(128),
        sampleOutputText: "s".repeat(65536),
        sessionId: "s".repeat(128),
        mcpServerId: "m".repeat(128),
        fileAccessMode: "read",
        guardrailDirection: "input",
      }),
    ).not.toThrow();

    // Off-by-one over DTO bounds rejected
    expect(() => schema.parse({ toolName: "a".repeat(121) })).toThrow();
    expect(() => schema.parse({ command: "a".repeat(16385) })).toThrow();
    expect(() => schema.parse({ filePath: "a".repeat(2049) })).toThrow();
    expect(() => schema.parse({ targetHost: "a".repeat(513) })).toThrow();
    expect(() => schema.parse({ employeeId: "a".repeat(129) })).toThrow();
    expect(() => schema.parse({ projectId: "a".repeat(129) })).toThrow();
    expect(() => schema.parse({ executorId: "a".repeat(129) })).toThrow();
    expect(() =>
      schema.parse({ sampleOutputText: "a".repeat(65537) }),
    ).toThrow();
    expect(() => schema.parse({ sessionId: "a".repeat(129) })).toThrow();
    expect(() => schema.parse({ mcpServerId: "a".repeat(129) })).toThrow();
    expect(() => schema.parse({ fileAccessMode: "execute" })).toThrow();
    expect(() => schema.parse({ guardrailDirection: "both" })).toThrow();
  });
});

describe("simulate_change_impact", () => {
  it("calls POST /governance/change-impact/simulate with trimmed targetId", async () => {
    call.mockResolvedValueOnce({
      simulatedAt: "2026-12-26T00:00:00.000Z",
      blastRadiusScore: 72,
      riskLevel: "high",
      summary: {
        totalAffectedAssets: 5,
        criticalCount: 2,
        spofCount: 1,
        estimatedDailyRunsImpacted: 48,
      },
      affectedGroups: [],
      remediationChecklist: [],
      degradedSources: [],
    });

    const res = await invoke("simulate_change_impact", {
      targetKind: "executor",
      targetId: `  ${RFC_UUID}  `,
      proposedAction: "disable",
    });

    expect(call).toHaveBeenCalledWith(
      "POST",
      "/governance/change-impact/simulate",
      {
        targetKind: "executor",
        targetId: RFC_UUID,
        proposedAction: "disable",
      },
    );
    expect(parse(res)).toMatchObject({
      blastRadiusScore: 72,
      riskLevel: "high",
    });
  });

  it("accepts all 6 targetKinds and 4 proposedActions from SimulateChangeImpactDto", () => {
    const schema = z.object(tools.get("simulate_change_impact")!.schema);
    const kinds = [
      "executor",
      "mcp_server",
      "ai_provider",
      "kb_doc",
      "employee",
      "sop",
    ];
    const actions = ["disable", "delete", "deprecate", "maintenance"];

    for (const targetKind of kinds) {
      for (const proposedAction of actions) {
        expect(() =>
          schema.parse({
            targetKind,
            targetId: "provider/gpt-4o",
            proposedAction,
          }),
        ).not.toThrow();
      }
    }
    expect(() =>
      schema.parse({
        targetKind: "executor",
        targetId: "x".repeat(160),
        proposedAction: "disable",
      }),
    ).not.toThrow();
  });

  it("rejects missing required fields, invalid enums, blank/control-char/oversized targetId", () => {
    const schema = z.object(tools.get("simulate_change_impact")!.schema);

    expect(() => schema.parse({})).toThrow();
    expect(() =>
      schema.parse({ targetKind: "executor", targetId: RFC_UUID }),
    ).toThrow();
    expect(() =>
      schema.parse({
        targetKind: "database",
        targetId: RFC_UUID,
        proposedAction: "disable",
      }),
    ).toThrow();
    expect(() =>
      schema.parse({
        targetKind: "executor",
        targetId: RFC_UUID,
        proposedAction: "restart",
      }),
    ).toThrow();
    expect(() =>
      schema.parse({
        targetKind: "executor",
        targetId: "   ",
        proposedAction: "disable",
      }),
    ).toThrow();
    expect(() =>
      schema.parse({
        targetKind: "executor",
        targetId: "exec-1\nexec-2",
        proposedAction: "disable",
      }),
    ).toThrow();
    expect(() =>
      schema.parse({
        targetKind: "executor",
        targetId: "x".repeat(161),
        proposedAction: "disable",
      }),
    ).toThrow();
  });
});

describe("check_maintenance_windows", () => {
  it("calls GET /maintenance-windows/active with no query string when omitted", async () => {
    call.mockResolvedValueOnce({
      evaluatedAt: "2026-12-26T00:00:00.000Z",
      inMaintenance: false,
      effectiveMode: null,
      allowEmergencyOverride: true,
      activeWindows: [],
    });

    const res = await invoke("check_maintenance_windows", {});
    expect(call).toHaveBeenCalledWith("GET", "/maintenance-windows/active");
    expect(parse(res).inMaintenance).toBe(false);
  });

  it("encodes projectId, tags, and at query parameters cleanly", async () => {
    call.mockResolvedValueOnce({
      inMaintenance: true,
      effectiveMode: "freeze_block",
      activeWindows: [{ id: RFC_UUID, name: "Q4 Close Freeze" }],
    });

    const res = await invoke("check_maintenance_windows", {
      projectId: V0_UUID_SHAPE,
      tags: [" billing ", "prod"],
      at: "2026-12-27T02:00:00Z",
    });

    const expectedQs = new URLSearchParams({
      projectId: V0_UUID_SHAPE,
      tags: "billing,prod",
      at: "2026-12-27T02:00:00Z",
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/maintenance-windows/active?${expectedQs}`,
    );
    expect(parse(res).effectiveMode).toBe("freeze_block");
  });

  it("omits empty tags array from query string", async () => {
    await invoke("check_maintenance_windows", { tags: [] });
    expect(call).toHaveBeenCalledWith("GET", "/maintenance-windows/active");
  });

  it("validates projectId UUID shape, tags limits (50 items, 64 chars), and ISO-8601 at", () => {
    const schema = z.object(tools.get("check_maintenance_windows")!.schema);

    expect(() =>
      schema.parse({
        projectId: V0_UUID_SHAPE,
        tags: Array.from({ length: 50 }, (_, i) => `t${i}-${"a".repeat(55)}`),
        at: "2026-12-27T10:30:00+08:00",
      }),
    ).not.toThrow();

    expect(() => schema.parse({ projectId: "not-a-uuid" })).toThrow();
    expect(() =>
      schema.parse({
        tags: Array.from({ length: 51 }, (_, i) => `tag-${i}`),
      }),
    ).toThrow();
    expect(() => schema.parse({ tags: ["x".repeat(65)] })).toThrow();
    expect(() => schema.parse({ tags: ["   "] })).toThrow();
    expect(() => schema.parse({ tags: ["bad\ntag"] })).toThrow();
    expect(() => schema.parse({ at: "not-a-date" })).toThrow();
    expect(() => schema.parse({ at: "2026" })).toThrow();
    expect(() => schema.parse({ at: "2026-12-27T00:00:00Z\n" })).toThrow();
  });
});

describe("get_delivery_diagnostics", () => {
  it("calls GET /delivery-diagnostics/summary without query when windowHours omitted", async () => {
    call.mockResolvedValueOnce({
      windowHours: 24,
      totals: { total: 120, succeeded: 118, failed: 2, successRate: 98.33 },
      deadLetterBacklog: { total: 2 },
    });

    const res = await invoke("get_delivery_diagnostics", {});
    expect(call).toHaveBeenCalledWith("GET", "/delivery-diagnostics/summary");
    expect(parse(res).totals.failed).toBe(2);
  });

  it("passes windowHours query parameter within 1..720", async () => {
    await invoke("get_delivery_diagnostics", { windowHours: 1 });
    expect(call).toHaveBeenLastCalledWith(
      "GET",
      "/delivery-diagnostics/summary?windowHours=1",
    );

    await invoke("get_delivery_diagnostics", { windowHours: 720 });
    expect(call).toHaveBeenLastCalledWith(
      "GET",
      "/delivery-diagnostics/summary?windowHours=720",
    );
  });

  it("rejects out-of-range or non-integer windowHours", () => {
    const schema = z.object(tools.get("get_delivery_diagnostics")!.schema);

    expect(() => schema.parse({ windowHours: 0 })).toThrow();
    expect(() => schema.parse({ windowHours: -5 })).toThrow();
    expect(() => schema.parse({ windowHours: 721 })).toThrow();
    expect(() => schema.parse({ windowHours: 24.5 })).toThrow();
  });
});

describe("output redaction & 64 KiB byte-bounded truncation", () => {
  it("redacts sensitive keys and embedded URL credentials across all 4 governance tools", async () => {
    const leakyPayload = {
      status: "ok",
      apiKey: "acf_live_secret_value_12345",
      webhookSecret: "whsec_super_secret",
      nested: {
        authorization: "Bearer top-secret-token",
        endpoint: "https://svc:s3cr3t@hooks.example.com/events?token=abc",
      },
    };

    const invocations: Array<[string, Record<string, unknown>]> = [
      ["explain_policy", { toolName: "trigger_task" }],
      [
        "simulate_change_impact",
        { targetKind: "mcp_server", targetId: RFC_UUID, proposedAction: "disable" },
      ],
      ["check_maintenance_windows", {}],
      ["get_delivery_diagnostics", { windowHours: 24 }],
    ];

    for (const [name, args] of invocations) {
      call.mockResolvedValueOnce(leakyPayload);
      const res = await invoke(name, args);
      const text = res.content[0].text;
      expect(text, `${name} leaked apiKey`).not.toContain("acf_live_secret");
      expect(text, `${name} leaked webhookSecret`).not.toContain("whsec_super_secret");
      expect(text, `${name} leaked authorization`).not.toContain("top-secret-token");
      expect(text, `${name} leaked URL password`).not.toContain("svc:s3cr3t");
      const out = parse(res);
      expect(out.apiKey).toBe("[redacted]");
      expect(out.webhookSecret).toBe("[redacted]");
      expect(out.nested.authorization).toBe("[redacted]");
      expect(out.nested.endpoint).toContain("[redacted]@hooks.example.com");
    }
  });

  it("bounds oversized payloads to <= 64 KiB valid JSON with _truncated metadata", async () => {
    const hugeTrace = Array.from({ length: 120 }, (_, idx) => ({
      layerKey: "sandbox_policy",
      index: idx,
      reason: `Detailed diagnostic evidence ${idx}: ${"x".repeat(900)}`,
      endpoint: "https://admin:pass123@internal.example.com/hook",
    }));

    call.mockResolvedValueOnce({
      effectiveVerdict: "deny",
      decidingLayer: "sandbox_policy",
      trace: hugeTrace,
    });

    const res = await invoke("explain_policy", { command: "rm -rf /" });
    const text = res.content[0].text;
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(GOVERNANCE_MAX_OUTPUT_BYTES);
    expect(text).not.toContain("admin:pass123");

    const parsed = parse(res);
    expect(parsed._truncated).toBe(true);
    expect(parsed._truncation.maxBytes).toBe(GOVERNANCE_MAX_OUTPUT_BYTES);
    expect(parsed.effectiveVerdict).toBe("deny");
  });
});
