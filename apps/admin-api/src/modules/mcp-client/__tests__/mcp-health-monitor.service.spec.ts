import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  DESCRIBE_MCP_TOOL_SPEC,
  isTrustedReadOnlyMcpCall,
  MCP_META_TOOL_SPECS,
} from "../../agent/tools/mcp-meta-tools";
import type { McpClientServer } from "../entities/mcp-client-server.entity";
import { McpHealthMonitorService } from "../mcp-health-monitor.service";
import { sanitizeOAuthConfig } from "../mcp-health.util";

const SRV_1 = "11111111-1111-1111-1111-111111111111";
const SRV_2 = "22222222-2222-2222-2222-222222222222";

const makeRow = (over: Partial<McpClientServer> = {}): McpClientServer =>
  ({
    id: SRV_1,
    name: "jira",
    url: "https://203.0.113.10/mcp",
    enabled: true,
    allowPrivateNetwork: false,
    trustReadOnlyAnnotations: false,
    status: "connected",
    lastError: null,
    lastConnectedAt: new Date("2026-12-25T00:00:00Z"),
    lastProbeAt: null,
    lastProbeLatencyMs: null,
    lastDriftSummary: null,
    authRequired: false,
    oauthConfigJson: null,
    toolCount: 2,
    toolsHash: "old-hash",
    toolsCache: [
      {
        name: "search_issues",
        description: "Search\n  Jira issues across projects",
        inputSchema: {
          type: "object",
          properties: { q: { type: "string" } },
        },
        readOnlyHint: true,
      },
      {
        name: "delete_issue",
        description: "Delete an issue permanently",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" } },
        },
        readOnlyHint: false,
      },
    ],
    credentialId: null,
    createdBy: 7,
    createdAt: new Date("2026-12-25T00:00:00Z"),
    updatedAt: new Date("2026-12-25T00:00:00Z"),
    ...over,
  }) as McpClientServer;

describe("McpHealthMonitorService & W45-8 渐进式发现", () => {
  const makeHarness = () => {
    const repo = {
      findOneBy: jest.fn<Promise<McpClientServer | null>, [unknown]>(),
      find: jest.fn<Promise<McpClientServer[]>, [unknown]>(),
      update: jest.fn<Promise<{ affected: number }>, [unknown, unknown]>(
        async () => ({ affected: 1 }),
      ),
    };
    const mcpClientService = {
      fetchRemoteTools: jest.fn(),
      formatErrorMessage: jest.fn((err: unknown) =>
        err instanceof Error ? err.message : String(err),
      ),
    };
    const auditService = {
      log: jest.fn(async () => undefined),
    };
    const service = new McpHealthMonitorService(
      repo as never,
      mcpClientService as never,
      auditService as never,
      null,
    );
    return { repo, mcpClientService, auditService, service };
  };

  describe("probeServer", () => {
    it("成功探活时计算 added/removed/schemaChanged 漂移、落库并写审计", async () => {
      const { repo, mcpClientService, auditService, service } = makeHarness();
      const existing = makeRow({ authRequired: true });
      repo.findOneBy.mockResolvedValueOnce(existing);
      mcpClientService.fetchRemoteTools.mockResolvedValueOnce({
        tools: [
          {
            name: "search_issues",
            description: "Search Jira issues",
            inputSchema: {
              type: "object",
              properties: { q: { type: "string" }, limit: { type: "number" } },
            },
            readOnlyHint: true,
          },
          {
            name: "create_issue",
            description: "Create a Jira issue",
            inputSchema: { type: "object" },
            readOnlyHint: false,
          },
        ],
        toolsHash: "new-hash",
      });

      const res = await service.probeServer(SRV_1, {
        userId: 7,
        username: "admin",
        ip: "127.0.0.1",
      });

      expect(res.ok).toBe(true);
      expect(res.authRequired).toBe(false);
      expect(res.toolCount).toBe(2);
      expect(res.drift?.hasDrift).toBe(true);
      expect(res.drift?.added).toEqual(["create_issue"]);
      expect(res.drift?.removed).toEqual(["delete_issue"]);
      expect(res.drift?.schemaChanged.map((c) => c.name)).toEqual([
        "search_issues",
      ]);

      expect(repo.update).toHaveBeenCalledWith(
        { id: SRV_1 },
        expect.objectContaining({
          status: "connected",
          authRequired: false,
          lastError: null,
          toolCount: 2,
          toolsHash: "new-hash",
          lastDriftSummary: expect.objectContaining({
            hasDrift: true,
            added: ["create_issue"],
            removed: ["delete_issue"],
          }),
        }),
      );
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 7,
          action: "mcp_server.tools_drift_detected",
          resourceId: SRV_1,
        }),
      );
    });

    it("遇到 HTTP 401/403 时非抛错返回并将 authRequired 置为 true", async () => {
      const { repo, mcpClientService, service } = makeHarness();
      repo.findOneBy.mockResolvedValueOnce(makeRow({ authRequired: false }));
      mcpClientService.fetchRemoteTools.mockRejectedValueOnce(
        new AppError(ErrorCode.MCP_CLIENT_PROTOCOL_ERROR, {
          message: "HTTP 401",
        }),
      );

      const res = await service.probeServer(SRV_1);

      expect(res.ok).toBe(false);
      expect(res.status).toBe("error");
      expect(res.authRequired).toBe(true);
      expect(repo.update).toHaveBeenCalledWith(
        { id: SRV_1 },
        expect.objectContaining({
          status: "error",
          authRequired: true,
        }),
      );
    });

    it("遇到非鉴权网络超时时非抛错返回且不误置 authRequired", async () => {
      const { repo, mcpClientService, service } = makeHarness();
      repo.findOneBy.mockResolvedValueOnce(makeRow({ authRequired: false }));
      mcpClientService.fetchRemoteTools.mockRejectedValueOnce(
        new AppError(ErrorCode.MCP_CLIENT_TIMEOUT, {
          message: "timeout of 15000ms exceeded",
        }),
      );

      const res = await service.probeServer(SRV_1);

      expect(res.ok).toBe(false);
      expect(res.authRequired).toBe(false);
    });
  });

  describe("probeAllEnabled", () => {
    it("批量探活所有启用服务器并汇总健康、鉴权与漂移计数", async () => {
      const { repo, mcpClientService, service } = makeHarness();
      const s1 = makeRow({ id: SRV_1, name: "jira" });
      const s2 = makeRow({ id: SRV_2, name: "github", toolsCache: [] });
      repo.find.mockResolvedValueOnce([s1, s2]);
      mcpClientService.fetchRemoteTools
        .mockResolvedValueOnce({
          tools: [...s1.toolsCache],
          toolsHash: s1.toolsHash,
        })
        .mockRejectedValueOnce(
          new AppError(ErrorCode.MCP_CLIENT_PROTOCOL_ERROR, {
            message: "HTTP 403",
          }),
        );

      const summary = await service.probeAllEnabled();

      expect(summary.total).toBe(2);
      expect(summary.healthy).toBe(1);
      expect(summary.unhealthy).toBe(1);
      expect(summary.authRequiredCount).toBe(1);
      expect(summary.driftedCount).toBe(0);
    });
  });

  describe("searchCachedTools & describeCachedTool", () => {
    it("渐进式搜索返回紧凑单行摘要（不含 inputSchema），并支持只读/关键词/limit 过滤", async () => {
      const { repo, service } = makeHarness();
      repo.find.mockResolvedValueOnce([
        makeRow({ trustReadOnlyAnnotations: true }),
      ]);

      const res = await service.searchCachedTools({
        query: "jira issues",
        readOnlyOnly: true,
        limit: 10,
      });

      expect(res.total).toBe(1);
      expect(res.truncated).toBe(false);
      expect(res.items[0]).toEqual({
        serverId: SRV_1,
        serverName: "jira",
        name: "search_issues",
        description: "Search Jira issues across projects",
        readOnlyHint: true,
        trustedReadOnly: true,
      });
      expect("inputSchema" in res.items[0]).toBe(false);
    });

    it("limit 默认 20 且最大钳制到 100", async () => {
      const { repo, service } = makeHarness();
      const manyTools = Array.from({ length: 120 }, (_, i) => ({
        name: `tool_${i}`,
        description: `desc ${i}`,
        inputSchema: { type: "object" },
      }));
      repo.find.mockResolvedValue([makeRow({ toolsCache: manyTools })]);

      const defaultRes = await service.searchCachedTools({});
      expect(defaultRes.items).toHaveLength(20);
      expect(defaultRes.total).toBe(120);
      expect(defaultRes.truncated).toBe(true);

      const maxRes = await service.searchCachedTools({ limit: 500 });
      expect(maxRes.items).toHaveLength(100);
      expect(maxRes.truncated).toBe(true);
    });

    it("describeCachedTool 按需返回完整 inputSchema 与可信只读判定", async () => {
      const { repo, service } = makeHarness();
      repo.findOneBy.mockResolvedValueOnce(
        makeRow({ trustReadOnlyAnnotations: true }),
      );

      const detail = await service.describeCachedTool(SRV_1, "search_issues");

      expect(detail.name).toBe("search_issues");
      expect(detail.inputSchema).toEqual({
        type: "object",
        properties: { q: { type: "string" } },
      });
      expect(detail.readOnlyHint).toBe(true);
      expect(detail.trustedReadOnly).toBe(true);
    });
  });

  describe("mcp-meta-tools 与安全工具函数", () => {
    it("list_mcp_tools 支持可选 query 与 serverId，DESCRIBE_MCP_TOOL_SPEC 为 read 分级", () => {
      const listSpec = MCP_META_TOOL_SPECS.find(
        (s) => s.name === "list_mcp_tools",
      );
      const props = listSpec?.parameters?.properties as Record<string, unknown>;
      expect(props).toHaveProperty("serverId");
      expect(props).toHaveProperty("query");

      expect(DESCRIBE_MCP_TOOL_SPEC.name).toBe("describe_mcp_tool");
      expect(DESCRIBE_MCP_TOOL_SPEC.tier).toBe("read");
      expect(DESCRIBE_MCP_TOOL_SPEC.parameters.required).toEqual([
        "serverId",
        "toolName",
      ]);
    });

    it("isTrustedReadOnlyMcpCall 严格 fail-closed", () => {
      expect(
        isTrustedReadOnlyMcpCall(
          { trustReadOnlyAnnotations: true },
          { readOnlyHint: true },
        ),
      ).toBe(true);
      expect(
        isTrustedReadOnlyMcpCall(
          { trustReadOnlyAnnotations: true },
          { annotations: { readOnlyHint: true } },
        ),
      ).toBe(true);
      expect(
        isTrustedReadOnlyMcpCall(
          { trustReadOnlyAnnotations: false },
          { readOnlyHint: true },
        ),
      ).toBe(false);
      expect(
        isTrustedReadOnlyMcpCall(
          { trustReadOnlyAnnotations: true },
          { readOnlyHint: false, annotations: { readOnlyHint: true } },
        ),
      ).toBe(false);
      expect(
        isTrustedReadOnlyMcpCall({ trustReadOnlyAnnotations: true }, {}),
      ).toBe(false);
      expect(isTrustedReadOnlyMcpCall(null, { readOnlyHint: true })).toBe(
        false,
      );
    });

    it("sanitizeOAuthConfig 仅允许非密元数据并拒绝 secret 字段", () => {
      expect(
        sanitizeOAuthConfig({
          authorizationEndpoint: "https://auth.example.com/authorize",
          tokenEndpoint: "https://auth.example.com/token",
          scopes: ["mcp:read", "mcp:read", "tools:list"],
          clientId: "acf-client-1",
        }),
      ).toEqual({
        authorizationEndpoint: "https://auth.example.com/authorize",
        tokenEndpoint: "https://auth.example.com/token",
        scopes: ["mcp:read", "tools:list"],
        clientId: "acf-client-1",
      });

      expect(() =>
        sanitizeOAuthConfig({
          clientId: "pub",
          clientSecret: "top-secret",
        } as never),
      ).toThrow();
    });
  });
});
