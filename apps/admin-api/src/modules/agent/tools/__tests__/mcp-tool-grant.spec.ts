import {
  decideMcpToolCall,
  enforceMcpToolCallGrant,
  filterMcpToolListing,
  filterMcpToolListingByGrants,
  isMcpToolGranted,
  MCP_TOOL_NOT_GRANTED,
  McpToolGrantPort,
  NoMcpToolGrantPort,
  parseMcpToolGrants,
  type McpToolCallDecision,
  type McpToolCallDenied,
  type McpToolGrant,
} from "../mcp-tool-grant";

/**
 * C02 · MCP 工具按 server/tool 粒度授权的判据单测。
 *
 * 只测纯策略（真值表 + 解析 + 列表过滤 + 端口语义）；把判据接进
 * `tool-binder.service.ts` 的 `call_mcp_tool` / `list_mcp_tools` handler 是装配侧的
 * 一行调用，属真实进程内集成验收，不在本文件覆盖范围。
 */

function denialOf(decision: McpToolCallDecision): McpToolCallDenied {
  // 必须用 `=== true`：本项目 tsconfig 是 `strictNullChecks: false`，布尔字面量
  // 判别式上 `if (decision.allowed)` 的真值收窄不生效（实测），加 === 才收窄。
  if (decision.allowed === true)
    throw new Error("expected a denial, got an allow");
  return decision;
}

/** `list_mcp_tools` 结果的形状取样（与 `McpClientService.listAgentTools` 同构）。 */
function listingFixture() {
  return {
    servers: [
      {
        serverId: "srv-a",
        name: "Server A",
        status: "connected",
        tools: [{ name: "search" }, { name: "delete_issue" }],
      },
      {
        serverId: "srv-b",
        name: "Server B",
        status: "connected",
        tools: [{ name: "only_tool" }],
      },
    ],
    listingMaxBytes: 30720,
  };
}

describe("isMcpToolGranted 真值表", () => {
  const grants: McpToolGrant[] = [
    { serverId: "srv-a", tools: ["search", "get_issue"] },
  ];

  it("白名单精确命中 ⇒ 放行", () => {
    expect(isMcpToolGranted(grants, "srv-a", "search")).toBe(true);
    expect(isMcpToolGranted(grants, "srv-a", "get_issue")).toBe(true);
  });

  it("白名单未列出的工具 ⇒ 拒绝", () => {
    expect(isMcpToolGranted(grants, "srv-a", "delete_issue")).toBe(false);
  });

  it("serverId 不匹配 ⇒ 拒绝（未知 server 一律 false）", () => {
    expect(isMcpToolGranted(grants, "srv-b", "search")).toBe(false);
  });

  it('tools: "*" ⇒ 该 server 上任意工具放行', () => {
    expect(
      isMcpToolGranted(
        [{ serverId: "srv-a", tools: "*" }],
        "srv-a",
        "anything_at_all",
      ),
    ).toBe(true);
  });

  it('deny 优先：tools: "*" 下 deniedTools 命中 ⇒ 拒绝', () => {
    const withDeny: McpToolGrant[] = [
      { serverId: "srv-a", tools: "*", deniedTools: ["drop_database"] },
    ];
    expect(isMcpToolGranted(withDeny, "srv-a", "drop_database")).toBe(false);
    expect(isMcpToolGranted(withDeny, "srv-a", "search")).toBe(true);
  });

  it("deny 优先不受数组顺序影响：放行项在前、拒绝项在后仍拒绝", () => {
    const twoGrants: McpToolGrant[] = [
      { serverId: "srv-a", tools: "*" },
      { serverId: "srv-a", tools: ["search"], deniedTools: ["search"] },
    ];
    expect(isMcpToolGranted(twoGrants, "srv-a", "search")).toBe(false);
  });

  it("同 server 多条 grant 的放行面取并集", () => {
    const twoGrants: McpToolGrant[] = [
      { serverId: "srv-a", tools: ["search"] },
      { serverId: "srv-a", tools: ["get_issue"] },
    ];
    expect(isMcpToolGranted(twoGrants, "srv-a", "get_issue")).toBe(true);
  });

  it("工具名大小写敏感：Deploy ≠ deploy", () => {
    const cased: McpToolGrant[] = [{ serverId: "srv-a", tools: ["Deploy"] }];
    expect(isMcpToolGranted(cased, "srv-a", "Deploy")).toBe(true);
    expect(isMcpToolGranted(cased, "srv-a", "deploy")).toBe(false);
  });

  it("空 grants 数组 ⇒ 拒绝（显式配置成「一个都不允许」）", () => {
    expect(isMcpToolGranted([], "srv-a", "search")).toBe(false);
  });

  it("null / undefined grants ⇒ 拒绝（本函数只答 grant 数学，「未配置」由 decide 负责）", () => {
    expect(isMcpToolGranted(null, "srv-a", "search")).toBe(false);
    expect(isMcpToolGranted(undefined, "srv-a", "search")).toBe(false);
  });
});

describe("parseMcpToolGrants 松散解析", () => {
  it("null / undefined ⇒ 空结果（未配置，不是配置错误）", () => {
    expect(parseMcpToolGrants(null)).toEqual({ grants: [], invalid: [] });
    expect(parseMcpToolGrants(undefined)).toEqual({ grants: [], invalid: [] });
    expect(parseMcpToolGrants("   ")).toEqual({ grants: [], invalid: [] });
  });

  it("合法数组：白名单 / 通配 / deniedTools 都保留", () => {
    const parsed = parseMcpToolGrants([
      { serverId: "srv-a", tools: ["search"], deniedTools: ["drop"] },
      { serverId: "srv-b", tools: "*" },
    ]);
    expect(parsed.invalid).toEqual([]);
    expect(parsed.grants).toEqual([
      { serverId: "srv-a", tools: ["search"], deniedTools: ["drop"] },
      { serverId: "srv-b", tools: "*" },
    ]);
  });

  it("JSON 字符串按同一条路径解析", () => {
    const parsed = parseMcpToolGrants(
      '[{"serverId":"srv-a","tools":["search"]}]',
    );
    expect(parsed.grants).toEqual([{ serverId: "srv-a", tools: ["search"] }]);
    expect(parsed.invalid).toEqual([]);
  });

  it("{ grants: [...] } 包装只取内层数组（兄弟字段忽略）", () => {
    const parsed = parseMcpToolGrants({
      version: 3,
      grants: [{ serverId: "srv-a", tools: ["search"] }],
    });
    expect(parsed.grants).toEqual([{ serverId: "srv-a", tools: ["search"] }]);
  });

  it("单个 grant 字面量（非数组）也能解析", () => {
    const parsed = parseMcpToolGrants({ serverId: "srv-a", tools: "*" });
    expect(parsed.grants).toEqual([{ serverId: "srv-a", tools: "*" }]);
  });

  it("非法 JSON ⇒ not_json（index -1），不抛", () => {
    const parsed = parseMcpToolGrants('{"serverId":');
    expect(parsed.grants).toEqual([]);
    expect(parsed.invalid).toHaveLength(1);
    expect(parsed.invalid[0]).toMatchObject({ index: -1, reason: "not_json" });
  });

  it("数组元素不是对象 ⇒ not_grant，下标可定位", () => {
    const parsed = parseMcpToolGrants([42]);
    expect(parsed.grants).toEqual([]);
    expect(parsed.invalid[0]).toMatchObject({ index: 0, reason: "not_grant" });
  });

  it("serverId 缺失 / 非字符串 / 空白 ⇒ missing_server_id", () => {
    const parsed = parseMcpToolGrants([
      { tools: "*" },
      { serverId: 7, tools: "*" },
      { serverId: "   ", tools: "*" },
    ]);
    expect(parsed.grants).toEqual([]);
    expect(parsed.invalid.map((i) => i.reason)).toEqual([
      "missing_server_id",
      "missing_server_id",
      "missing_server_id",
    ]);
  });

  it('tools 既不是 "*" 也不是字符串数组 ⇒ invalid_tools', () => {
    const parsed = parseMcpToolGrants([
      { serverId: "srv-a" },
      { serverId: "srv-a", tools: 5 },
      { serverId: "srv-a", tools: ["ok", 3] },
    ]);
    expect(parsed.grants).toEqual([]);
    expect(parsed.invalid.map((i) => i.reason)).toEqual([
      "invalid_tools",
      "invalid_tools",
      "invalid_tools",
    ]);
  });

  it("tools 为空数组 ⇒ empty_tools（授予零个工具是配置错误，不当成「静默全拒」）", () => {
    const parsed = parseMcpToolGrants([{ serverId: "srv-a", tools: [] }]);
    expect(parsed.grants).toEqual([]);
    expect(parsed.invalid[0]).toMatchObject({
      index: 0,
      reason: "empty_tools",
    });
  });

  it("deniedTools 非法（通配 / 空数组 / 非字符串元素）⇒ invalid_denied_tools", () => {
    const parsed = parseMcpToolGrants([
      { serverId: "srv-a", tools: "*", deniedTools: "*" },
      { serverId: "srv-a", tools: "*", deniedTools: [] },
      { serverId: "srv-a", tools: "*", deniedTools: [1] },
    ]);
    expect(parsed.grants).toEqual([]);
    expect(parsed.invalid.map((i) => i.reason)).toEqual([
      "invalid_denied_tools",
      "invalid_denied_tools",
      "invalid_denied_tools",
    ]);
  });

  it("混合数组：合法项保留、非法项逐条进 invalid 且下标不错位", () => {
    const parsed = parseMcpToolGrants([
      { serverId: "srv-a", tools: ["search"] },
      { tools: "*" },
      { serverId: "srv-b", tools: "*" },
    ]);
    expect(parsed.grants).toEqual([
      { serverId: "srv-a", tools: ["search"] },
      { serverId: "srv-b", tools: "*" },
    ]);
    expect(parsed.invalid).toHaveLength(1);
    expect(parsed.invalid[0]).toMatchObject({ index: 1 });
  });

  it("serverId / 工具名做 trim，数组内去重（保持首次出现顺序）", () => {
    const parsed = parseMcpToolGrants([
      { serverId: "  srv-a  ", tools: [" search ", "search", "get_issue"] },
    ]);
    expect(parsed.grants).toEqual([
      { serverId: "srv-a", tools: ["search", "get_issue"] },
    ]);
  });
});

describe("decideMcpToolCall：null 与 [] 语义分离", () => {
  it("没有 grants（null）⇒ 放行，source=no_grants（行为与本切片之前一致）", () => {
    const decision = decideMcpToolCall(null, "srv-a", "search");
    expect(decision).toEqual({
      allowed: true,
      grants: null,
      source: "no_grants",
      invalid: [],
    });
  });

  it("有 grants 且命中 ⇒ 放行，source=granted", () => {
    const decision = decideMcpToolCall(
      [{ serverId: "srv-a", tools: ["search"] }],
      "srv-a",
      "search",
    );
    expect(decision.allowed).toBe(true);
    if (decision.allowed !== true) throw new Error("unreachable");
    expect(decision.source).toBe("granted");
  });

  it("有 grants 但未命中 ⇒ 拒绝，理由含稳定原因码与 server/tool", () => {
    const denied = denialOf(
      decideMcpToolCall(
        [{ serverId: "srv-a", tools: ["search"] }],
        "srv-a",
        "delete_issue",
      ),
    );
    expect(denied.reason).toBe(MCP_TOOL_NOT_GRANTED);
    expect(denied.reason).toBe("mcp_tool_not_granted");
    expect(denied.message).toContain("mcp_tool_not_granted");
    expect(denied.message).toContain("srv-a");
    expect(denied.message).toContain("delete_issue");
    expect(denied.message).toContain("list_mcp_tools");
  });

  it("显式空数组 ⇒ 拒绝（fail-closed，不与「未配置」混同）", () => {
    const denied = denialOf(decideMcpToolCall([], "srv-a", "search"));
    expect(denied.reason).toBe(MCP_TOOL_NOT_GRANTED);
    expect(denied.grants).toEqual([]);
  });

  it("解析弃了非法项时，拒绝理由点出被忽略的条数与原因码（不静默吞）", () => {
    const parsed = parseMcpToolGrants([
      { tools: "*" },
      { serverId: "srv-a", tools: ["search"] },
    ]);
    const denied = denialOf(
      decideMcpToolCall(parsed.grants, "srv-b", "search", parsed.invalid),
    );
    expect(denied.message).toContain(
      "1 invalid MCP tool grant entry was ignored",
    );
    expect(denied.message).toContain("#0:missing_server_id");
    expect(denied.invalid).toHaveLength(1);
  });
});

describe("filterMcpToolListing：list_mcp_tools 结果过滤", () => {
  it("没有 grants ⇒ 原样返回且无 note（逐字节不变）", () => {
    const listing = listingFixture();
    const filtered = filterMcpToolListing(listing, null);
    expect(filtered.listing).toBe(listing);
    expect(filtered.note).toBeUndefined();
  });

  it("按 grant 过滤工具、隐藏无可授权工具的 server、保留额外字段", () => {
    const listing = listingFixture();
    const filtered = filterMcpToolListing(listing, [
      { serverId: "srv-a", tools: ["search"] },
    ]);
    expect(filtered.listing.servers).toHaveLength(1);
    expect(filtered.listing.servers[0].serverId).toBe("srv-a");
    expect(filtered.listing.servers[0].tools.map((t) => t.name)).toEqual([
      "search",
    ]);
    // 额外字段（name/status/listingMaxBytes）原样带过。
    expect(filtered.listing.servers[0].name).toBe("Server A");
    expect(filtered.listing.servers[0].status).toBe("connected");
    expect(filtered.listing.listingMaxBytes).toBe(30720);
    expect(filtered.note).toContain("1/3 tool(s) visible");
    expect(filtered.note).toContain("1/2 server(s)");
    expect(filtered.note).toContain("1 server(s) hidden");
    expect(filtered.note).toContain(MCP_TOOL_NOT_GRANTED);
  });

  it("显式空 grants ⇒ 全部隐藏，note 仍解释原因", () => {
    const filtered = filterMcpToolListing(listingFixture(), []);
    expect(filtered.listing.servers).toEqual([]);
    expect(filtered.note).toContain("0/3 tool(s) visible");
    expect(filtered.note).toContain("2 server(s) hidden");
  });

  it("note 里带上被忽略的非法 grant 条数", () => {
    const parsed = parseMcpToolGrants([
      { serverId: "srv-a", tools: ["search"] },
      { tools: "*" },
    ]);
    const filtered = filterMcpToolListing(
      listingFixture(),
      parsed.grants,
      parsed.invalid,
    );
    expect(filtered.note).toContain("1 invalid grant entry ignored");
  });

  it("空 servers 列表不炸，仍给出 0/0 的 note", () => {
    const filtered = filterMcpToolListing(
      {
        servers: [] as Array<{
          serverId: string;
          tools: Array<{ name: string }>;
        }>,
      },
      [{ serverId: "srv-a", tools: "*" }],
    );
    expect(filtered.listing.servers).toEqual([]);
    expect(filtered.note).toContain("0/0 tool(s) visible across 0/0 server(s)");
  });
});

describe("McpToolGrantPort 与执法入口（call_mcp_tool 拒绝路径）", () => {
  it("未装配端口 ⇒ 放行且 source=no_grants（行为不变）", async () => {
    const decision = await enforceMcpToolCallGrant({
      serverId: "srv-a",
      toolName: "search",
    });
    expect(decision).toEqual({
      allowed: true,
      grants: null,
      source: "no_grants",
      invalid: [],
    });
  });

  it("默认端口 NoMcpToolGrantPort ⇒ 放行（恒「未配置」）", async () => {
    const decision = await enforceMcpToolCallGrant({
      port: new NoMcpToolGrantPort(),
      ctx: { sessionId: "s1" },
      serverId: "srv-a",
      toolName: "search",
    });
    expect(decision.allowed).toBe(true);
  });

  it("端口读到的配置命中 ⇒ 放行，且端口收到会话上下文", async () => {
    const seen: unknown[] = [];
    const port = new (class extends McpToolGrantPort {
      resolveMcpToolGrants(ctx: unknown): unknown {
        seen.push(ctx);
        return [{ serverId: "srv-a", tools: ["search"] }];
      }
    })();
    const decision = await enforceMcpToolCallGrant({
      port,
      ctx: { sessionId: "s1", actor: { id: 42 } },
      serverId: "srv-a",
      toolName: "search",
    });
    expect(decision.allowed).toBe(true);
    expect(seen).toEqual([{ sessionId: "s1", actor: { id: 42 } }]);
  });

  it("端口读到 JSON 字符串配置 ⇒ 同一条解析路径生效（拒绝未授权工具）", async () => {
    const port = new (class extends McpToolGrantPort {
      resolveMcpToolGrants(): unknown {
        return '[{"serverId":"srv-a","tools":["search"]}]';
      }
    })();
    const denied = denialOf(
      await enforceMcpToolCallGrant({
        port,
        serverId: "srv-a",
        toolName: "delete_issue",
      }),
    );
    expect(denied.reason).toBe(MCP_TOOL_NOT_GRANTED);
  });

  it("端口返回空数组 ⇒ 拒绝（已配置但一个都不允许）", async () => {
    const port = new (class extends McpToolGrantPort {
      resolveMcpToolGrants(): unknown {
        return [];
      }
    })();
    const denied = denialOf(
      await enforceMcpToolCallGrant({
        port,
        serverId: "srv-a",
        toolName: "search",
      }),
    );
    expect(denied.reason).toBe(MCP_TOOL_NOT_GRANTED);
  });

  it("端口返回坏配置 ⇒ 拒绝且理由点出非法项（不静默变成放行）", async () => {
    const port = new (class extends McpToolGrantPort {
      resolveMcpToolGrants(): unknown {
        return "{not json";
      }
    })();
    const denied = denialOf(
      await enforceMcpToolCallGrant({
        port,
        serverId: "srv-a",
        toolName: "search",
      }),
    );
    expect(denied.message).toContain("#-1:not_json");
  });

  it("端口抛错向上抛（不 catch 成放行）", async () => {
    const port = new (class extends McpToolGrantPort {
      resolveMcpToolGrants(): unknown {
        throw new Error("grants store unavailable");
      }
    })();
    await expect(
      enforceMcpToolCallGrant({
        port,
        serverId: "srv-a",
        toolName: "search",
      }),
    ).rejects.toThrow("grants store unavailable");
  });

  it("filterMcpToolListingByGrants 端到端：无端口原样、有端口过滤", async () => {
    const listing = listingFixture();
    const untouched = await filterMcpToolListingByGrants({ listing });
    expect(untouched.listing).toBe(listing);
    expect(untouched.note).toBeUndefined();

    const port = new (class extends McpToolGrantPort {
      resolveMcpToolGrants(): unknown {
        return [{ serverId: "srv-b", tools: "*" }];
      }
    })();
    const filtered = await filterMcpToolListingByGrants({
      port,
      ctx: { sessionId: "s1" },
      listing,
    });
    expect(filtered.listing.servers.map((s) => s.serverId)).toEqual(["srv-b"]);
    expect(filtered.note).toContain("1/3 tool(s) visible");
  });
});
