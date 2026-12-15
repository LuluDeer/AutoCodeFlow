import {
  DEFAULT_NODE_USAGE_PRICING,
  NODE_USAGE_PRICING_ENV,
  UNKNOWN_NODE_USAGE,
  decideNodeBudgetSettlement,
  hasNodeUsageFacts,
  nodeUsageRuUnits,
  parseNodeUsageFacts,
  pricingCoefUnits,
  resolveNodeUsagePricing,
  type NodeUsageFacts,
  type NodeUsagePricing,
} from "../node-usage-budget.util";

/**
 * P4-D 结算口径单测（AGENTS §4.4 第 2 级：纯函数，无 IO）。
 *
 * 钉死四件事：① 线性定价的**定点**算术（4 位小数、只在总和上 half-up 一次）；
 * ② 边界（0 / 负数 / 超大 / 非法字符串）的确定行为；③ clamp 到节点上限且永不
 * 超结；④ 无用量事实的 fail-safe 退化可被识别（`degraded/reason`）。
 */
const NO_PRICE: NodeUsagePricing = {
  ruPerStep: "0.05",
  ruPer1kTokens: "0.02",
  ruPerMinute: "0.01",
};

function facts(patch: Partial<NodeUsageFacts>): NodeUsageFacts {
  return { ...UNKNOWN_NODE_USAGE, ...patch };
}

describe("node-usage-budget · 定价解析", () => {
  it("缺省系数是确定性常量（0.05/0.02/0.01），不依赖时钟或随机", () => {
    expect(DEFAULT_NODE_USAGE_PRICING).toEqual({
      ruPerStep: "0.05",
      ruPer1kTokens: "0.02",
      ruPerMinute: "0.01",
    });
    // 没有任何覆盖 ⇒ 回退默认值
    expect(resolveNodeUsagePricing(() => undefined)).toEqual(
      DEFAULT_NODE_USAGE_PRICING,
    );
  });

  it("env/ConfigService 覆盖生效，且逐键回退（非法值不污染其他键）", () => {
    const env: Record<string, string | undefined> = {
      [NODE_USAGE_PRICING_ENV.ruPerStep]: "1.5",
      [NODE_USAGE_PRICING_ENV.ruPer1kTokens]: "abc",
      [NODE_USAGE_PRICING_ENV.ruPerMinute]: "-3",
    };
    expect(resolveNodeUsagePricing((key) => env[key])).toEqual({
      ruPerStep: "1.5000",
      ruPer1kTokens: DEFAULT_NODE_USAGE_PRICING.ruPer1kTokens,
      ruPerMinute: DEFAULT_NODE_USAGE_PRICING.ruPerMinute,
    });
  });

  it("系数解析：0 / 负数 / 超 4 位小数 / 科学计数法一律非法", () => {
    expect(pricingCoefUnits("0.05")).toBe(500n);
    expect(pricingCoefUnits("0")).toBeNull();
    expect(pricingCoefUnits("0.0000")).toBeNull();
    expect(pricingCoefUnits("-1")).toBeNull();
    expect(pricingCoefUnits("0.00005")).toBeNull();
    expect(pricingCoefUnits("1e-3")).toBeNull();
    expect(pricingCoefUnits("NaN")).toBeNull();
    expect(pricingCoefUnits(undefined)).toBeNull();
    expect(pricingCoefUnits(0.25)).toBe(2500n);
  });
});

describe("node-usage-budget · 用量事实解析", () => {
  it("整行缺失 ⇒ 全未知（走 fail-safe，不臆造 0）", () => {
    expect(parseNodeUsageFacts(null)).toEqual(UNKNOWN_NODE_USAGE);
    expect(hasNodeUsageFacts(parseNodeUsageFacts(undefined))).toBe(false);
  });

  it("NULL 计数列是「没记」，不算 0；有值的列按值", () => {
    const parsed = parseNodeUsageFacts({
      totalSteps: 7,
      totalTokensIn: null,
      totalTokensOut: "300",
      totalToolCalls: undefined,
      startedAt: null,
      finishedAt: null,
    });
    expect(parsed).toEqual({
      steps: 7,
      tokensIn: null,
      tokensOut: 300,
      toolCalls: null,
      wallclockMs: null,
    });
    expect(hasNodeUsageFacts(parsed)).toBe(true);
  });

  it("负数 / 小数 / 垃圾字符串 ⇒ null；墙钟要求两端可解析且 end>=start", () => {
    expect(parseNodeUsageFacts({ totalSteps: -1 }).steps).toBeNull();
    expect(parseNodeUsageFacts({ totalSteps: 1.5 }).steps).toBeNull();
    expect(parseNodeUsageFacts({ totalSteps: "12.5" }).steps).toBeNull();
    expect(parseNodeUsageFacts({ totalSteps: "1e3" }).steps).toBeNull();
    expect(
      parseNodeUsageFacts({
        startedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2025-01-01T00:00:00.000Z",
      }).wallclockMs,
    ).toBeNull();
    expect(
      parseNodeUsageFacts({
        startedAt: new Date("2026-01-01T00:00:00.000Z"),
        finishedAt: new Date("2026-01-01T00:01:30.000Z"),
      }).wallclockMs,
    ).toBe(90_000);
  });
});

describe("node-usage-budget · 定点换算", () => {
  it("0 用量 ⇒ 0 单位（不是满额）", () => {
    expect(
      nodeUsageRuUnits(
        facts({ steps: 0, tokensIn: 0, tokensOut: 0, wallclockMs: 0 }),
        NO_PRICE,
      ),
    ).toBe(0n);
  });

  it("1 步 = 0.05 RU；1000 token = 0.02 RU；60000ms = 0.01 RU", () => {
    expect(nodeUsageRuUnits(facts({ steps: 1 }), NO_PRICE)).toBe(500n);
    expect(
      nodeUsageRuUnits(facts({ tokensIn: 500, tokensOut: 500 }), NO_PRICE),
    ).toBe(200n);
    expect(nodeUsageRuUnits(facts({ wallclockMs: 60_000 }), NO_PRICE)).toBe(
      100n,
    );
  });

  it("三项相加只在总和上 half-up 一次（0.00005 进位）", () => {
    // token 项 25 token ⇒ 0.0005 RU = 5 单位（精确）
    expect(nodeUsageRuUnits(facts({ tokensIn: 25 }), NO_PRICE)).toBe(5n);
    // 1 token ⇒ 0.00002 RU = 0.2 单位 ⇒ 0
    expect(nodeUsageRuUnits(facts({ tokensIn: 1 }), NO_PRICE)).toBe(0n);
    // 2.5 单位：25 token × 0.02/1000 = 0.0005 RU 再加 1 步的一半…用系数直接构造
    // 0.0001 RU/步 × 1 步 + 100 token × 0.02/1000(=0.002) ⇒ 21 单位（20 + 1）
    expect(
      nodeUsageRuUnits(facts({ steps: 1, tokensIn: 100 }), {
        ...NO_PRICE,
        ruPerStep: "0.0001",
      }),
    ).toBe(21n);
  });

  it("负数计数被夹到 0（解析层已 null，这里再兜一次）", () => {
    expect(
      nodeUsageRuUnits(
        facts({ steps: -5, tokensIn: -100, wallclockMs: -1 }),
        NO_PRICE,
      ),
    ).toBe(0n);
  });

  it("超大输入饱和到 numeric(18,4) 上限而不抛错、不溢出", () => {
    const huge = nodeUsageRuUnits(
      facts({
        steps: 9e15,
        tokensIn: 9e15,
        tokensOut: 9e15,
        wallclockMs: 9e15,
      }),
      { ...NO_PRICE, ruPerStep: "1000000.0000" },
    );
    expect(huge).toBe(10_000_000_000_000_000n); // 1e12 RU × 1e4
  });
});

describe("node-usage-budget · clamp 与 fail-safe", () => {
  it("用量 < 上限 ⇒ 结算 = 换算值，余量 release，reserved 归零", () => {
    const decision = decideNodeBudgetSettlement({
      capRu: "5.0000",
      reservedRu: "5.0000",
      facts: facts({ steps: 2, tokensIn: 1000, wallclockMs: 60_000 }),
      pricing: NO_PRICE,
    });
    // 2×0.05 + 1×0.02 + 0.01 = 0.13
    expect(decision).toMatchObject({
      settleRu: "0.1300",
      releaseRu: "4.8700",
      usageRu: "0.1300",
      degraded: false,
      reason: null,
    });
    expect(decision!.settleUnits + decision!.releaseUnits).toBe(50_000n);
  });

  it("用量 > 上限 ⇒ clamp 到上限、release = 0（永不超结）", () => {
    const decision = decideNodeBudgetSettlement({
      capRu: "5.0000",
      reservedRu: "5.0000",
      facts: facts({ steps: 1000 }),
      pricing: NO_PRICE,
    });
    expect(decision).toMatchObject({
      settleRu: "5.0000",
      releaseRu: "0.0000",
      usageRu: "50.0000",
      degraded: false,
    });
  });

  it("本层 reserved 小于 cap（fork 切片/兄弟已释放）⇒ 以 reserved 为上限", () => {
    const decision = decideNodeBudgetSettlement({
      capRu: "5.0000",
      reservedRu: "1.0000",
      facts: facts({ steps: 100 }),
      pricing: NO_PRICE,
    });
    expect(decision).toMatchObject({ settleRu: "1.0000", releaseRu: "0.0000" });
  });

  it("0 用量 ⇒ settle 0 + 整笔 release（不是满额）", () => {
    const decision = decideNodeBudgetSettlement({
      capRu: "5.0000",
      reservedRu: "5.0000",
      facts: facts({ steps: 0, tokensIn: 0, tokensOut: 0, wallclockMs: 0 }),
      pricing: NO_PRICE,
    });
    expect(decision).toMatchObject({
      settleRu: "0.0000",
      releaseRu: "5.0000",
      usageRu: "0.0000",
      degraded: false,
    });
  });

  it("无用量事实 ⇒ 退化满额结算并标记 degraded（可观察，不静默）", () => {
    const decision = decideNodeBudgetSettlement({
      capRu: "5.0000",
      reservedRu: "5.0000",
      facts: UNKNOWN_NODE_USAGE,
      pricing: NO_PRICE,
    });
    expect(decision).toMatchObject({
      settleRu: "5.0000",
      releaseRu: "0.0000",
      usageRu: null,
      degraded: true,
      reason: "usage_unavailable",
    });
  });

  it("没有可结算上限（cap 缺失/0/非法）⇒ null（不动预算）", () => {
    for (const capRu of [null, "0.0000", "", "abc", "1.23456"]) {
      expect(
        decideNodeBudgetSettlement({
          capRu,
          reservedRu: "5.0000",
          facts: facts({ steps: 1 }),
          pricing: NO_PRICE,
        }),
      ).toBeNull();
    }
  });
});
