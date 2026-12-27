/**
 * 企业高价值能力工具组单测（9 个工具）：
 *   只读（7）：
 *     - get_presence_overview
 *     - export_session_markdown
 *     - list_prompt_snippets
 *     - get_event_subscriptions_health
 *     - list_expiring_credentials
 *     - search_mcp_cached_tools（ADMIN only）
 *     - verify_evidence_pack（ADMIN only）
 *   受控操作（2）：
 *     - render_prompt_snippet
 *     - probe_mcp_server（ADMIN only）
 *
 * 所有调用一律先过 `z.object(tool.schema).parse(args)`（还原生产 MCP SDK
 * 入站解析路径），同时钉住分级、注解、ADMIN 前缀、DTO 边界、脱敏与只读闸门。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { registerEnterpriseTools } from "../tools";
import { MAX_RESPONSE_FIELD_BYTES } from "../tools/shared";
import { TOOL_TIERS, decideAccess, withAccessGuard } from "../access-policy";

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
  registerEnterpriseTools(fakeServer as never, call as never);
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

/** 走一遍 SDK 入站解析再调 handler（生产路径，未声明键会被剥）。 */
async function invoke(name: string, args: Record<string, unknown>) {
  const tool = tools.get(name)!;
  const parsed = z.object(tool.schema).parse(args) as Record<string, unknown>;
  return tool.handler(parsed);
}

const READONLY_TOOLS = [
  "get_presence_overview",
  "export_session_markdown",
  "list_prompt_snippets",
  "get_event_subscriptions_health",
  "list_expiring_credentials",
  "search_mcp_cached_tools",
  "verify_evidence_pack",
] as const;

const MUTATING_TOOLS = [
  "render_prompt_snippet",
  "probe_mcp_server",
] as const;

const ADMIN_ONLY_TOOLS = new Set<string>([
  "search_mcp_cached_tools",
  "verify_evidence_pack",
  "probe_mcp_server",
]);

describe("enterprise 工具组注册面、分级与注解", () => {
  it("恰好注册 9 个工具，分级为 7 只读 + 2 mutating", () => {
    expect([...tools.keys()].sort()).toEqual(
      [...READONLY_TOOLS, ...MUTATING_TOOLS].sort(),
    );
    for (const name of READONLY_TOOLS) {
      expect(TOOL_TIERS[name], name).toBe("readonly");
    }
    for (const name of MUTATING_TOOLS) {
      expect(TOOL_TIERS[name], name).toBe("mutating");
    }
  });

  it("注解与分级严格一致：只读带 readOnlyHint/idempotentHint，受控写带 destructiveHint:false", () => {
    for (const name of READONLY_TOOLS) {
      const hints = tools.get(name)!.annotations;
      expect(hints?.readOnlyHint, name).toBe(true);
      expect(hints?.idempotentHint, name).toBe(true);
    }
    for (const name of MUTATING_TOOLS) {
      const hints = tools.get(name)!.annotations;
      expect(hints?.readOnlyHint, name).not.toBe(true);
      expect(hints?.destructiveHint, name).toBe(false);
    }
  });

  it("ADMIN-only 前缀严格对齐后端控制器权限，且每个入参均带非空描述", () => {
    for (const t of tools.values()) {
      expect(t.description.trim().length, t.name).toBeGreaterThan(0);
      if (ADMIN_ONLY_TOOLS.has(t.name)) {
        expect(
          t.description.startsWith("ADMIN only."),
          `${t.name} must start with "ADMIN only."`,
        ).toBe(true);
      } else {
        expect(
          t.description.startsWith("ADMIN only"),
          `${t.name} must NOT claim ADMIN only`,
        ).toBe(false);
      }
      for (const [param, zodType] of Object.entries(t.schema)) {
        expect(
          (zodType.description ?? "").trim().length,
          `${t.name}.${param} description`,
        ).toBeGreaterThan(0);
      }
    }

    for (const name of [
      "get_event_subscriptions_health",
      "search_mcp_cached_tools",
      "probe_mcp_server",
    ]) {
      const desc = tools.get(name)!.description;
      expect(desc, `${name} should note JWT/ADMIN only.`).toContain(
        "JWT/ADMIN only.",
      );
      expect(desc, `${name} should mention API_KEY_JWT_ONLY_SURFACE`).toContain(
        "API_KEY_JWT_ONLY_SURFACE",
      );
    }
  });

  it("访问策略闸门：只读模式下 7 个只读工具放行、2 个写工具本地拒绝且不发 HTTP", async () => {
    const readonlyPolicy = {
      readonlyMode: true,
      allowDestructive: new Set<string>(),
    };
    const defaultPolicy = {
      readonlyMode: false,
      allowDestructive: new Set<string>(),
    };

    for (const name of READONLY_TOOLS) {
      expect(decideAccess(name, TOOL_TIERS[name], readonlyPolicy).allowed).toBe(
        true,
      );
      expect(decideAccess(name, TOOL_TIERS[name], defaultPolicy).allowed).toBe(
        true,
      );
    }
    for (const name of MUTATING_TOOLS) {
      expect(decideAccess(name, TOOL_TIERS[name], defaultPolicy).allowed).toBe(
        true,
      );
      const denied = decideAccess(name, TOOL_TIERS[name], readonlyPolicy);
      expect(denied.allowed).toBe(false);
      expect(denied.denyReason).toBe("readonly_mode");
    }

    // 通过 withAccessGuard 实测本地拦截（不发 HTTP）
    const guarded = new Map<string, ToolHandler>();
    const guardedCall = vi.fn().mockResolvedValue({ ok: true });
    const rawServer = {
      tool: (
        name: string,
        _desc: string,
        _schema: Record<string, z.ZodTypeAny>,
        fourth: ToolAnnotations | ToolHandler,
        fifth?: ToolHandler,
      ) => {
        guarded.set(name, (fifth ?? fourth) as ToolHandler);
      },
    };
    registerEnterpriseTools(
      withAccessGuard(rawServer as never, readonlyPolicy),
      guardedCall as never,
    );

    const blockedRender = await guarded.get("render_prompt_snippet")!({
      snippetId: RFC_UUID,
      values: { env: "prod" },
    });
    expect(blockedRender.isError).toBe(true);
    expect(parse(blockedRender).error).toBe("MCP_READONLY_MODE");

    const blockedProbe = await guarded.get("probe_mcp_server")!({
      serverId: RFC_UUID,
    });
    expect(blockedProbe.isError).toBe(true);
    expect(parse(blockedProbe).error).toBe("MCP_READONLY_MODE");
    expect(guardedCall).not.toHaveBeenCalled();

    const allowedVerify = await guarded.get("verify_evidence_pack")!({
      packId: RFC_UUID,
    });
    expect(allowedVerify.isError).toBeUndefined();
    expect(guardedCall).toHaveBeenCalledWith(
      "GET",
      `/evidence-packs/${RFC_UUID}/verify`,
    );
  });
});

describe("get_presence_overview", () => {
  it("调 GET /presence/overview 并对出参做脱敏兜底（含 cookie 与 URL userinfo）", async () => {
    call.mockResolvedValueOnce({
      generatedAt: "2026-12-26T18:00:00.000Z",
      degraded: false,
      executors: { online: 3, busy: 1 },
      employees: [{ id: RFC_UUID, state: "busy" }],
      leakedSecret: "should-redact",
      sessionCookie: "sid=cookie-should-redact",
      endpointUrl: "https://svc:url_secret_pw@internal.local/api",
    });
    const r = await invoke("get_presence_overview", {});
    expect(call).toHaveBeenCalledWith("GET", "/presence/overview");
    const out = parse(r);
    expect(out.executors).toEqual({ online: 3, busy: 1 });
    expect(out.leakedSecret).toBe("[redacted]");
    expect(out.sessionCookie).toBe("[redacted]");
    expect(out.endpointUrl).toBe("https://[redacted]@internal.local/api");
    expect(r.content[0].text).not.toContain("cookie-should-redact");
    expect(r.content[0].text).not.toContain("url_secret_pw");
  });
});

describe("export_session_markdown", () => {
  it("调 GET /agent/sessions/:id/export/markdown 返回 JSON 报告体（未超限不附加 truncated）", async () => {
    call.mockResolvedValueOnce({
      filename: "agent-session-123.md",
      contentType: "text/markdown; charset=utf-8",
      content: "# Session Report\n...",
      exportedAt: "2026-12-26T18:00:00.000Z",
      stats: { totalSteps: 4 },
    });
    const r = await invoke("export_session_markdown", { sessionId: RFC_UUID });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/agent/sessions/${RFC_UUID}/export/markdown`,
    );
    const out = parse(r);
    expect(out.content).toContain("# Session Report");
    expect(out.truncated).toBeUndefined();
    expect(out.originalChars).toBeUndefined();
  });

  it("BUG-PLAT-15: 超大 Markdown 报告（>64 KiB）在序列化前做字段级截断且先脱敏 URL 凭据", async () => {
    const oversizedMarkdown =
      "# Incident Postmortem\n" +
      "M".repeat(MAX_RESPONSE_FIELD_BYTES - 30) +
      "https://ops:postmortem_pw@db.internal:5432/prod\n" +
      "🚀".repeat(2000);
    call.mockResolvedValueOnce({
      filename: "agent-session-big.md",
      contentType: "text/markdown; charset=utf-8",
      content: oversizedMarkdown,
      exportedAt: "2026-12-26T18:00:00.000Z",
      stats: { totalSteps: 99 },
    });

    const r = await invoke("export_session_markdown", { sessionId: RFC_UUID });
    const out = parse(r);
    expect(out.filename).toBe("agent-session-big.md");
    expect(out.stats).toEqual({ totalSteps: 99 });
    expect(out.truncated).toBe(true);
    expect(out.originalChars).toBeGreaterThan(MAX_RESPONSE_FIELD_BYTES);
    expect(typeof out.content).toBe("string");
    expect(Buffer.byteLength(out.content, "utf8")).toBeLessThanOrEqual(
      MAX_RESPONSE_FIELD_BYTES,
    );
    expect(r.content[0].text).not.toContain("postmortem_pw");
    const lastCode = out.content.charCodeAt(out.content.length - 1);
    expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);
  });

  it("接受 v0 UUID 形状（与 ParseUuidShapePipe 同口径），拒绝路径穿越", async () => {
    await invoke("export_session_markdown", { sessionId: V0_UUID_SHAPE });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/agent/sessions/${V0_UUID_SHAPE}/export/markdown`,
    );
    call.mockClear();

    await expect(
      invoke("export_session_markdown", { sessionId: "../other" }),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });
});

describe("list_prompt_snippets", () => {
  it("缺省只带 page=1（pageSize 交后端默认 20）", async () => {
    await invoke("list_prompt_snippets", {});
    expect(call).toHaveBeenCalledWith("GET", "/prompt-snippets?page=1");
  });

  it("透传全部筛选参数与 URL 编码", async () => {
    await invoke("list_prompt_snippets", {
      scope: "team",
      q: "周报 巡检",
      slash: "/weekly",
      category: "ops",
      employeeId: RFC_UUID,
      page: 2,
      pageSize: 50,
    });
    const qs = new URLSearchParams({
      page: "2",
      pageSize: "50",
      scope: "team",
      q: "周报 巡检",
      slash: "/weekly",
      category: "ops",
      employeeId: RFC_UUID,
    });
    expect(call).toHaveBeenCalledWith("GET", `/prompt-snippets?${qs}`);
  });

  it("校验 DTO 边界：scope 枚举、码点长度上限（q=120/slash=48/category=60）、分页与 employeeId", async () => {
    const schema = z.object(tools.get("list_prompt_snippets")!.schema);

    // 精确码点上限（emoji 每个 1 码点 / 2 UTF-16 码元）放行，+1 拒绝
    expect(() => schema.parse({ q: "😀".repeat(120) })).not.toThrow();
    expect(() => schema.parse({ q: "😀".repeat(121) })).toThrow();
    expect(() => schema.parse({ slash: "a".repeat(48) })).not.toThrow();
    expect(() => schema.parse({ slash: "a".repeat(49) })).toThrow();
    expect(() => schema.parse({ category: "c".repeat(60) })).not.toThrow();
    expect(() => schema.parse({ category: "c".repeat(61) })).toThrow();

    expect(() => schema.parse({ scope: "global" })).toThrow();
    expect(() => schema.parse({ employeeId: "not-a-uuid" })).toThrow();
    expect(() => schema.parse({ page: 0 })).toThrow();
    expect(() => schema.parse({ page: 10001 })).toThrow();
    expect(() => schema.parse({ pageSize: 0 })).toThrow();
    expect(() => schema.parse({ pageSize: 101 })).toThrow();
  });
});

describe("get_event_subscriptions_health", () => {
  it("无参直接调 GET /event-subscriptions/health（无尾随 ?）", async () => {
    await invoke("get_event_subscriptions_health", {});
    expect(call).toHaveBeenCalledWith("GET", "/event-subscriptions/health");
  });

  it("带筛选参数正确序列化（含 enabled=false）", async () => {
    await invoke("get_event_subscriptions_health", {
      status: "degraded",
      enabled: false,
      eventType: "agent.session.finished",
    });
    const qs = new URLSearchParams({
      status: "degraded",
      enabled: "false",
      eventType: "agent.session.finished",
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/event-subscriptions/health?${qs}`,
    );
  });

  it("拒绝非法 status 与未登记 eventType", () => {
    const schema = z.object(
      tools.get("get_event_subscriptions_health")!.schema,
    );
    expect(() => schema.parse({ status: "broken" })).toThrow();
    expect(() => schema.parse({ eventType: "unknown.event" })).toThrow();
  });
});

describe("list_expiring_credentials", () => {
  it("无参调 GET /user-credentials/expiring（交后端默认 14 天）", async () => {
    await invoke("list_expiring_credentials", {});
    expect(call).toHaveBeenCalledWith("GET", "/user-credentials/expiring");
  });

  it("传 withinDays 透传 query 参数并守 1..365 整数边界", async () => {
    await invoke("list_expiring_credentials", { withinDays: 30 });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/user-credentials/expiring?withinDays=30",
    );

    const schema = z.object(tools.get("list_expiring_credentials")!.schema);
    expect(() => schema.parse({ withinDays: 1 })).not.toThrow();
    expect(() => schema.parse({ withinDays: 365 })).not.toThrow();
    expect(() => schema.parse({ withinDays: 0 })).toThrow();
    expect(() => schema.parse({ withinDays: 366 })).toThrow();
    expect(() => schema.parse({ withinDays: 7.5 })).toThrow();
  });
});

describe("search_mcp_cached_tools", () => {
  it("无参调 GET /mcp-servers/tools/search", async () => {
    await invoke("search_mcp_cached_tools", {});
    expect(call).toHaveBeenCalledWith("GET", "/mcp-servers/tools/search");
  });

  it("按 W45-8 契约透传 q / serverId / readOnlyOnly / limit", async () => {
    await invoke("search_mcp_cached_tools", {
      q: "github issue",
      serverId: RFC_UUID,
      readOnlyOnly: true,
      limit: 50,
    });
    const qs = new URLSearchParams({
      q: "github issue",
      serverId: RFC_UUID,
      readOnlyOnly: "true",
      limit: "50",
    });
    expect(call).toHaveBeenCalledWith("GET", `/mcp-servers/tools/search?${qs}`);
  });

  it("readOnlyOnly=false 也显式透传，且校验 q=200 / RFC UUID / limit=1..100", async () => {
    await invoke("search_mcp_cached_tools", { readOnlyOnly: false });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/mcp-servers/tools/search?readOnlyOnly=false",
    );

    const schema = z.object(tools.get("search_mcp_cached_tools")!.schema);
    expect(() => schema.parse({ q: "🔍".repeat(200) })).not.toThrow();
    expect(() => schema.parse({ q: "🔍".repeat(201) })).toThrow();
    // 对齐 McpToolSearchQueryDto.serverId @IsUUID()：v0 UUID 必须入站即拒
    expect(() => schema.parse({ serverId: V0_UUID_SHAPE })).toThrow();
    expect(() => schema.parse({ serverId: "../bad" })).toThrow();
    expect(() => schema.parse({ limit: 1 })).not.toThrow();
    expect(() => schema.parse({ limit: 100 })).not.toThrow();
    expect(() => schema.parse({ limit: 0 })).toThrow();
    expect(() => schema.parse({ limit: 101 })).toThrow();
  });
});

describe("verify_evidence_pack", () => {
  it("调 GET /evidence-packs/:id/verify 并接受 UUID 形状、拒绝路径穿越", async () => {
    await invoke("verify_evidence_pack", { packId: RFC_UUID });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/evidence-packs/${RFC_UUID}/verify`,
    );

    await invoke("verify_evidence_pack", { packId: V0_UUID_SHAPE });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/evidence-packs/${V0_UUID_SHAPE}/verify`,
    );

    call.mockClear();
    await expect(
      invoke("verify_evidence_pack", { packId: "../escape" }),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });
});

describe("render_prompt_snippet", () => {
  it("调 POST /prompt-snippets/:id/render 透传 values；缺省发空对象 {}", async () => {
    await invoke("render_prompt_snippet", {
      snippetId: RFC_UUID,
      values: { serviceName: "billing-api", env: "prod" },
    });
    expect(call).toHaveBeenCalledWith(
      "POST",
      `/prompt-snippets/${RFC_UUID}/render`,
      { values: { serviceName: "billing-api", env: "prod" } },
    );

    call.mockClear();
    await invoke("render_prompt_snippet", { snippetId: RFC_UUID });
    expect(call).toHaveBeenCalledWith(
      "POST",
      `/prompt-snippets/${RFC_UUID}/render`,
      {},
    );
  });

  it("values 中夹带 [redacted] 哨兵在本地拒绝且不发 HTTP；非法 snippetId 入站即拒", async () => {
    const r = await invoke("render_prompt_snippet", {
      snippetId: RFC_UUID,
      values: { token: "[redacted]" },
    });
    expect(r.isError).toBe(true);
    expect(call).not.toHaveBeenCalled();

    await expect(
      invoke("render_prompt_snippet", { snippetId: "../bad" }),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });
});

describe("probe_mcp_server", () => {
  it("调 POST /mcp-servers/:id/probe 且无请求体", async () => {
    await invoke("probe_mcp_server", { serverId: RFC_UUID });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(
      "POST",
      `/mcp-servers/${RFC_UUID}/probe`,
    );
  });

  it("校验 RFC UUID（对齐 ParseUUIDPipe），拒绝 v0 UUID 与路径穿越", async () => {
    await expect(
      invoke("probe_mcp_server", { serverId: V0_UUID_SHAPE }),
    ).rejects.toThrow();
    await expect(
      invoke("probe_mcp_server", { serverId: "../escape" }),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });
});
