import { resolveAliasChain } from "../llm-gateway-alias";
import {
  normalizeRoutingVariants,
  pickRoutingVariant,
  routingHashKey,
} from "../llm-gateway-routing-variants";
import { LlmGatewayRoutingVariantsService } from "../llm-gateway-routing-variants.service";

const ALIAS_MAP = {
  fast: { providerId: "openai", model: "gpt-base" },
};

function makeAliases() {
  return {
    resolve: async (name: string) => resolveAliasChain(ALIAS_MAP, name),
    getAliasesView: async () => ALIAS_MAP,
  };
}

function makeVariantService(rows: Array<Record<string, unknown>>) {
  const variantRepo = {
    find: async () => rows,
    manager: undefined,
  };
  const logRepo = { query: async () => [] };
  return new LlmGatewayRoutingVariantsService(
    variantRepo as never,
    logRepo as never,
    makeAliases() as never,
    null,
  );
}

describe("W17-4 模型路由 A/B 变体（轻量单测）", () => {
  it("稳定哈希键：无粘性键只用 apiKeyId，k: 回退与无粘性同键", () => {
    expect(routingHashKey(7, null)).toBe("7");
    expect(routingHashKey(7, "k:7")).toBe("7");
    expect(routingHashKey(7, "s:abc")).toBe("7:s:abc");
  });

  it("按稳定哈希桶选变体：同键稳定同变体，0 权重跳过", () => {
    const rows = [
      { model: "gpt-a", weight: 30, enabled: true },
      { model: "gpt-b", weight: 70, enabled: true },
      { model: "gpt-zero", weight: 0, enabled: true },
    ];
    const first = pickRoutingVariant(rows, routingHashKey(7, "s:abc"));
    const second = pickRoutingVariant(rows, routingHashKey(7, "s:abc"));
    expect(first).toEqual(second);
    expect(first.reason).toBe("weighted");
    expect(["gpt-a", "gpt-b"]).toContain(first.variant);
  });

  it("唯一可用变体 → single；全禁用 / 0 权重 → fallback（回落原 alias）", async () => {
    const single = await makeVariantService([
      { model: "gpt-only", weight: 100, enabled: true },
    ]).resolveRequest("fast", 7, null);
    expect(single).toMatchObject({
      providerId: "openai",
      model: "gpt-only",
      routingVariant: "gpt-only",
      routingReason: "single",
    });

    const fallback = await makeVariantService([
      { model: "gpt-off", weight: 50, enabled: false },
    ]).resolveRequest("fast", 7, null);
    expect(fallback).toMatchObject({
      providerId: "openai",
      model: "gpt-base",
      routingVariant: null,
      routingReason: "fallback",
    });
  });

  it("非别名请求 → explicit；无变体配置的 alias → single", async () => {
    const explicit = await makeVariantService([]).resolveRequest(
      "gpt-plain",
      7,
      null,
    );
    expect(explicit).toMatchObject({
      model: "gpt-plain",
      routingVariant: null,
      routingReason: "explicit",
    });
    const single = await makeVariantService([]).resolveRequest("fast", 7, null);
    expect(single).toMatchObject({
      model: "gpt-base",
      routingVariant: null,
      routingReason: "single",
    });
  });

  it("权重和 >100 / 重复 model / 越界 → MODEL_ROUTING_INVALID_VARIANTS 400", () => {
    const capture = (fn: () => unknown): unknown => {
      try {
        fn();
        return null;
      } catch (err) {
        return err;
      }
    };
    expect(
      capture(() =>
        normalizeRoutingVariants([
          { model: "a", weight: 60 },
          { model: "b", weight: 50 },
        ]),
      ),
    ).toMatchObject({ errorCode: "MODEL_ROUTING_INVALID_VARIANTS" });
    expect(
      capture(() =>
        normalizeRoutingVariants([
          { model: "a", weight: 10 },
          { model: "a", weight: 10 },
        ]),
      ),
    ).toMatchObject({ errorCode: "MODEL_ROUTING_INVALID_VARIANTS" });
    expect(
      capture(() => normalizeRoutingVariants([{ model: "a", weight: 101 }])),
    ).toMatchObject({ errorCode: "MODEL_ROUTING_INVALID_VARIANTS" });
    expect(
      normalizeRoutingVariants([
        { model: " a ", weight: 0 },
        { model: "b", weight: 100, enabled: false },
      ]),
    ).toEqual([
      { model: "a", weight: 0, enabled: true },
      { model: "b", weight: 100, enabled: false },
    ]);
  });
});
