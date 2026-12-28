import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import axios, { AxiosError, AxiosHeaders } from "axios";
import { McpClientServer } from "../entities/mcp-client-server.entity";
import {
  MCP_CONNECT_TIMEOUT_MS,
  MCP_DEFAULT_TIMEOUT_MS,
  MCP_MAX_LIST_PAGES,
  MCP_MAX_TIMEOUT_MS,
  MCP_PROTOCOL_VERSION,
} from "../mcp-client.constants";
import { McpClientService } from "../mcp-client.service";
import { type McpRequest, postJsonRpc } from "../mcp-client.transport";

jest.mock("../mcp-client.ssrf.util", () => ({
  validateMcpServerUrl: async (url: string) => new URL(url),
}));

const url = "https://tools.example.test/mcp";
const post = jest.spyOn(axios, "post");
const list = (options: Partial<McpRequest> = {}) =>
  postJsonRpc(url, {}, { method: "tools/list", ...options });
const protocolError = "MCP_CLIENT_PROTOCOL_ERROR";

function reply(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  post.mockResolvedValueOnce({ status, data, headers });
}

beforeEach(() => {
  post.mockReset();
});
afterAll(() => jest.restoreAllMocks());

describe("postJsonRpc", () => {
  it("SSE 选中当前请求的帧，忽略心跳、其他请求和结束标记", async () => {
    post.mockImplementationOnce(async (_, body) => {
      if (!body || typeof body !== "object" || !("id" in body))
        throw new Error("missing id");
      const data = [
        ": ping",
        "data:",
        "data: pending",
        "data: null",
        "data: []",
        `data: ${JSON.stringify({ id: body.id, result: "matched" })}`,
        'data: {"id":-1,"result":"other"}',
        "data: [DONE]",
      ].join("\r\n");
      return { data, status: 200, headers: { "mcp-session-id": "new" } };
    });
    const headers = {
      staticHeaders: { "x-client": "demo" },
      bearerToken: "sample",
    };
    const response = postJsonRpc(url, headers, {
      method: "tools/list",
      sessionId: "old",
      timeoutMs: MCP_MAX_TIMEOUT_MS + 1,
    });
    await expect(response).resolves.toEqual({
      result: "matched",
      sessionId: "new",
    });
    const config = post.mock.calls[0][2];
    expect(config?.validateStatus?.(400)).toBe(true);
    expect(config).toMatchObject({
      timeout: MCP_MAX_TIMEOUT_MS,
      headers: {
        "Mcp-Session-Id": "old",
        "x-client": "demo",
        Authorization: "Bearer sample",
      },
    });
  });

  it("无匹配 id 则取最后一个有效对象，沿用请求会话", async () => {
    reply('data: {"result":1}\ndata: {"result":2}\ndata: false');
    const response = list({ sessionId: "s1", timeoutMs: 1 });
    await expect(response).resolves.toEqual({ result: 2, sessionId: "s1" });
    expect(post.mock.calls[0][2]?.timeout).toBe(MCP_CONNECT_TIMEOUT_MS);
  });

  it.each([null, undefined, "   ", 42, "[1,2]", "data: not-json"])(
    "无有效响应 %j",
    async (data) => {
      reply(data);
      await expect(list()).rejects.toMatchObject({
        errorCode: protocolError,
        params: { message: "empty JSON-RPC response" },
      });
    },
  );

  it.each([
    [400, { result: "ignored" }, "HTTP 400"],
    [200, { error: { code: -1, message: "bad parameters" } }, "bad parameters"],
    [200, '{"error":{"code":-32601}}', "error -32601"],
  ] as const)(
    "按 HTTP 状态和 RPC 错误归类 %i %j",
    async (status, data, message) => {
      reply(data, status);
      await expect(list()).rejects.toMatchObject({
        errorCode: protocolError,
        params: { message },
      });
    },
  );

  const unavailable = new AxiosError("busy", "ERR_BAD_RESPONSE");
  unavailable.response = {
    status: 503,
    statusText: "Unavailable",
    headers: {},
    data: "",
    config: { headers: new AxiosHeaders() },
  };
  it.each([
    [new AxiosError("slow", "ECONNABORTED"), "MCP_CLIENT_TIMEOUT", "slow"],
    [new AxiosError("late", "ETIMEDOUT"), "MCP_CLIENT_TIMEOUT", "late"],
    [unavailable, protocolError, "HTTP 503: busy"],
    [new AxiosError("offline"), "MCP_CLIENT_UNREACHABLE", "offline"],
    [new Error("closed"), "MCP_CLIENT_UNREACHABLE", "closed"],
    ["disconnected", "MCP_CLIENT_UNREACHABLE", "disconnected"],
  ] as const)("传输失败 %s → %s", async (error, errorCode, message) => {
    post.mockRejectedValueOnce(error);
    await expect(list()).rejects.toMatchObject({
      errorCode,
      params: { message },
    });
  });
});

it("握手后容忍空通知响应，按游标分页至上限，仅缓存有效工具", async () => {
  const row = Object.assign(new McpClientServer(), { id: "demo", url });
  const save = jest.fn(async (server: McpClientServer) => server);
  const module = await Test.createTestingModule({
    providers: [
      McpClientService,
      {
        provide: getRepositoryToken(McpClientServer),
        useValue: { findOneBy: async () => row, save },
      },
    ],
  }).compile();
  reply('{"result":{}}', 200, { "mcp-session-id": "s1" });
  reply("", 202);
  const tools = Array.from({ length: MCP_MAX_LIST_PAGES }, (_, i) => {
    const tool = { name: `tool-${i}`, description: null, inputSchema: {} };
    const result = { tools: [null, [], {}, tool], nextCursor: `page-${i + 1}` };
    reply(JSON.stringify({ result }));
    return tool;
  });
  const result = await module.get(McpClientService).connect(row.id);
  expect(result).toMatchObject({ ok: true, tools, toolCount: tools.length });
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ status: "connected", toolsCache: tools }),
  );
  const [init, notification, ...pages] = post.mock.calls;
  expect(init[1]).toMatchObject({
    method: "initialize",
    params: { protocolVersion: MCP_PROTOCOL_VERSION },
  });
  expect(init[2]?.timeout).toBe(MCP_DEFAULT_TIMEOUT_MS);
  expect(notification[1]).toMatchObject({
    method: "notifications/initialized",
  });
  expect(notification[2]?.timeout).toBe(MCP_CONNECT_TIMEOUT_MS);
  expect(pages).toHaveLength(MCP_MAX_LIST_PAGES);
  pages.forEach(([, body, config], i) => {
    expect(body).toMatchObject({
      method: "tools/list",
      params: i ? { cursor: `page-${i}` } : {},
    });
    expect(config?.headers?.["Mcp-Session-Id"]).toBe("s1");
  });
  await module.close();
});
