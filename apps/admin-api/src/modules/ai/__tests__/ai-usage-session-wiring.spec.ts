import { AiService, type MultimodalRequest } from "../ai.service";

/**
 * W38-4（r74 P1-1）：AI 调用会话键接线（单测 / 内存替身）。
 *
 * 只证明 `chatMultimodal` / `chatMultimodalStream` 把 `req.sessionId` 原样
 * 带进配额上下文与结算台账元数据（真正的落库由 ai-quota.service.spec 验，
 * 真 PG 未在本 spec 覆盖）。路由解析与网络调用用内存替身绕过。
 */

const SESSION_ID = "00000000-0000-4000-8000-0000000000aa";
const ROUTE = {
  purpose: "agent",
  provider: "p1",
  model: "m1",
  baseUrl: "https://example.com/v1",
  apiKey: "test-key",
  maxTokens: 128,
  timeoutMs: 1000,
  transport: "openai",
  supportsVideo: false,
  notes: [],
};

function makeHarness() {
  const quota = {
    preflight: jest.fn(async () => null),
    settleSuccess: jest.fn(async () => undefined),
    settleFailure: jest.fn(async () => undefined),
  };
  const service = new AiService(
    { get: jest.fn() } as never,
    { findOne: jest.fn(async () => null) } as never,
    undefined,
    undefined,
    quota as never,
  );
  (service as unknown as { routeFor: unknown }).routeFor = jest.fn(
    async () => ({ status: "ok", route: ROUTE }),
  );
  return { service, quota };
}

const REQUEST: MultimodalRequest = {
  messages: [{ role: "user", content: "你好" }],
  sessionId: SESSION_ID,
};

describe("AiService sessionId 接线（W38-4）", () => {
  it("chatMultimodal：preflight 带 sessionId → 成功结算 meta 也带", async () => {
    const { service, quota } = makeHarness();
    (service as unknown as { callCompatible: unknown }).callCompatible =
      jest.fn(async () => ({
        content: "ok",
        usage: { tokensIn: 3, tokensOut: 4 },
        model: "m1",
        provider: "p1",
      }));

    await service.chatMultimodal(REQUEST);

    expect(quota.preflight).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION_ID }),
    );
    expect(quota.settleSuccess).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ tokensIn: 3, tokensOut: 4 }),
      expect.objectContaining({ sessionId: SESSION_ID }),
    );
  });

  it("chatMultimodal：失败结算 meta 同样带 sessionId", async () => {
    const { service, quota } = makeHarness();
    (service as unknown as { callCompatible: unknown }).callCompatible =
      jest.fn(async () => {
        throw new Error("boom");
      });

    await expect(service.chatMultimodal(REQUEST)).rejects.toThrow("boom");
    expect(quota.settleFailure).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ sessionId: SESSION_ID }),
    );
  });

  it("chatMultimodalStream：preflight 与成功结算也带 sessionId", async () => {
    const { service, quota } = makeHarness();
    (service as unknown as { openStream: unknown }).openStream = jest.fn(
      async () => ({
        content: "ok",
        usage: { tokensIn: 2, tokensOut: 5 },
        model: "m1",
        provider: "p1",
      }),
    );

    await service.chatMultimodalStream(REQUEST, {});

    expect(quota.preflight).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION_ID }),
    );
    expect(quota.settleSuccess).toHaveBeenCalledWith(
      null,
      expect.anything(),
      expect.objectContaining({ sessionId: SESSION_ID }),
    );
  });

  it("没有 sessionId 的调用：仍按 null 记，不编造归属键", async () => {
    const { service, quota } = makeHarness();
    (service as unknown as { callCompatible: unknown }).callCompatible =
      jest.fn(async () => ({
        content: "ok",
        usage: { tokensIn: 1, tokensOut: 1 },
        model: "m1",
        provider: "p1",
      }));

    await service.chatMultimodal({
      messages: [{ role: "user", content: "x" }],
    });
    expect(quota.preflight).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: null }),
    );
  });
});
