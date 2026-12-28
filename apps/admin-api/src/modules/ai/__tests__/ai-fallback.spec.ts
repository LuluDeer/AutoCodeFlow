/**
 * R40-S12：备选链纯函数层单测（归一 / 候选顺序 / 错误归类）。
 *
 * 不碰网络、不碰 Redis；钉住「一改就会悄悄错」的归一与顺序语义。
 */
import {
  describeErrorKind,
  fallbackConfigKey,
  MAX_FALLBACKS,
  parseFallbackConfig,
  planCandidates,
} from "../ai-fallback";

describe("parseFallbackConfig", () => {
  it("空 / 脏 JSON → 空数组（fail-open，不整链失效）", () => {
    expect(parseFallbackConfig("")).toEqual([]);
    expect(parseFallbackConfig(null)).toEqual([]);
    expect(parseFallbackConfig("not-json")).toEqual([]);
    expect(parseFallbackConfig("{oops")).toEqual([]);
  });

  it("兼容 { fallbacks: [...] } 与裸数组两种持久化形态", () => {
    const fromObject = parseFallbackConfig(
      JSON.stringify({ fallbacks: [{ provider: "Qwen", model: "m1" }] }),
    );
    expect(fromObject).toEqual([
      { provider: "qwen", model: "m1", enabled: true },
    ]);

    const fromArray = parseFallbackConfig(
      JSON.stringify([{ provider: "openai", enabled: false }]),
    );
    expect(fromArray).toEqual([{ provider: "openai", enabled: false }]);
  });

  it("丢弃缺 provider / 非法条目，按序去重并截断到上限", () => {
    const raw = JSON.stringify({
      fallbacks: [
        { provider: " b1 " },
        { provider: "B1", model: "dup" }, // 同 id 去重
        { provider: "b2", enabled: false },
        { model: "no-provider" },
        { provider: "b3" },
        { provider: "b4" },
        { provider: "b5" },
        { provider: "b6" }, // 超上限截断
      ],
    });
    const parsed = parseFallbackConfig(raw);
    expect(parsed).toHaveLength(MAX_FALLBACKS);
    expect(parsed.map((e) => e.provider)).toEqual([
      "b1",
      "b2",
      "b3",
      "b4",
      "b5",
    ]);
    expect(parsed[1].enabled).toBe(false);
  });
});

describe("planCandidates", () => {
  const primary = { provider: "main", model: "main-model" };
  const fallbacks = [
    { provider: "b1", model: "b1-model", enabled: true },
    { provider: "b2", enabled: true },
    { provider: "b3", enabled: false },
  ];

  it("主用未冷却 → 主用第一，备选按配置顺序，禁用条目剔除", () => {
    const plans = planCandidates(primary, "main", fallbacks, new Set());
    expect(plans.map((p) => [p.source, p.override.provider])).toEqual([
      ["primary", "main"],
      ["fallback", "b1"],
      ["fallback", "b2"],
    ]);
  });

  it("冷却中的备选不进主链；主用冷却时推迟到末尾作为最后兜底", () => {
    const cooled = new Set(["main", "b1"]);
    const plans = planCandidates(primary, "main", fallbacks, cooled);
    expect(plans.map((p) => [p.source, p.override.provider])).toEqual([
      ["fallback", "b2"],
      ["primary", "main"],
    ]);
  });

  it("备选 model 透传到 override", () => {
    const plans = planCandidates(primary, "main", fallbacks, new Set());
    expect(plans[1].override.model).toBe("b1-model");
  });
});

describe("describeErrorKind", () => {
  it("优先 HTTP 状态码 → http_429 / http_500", () => {
    expect(describeErrorKind({ response: { status: 429 } })).toBe("http_429");
    expect(describeErrorKind({ response: { status: 500 } })).toBe("http_500");
  });

  it("其次 Node 错误码，再退文案关键词", () => {
    expect(describeErrorKind({ code: "ECONNRESET" })).toBe("ECONNRESET");
    expect(describeErrorKind(new Error("socket hang up"))).toBe("network");
    expect(describeErrorKind(new Error("timeout at 5s"))).toBe("timeout");
    expect(describeErrorKind(null)).toBe("unknown");
  });
});

describe("fallbackConfigKey", () => {
  it("用途 → 配置键", () => {
    expect(fallbackConfigKey("agent")).toBe("ai.fallbacks.agent");
    expect(fallbackConfigKey("video")).toBe("ai.fallbacks.video");
  });
});
