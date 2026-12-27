/**
 * Unit tests for Wave 56 read-only enterprise MCP tools:
 *   - classify_shell_readonly
 *   - inspect_cron_fleet_clashes
 *   - inspect_capability_surface
 *   - search_mcp_tools_bm25
 *
 * Verifies:
 *   1. Registration surface, strict read-only annotations, descriptions, non-ADMIN
 *      hints (matching backend `@Roles(ADMIN, USER)`), access-policy classification
 *      (`TOOL_TIERS` + `withAccessGuard`), and `tool_search` discoverability;
 *   2. Exact HTTP method, path, query/body parameters, URL encoding, and Zod schema
 *      parity with backend admin-api DTOs (`ClassifyShellDto`, `FleetClashesQueryDto`,
 *      `CapabilitySurfaceController.inspect`, `SearchToolsBm25Dto`, and nested
 *      `Bm25CatalogToolInputDto`);
 *   3. Two-layer redaction (`redactSensitive` + `redactUrlUserInfoDeep`) and 64 KiB
 *      UTF-8 byte-bounded valid-JSON truncation;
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
  registerWave56EnterpriseTools,
  withStructuredToolErrors,
} from "../tools";
import {
  BM25_CATALOG_TOOL_ITEM,
  WAVE56_BM25_LIMIT_MAX,
  WAVE56_BM25_LIMIT_MIN,
  WAVE56_BM25_MAX_INLINE_TOOLS,
  WAVE56_BM25_QUERY_MAX_LENGTH,
  WAVE56_BM25_SERVER_ID_MAX_LENGTH,
  WAVE56_BM25_SERVER_NAME_MAX_LENGTH,
  WAVE56_BM25_TOOL_DESCRIPTION_MAX_LENGTH,
  WAVE56_BM25_TOOL_NAME_MAX_LENGTH,
  WAVE56_CAPABILITY_KEY_MAX_LENGTH,
  WAVE56_CRON_WINDOW_MAX_HOURS,
  WAVE56_CRON_WINDOW_MIN_HOURS,
  WAVE56_ENTERPRISE_TOOL_NAMES,
  WAVE56_MAX_OUTPUT_BYTES,
  WAVE56_SHELL_COMMAND_MAX_LENGTH,
} from "../tools/wave56-enterprise";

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
  registerWave56EnterpriseTools(fakeServer as never, call as never);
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

describe("Wave 56 enterprise tools — registration, annotations, access policy & search", () => {
  it("registers exactly the 4 exported WAVE56_ENTERPRISE_TOOL_NAMES", () => {
    expect([...WAVE56_ENTERPRISE_TOOL_NAMES]).toEqual([
      "classify_shell_readonly",
      "inspect_cron_fleet_clashes",
      "inspect_capability_surface",
      "search_mcp_tools_bm25",
    ]);
    expect([...tools.keys()].sort()).toEqual(
      [...WAVE56_ENTERPRISE_TOOL_NAMES].sort(),
    );
  });

  it("declares strict read-only non-destructive idempotent closed-world annotations on all 4 tools", () => {
    for (const name of WAVE56_ENTERPRISE_TOOL_NAMES) {
      const tool = tools.get(name)!;
      expect(tool.annotations, name).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
  });

  it("provides rich descriptions on every tool and parameter, with accurate JWT-only (USER/ADMIN) hints", () => {
    for (const tool of tools.values()) {
      expect(tool.description.trim().length, tool.name).toBeGreaterThan(40);
      // All 4 backing controllers declare @Roles(UserRole.ADMIN, UserRole.USER):
      // RolesGuard rejects acf_* API keys (no .role) with 403, so all 4 are JWT-only (USER/ADMIN), not ADMIN-only.
      expect(
        tool.description.startsWith("ADMIN only"),
        `${tool.name} should not be marked ADMIN only`,
      ).toBe(false);
      expect(
        tool.description.startsWith("JWT-only (USER/ADMIN)."),
        `${tool.name} must start with JWT-only (USER/ADMIN).`,
      ).toBe(true);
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
    for (const name of WAVE56_ENTERPRISE_TOOL_NAMES) {
      expect(TOOL_TIERS[name], name).toBe("readonly");
      expect(decideAccess(name, TOOL_TIERS[name]!, readonlyPolicy)).toEqual({
        allowed: true,
        tier: "readonly",
      });
    }

    const guardedTools = new Map<string, ToolHandler>();
    const guardedCall = vi.fn().mockResolvedValue({
      verdict: "read_only_safe",
      segments: [],
      summary: "Safe read-only command",
    });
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
    registerWave56EnterpriseTools(guarded, guardedCall as never);

    const res = await guardedTools.get("classify_shell_readonly")!({
      command: "git status",
    });
    expect(res.isError).toBeUndefined();
    expect(guardedCall).toHaveBeenCalledWith(
      "POST",
      "/agent/safety/classify-shell",
      { command: "git status" },
    );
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
        const annotations = fifth
          ? (fourth as { readOnlyHint?: boolean })
          : undefined;
        registered[name] = { description, annotations };
        handlers.set(name, (fifth ?? fourth) as ToolHandler);
      },
    };
    const wrapped = withStructuredToolErrors(fakeServer as never);
    registerWave56EnterpriseTools(wrapped, call as never);

    const searchHandler = handlers.get("tool_search")!;
    for (const [toolName, keyword] of [
      ["classify_shell_readonly", "shell"],
      ["inspect_cron_fleet_clashes", "cron clashes"],
      ["inspect_capability_surface", "capability surface"],
      ["search_mcp_tools_bm25", "bm25"],
    ] as const) {
      const res = await searchHandler({ keyword, tags: ["read"], limit: 10 });
      const rows = JSON.parse(res.content[0]!.text) as Array<{
        name: string;
        tier: string;
        allowed: boolean;
      }>;
      const hit = rows.find((r) => r.name === toolName);
      expect(hit, `expected ${toolName} for keyword "${keyword}"`).toBeDefined();
      expect(hit?.tier).toBe("readonly");
      expect(hit?.allowed).toBe(true);
    }
  });
});

describe("classify_shell_readonly", () => {
  it("POSTs verbatim command to /agent/safety/classify-shell and returns parsed classification", async () => {
    const payload = {
      verdict: "read_only_safe",
      segments: [
        {
          raw: "git log -n 20 --oneline",
          command: "git",
          verdict: "read_only_safe",
          reason: "Allowed read-only git subcommand 'log'",
        },
        {
          raw: "head -n 20",
          command: "head",
          verdict: "read_only_safe",
          reason: "Allowed read-only filter 'head'",
        },
      ],
      summary: "All 2 segments are read-only safe",
    };
    call.mockResolvedValueOnce(payload);

    const cmd = "git log -n 20 --oneline | head -n 20";
    const res = await invoke("classify_shell_readonly", { command: cmd });

    expect(call).toHaveBeenCalledWith("POST", "/agent/safety/classify-shell", {
      command: cmd,
    });
    expect(res.isError).toBeUndefined();
    expect(parse(res)).toEqual(payload);
  });

  it("allows multi-line commands with tabs/newlines verbatim", async () => {
    const multiLine = "git status\n\tls -la";
    await invoke("classify_shell_readonly", { command: multiLine });
    expect(call).toHaveBeenCalledWith("POST", "/agent/safety/classify-shell", {
      command: multiLine,
    });
  });

  it("enforces ClassifyShellDto bounds (1..16384 code points, surrogate-pair safe)", async () => {
    const schema = z.object(tools.get("classify_shell_readonly")!.schema);

    expect(() => schema.parse({})).toThrow();
    expect(() => schema.parse({ command: "" })).toThrow();

    // 16384 surrogate-pair code points (= 32768 UTF-16 code units) must pass (parity with validator.js isLength)
    expect(() =>
      schema.parse({ command: "🔍".repeat(WAVE56_SHELL_COMMAND_MAX_LENGTH) }),
    ).not.toThrow();

    // 16385 code points must fail
    expect(() =>
      schema.parse({
        command: "a".repeat(WAVE56_SHELL_COMMAND_MAX_LENGTH + 1),
      }),
    ).toThrow();
  });
});

describe("inspect_cron_fleet_clashes", () => {
  it("GETs /scheduler/cron-governance/fleet-clashes without query string when windowHours is omitted", async () => {
    const payload = {
      analyzedAt: "2026-12-27T04:00:00.000Z",
      analysisWindowHours: 168,
      totalJobsScanned: 12,
      validCronJobs: 12,
      invalidCronJobsSkipped: 0,
      topOfHourJobCount: 7,
      halfHourJobCount: 2,
      peakConcurrencyBefore: 7,
      peakConcurrencyAfter: 2,
      peakReductionCount: 5,
      peakReductionPercent: 71.4,
      peakSlotBeforeAt: "2026-12-27T05:00:00.000Z",
      peakSlotAfterAt: "2026-12-27T05:03:00.000Z",
      sourcesScanned: { tasks: 10, personalAutomations: 2, degradedSources: [] },
      peakClusters: [],
      recommendations: [],
    };
    call.mockResolvedValueOnce(payload);

    const res = await invoke("inspect_cron_fleet_clashes", {});
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/scheduler/cron-governance/fleet-clashes",
    );
    expect(parse(res)).toEqual(payload);
  });

  it("forwards windowHours query parameter when specified", async () => {
    await invoke("inspect_cron_fleet_clashes", { windowHours: 24 });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/scheduler/cron-governance/fleet-clashes?windowHours=24",
    );
  });

  it("enforces FleetClashesQueryDto bounds (integer 1..168)", () => {
    const schema = z.object(tools.get("inspect_cron_fleet_clashes")!.schema);

    expect(() => schema.parse({})).not.toThrow();
    expect(() =>
      schema.parse({ windowHours: WAVE56_CRON_WINDOW_MIN_HOURS }),
    ).not.toThrow();
    expect(() =>
      schema.parse({ windowHours: WAVE56_CRON_WINDOW_MAX_HOURS }),
    ).not.toThrow();

    expect(() => schema.parse({ windowHours: 0 })).toThrow();
    expect(() => schema.parse({ windowHours: -1 })).toThrow();
    expect(() =>
      schema.parse({ windowHours: WAVE56_CRON_WINDOW_MAX_HOURS + 1 }),
    ).toThrow();
    expect(() => schema.parse({ windowHours: 12.5 })).toThrow();
    expect(() => schema.parse({ windowHours: "24" })).toThrow();
  });
});

describe("inspect_capability_surface", () => {
  it("GETs /capabilities/surface/:key/inspect with trimmed URL-encoded key", async () => {
    const payload = {
      key: "browser",
      version: "1.2.0",
      declaredSurface: {
        tools: ["browser_open"],
        egressHosts: ["example.com"],
        hooks: [],
        mcpServers: [],
        envKeys: [],
        fsScopes: [],
        dangerousFlags: [],
      },
      declaredSurfaceHash:
        "a".repeat(64),
    };
    call.mockResolvedValueOnce(payload);

    const res = await invoke("inspect_capability_surface", {
      key: "  browser  ",
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/capabilities/surface/browser/inspect",
    );
    expect(parse(res)).toEqual(payload);
  });

  it("URL-encodes special characters and path-like characters safely", async () => {
    await invoke("inspect_capability_surface", { key: "@scope/my:cap" });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/capabilities/surface/%40scope%2Fmy%3Acap/inspect",
    );

    call.mockClear();
    await invoke("inspect_capability_surface", { key: "../traversal" });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/capabilities/surface/..%2Ftraversal/inspect",
    );
  });

  it("enforces CapabilitySurfaceService key bounds (1..128 chars, non-blank, no control chars)", () => {
    const schema = z.object(tools.get("inspect_capability_surface")!.schema);

    expect(() => schema.parse({})).toThrow();
    expect(() => schema.parse({ key: "" })).toThrow();
    expect(() => schema.parse({ key: "   \t " })).toThrow();
    expect(() => schema.parse({ key: "bad\nkey" })).toThrow();
    expect(() => schema.parse({ key: "bad\x00key" })).toThrow();
    expect(() =>
      schema.parse({ key: "k".repeat(WAVE56_CAPABILITY_KEY_MAX_LENGTH) }),
    ).not.toThrow();
    expect(() =>
      schema.parse({ key: "k".repeat(WAVE56_CAPABILITY_KEY_MAX_LENGTH + 1) }),
    ).toThrow();
  });
});

describe("search_mcp_tools_bm25", () => {
  it("POSTs minimal query to /agent/context-tools/search-bm25 and omits undefined optional keys", async () => {
    const payload = {
      query: "execution logs",
      totalIndexed: 14,
      matches: [
        {
          name: "get_execution_logs",
          serverId: "mcp-ops",
          score: 4.82,
          matchedTokens: ["execution", "logs"],
          description: "Stream execution logs",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      nearestSuggestion: null,
    };
    call.mockResolvedValueOnce(payload);

    const res = await invoke("search_mcp_tools_bm25", {
      query: "execution logs",
    });
    expect(call).toHaveBeenCalledWith(
      "POST",
      "/agent/context-tools/search-bm25",
      { query: "execution logs" },
    );
    expect(parse(res)).toEqual(payload);
  });

  it("forwards full payload including serverId, limit, and inline tools catalog", async () => {
    const inlineTools = [
      {
        name: "get_execution_logs",
        serverId: "mcp-ops-server",
        serverName: "ops-observability",
        description: "Fetch execution stdout/stderr logs",
        inputSchema: {
          type: "object",
          properties: { executionId: { type: "string" } },
        },
        readOnlyHint: true,
      },
      {
        name: "query_metrics",
        serverName: null,
        description: null,
        inputSchema: null,
      },
    ];
    await invoke("search_mcp_tools_bm25", {
      query: "logs",
      serverId: "mcp-ops-server",
      limit: 10,
      tools: inlineTools,
    });
    expect(call).toHaveBeenCalledWith(
      "POST",
      "/agent/context-tools/search-bm25",
      {
        query: "logs",
        serverId: "mcp-ops-server",
        limit: 10,
        tools: inlineTools,
      },
    );
  });

  it("enforces SearchToolsBm25Dto & Bm25CatalogToolInputDto bounds verbatim", () => {
    const schema = z.object(tools.get("search_mcp_tools_bm25")!.schema);

    // query is required (empty string allowed by DTO @IsString() @MaxLength(500))
    expect(() => schema.parse({})).toThrow();
    expect(() => schema.parse({ query: "" })).not.toThrow();
    expect(() =>
      schema.parse({ query: "q".repeat(WAVE56_BM25_QUERY_MAX_LENGTH) }),
    ).not.toThrow();
    expect(() =>
      schema.parse({ query: "q".repeat(WAVE56_BM25_QUERY_MAX_LENGTH + 1) }),
    ).toThrow();

    // serverId max 128
    expect(() =>
      schema.parse({
        query: "a",
        serverId: "s".repeat(WAVE56_BM25_SERVER_ID_MAX_LENGTH),
      }),
    ).not.toThrow();
    expect(() =>
      schema.parse({
        query: "a",
        serverId: "s".repeat(WAVE56_BM25_SERVER_ID_MAX_LENGTH + 1),
      }),
    ).toThrow();

    // limit integer 1..30
    expect(() =>
      schema.parse({ query: "a", limit: WAVE56_BM25_LIMIT_MIN }),
    ).not.toThrow();
    expect(() =>
      schema.parse({ query: "a", limit: WAVE56_BM25_LIMIT_MAX }),
    ).not.toThrow();
    expect(() => schema.parse({ query: "a", limit: 0 })).toThrow();
    expect(() =>
      schema.parse({ query: "a", limit: WAVE56_BM25_LIMIT_MAX + 1 }),
    ).toThrow();
    expect(() => schema.parse({ query: "a", limit: 5.5 })).toThrow();

    // tools array max 500
    const maxTools = Array.from(
      { length: WAVE56_BM25_MAX_INLINE_TOOLS },
      (_, i) => ({ name: `tool_${i}` }),
    );
    expect(() => schema.parse({ query: "a", tools: maxTools })).not.toThrow();
    expect(() =>
      schema.parse({
        query: "a",
        tools: [...maxTools, { name: "tool_overflow" }],
      }),
    ).toThrow();

    // nested Bm25CatalogToolInputDto bounds & strictness
    expect(() => BM25_CATALOG_TOOL_ITEM.parse({ name: "" })).toThrow();
    expect(() =>
      BM25_CATALOG_TOOL_ITEM.parse({
        name: "n".repeat(WAVE56_BM25_TOOL_NAME_MAX_LENGTH),
      }),
    ).not.toThrow();
    expect(() =>
      BM25_CATALOG_TOOL_ITEM.parse({
        name: "n".repeat(WAVE56_BM25_TOOL_NAME_MAX_LENGTH + 1),
      }),
    ).toThrow();
    expect(() =>
      BM25_CATALOG_TOOL_ITEM.parse({
        name: "ok",
        serverId: "s".repeat(WAVE56_BM25_SERVER_ID_MAX_LENGTH + 1),
      }),
    ).toThrow();
    expect(() =>
      BM25_CATALOG_TOOL_ITEM.parse({
        name: "ok",
        serverName: "n".repeat(WAVE56_BM25_SERVER_NAME_MAX_LENGTH + 1),
      }),
    ).toThrow();
    expect(() =>
      BM25_CATALOG_TOOL_ITEM.parse({
        name: "ok",
        description: "d".repeat(WAVE56_BM25_TOOL_DESCRIPTION_MAX_LENGTH + 1),
      }),
    ).toThrow();
    expect(() =>
      BM25_CATALOG_TOOL_ITEM.parse({
        name: "ok",
        unknownExtraKey: "forbid-non-whitelisted",
      }),
    ).toThrow();
  });
});

describe("Wave 56 enterprise tools — redaction, 64 KiB output budget & structured errors", () => {
  it("redacts sensitive keys and URL userinfo credentials before returning JSON", async () => {
    call.mockResolvedValueOnce({
      key: "webhook-cap",
      version: "1.0.0",
      declaredSurface: {
        tools: ["notify"],
        egressHosts: ["https://admin:supersecret@hooks.internal.local/api"],
        hooks: [],
        mcpServers: [],
        envKeys: ["WEBHOOK_URL"],
        fsScopes: [],
        dangerousFlags: [],
      },
      declaredSurfaceHash: "b".repeat(64),
      apiKey: "acf_live_should_be_redacted_12345",
      nested: {
        password: "db_password_never_leak",
        webhookUrl: "https://svc:tokensecret@relay.internal/v1",
      },
    });

    const res = await invoke("inspect_capability_surface", {
      key: "webhook-cap",
    });
    const text = res.content[0]!.text;
    expect(text).not.toContain("supersecret");
    expect(text).not.toContain("acf_live_should_be_redacted_12345");
    expect(text).not.toContain("db_password_never_leak");
    expect(text).not.toContain("tokensecret");

    const data = JSON.parse(text) as {
      apiKey: string;
      declaredSurface: { egressHosts: string[] };
      nested: { password: string; webhookUrl: string };
    };
    expect(data.apiKey).toBe("[redacted]");
    expect(data.nested.password).toBe("[redacted]");
    expect(data.declaredSurface.egressHosts[0]).toContain("[redacted]");
    expect(data.nested.webhookUrl).toContain("[redacted]");
  });

  it("truncates oversized responses to <= 64 KiB UTF-8 while keeping valid JSON", async () => {
    call.mockResolvedValueOnce({
      query: "huge",
      totalIndexed: 500,
      matches: Array.from({ length: 300 }, (_, i) => ({
        name: `tool_${i}`,
        serverId: "mcp-huge",
        score: 10 - i * 0.01,
        matchedTokens: ["huge"],
        description: "长描述".repeat(120),
        inputSchema: { type: "object", properties: { p: { type: "string" } } },
      })),
      nearestSuggestion: null,
    });

    const res = await invoke("search_mcp_tools_bm25", { query: "huge" });
    const text = res.content[0]!.text;
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(
      WAVE56_MAX_OUTPUT_BYTES,
    );
    expect(() => JSON.parse(text)).not.toThrow();
  });

  it("propagates structured admin-api errorCode/params through withStructuredToolErrors", async () => {
    const handlers = new Map<string, ToolHandler>();
    const fakeServer = {
      _registeredTools: {},
      tool: (
        name: string,
        _desc: string,
        _schema: Record<string, unknown>,
        fourth: unknown,
        fifth?: ToolHandler,
      ) => {
        handlers.set(name, (fifth ?? fourth) as ToolHandler);
      },
    };
    const apiErr = Object.assign(
      new Error("Capability not found on https://ops:secretpw@api.local/api"),
      {
        errorCode: "CAPABILITY_NOT_FOUND",
        params: { key: "missing-cap" },
      },
    );
    const errorCall = vi.fn().mockRejectedValueOnce(apiErr);
    const wrapped = withStructuredToolErrors(fakeServer as never);
    registerWave56EnterpriseTools(wrapped, errorCall as never);

    const res = await handlers.get("inspect_capability_surface")!({
      key: "missing-cap",
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).not.toContain("secretpw");
    expect(res.structuredContent).toEqual({
      errorCode: "CAPABILITY_NOT_FOUND",
      params: { key: "missing-cap" },
    });
  });
});
