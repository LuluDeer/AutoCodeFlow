import { ToolBinderService } from "../tool-binder.service";
import { AgentApiClient } from "../agent-api.client";
import { McpClientService } from "../../../mcp-client/mcp-client.service";

/**
 * W3-1 × W3 桥接接线：Agent 调 call_mcp_tool 时必须把服务端真实用户主体传给
 * `callAgentTool`（供凭据绑定服务器代取 OAuth token），模型参数伪造无效。
 */
describe("call_mcp_tool 主体解析与凭据代取接线", () => {
  function harness(opts: {
    session?: { id: string; createdBy: string | null } | null;
    user?: { id: number; username: string } | null;
  }) {
    const api = new AgentApiClient();
    const mcpMock = {
      callAgentTool: jest.fn(async () => ({
        content: "ok",
        isError: false,
        truncated: false,
      })),
    };
    const userRepo = { findOne: jest.fn(async () => opts.user ?? null) };
    const sessionRepo = {
      findOne: jest.fn(async () => opts.session ?? null),
      manager: { getRepository: jest.fn(() => userRepo) },
    };
    const binder: any = Object.create(ToolBinderService.prototype);
    binder.api = api;
    binder.sessionRepo = sessionRepo;
    binder.resolveAdjacent = jest.fn((token: unknown) =>
      token === McpClientService ? mcpMock : null,
    );
    binder.bindMcpClientTools();
    const handler = (api as any).handlers.get("call_mcp_tool") as (
      args: Record<string, unknown>,
      ctx?: Record<string, unknown>,
    ) => Promise<unknown>;
    return { handler, mcpMock, sessionRepo, userRepo };
  }

  it("ctx.actor 存在时直接用 actor.id 作为 user subject", async () => {
    const { handler, mcpMock } = harness({});
    await handler(
      { serverId: "srv-1", toolName: "search", arguments: { q: "hi" } },
      { sessionId: "s1", actor: { id: 42, role: "user" } },
    );
    expect(mcpMock.callAgentTool).toHaveBeenCalledWith(
      "srv-1",
      "search",
      { q: "hi" },
      { subjectKind: "user", subjectId: "42" },
    );
  });

  it("普通运行循环无 ctx.actor 时按 session.createdBy 反查真实 userId", async () => {
    const { handler, mcpMock, userRepo } = harness({
      session: { id: "s2", createdBy: "user:alice" },
      user: { id: 7, username: "alice" },
    });
    // 模型在参数里塞 userId 试图冒充他人，必须忽略。
    await handler(
      { serverId: "srv-1", toolName: "read", arguments: { userId: "999" } },
      { sessionId: "s2" },
    );
    expect(userRepo.findOne).toHaveBeenCalledWith({
      where: { username: "alice" },
    });
    expect(mcpMock.callAgentTool).toHaveBeenCalledWith(
      "srv-1",
      "read",
      { userId: "999" },
      { subjectKind: "user", subjectId: "7" },
    );
  });

  it("系统会话（无 user: 前缀）或找不到用户时不伪造主体（传 undefined 由服务 fail-closed）", async () => {
    const { handler, mcpMock } = harness({
      session: { id: "s3", createdBy: "system:cron" },
    });
    await handler({ serverId: "srv-1", toolName: "t" }, { sessionId: "s3" });
    expect(mcpMock.callAgentTool).toHaveBeenLastCalledWith(
      "srv-1",
      "t",
      {},
      undefined,
    );
  });
});
