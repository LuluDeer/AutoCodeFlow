import { McpClientService } from "../mcp-client.service";
import type { McpClientServer } from "../entities/mcp-client-server.entity";

// 传输层替身：单测不打真实远端，握手 / JSON-RPC 由本 spec 控制返回。
jest.mock("../mcp-client.transport", () => ({
  handshake: jest.fn(),
  postJsonRpc: jest.fn(),
}));
import { handshake, postJsonRpc } from "../mcp-client.transport";

/**
 * R40-W2：McpClientService 单测（内存仓储 + 替身配置服务 + 替身传输层）。
 *
 * 验收级别：单测。不证明真 PG 唯一约束 / 真实远端握手行为；外部连通性另列残余项。
 *
 * 断言口径：`AppError` 构造时原型按状态码挂到 NestJS 内置异常类（见 app-error.ts），
 * 故 `instanceof AppError` 不成立——业务失败按 `errorCode` 匹配，不用 `toThrow(AppError)`。
 */

const DEFAULT_ID = "11111111-1111-1111-1111-111111111111";

const repoMock = () => {
  const state: { rows: McpClientServer[] } = { rows: [] };
  return {
    state,
    create: jest.fn<any, any[]>((e: Record<string, unknown>) => e),
    save: jest.fn<any, any[]>(async (e: Record<string, unknown>) => ({
      // 真 PG 落库后回填主键；内存替身补一个固定 id，供 secret 键组装。
      id: e.id ?? DEFAULT_ID,
      ...e,
    })),
    findOneBy: jest.fn<any, any[]>(async () => null),
    find: jest.fn<any, any[]>(async ({ where }: any = {}) =>
      state.rows.filter((r) =>
        where.enabled === undefined ? true : r.enabled === where.enabled,
      ),
    ),
    remove: jest.fn<any, any[]>(async () => undefined),
    createQueryBuilder: jest.fn<any, any[]>(() => qb),
  };
};

const qb = {
  orderBy: jest.fn(() => qb),
  andWhere: jest.fn(() => qb),
  skip: jest.fn(() => qb),
  take: jest.fn(() => qb),
  getManyAndCount: jest.fn(async () => [[], 0]),
};

const configMock = () => ({
  findOne: jest.fn<any, any[]>(async () => {
    throw new Error("CONFIG_ITEM_NOT_FOUND");
  }),
  upsert: jest.fn<any, any[]>(async () => undefined),
  remove: jest.fn<any, any[]>(async () => ({ deleted: true })),
});

const ACTOR = { userId: 7, username: "root", ip: "127.0.0.1" };

const row = (over: Partial<McpClientServer> = {}): McpClientServer =>
  ({
    id: DEFAULT_ID,
    name: "jira",
    url: "https://203.0.113.10/mcp",
    enabled: true,
    allowPrivateNetwork: false,
    status: "connected",
    lastError: null,
    lastConnectedAt: new Date("2026-12-24T00:00:00Z"),
    toolCount: 1,
    toolsHash: "hash",
    toolsCache: [
      {
        name: "search_issues",
        description: "Search",
        inputSchema: { type: "object" },
      },
    ],
    createdBy: 7,
    createdAt: new Date("2026-12-24T00:00:00Z"),
    updatedAt: new Date("2026-12-24T00:00:00Z"),
    ...over,
  }) as McpClientServer;

describe("McpClientService", () => {
  let svc: McpClientService;
  let repo: ReturnType<typeof repoMock>;
  let config: ReturnType<typeof configMock>;

  beforeEach(() => {
    repo = repoMock();
    config = configMock();
    svc = new McpClientService(repo as never, config as never);
    jest.mocked(handshake).mockReset();
    jest.mocked(postJsonRpc).mockReset();
  });

  describe("create", () => {
    it("落库实体并把 Bearer Token 存为 secret（读面只见 hasToken）", async () => {
      repo.findOneBy.mockResolvedValueOnce(null);
      const view = await svc.create(
        {
          name: "jira",
          url: "https://203.0.113.10/mcp",
          bearerToken: "tok-123",
        },
        ACTOR,
      );
      expect(repo.save).toHaveBeenCalledTimes(1);
      expect(config.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          key: `mcp.client.${DEFAULT_ID}.token`,
          value: "tok-123",
          isSecret: true,
        }),
      );
      // 视图不回显 token 明文
      expect(JSON.stringify(view)).not.toContain("tok-123");
    });

    it("重名 → NAME_CONFLICT", async () => {
      repo.findOneBy.mockResolvedValueOnce(row());
      await expect(
        svc.create({ name: "jira", url: "https://203.0.113.10/mcp" }, ACTOR),
      ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_NAME_CONFLICT" });
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("元数据地址 URL 在落库前被 SSRF 闸拒绝", async () => {
      await expect(
        svc.create({ name: "x", url: "http://169.254.169.254/" }, ACTOR),
      ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_HOST_DENIED" });
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  describe("update", () => {
    it("bearerToken 为 '***' 哨兵时不覆写既有 secret", async () => {
      repo.findOneBy.mockResolvedValueOnce(row());
      await svc.update(row().id, { bearerToken: "***" }, ACTOR);
      expect(config.upsert).not.toHaveBeenCalled();
    });

    it("显式传入新 token 时覆写 secret", async () => {
      repo.findOneBy.mockResolvedValueOnce(row());
      await svc.update(row().id, { bearerToken: "new-token" }, ACTOR);
      expect(config.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ value: "new-token", isSecret: true }),
      );
    });
  });

  describe("listAgentTools", () => {
    it("只返回 enabled 且工具缓存非空的服务器", async () => {
      repo.state.rows = [
        row(),
        row({ id: "22222222-2222-2222-2222-222222222222", enabled: false }),
        row({ id: "33333333-3333-3333-3333-333333333333", toolsCache: [] }),
      ];
      const result = await svc.listAgentTools();
      expect(result.servers).toHaveLength(1);
      expect(result.servers[0].serverId).toBe(row().id);
    });
  });

  describe("W3-1 用户凭据绑定", () => {
    const credsMock = () => ({
      getForBinding: jest.fn<any, any[]>(async () => ({ id: "c1" })),
      resolveForSubject: jest.fn<any, any[]>(async () => ({
        payload: { accessToken: "fresh-access-1" },
      })),
    });

    it("静态 Bearer 与 credentialId 同时配置 → VALIDATION_FAILED，不落库", async () => {
      repo.findOneBy.mockResolvedValueOnce(null);
      const creds = credsMock();
      const svcBound = new McpClientService(
        repo as never,
        config as never,
        creds as never,
      );
      await expect(
        svcBound.create(
          {
            name: "conflict",
            url: "https://203.0.113.10/mcp",
            bearerToken: "static-secret",
            credentialId: "c1",
          },
          ACTOR,
        ),
      ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
      expect(repo.save).not.toHaveBeenCalled();
      expect(creds.getForBinding).not.toHaveBeenCalled();
    });

    it("绑定凭据但凭据服务未装配 → DEPENDENCY_UNAVAILABLE，不落库", async () => {
      repo.findOneBy.mockResolvedValueOnce(null);
      const svcNoCreds = new McpClientService(
        repo as never,
        config as never,
        null,
      );
      await expect(
        svcNoCreds.create(
          {
            name: "nobind",
            url: "https://203.0.113.10/mcp",
            credentialId: "c1",
          },
          ACTOR,
        ),
      ).rejects.toMatchObject({ errorCode: "DEPENDENCY_UNAVAILABLE" });
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("create 绑定有效凭据：视图回显 credentialId，不回显静态 token", async () => {
      repo.findOneBy.mockResolvedValueOnce(null);
      const creds = credsMock();
      const svcBound = new McpClientService(
        repo as never,
        config as never,
        creds as never,
      );
      const view = await svcBound.create(
        {
          name: "bound",
          url: "https://203.0.113.10/mcp",
          credentialId: "c1",
        },
        ACTOR,
      );
      expect(view.credentialId).toBe("c1");
      expect(view.hasToken).toBe(false);
    });

    it("绑定凭据但调用缺授权主体 → VALIDATION_FAILED，握手不发往远端", async () => {
      repo.findOneBy.mockResolvedValueOnce(row({ credentialId: "c1" }));
      const creds = credsMock();
      const svcBound = new McpClientService(
        repo as never,
        config as never,
        creds as never,
      );
      await expect(svcBound.connect(DEFAULT_ID)).rejects.toMatchObject({
        errorCode: "VALIDATION_FAILED",
      });
      expect(handshake).not.toHaveBeenCalled();
      expect(creds.resolveForSubject).not.toHaveBeenCalled();
    });

    it("凭据代取被拒（无授权/失效）→ 错误传播，握手不发往远端", async () => {
      repo.findOneBy.mockResolvedValueOnce(row({ credentialId: "c1" }));
      const creds = credsMock();
      jest.mocked(creds.resolveForSubject).mockRejectedValueOnce({
        errorCode: "RELATED_RESOURCE_NOT_FOUND",
      });
      const svcBound = new McpClientService(
        repo as never,
        config as never,
        creds as never,
      );
      await expect(
        svcBound.connect(DEFAULT_ID, { subjectKind: "user", subjectId: "1" }),
      ).rejects.toMatchObject({ errorCode: "RELATED_RESOURCE_NOT_FOUND" });
      expect(handshake).not.toHaveBeenCalled();
    });

    it("凭据代取成功：握手带上刷新后的新 Bearer", async () => {
      repo.findOneBy.mockResolvedValueOnce(row({ credentialId: "c1" }));
      const creds = credsMock();
      const svcBound = new McpClientService(
        repo as never,
        config as never,
        creds as never,
      );
      jest.mocked(handshake).mockResolvedValueOnce({ sessionId: "s1" });
      jest.mocked(postJsonRpc).mockResolvedValueOnce({ result: { tools: [] } });
      await svcBound.connect(DEFAULT_ID, {
        subjectKind: "user",
        subjectId: "1",
      });
      expect(creds.resolveForSubject).toHaveBeenCalledWith(
        expect.objectContaining({
          credentialId: "c1",
          subjectKind: "user",
          subjectId: "1",
        }),
      );
      expect(handshake).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ bearerToken: "fresh-access-1" }),
      );
    });
  });

  describe("callAgentTool", () => {
    it("未知 server → NOT_FOUND", async () => {
      repo.findOneBy.mockResolvedValueOnce(null);
      await expect(
        svc.callAgentTool("missing", "search_issues", {}),
      ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_NOT_FOUND" });
    });

    it("已禁用服务器 → DISABLED", async () => {
      repo.findOneBy.mockResolvedValueOnce(row({ enabled: false }));
      await expect(
        svc.callAgentTool(row().id, "search_issues", {}),
      ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_DISABLED" });
    });

    it("入参超 64KB → PAYLOAD_TOO_LARGE（不触达远端）", async () => {
      repo.findOneBy.mockResolvedValueOnce(row());
      const big = { blob: "x".repeat(70_000) };
      await expect(
        svc.callAgentTool(row().id, "search_issues", big),
      ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_PAYLOAD_TOO_LARGE" });
      expect(postJsonRpc).not.toHaveBeenCalled();
    });

    it("缓存未命中先刷新一次；远端无该工具 → TOOL_NOT_FOUND", async () => {
      repo.findOneBy.mockResolvedValueOnce(row({ toolsCache: [] }));
      jest.mocked(handshake).mockResolvedValueOnce({ sessionId: "s1" });
      jest.mocked(postJsonRpc).mockResolvedValueOnce({
        result: {
          tools: [{ name: "other", description: null, inputSchema: {} }],
        },
      });
      await expect(
        svc.callAgentTool(row().id, "search_issues", {}),
      ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_TOOL_NOT_FOUND" });
    });

    it("缓存命中直接调用远端，返回拼接文本与 isError", async () => {
      repo.findOneBy.mockResolvedValueOnce(row());
      jest.mocked(postJsonRpc).mockResolvedValueOnce({
        result: {
          content: [
            { type: "text", text: "found 3 issues" },
            { type: "image", data: "base64" },
          ],
          isError: false,
        },
      });
      const out = await svc.callAgentTool(row().id, "search_issues", {
        q: "a",
      });
      expect(out.isError).toBe(false);
      expect(out.content).toContain("found 3 issues");
      expect(postJsonRpc).toHaveBeenCalledWith(
        row().url,
        expect.any(Object),
        expect.objectContaining({
          method: "tools/call",
          params: { name: "search_issues", arguments: { q: "a" } },
        }),
      );
    });
  });
});
