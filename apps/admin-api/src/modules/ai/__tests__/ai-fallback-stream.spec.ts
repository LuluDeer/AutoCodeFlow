/**
 * W3-2：流式候选链 chainStream 单测。
 *
 * 核心安全语义：只在尚未产出任何 chunk 之前允许切下一家；已产出后失败只记账并
 * 上抛，严禁静默换 provider 重发（重复 token / 错乱工具调用）。
 */
import { AiFallbackService } from "../ai-fallback.service";
import { markNonSwitchable } from "../ai-fallback";
import type { ResolvedRoute, RouteOverride } from "../ai-route";

function makeRoute(provider: string, model = "m1"): ResolvedRoute {
  return {
    purpose: "agent",
    provider,
    model,
    baseUrl: "https://example.com/v1",
    apiKey: "sk-x",
    maxTokens: 4_096,
    timeoutMs: 60_000,
    transport: "openai",
    supportsVideo: false,
    notes: [],
  };
}

function makeHealthFake() {
  const cooled = new Set<string>();
  const failures = new Map<string, number>();
  return {
    cooled,
    failures,
    async cooledDownIds(ids: readonly string[]): Promise<Set<string>> {
      return new Set(ids.filter((id) => cooled.has(id)));
    },
    async recordFailure(id: string): Promise<void> {
      failures.set(id, (failures.get(id) ?? 0) + 1);
      cooled.add(id);
    },
    async recordSuccess(id: string): Promise<void> {
      cooled.delete(id);
    },
    async snapshot() {
      return [];
    },
  };
}

function makeService(store: Record<string, string>) {
  const systemConfig = {
    findOne: jest.fn(async (key: string) =>
      key in store ? { value: store[key] } : null,
    ),
    upsert: jest.fn(),
  };
  const health = makeHealthFake();
  const service = new AiFallbackService(
    systemConfig as never,
    health as never,
    undefined,
  );
  return { service, health };
}

const axios500 = { response: { status: 500 } };
const axios400 = { response: { status: 400 } };

describe("AiFallbackService.chainStream", () => {
  it("首块前 retryable 失败 → 切下一家成功（invoke 两次）", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({ fallbacks: [{ provider: "b1" }] }),
    };
    const { service, health } = makeService(store);
    const routes = { main: makeRoute("main"), b1: makeRoute("b1") };
    const resolve = async (override: RouteOverride) =>
      routes[override.provider] ?? null;

    const invoke = jest
      .fn()
      .mockRejectedValueOnce(axios500)
      .mockResolvedValueOnce({ result: { content: "ok b1" }, produced: true });

    const res = await service.chainStream(
      { purpose: "agent", primaryRoute: routes.main, resolve },
      invoke,
    );

    expect(res).toEqual({ content: "ok b1" });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[0][0].provider).toBe("main");
    expect(invoke.mock.calls[1][0].provider).toBe("b1");
    expect(health.cooled.has("main")).toBe(true);
    expect(health.cooled.has("b1")).toBe(false);
  });

  it("首块后失败（nonSwitchable）→ 不切候选，原样上抛，invoke 只调一次", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({ fallbacks: [{ provider: "b1" }] }),
    };
    const { service } = makeService(store);
    const routes = { main: makeRoute("main"), b1: makeRoute("b1") };
    const resolve = async (override: RouteOverride) =>
      routes[override.provider] ?? null;

    const postChunkErr = markNonSwitchable(new Error("stream broke mid-way"));
    const invoke = jest.fn().mockRejectedValueOnce(postChunkErr);

    await expect(
      service.chainStream(
        { purpose: "agent", primaryRoute: routes.main, resolve },
        invoke,
      ),
    ).rejects.toBe(postChunkErr);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][0].provider).toBe("main");
  });

  it("确定性 400 错误 → 不换端点，原样上抛", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({ fallbacks: [{ provider: "b1" }] }),
    };
    const { service } = makeService(store);
    const routes = { main: makeRoute("main"), b1: makeRoute("b1") };
    const resolve = async (override: RouteOverride) =>
      routes[override.provider] ?? null;
    const invoke = jest.fn().mockRejectedValueOnce(axios400);

    await expect(
      service.chainStream(
        { purpose: "agent", primaryRoute: routes.main, resolve },
        invoke,
      ),
    ).rejects.toBe(axios400);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
