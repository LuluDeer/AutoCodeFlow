/**
 * R40-S12：AiFallbackService 编排 + 保存校验单测。
 *
 * 替身边界：
 *  · SystemConfigService 用内存 store（findOne/upsert）；
 *  · 冷却记账用 fake（不连真实 Redis），覆盖「失败进冷却 / 成功清冷却 / 跳过冷却项」；
 *  · 路由解析与 axios 调用都是注入回调——本 spec 不打真实网络、不打真实模型。
 */
import { AiFallbackService } from "../ai-fallback.service";
import type { ResolvedRoute, RouteOverride } from "../ai-route";
import type { AiProviderEntry } from "../ai-providers";

interface StubConfig {
  findOne: jest.Mock;
  upsert: jest.Mock;
}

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
  const systemConfig: StubConfig = {
    findOne: jest.fn(async (key: string) =>
      key in store ? { value: store[key] } : null,
    ),
    upsert: jest.fn(async (dto: { key: string; value: string }) => {
      store[dto.key] = dto.value;
    }),
  };
  const health = makeHealthFake();
  const service = new AiFallbackService(
    systemConfig as never,
    health as never,
    undefined,
  );
  return { service, systemConfig, health };
}

const axios429 = { response: { status: 429 } };
const axios400 = { response: { status: 400 } };

describe("AiFallbackService.chainNonFallback", () => {
  it("主用 429（retryable）→ 按序调用第一备选成功，失败记冷却 / 成功清冷却", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({
        fallbacks: [{ provider: "b1" }, { provider: "b2" }],
      }),
    };
    const { service, health } = makeService(store);
    const routes: Record<string, ResolvedRoute> = {
      main: makeRoute("main"),
      b1: makeRoute("b1"),
      b2: makeRoute("b2"),
    };
    const resolve = async (override: RouteOverride) =>
      routes[override.provider] ?? null;
    const invoke = jest
      .fn()
      .mockRejectedValueOnce(axios429)
      .mockResolvedValueOnce({ content: "ok from b1" });

    const res = await service.chainNonFallback({
      purpose: "agent",
      primaryRoute: routes.main,
      resolve,
      invoke,
    });

    expect(res).toEqual({ content: "ok from b1" });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[0][0].provider).toBe("main");
    expect(invoke.mock.calls[1][0].provider).toBe("b1");
    expect(health.cooled.has("main")).toBe(true);
    expect(health.failures.get("main")).toBe(1);
    expect(health.cooled.has("b1")).toBe(false);
  });

  it("400 确定性错误不换端点，原样上抛", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({ fallbacks: [{ provider: "b1" }] }),
    };
    const { service } = makeService(store);
    const routes = { main: makeRoute("main"), b1: makeRoute("b1") };
    const resolve = async (override: RouteOverride) =>
      routes[override.provider] ?? null;
    const invoke = jest.fn().mockRejectedValue(axios400);

    await expect(
      service.chainNonFallback({
        purpose: "agent",
        primaryRoute: routes.main,
        resolve,
        invoke,
      }),
    ).rejects.toMatchObject({ response: { status: 400 } });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("配置空数组 + 主用成功：不触发备选，只调主用", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({ fallbacks: [] }),
    };
    const { service } = makeService(store);
    const routes = { main: makeRoute("main") };
    const resolve = async () => null;
    const invoke = jest.fn().mockResolvedValue({ content: "ok" });

    const res = await service.chainNonFallback({
      purpose: "agent",
      primaryRoute: routes.main,
      resolve,
      invoke,
    });
    expect(res).toEqual({ content: "ok" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][0].provider).toBe("main");
  });

  it("主用在冷却中 → 跳过主用，首攻备选；冷却项不进主链", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({ fallbacks: [{ provider: "b1" }] }),
    };
    const { service, health } = makeService(store);
    health.cooled.add("main"); // 上一轮失败已进冷却
    const routes = { main: makeRoute("main"), b1: makeRoute("b1") };
    const resolve = async (override: RouteOverride) =>
      routes[override.provider] ?? null;
    const invoke = jest.fn().mockResolvedValue({ content: "ok from b1" });

    const res = await service.chainNonFallback({
      purpose: "agent",
      primaryRoute: routes.main,
      resolve,
      invoke,
    });
    expect(res).toEqual({ content: "ok from b1" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][0].provider).toBe("b1");
  });

  it("非法（被过滤）备选解析为 null 时跳过，继续尝试下一备选", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({
        fallbacks: [{ provider: "denied" }, { provider: "b2" }],
      }),
    };
    const { service } = makeService(store);
    const routes = { main: makeRoute("main"), b2: makeRoute("b2") };
    const resolve = async (override: RouteOverride) =>
      routes[override.provider] ?? null;
    const invoke = jest
      .fn()
      .mockRejectedValueOnce(axios429)
      .mockResolvedValueOnce({ content: "ok from b2" });

    const res = await service.chainNonFallback({
      purpose: "agent",
      primaryRoute: routes.main,
      resolve,
      invoke,
    });
    expect(res).toEqual({ content: "ok from b2" });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][0].provider).toBe("b2");
  });

  it("全部候选 retryable 失败 → 上抛最后一个错误", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({ fallbacks: [{ provider: "b1" }] }),
    };
    const { service } = makeService(store);
    const routes = { main: makeRoute("main"), b1: makeRoute("b1") };
    const resolve = async (override: RouteOverride) =>
      routes[override.provider] ?? null;
    const invoke = jest
      .fn()
      .mockRejectedValueOnce(axios429)
      .mockRejectedValueOnce({ response: { status: 503 } });

    await expect(
      service.chainNonFallback({
        purpose: "agent",
        primaryRoute: routes.main,
        resolve,
        invoke,
      }),
    ).rejects.toMatchObject({ response: { status: 503 } });
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});

describe("AiFallbackService.saveFallbacks", () => {
  const registry: AiProviderEntry[] = [
    {
      id: "b1",
      label: "B1",
      transport: "openai",
      baseUrl: "https://x/v1",
      model: "b1-model",
      maxTokens: 4_096,
      timeoutMs: 60_000,
      supportsVideo: false,
      enabled: true,
    },
  ];

  it("拒绝保存注册表内不存在的 provider（AI_FALLBACK_INVALID_PROVIDER）", async () => {
    const store: Record<string, string> = {
      "ai.providers": JSON.stringify(registry),
    };
    const { service } = makeService(store);
    await expect(
      service.saveFallbacks("agent", [{ provider: "ghost" }]),
    ).rejects.toMatchObject({ errorCode: "AI_FALLBACK_INVALID_PROVIDER" });
  });

  it("合法条目归一落库：provider 小写化、可选 model、默认 enabled", async () => {
    const store: Record<string, string> = {
      "ai.providers": JSON.stringify(registry),
    };
    const { service, systemConfig } = makeService(store);
    const normalized = await service.saveFallbacks("agent", [
      { provider: " B1 ", model: "b1-v2" },
    ]);
    expect(normalized).toEqual([
      { provider: "b1", model: "b1-v2", enabled: true },
    ]);
    expect(systemConfig.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ key: "ai.fallbacks.agent" }),
    );
    const persisted = JSON.parse(store["ai.fallbacks.agent"]);
    expect(persisted.fallbacks).toEqual(normalized);
  });

  it("空数组可一键清空（落库空备选）", async () => {
    const store: Record<string, string> = {
      "ai.providers": JSON.stringify(registry),
    };
    const { service } = makeService(store);
    const normalized = await service.saveFallbacks("agent", []);
    expect(normalized).toEqual([]);
    expect(JSON.parse(store["ai.fallbacks.agent"]).fallbacks).toEqual([]);
  });
});
