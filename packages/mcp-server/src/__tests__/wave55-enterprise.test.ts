/**
 * Unit tests for Wave 55 read-only / dry-run enterprise governance MCP tools:
 *   - run_control_plane_doctor
 *   - preview_doctor_fix
 *   - preview_env_promotion
 *   - list_orchestration_blueprints
 *
 * Verifies:
 *   1. Registration surface, strict read-only annotations, descriptions, ADMIN hints,
 *      access-policy classification (`TOOL_TIERS` + `withAccessGuard`), and `tool_search`
 *      discoverability;
 *   2. Exact HTTP method, path, query/body parameters, and Zod schema parity with
 *      backend admin-api DTOs (`DoctorQueryDto`, `DoctorFixRequestDto`,
 *      `PreflightPromotionBundleDto`, `ListOrchestrationBlueprintsQueryDto`);
 *   3. Strict `dryRun: true` enforcement on `preview_doctor_fix` (cannot be bypassed);
 *   4. Local `search` filtering on `list_orchestration_blueprints` (never sent as ghost query);
 *   5. Two-layer redaction (`redactSensitive` + `redactUrlUserInfoDeep`) and 64 KiB
 *      UTF-8 byte-bounded valid-JSON truncation;
 *   6. Structured error propagation via `withStructuredToolErrors`.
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
  registerWave55EnterpriseTools,
  withStructuredToolErrors,
} from "../tools";
import {
  DOCTOR_CHECK_IDS,
  DOCTOR_FIX_ACTION_IDS,
  ORCHESTRATION_BLUEPRINT_CATEGORIES,
  PROMOTION_ENVIRONMENTS,
  WAVE55_ENTERPRISE_TOOL_NAMES,
  WAVE55_MAX_OUTPUT_BYTES,
} from "../tools/wave55-enterprise";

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

const RFC_UUID = "550e8400-e29b-41d4-a716-446655440000";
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
  registerWave55EnterpriseTools(fakeServer as never, call as never);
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

describe("Wave 55 enterprise tools — registration, annotations, access policy & search", () => {
  it("registers exactly the 4 exported WAVE55_ENTERPRISE_TOOL_NAMES", () => {
    expect([...WAVE55_ENTERPRISE_TOOL_NAMES]).toEqual([
      "run_control_plane_doctor",
      "preview_doctor_fix",
      "preview_env_promotion",
      "list_orchestration_blueprints",
    ]);
    expect([...tools.keys()].sort()).toEqual(
      [...WAVE55_ENTERPRISE_TOOL_NAMES].sort(),
    );
  });

  it("declares strict read-only non-destructive idempotent closed-world annotations on all 4 tools", () => {
    for (const name of WAVE55_ENTERPRISE_TOOL_NAMES) {
      const tool = tools.get(name)!;
      expect(tool.annotations, name).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
  });

  it("provides rich descriptions on every tool and parameter, plus accurate ADMIN-only and JWT-only hints", () => {
    const adminOnly = new Set([
      "run_control_plane_doctor",
      "preview_doctor_fix",
      "preview_env_promotion",
    ]);
    for (const tool of tools.values()) {
      expect(tool.description.trim().length, tool.name).toBeGreaterThan(40);
      if (adminOnly.has(tool.name)) {
        expect(
          tool.description.startsWith("ADMIN only."),
          `${tool.name} must start with ADMIN only.`,
        ).toBe(true);
        expect(JWT_OR_ADMIN_TOOL_NAMES).toContain(tool.name);
      } else {
        // list_orchestration_blueprints backs @Roles(UserRole.ADMIN, UserRole.USER):
        // RolesGuard rejects acf_* API keys (no .role) with 403, so it is JWT-only (USER/ADMIN).
        expect(
          tool.description.startsWith("ADMIN only"),
          `${tool.name} should not be marked ADMIN only`,
        ).toBe(false);
        expect(
          tool.description.startsWith("JWT-only (USER/ADMIN)."),
          `${tool.name} must start with JWT-only (USER/ADMIN).`,
        ).toBe(true);
        expect(JWT_OR_ADMIN_TOOL_NAMES).toContain(tool.name);
      }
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
    for (const name of WAVE55_ENTERPRISE_TOOL_NAMES) {
      expect(TOOL_TIERS[name], name).toBe("readonly");
      expect(decideAccess(name, TOOL_TIERS[name]!, readonlyPolicy)).toEqual({
        allowed: true,
        tier: "readonly",
      });
    }

    const guardedTools = new Map<string, ToolHandler>();
    const guardedCall = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const fakeServer = {
      tool: (
        name: string,
        _description: string,
        _schema: Record<string, unknown>,
        _annotations: unknown,
        handler: ToolHandler,
      ) => {
        guardedTools.set(name, handler);
      },
    };
    const guarded = withAccessGuard(fakeServer as never, readonlyPolicy);
    registerWave55EnterpriseTools(guarded, guardedCall as never);

    const res = await guardedTools.get("list_orchestration_blueprints")!({});
    expect(res.isError).toBeUndefined();
    expect(guardedCall).toHaveBeenCalledWith("GET", "/orchestration-blueprints");
  });

  it("makes all 4 tools discoverable via tool_search", async () => {
    const registered: Record<
      string,
      { description?: string; annotations?: { readOnlyHint?: boolean } }
    > = {};
    const handlers = new Map<string, ToolHandler>();
    const fakeServer = {
      _registeredTools: registered,
      tool: (
        name: string,
        description: string,
        _schema: Record<string, unknown>,
        fourth: unknown,
        fifth?: ToolHandler,
      ) => {
        registered[name] = {
          description,
          annotations: fifth ? (fourth as { readOnlyHint?: boolean }) : undefined,
        };
        handlers.set(name, (fifth ?? fourth) as ToolHandler);
      },
    };
    const wrapped = withStructuredToolErrors(fakeServer as never);
    registerWave55EnterpriseTools(wrapped, call as never);

    const search = handlers.get("tool_search")!;
    const queries: Array<[string, string]> = [
      ["control plane doctor", "run_control_plane_doctor"],
      ["remediation dry run fix", "preview_doctor_fix"],
      ["promotion bundle preflight", "preview_env_promotion"],
      ["orchestration blueprints", "list_orchestration_blueprints"],
    ];
    for (const [keyword, expectedName] of queries) {
      const hits = parse(await search({ keyword, tags: ["readonly"], limit: 10 })) as Array<{
        name: string;
        tier: string;
        allowed: boolean;
      }>;
      const match = hits.find((h) => h.name === expectedName);
      expect(match, `tool_search("${keyword}") should find ${expectedName}`).toBeDefined();
      expect(match?.tier).toBe("readonly");
      expect(match?.allowed).toBe(true);
    }
  });
});

describe("run_control_plane_doctor", () => {
  it("calls GET /health/doctor when checks is omitted", async () => {
    call.mockResolvedValueOnce({
      generatedAt: "2026-12-27T02:00:00.000Z",
      overallState: "ok",
      readOnly: true,
      configFingerprint: "sha256:abcd1234",
      checksExecuted: [...DOCTOR_CHECK_IDS],
      counts: { total: 7, ok: 7, warn: 0, problem: 0, unknown: 0 },
      checks: [],
      summaryMarkdown: "# Doctor Report",
    });

    const res = await invoke("run_control_plane_doctor", {});
    expect(call).toHaveBeenCalledWith("GET", "/health/doctor");
    expect(parse(res)).toMatchObject({
      overallState: "ok",
      readOnly: true,
      counts: { total: 7, ok: 7 },
    });
  });

  it("serializes deduplicated checks as comma-separated query param", async () => {
    call.mockResolvedValueOnce({ overallState: "warn", checksExecuted: ["infra", "mcp"] });

    await invoke("run_control_plane_doctor", {
      checks: ["infra", "mcp", "infra"],
    });

    expect(call).toHaveBeenCalledTimes(1);
    const [method, path] = call.mock.calls[0]!;
    expect(method).toBe("GET");
    const parsedUrl = new URL(String(path), "http://localhost");
    expect(parsedUrl.pathname).toBe("/health/doctor");
    expect(parsedUrl.searchParams.get("checks")).toBe("infra,mcp");
  });

  it("calls GET /health/doctor without query string when checks is an empty array", async () => {
    await invoke("run_control_plane_doctor", { checks: [] });
    expect(call).toHaveBeenCalledWith("GET", "/health/doctor");
  });

  it("accepts all 7 canonical check IDs and rejects unknown or oversized check arrays", async () => {
    await invoke("run_control_plane_doctor", { checks: [...DOCTOR_CHECK_IDS] });
    expect(call).toHaveBeenCalledTimes(1);

    await expect(
      invoke("run_control_plane_doctor", { checks: ["invalid_check"] }),
    ).rejects.toThrow();

    await expect(
      invoke("run_control_plane_doctor", {
        checks: [...DOCTOR_CHECK_IDS, "infra"],
      }),
    ).rejects.toThrow();
  });
});

describe("preview_doctor_fix", () => {
  it("calls POST /health/doctor/fix with { dryRun: true } when no arguments are given", async () => {
    call.mockResolvedValueOnce({
      dryRun: true,
      executedAt: "2026-12-27T02:00:00.000Z",
      actions: [
        {
          actionId: "expire_stale_im_pairings",
          status: "would_fix",
          affectedCount: 3,
          summary: "Would expire 3 stale IM pairing requests",
        },
      ],
    });

    const res = await invoke("preview_doctor_fix", {});
    expect(call).toHaveBeenCalledWith("POST", "/health/doctor/fix", {
      dryRun: true,
    });
    expect(parse(res)).toMatchObject({
      dryRun: true,
      actions: [{ actionId: "expire_stale_im_pairings", affectedCount: 3 }],
    });
  });

  it("forwards deduplicated actions and resumeMarkerTtlHours while enforcing dryRun=true", async () => {
    await invoke("preview_doctor_fix", {
      actions: [
        "clear_stale_resume_markers",
        "prune_expired_durable_approvals",
        "clear_stale_resume_markers",
      ],
      resumeMarkerTtlHours: 72,
    });

    expect(call).toHaveBeenCalledWith("POST", "/health/doctor/fix", {
      dryRun: true,
      actions: [
        "clear_stale_resume_markers",
        "prune_expired_durable_approvals",
      ],
      resumeMarkerTtlHours: 72,
    });
  });

  it("cannot be tricked into mutating: dryRun=false is stripped by schema AND ignored by handler", async () => {
    // Even via parsed invocation with extra dryRun: false
    await invoke("preview_doctor_fix", {
      dryRun: false,
      actions: ["expire_stale_node_pairings"],
    });
    expect(call).toHaveBeenCalledWith("POST", "/health/doctor/fix", {
      dryRun: true,
      actions: ["expire_stale_node_pairings"],
    });

    // Even if raw handler is invoked directly bypassing Zod strip
    call.mockClear();
    await tools.get("preview_doctor_fix")!.handler({
      dryRun: false,
      resumeMarkerTtlHours: 24,
    });
    expect(call).toHaveBeenCalledWith("POST", "/health/doctor/fix", {
      dryRun: true,
      resumeMarkerTtlHours: 24,
    });
  });

  it("enforces DoctorFixRequestDto bounds on actions and resumeMarkerTtlHours (1..8760)", async () => {
    await invoke("preview_doctor_fix", {
      actions: [...DOCTOR_FIX_ACTION_IDS],
      resumeMarkerTtlHours: 1,
    });
    await invoke("preview_doctor_fix", { resumeMarkerTtlHours: 8760 });
    expect(call).toHaveBeenCalledTimes(2);

    await expect(
      invoke("preview_doctor_fix", { resumeMarkerTtlHours: 0 }),
    ).rejects.toThrow();
    await expect(
      invoke("preview_doctor_fix", { resumeMarkerTtlHours: 8761 }),
    ).rejects.toThrow();
    await expect(
      invoke("preview_doctor_fix", { resumeMarkerTtlHours: 12.5 }),
    ).rejects.toThrow();
    await expect(
      invoke("preview_doctor_fix", { actions: ["drop_database"] }),
    ).rejects.toThrow();
    await expect(
      invoke("preview_doctor_fix", {
        actions: [...DOCTOR_FIX_ACTION_IDS, "expire_stale_im_pairings"],
      }),
    ).rejects.toThrow();
  });
});

describe("preview_env_promotion", () => {
  it("calls POST /env-promotion/bundles/:id/preflight with empty body when targetEnv is omitted", async () => {
    call.mockResolvedValueOnce({
      checkedAt: "2026-12-27T02:10:00.000Z",
      contentHash: "a".repeat(64),
      integrityValid: true,
      sourceEnv: "staging",
      targetEnv: "prod",
      riskLevel: "medium",
      riskReasons: ["Target environment is prod"],
      summary: { total: 2, create: 1, update: 1, unchanged: 0 },
      items: [],
      missingDependencies: [],
    });

    const res = await invoke("preview_env_promotion", { bundleId: RFC_UUID });
    expect(call).toHaveBeenCalledWith(
      "POST",
      `/env-promotion/bundles/${RFC_UUID}/preflight`,
      {},
    );
    expect(parse(res)).toMatchObject({
      integrityValid: true,
      riskLevel: "medium",
      targetEnv: "prod",
    });
  });

  it("accepts V0 UUID shape and every valid targetEnv override (dev | staging | prod)", async () => {
    for (const targetEnv of PROMOTION_ENVIRONMENTS) {
      call.mockClear();
      await invoke("preview_env_promotion", {
        bundleId: V0_UUID_SHAPE,
        targetEnv,
      });
      expect(call).toHaveBeenCalledWith(
        "POST",
        `/env-promotion/bundles/${V0_UUID_SHAPE}/preflight`,
        { targetEnv },
      );
    }
  });

  it("rejects non-UUID / path-traversal bundleId and invalid targetEnv without calling API", async () => {
    await expect(
      invoke("preview_env_promotion", {
        bundleId: `${RFC_UUID}/../apply`,
      }),
    ).rejects.toThrow();
    await expect(
      invoke("preview_env_promotion", {
        bundleId: "not-a-uuid",
      }),
    ).rejects.toThrow();
    await expect(
      invoke("preview_env_promotion", {
        bundleId: RFC_UUID,
        targetEnv: "qa",
      }),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });
});

describe("list_orchestration_blueprints", () => {
  const sampleCatalog = {
    items: [
      {
        id: "bp-incident-triage",
        slug: "incident-triage-squad",
        name: "Incident Triage Squad",
        category: "incident_ops",
        description: "Multi-agent P0 incident triage and root-cause isolation crew",
        replanPolicy: { maxReplans: 2, escalateOnExhausted: true },
        roleSlots: [
          {
            slotKey: "triage_lead",
            displayName: "Triage Lead",
            responsibility: "Correlate alerts and logs",
            recommendedCognitiveSlot: "planner",
            defaultNodeType: "employee_node",
            requiredCapabilities: ["log_query", "metrics_read"],
          },
        ],
        nodes: [],
        edges: [],
      },
      {
        id: "bp-release-qa",
        slug: "release-verification-crew",
        name: "Release Verification Crew",
        category: "release_qa",
        description: "Pre-release smoke check and regression sign-off workflow",
        replanPolicy: { maxReplans: 1, escalateOnExhausted: true },
        roleSlots: [
          {
            slotKey: "qa_verifier",
            displayName: "QA Verifier",
            responsibility: "Validate canary telemetry",
            recommendedCognitiveSlot: "reviewer",
            defaultNodeType: "employee_node",
            requiredCapabilities: ["canary_check"],
          },
        ],
        nodes: [],
        edges: [],
      },
    ],
    total: 2,
  };

  it("calls GET /orchestration-blueprints with no query string when omitted", async () => {
    call.mockResolvedValueOnce(sampleCatalog);
    const res = await invoke("list_orchestration_blueprints", {});
    expect(call).toHaveBeenCalledWith("GET", "/orchestration-blueprints");
    expect(parse(res)).toEqual(sampleCatalog);
  });

  it("forwards valid category as query param for every BlueprintCategory", async () => {
    for (const category of ORCHESTRATION_BLUEPRINT_CATEGORIES) {
      call.mockClear();
      call.mockResolvedValueOnce({ items: [], total: 0 });
      await invoke("list_orchestration_blueprints", { category });
      expect(call).toHaveBeenCalledWith(
        "GET",
        `/orchestration-blueprints?category=${category}`,
      );
    }
  });

  it("filters locally by search without sending search as a backend query param", async () => {
    call.mockResolvedValueOnce(sampleCatalog);
    const res = await invoke("list_orchestration_blueprints", {
      search: "CANARY_CHECK",
    });
    expect(call).toHaveBeenCalledWith("GET", "/orchestration-blueprints");
    const parsed = parse(res);
    expect(parsed.total).toBe(1);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].slug).toBe("release-verification-crew");
  });

  it("combines server-side category query with client-side search filtering", async () => {
    call.mockResolvedValueOnce({
      items: [sampleCatalog.items[0]],
      total: 1,
    });
    const res = await invoke("list_orchestration_blueprints", {
      category: "incident_ops",
      search: "triage lead",
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/orchestration-blueprints?category=incident_ops",
    );
    expect(parse(res).total).toBe(1);
    expect(parse(res).items[0].slug).toBe("incident-triage-squad");
  });

  it("ignores whitespace-only search and returns full items", async () => {
    call.mockResolvedValueOnce(sampleCatalog);
    const res = await invoke("list_orchestration_blueprints", {
      search: "   ",
    });
    expect(parse(res).total).toBe(2);
  });

  it("enforces category enum, control-char rejection, and 120 code-point search cap", async () => {
    // 120 emoji code points (240 UTF-16 code units) must pass textWithin(120)
    call.mockResolvedValueOnce({ items: [], total: 0 });
    await invoke("list_orchestration_blueprints", {
      search: "🔍".repeat(120),
    });
    expect(call).toHaveBeenCalledTimes(1);

    await expect(
      invoke("list_orchestration_blueprints", { search: "🔍".repeat(121) }),
    ).rejects.toThrow();
    await expect(
      invoke("list_orchestration_blueprints", { search: "bad\ncontrol" }),
    ).rejects.toThrow();
    await expect(
      invoke("list_orchestration_blueprints", { category: "unknown_domain" }),
    ).rejects.toThrow();
  });
});

describe("Wave 55 tools — redaction, 64 KiB output cap & structured error handling", () => {
  it("redacts sensitive fields and URL credentials across responses", async () => {
    call.mockResolvedValueOnce({
      overallState: "warn",
      summaryMarkdown: "Check https://admin:supersecret@db.internal:5432/prod",
      checks: [
        {
          id: "credentials",
          state: "warn",
          summary: "Expiring token",
          metrics: {
            apiKey: "acf_live_secret_value_12345",
            webhookUrl: "https://user:pass123@hooks.example.com/notify",
          },
        },
      ],
    });

    const res = await invoke("run_control_plane_doctor", {});
    const text = res.content[0]!.text;
    expect(text).not.toContain("supersecret");
    expect(text).not.toContain("acf_live_secret_value_12345");
    expect(text).not.toContain("pass123");
    expect(parse(res)).toMatchObject({
      overallState: "warn",
    });
  });

  it("bounds oversized responses to WAVE55_MAX_OUTPUT_BYTES (64 KiB) while emitting valid JSON", async () => {
    call.mockResolvedValueOnce({
      checkedAt: "2026-12-27T02:00:00.000Z",
      integrityValid: true,
      riskLevel: "high",
      items: Array.from({ length: 400 }, (_, i) => ({
        assetKey: `task-${i}`,
        diffText: "x".repeat(300),
      })),
    });

    const res = await invoke("preview_env_promotion", { bundleId: RFC_UUID });
    const raw = res.content[0]!.text;
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(
      WAVE55_MAX_OUTPUT_BYTES,
    );
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(parsed._truncated).toBe(true);
  });

  it("maps backend coded errors into structured MCP isError responses under withStructuredToolErrors", async () => {
    const wrappedTools = new Map<string, ToolHandler>();
    const codedErr = Object.assign(
      new Error("API error (403): Forbidden: admin role required"),
      {
        errorCode: "AUTH_FORBIDDEN",
        params: { requiredRole: "admin" },
      },
    );
    const errorCall = vi
      .fn()
      .mockRejectedValueOnce(codedErr)
      .mockRejectedValueOnce(new Error("Upstream connection refused"));
    const fakeServer = {
      _registeredTools: {},
      tool: (
        name: string,
        _description: string,
        _schema: Record<string, unknown>,
        fourth: unknown,
        fifth?: ToolHandler,
      ) => {
        wrappedTools.set(name, (fifth ?? fourth) as ToolHandler);
      },
    };
    const wrapped = withStructuredToolErrors(fakeServer as never);
    registerWave55EnterpriseTools(wrapped, errorCall as never);

    const res = await wrappedTools.get("run_control_plane_doctor")!({});
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toEqual({
      errorCode: "AUTH_FORBIDDEN",
      params: { requiredRole: "admin" },
    });
    expect(res.content[0]!.text).toContain("API error (403)");

    await expect(
      wrappedTools.get("preview_env_promotion")!({ bundleId: RFC_UUID }),
    ).rejects.toThrow("Upstream connection refused");
  });
});
