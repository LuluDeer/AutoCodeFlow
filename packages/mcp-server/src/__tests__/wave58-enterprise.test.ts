/**
 * Unit tests for Wave 58 enterprise virtual MCP Hub profiles, multi-digital-employee
 * roundtables, knowledge-base chunk index health & runtime traffic-lane bulkhead
 * status MCP tools (4 strictly read-only tools, 96 -> 100 Milestone 100):
 *
 *   - list_mcp_hub_profiles        (GET /mcp-hub/profiles)
 *   - list_employee_roundtables    (GET /roundtables)
 *   - get_kb_index_health          (GET /kb-batch/index-health)
 *   - get_traffic_lanes_status     (GET /runtime-ops/traffic-lanes/status)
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
  registerWave58EnterpriseTools,
  withStructuredToolErrors,
} from "../tools";
import {
  WAVE58_ENTERPRISE_TOOL_NAMES,
  WAVE58_KB_FOLDER_PATH_MAX_LENGTH,
  WAVE58_MAX_OUTPUT_BYTES,
  WAVE58_ROUNDTABLE_LIMIT_MAX,
  WAVE58_ROUNDTABLE_LIMIT_MIN,
} from "../tools/wave58-enterprise";

type ToolHandler = (args: Record<string, unknown>) => Promise<{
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

const DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
const RFC_PROJECT_ID = "11111111-2222-4333-8444-555555555555";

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
  registerWave58EnterpriseTools(fakeServer as never, call as never);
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

describe("Wave 58 enterprise tools — registration, annotations, access policy & search", () => {
  it("registers exactly the 4 exported WAVE58_ENTERPRISE_TOOL_NAMES", () => {
    expect([...WAVE58_ENTERPRISE_TOOL_NAMES]).toEqual([
      "list_mcp_hub_profiles",
      "list_employee_roundtables",
      "get_kb_index_health",
      "get_traffic_lanes_status",
    ]);
    expect([...tools.keys()].sort()).toEqual(
      [...WAVE58_ENTERPRISE_TOOL_NAMES].sort(),
    );
  });

  it("declares strict read-only non-destructive idempotent closed-world annotations on all 4 tools", () => {
    for (const name of WAVE58_ENTERPRISE_TOOL_NAMES) {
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
      if (tool.name === "get_traffic_lanes_status") {
        // TrafficLanesController declares @Roles(UserRole.ADMIN)
        expect(
          tool.description.startsWith("ADMIN only."),
          `${tool.name} must start with ADMIN only.`,
        ).toBe(true);
      } else {
        // McpHubController.listProfiles, RoundtableController.listRooms, and
        // KbBatchController.getIndexHealth declare @Roles(UserRole.ADMIN, UserRole.USER):
        // RolesGuard rejects acf_* API keys (no .role) with 403, so they are JWT-only (USER/ADMIN).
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
    for (const name of WAVE58_ENTERPRISE_TOOL_NAMES) {
      expect(TOOL_TIERS[name], name).toBe("readonly");
      expect(decideAccess(name, TOOL_TIERS[name]!, readonlyPolicy)).toEqual({
        allowed: true,
        tier: "readonly",
      });
    }

    const guardedTools = new Map<string, ToolHandler>();
    const guardedCall = vi.fn().mockResolvedValue({ ok: true });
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
    registerWave58EnterpriseTools(guarded as never, guardedCall as never);

    for (const name of WAVE58_ENTERPRISE_TOOL_NAMES) {
      const res = await guardedTools.get(name)!({});
      expect(res.isError, `${name} allowed in readonly mode`).toBeUndefined();
    }
    expect(guardedCall).toHaveBeenCalledTimes(4);
  });

  it("exposes all 4 tools via tool_search by keyword and read/readonly tags", async () => {
    const handlers = new Map<string, ToolHandler>();
    const registered: Record<
      string,
      { description?: string; annotations?: ToolAnnotations }
    > = {};
    const fakeServer = {
      _registeredTools: registered,
      tool: (
        name: string,
        description: string,
        _schema: Record<string, unknown>,
        fourth: ToolAnnotations | ToolHandler,
        fifth?: ToolHandler,
      ) => {
        registered[name] = {
          description,
          annotations: fifth ? (fourth as ToolAnnotations) : undefined,
        };
        handlers.set(name, (fifth ?? fourth) as ToolHandler);
      },
    };
    const wrapped = withStructuredToolErrors(fakeServer as never);
    registerWave58EnterpriseTools(wrapped as never, call as never);

    const search = handlers.get("tool_search")!;
    for (const [toolName, keyword] of [
      ["list_mcp_hub_profiles", "mcp hub profiles"],
      ["list_employee_roundtables", "roundtables"],
      ["get_kb_index_health", "index health"],
      ["get_traffic_lanes_status", "traffic lanes"],
    ] as const) {
      const res = await search({ keyword, tags: ["read"], limit: 10 });
      const rows = parse(res) as Array<{
        name: string;
        tier: string;
        allowed: boolean;
        tags: string[];
      }>;
      const hit = rows.find((r) => r.name === toolName);
      expect(hit, `expected ${toolName} for keyword "${keyword}"`).toBeDefined();
      expect(hit?.tier).toBe("readonly");
      expect(hit?.allowed).toBe(true);
      expect(hit?.tags).toEqual(["read", "readonly"]);
    }
  });
});

describe("list_mcp_hub_profiles (GET /mcp-hub/profiles)", () => {
  it("calls GET /mcp-hub/profiles without query string when no filters are passed", async () => {
    call.mockResolvedValueOnce({ items: [], total: 0 });
    const res = await invoke("list_mcp_hub_profiles", {});
    expect(call).toHaveBeenCalledWith("GET", "/mcp-hub/profiles");
    expect(parse(res)).toEqual({ items: [], total: 0 });
  });

  it("serializes enabled and projectId (including DEFAULT_PROJECT_ID) query params", async () => {
    await invoke("list_mcp_hub_profiles", {
      enabled: true,
      projectId: DEFAULT_PROJECT_ID,
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/mcp-hub/profiles?enabled=true&projectId=${DEFAULT_PROJECT_ID}`,
    );

    call.mockClear();
    await invoke("list_mcp_hub_profiles", {
      enabled: false,
      projectId: RFC_PROJECT_ID,
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/mcp-hub/profiles?enabled=false&projectId=${RFC_PROJECT_ID}`,
    );
  });

  it("rejects malformed projectId and non-boolean enabled via Zod schema", () => {
    const schema = z.object(tools.get("list_mcp_hub_profiles")!.schema);
    expect(schema.safeParse({ projectId: "not-a-uuid" }).success).toBe(false);
    expect(schema.safeParse({ enabled: "true" }).success).toBe(false);
    expect(
      schema.safeParse({ enabled: true, projectId: DEFAULT_PROJECT_ID })
        .success,
    ).toBe(true);
  });
});

describe("list_employee_roundtables (GET /roundtables)", () => {
  it("calls GET /roundtables without query string when no filters are passed", async () => {
    call.mockResolvedValueOnce({ items: [], total: 0 });
    const res = await invoke("list_employee_roundtables", {});
    expect(call).toHaveBeenCalledWith("GET", "/roundtables");
    expect(parse(res)).toEqual({ items: [], total: 0 });
  });

  it("serializes status, projectId (including DEFAULT_PROJECT_ID), moderatorMode, and limit query params verbatim", async () => {
    await invoke("list_employee_roundtables", {
      status: "active",
      projectId: DEFAULT_PROJECT_ID,
      moderatorMode: "debate",
      limit: WAVE58_ROUNDTABLE_LIMIT_MAX,
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/roundtables?status=active&projectId=${DEFAULT_PROJECT_ID}&moderatorMode=debate&limit=200`,
    );

    call.mockClear();
    await invoke("list_employee_roundtables", {
      status: "concluded",
      projectId: RFC_PROJECT_ID,
      moderatorMode: "round_robin",
      limit: WAVE58_ROUNDTABLE_LIMIT_MIN,
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/roundtables?status=concluded&projectId=${RFC_PROJECT_ID}&moderatorMode=round_robin&limit=1`,
    );
  });

  it("enforces ListRoundtableRoomsQueryDto enums, UUID-shaped projectId (@IsUuidShape), and integer limit bounds (1..200)", () => {
    const schema = z.object(tools.get("list_employee_roundtables")!.schema);

    for (const status of ["active", "concluded", "archived"] as const) {
      expect(schema.safeParse({ status }).success, status).toBe(true);
    }
    expect(schema.safeParse({ status: "closed" }).success).toBe(false);

    for (const moderatorMode of ["mention", "round_robin", "debate"] as const) {
      expect(schema.safeParse({ moderatorMode }).success, moderatorMode).toBe(
        true,
      );
    }
    expect(schema.safeParse({ moderatorMode: "broadcast" }).success).toBe(
      false,
    );

    // Backend uses @IsUuidShape() (accepts standard 8-4-4-4-12 UUIDs including DEFAULT_PROJECT_ID)
    expect(schema.safeParse({ projectId: RFC_PROJECT_ID }).success).toBe(true);
    expect(schema.safeParse({ projectId: DEFAULT_PROJECT_ID }).success).toBe(
      true,
    );
    expect(schema.safeParse({ projectId: "not-a-uuid" }).success).toBe(false);

    expect(
      schema.safeParse({ limit: WAVE58_ROUNDTABLE_LIMIT_MIN }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ limit: WAVE58_ROUNDTABLE_LIMIT_MAX }).success,
    ).toBe(true);
    expect(schema.safeParse({ limit: 0 }).success).toBe(false);
    expect(
      schema.safeParse({ limit: WAVE58_ROUNDTABLE_LIMIT_MAX + 1 }).success,
    ).toBe(false);
    expect(schema.safeParse({ limit: 10.5 }).success).toBe(false);
  });
});

describe("get_kb_index_health (GET /kb-batch/index-health)", () => {
  it("calls GET /kb-batch/index-health without query string when no filters are passed", async () => {
    const sample = {
      totalDocs: 12,
      indexedDocs: 10,
      unchunkedDocs: 1,
      staleChunkDocs: 1,
      coveragePct: 83.33,
      totalChunks: 48,
      avgChunksPerDoc: 4,
      degraded: false,
    };
    call.mockResolvedValueOnce(sample);
    const res = await invoke("get_kb_index_health", {});
    expect(call).toHaveBeenCalledWith("GET", "/kb-batch/index-health");
    expect(parse(res)).toEqual(sample);
  });

  it("serializes folderPath and visibility query params properly", async () => {
    await invoke("get_kb_index_health", {
      folderPath: "ops/runbooks/redis",
      visibility: "project",
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/kb-batch/index-health?folderPath=ops%2Frunbooks%2Fredis&visibility=project",
    );
  });

  it("enforces KbIndexHealthQueryDto folderPath 500 code-point limit and visibility enum", () => {
    const schema = z.object(tools.get("get_kb_index_health")!.schema);

    for (const visibility of ["private", "project", "authenticated"] as const) {
      expect(schema.safeParse({ visibility }).success, visibility).toBe(true);
    }
    expect(schema.safeParse({ visibility: "public" }).success).toBe(false);

    // Code-point semantics matching validator.js @MaxLength(500)
    expect(
      schema.safeParse({
        folderPath: "a".repeat(WAVE58_KB_FOLDER_PATH_MAX_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        folderPath: "😀".repeat(WAVE58_KB_FOLDER_PATH_MAX_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        folderPath: "a".repeat(WAVE58_KB_FOLDER_PATH_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        folderPath: "😀".repeat(WAVE58_KB_FOLDER_PATH_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });
});

describe("get_traffic_lanes_status (GET /runtime-ops/traffic-lanes/status)", () => {
  it("declares zero input parameters and calls GET /runtime-ops/traffic-lanes/status", async () => {
    expect(Object.keys(tools.get("get_traffic_lanes_status")!.schema)).toEqual(
      [],
    );
    const sample = {
      lanes: [
        {
          lane: "control",
          inFlight: 1,
          limit: 64,
          utilizationPct: 1.56,
          admittedTotal: 120,
          shedTotal: 0,
        },
      ],
      snapshotBufferCount: 2,
    };
    call.mockResolvedValueOnce(sample);
    const res = await invoke("get_traffic_lanes_status", {});
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/runtime-ops/traffic-lanes/status",
    );
    expect(parse(res)).toEqual(sample);
  });
});

describe("Wave 58 enterprise tools — redaction, 64 KiB bounding & structured errors", () => {
  it("redacts sensitive fields and URL credentials and truncates >64 KiB responses into valid JSON", async () => {
    const oversizedPayload = {
      items: Array.from({ length: 400 }, (_, i) => ({
        id: `profile:${i}`,
        slug: `hub-${i}`,
        apiKey: `acf_live_secret_token_${i}`,
        endpointUrl: `https://ops:super_secret_pw_${i}@internal.example/mcp/${i}`,
        detail: "D".repeat(300),
      })),
    };
    call.mockResolvedValueOnce(oversizedPayload);

    const res = await invoke("list_mcp_hub_profiles", {});
    const raw = res.content[0]!.text;
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(
      WAVE58_MAX_OUTPUT_BYTES,
    );
    expect(raw).not.toContain("acf_live_secret_token_");
    expect(raw).not.toContain("super_secret_pw_");
    const parsed = JSON.parse(raw);
    expect(parsed._truncated).toBe(true);
    expect(parsed._truncation.maxBytes).toBe(WAVE58_MAX_OUTPUT_BYTES);
  });

  it("applies redaction on get_traffic_lanes_status, list_employee_roundtables, and get_kb_index_health", async () => {
    for (const name of [
      "list_employee_roundtables",
      "get_kb_index_health",
      "get_traffic_lanes_status",
    ] as const) {
      call.mockResolvedValueOnce({
        token: "secret_value_should_redact",
        endpoint: "https://admin:topsecret@db.internal:5432/acf",
      });
      const res = await invoke(name, {});
      const raw = res.content[0]!.text;
      expect(raw, name).not.toContain("secret_value_should_redact");
      expect(raw, name).not.toContain("topsecret");
    }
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
      params: { path: "/runtime-ops/traffic-lanes/status" },
    });
    const failingCall = vi.fn().mockRejectedValueOnce(err);
    const wrapped = withStructuredToolErrors(fakeServer as never);
    registerWave58EnterpriseTools(wrapped as never, failingCall as never);

    const res = await wrappedHandlers.get("get_traffic_lanes_status")!({});
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toMatchObject({
      errorCode: "API_KEY_JWT_ONLY_SURFACE",
      params: { path: "/runtime-ops/traffic-lanes/status" },
    });
  });
});
