/**
 * W19 Token Meter 纯函数单测。
 *
 * 覆盖：usage 锚定（最近一次 provider usage）、无 usage 回退 estimateContentTokens
 * 字符启发式、压缩（summary 替身）后 projected 下降、空会话、脏输入健壮性。
 */
import { estimateMessageTokens } from "../../runtime/agent-context";
import {
  estimateStepTokens,
  measureSessionTokens,
  resolveContextWindow,
  type TokenMeterStepInput,
} from "../token-meter";

function h(
  role: "system" | "user" | "assistant" | "tool",
  content: string,
): number {
  return estimateMessageTokens({ role, content });
}

describe("measureSessionTokens — usage 锚定", () => {
  const steps: TokenMeterStepInput[] = [
    {
      seq: 1,
      role: "user",
      content: "第一问：查一下订单状态",
      tokensIn: 0,
      tokensOut: 0,
    },
    {
      seq: 2,
      role: "assistant",
      content: "旧回答",
      tokensIn: 40,
      tokensOut: 10,
    },
    { seq: 3, role: "tool", content: "旧结果", toolCallId: "t-1" },
    { seq: 4, role: "user", content: "接着问第二问" },
    {
      seq: 5,
      role: "assistant",
      content: "最新回答",
      tokensIn: 1000,
      tokensOut: 50,
    },
  ];

  it("取 seq 最大且 tokensIn>0 的 step 作 anchor，pressureTokens 为 tokensIn", () => {
    const m = measureSessionTokens({ steps, contextWindow: 8000 });

    expect(m.anchor).toBe("usage");
    expect(m.anchorSeq).toBe(5);
    expect(m.pressureTokens).toBe(1000); // 不是旧 anchor 的 40
    expect(m.contextWindow).toBe(8000);
    expect(m.nodes.map((n) => n.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(m.nodes.map((n) => n.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
      "assistant",
    ]);
  });

  it("逐节点 tokens = estimateMessageTokens 同口径的启发式，surfaceTokens 为它们的和", () => {
    const m = measureSessionTokens({ steps });
    const expected = [
      h("user", "第一问：查一下订单状态"),
      h("assistant", "旧回答"),
      h("tool", "旧结果"),
      h("user", "接着问第二问"),
      h("assistant", "最新回答"),
    ];

    expect(m.nodes.map((n) => n.tokens)).toEqual(expected);
    expect(m.surfaceTokens).toBe(expected.reduce((a, b) => a + b, 0));
    expect(estimateStepTokens(steps[0])).toBe(expected[0]);
    expect(m.nodes.every((n) => n.kind === "message")).toBe(true);
  });

  it("totalTokens = usage 总量 + surfaceDelta；projectedTokens 为 pressure 加锚点后增量", () => {
    const m = measureSessionTokens({ steps });
    const preAnchor = steps
      .slice(0, 4)
      .reduce((sum, s) => sum + estimateStepTokens(s), 0);
    const anchorNode = estimateStepTokens(steps[4]);

    expect(m.surfaceDeltaTokens).toBe(
      m.surfaceTokens - (preAnchor + anchorNode),
    );
    expect(m.surfaceDeltaTokens).toBe(0);
    expect(m.totalTokens).toBe(1000 + 50);
    expect(m.projectedTokens).toBe(1000 + anchorNode);
    expect(m.projectedTokens).toBeGreaterThan(m.pressureTokens);
  });

  it("带 tool_calls 的 assistant 步计入 toolCallsJson 的 JSON 体积", () => {
    const withCalls = measureSessionTokens({
      steps: [
        {
          seq: 1,
          role: "assistant",
          content: "调用工具",
          toolCallsJson: [
            {
              id: "c1",
              type: "function",
              function: { name: "query_order", arguments: '{"id":1}' },
            },
          ],
        },
      ],
    });
    const withoutCalls = measureSessionTokens({
      steps: [{ seq: 1, role: "assistant", content: "调用工具" }],
    });
    expect(withCalls.surfaceTokens).toBeGreaterThan(withoutCalls.surfaceTokens);
  });
});

describe("measureSessionTokens — 无 usage 回退启发式", () => {
  it("全部 tokensIn 为 0 时 anchor=heuristic，pressure/projected/total 都等于 surfaceTokens", () => {
    const steps: TokenMeterStepInput[] = [
      { seq: 1, role: "user", content: "你好，世界" },
      { seq: 2, role: "assistant", content: "hello world" },
    ];
    const m = measureSessionTokens({ steps });

    expect(m.anchor).toBe("heuristic");
    expect(m.anchorSeq).toBeNull();
    expect(m.surfaceDeltaTokens).toBe(0);
    expect(m.surfaceTokens).toBe(
      h("user", "你好，世界") + h("assistant", "hello world"),
    );
    expect(m.totalTokens).toBe(m.surfaceTokens);
    expect(m.pressureTokens).toBe(m.surfaceTokens);
    expect(m.projectedTokens).toBe(m.surfaceTokens);
    expect(m.contextWindow).toBe(24_000); // DEFAULT_CONTEXT_WINDOW.maxTokens
  });

  it("空会话：全 0、空 nodes、不抛", () => {
    const m = measureSessionTokens({ steps: [] });
    expect(m).toMatchObject({
      anchor: "heuristic",
      anchorSeq: null,
      totalTokens: 0,
      pressureTokens: 0,
      projectedTokens: 0,
      contextWindow: 24_000,
      nodes: [],
      surfaceTokens: 0,
      surfaceDeltaTokens: 0,
      lifetimeTokens: 0,
    });
    expect(measureSessionTokens(null).nodes).toEqual([]);
    expect(measureSessionTokens(undefined).totalTokens).toBe(0);
    expect(measureSessionTokens({}).projectedTokens).toBe(0);
  });

  it("session 累计值只做 lifetimeTokens，不当作最近一次 usage 锚", () => {
    const m = measureSessionTokens({
      session: { totalTokensIn: 12_345, totalTokensOut: 678 },
      steps: [{ seq: 1, role: "user", content: "hi" }],
    });
    expect(m.lifetimeTokens).toBe(13_023);
    expect(m.anchor).toBe("heuristic");
    expect(m.pressureTokens).toBe(m.surfaceTokens);
    expect(m.lifetimeTokens).not.toBe(m.pressureTokens);
  });
});

describe("measureSessionTokens — 压缩后 projected 下降", () => {
  it("summary 步按 [阶段小结] 替身计价；压缩后 projectedTokens 小于 totalTokens（且小于压缩前）", () => {
    const big = "长".repeat(300);
    const before = measureSessionTokens({
      steps: [
        { seq: 1, role: "user", content: big },
        {
          seq: 2,
          role: "assistant",
          content: "好的",
          tokensIn: 500,
          tokensOut: 100,
        },
      ],
    });
    const after = measureSessionTokens({
      steps: [
        { seq: 1, role: "user", content: big, summary: "早前对话摘要" },
        {
          seq: 2,
          role: "assistant",
          content: "好的",
          tokensIn: 500,
          tokensOut: 100,
        },
      ],
    });

    expect(after.nodes[0].kind).toBe("summary");
    expect(after.nodes[0].tokens).toBe(h("user", "[阶段小结] 早前对话摘要"));
    expect(after.surfaceTokens).toBeLessThan(before.surfaceTokens);
    expect(after.surfaceDeltaTokens).toBeLessThan(0);
    expect(after.projectedTokens).toBeLessThan(before.projectedTokens);
    expect(after.projectedTokens).toBeLessThan(after.totalTokens);
    expect(after.pressureTokens).toBe(500); // provider 锚不变
  });
});

describe("measureSessionTokens — robust / contextWindow", () => {
  it("null / 脏输入收敛为安全值，不抛", () => {
    const m = measureSessionTokens({
      steps: [
        null,
        undefined,
        42,
        {
          seq: "3",
          role: 12,
          content: null,
          summary: 7,
          tokensIn: "oops",
          tokensOut: -5,
        },
        {
          seq: Number.NaN,
          role: "user",
          content: "ok",
          tokensIn: Number.POSITIVE_INFINITY,
        },
      ] as unknown as TokenMeterStepInput[],
      contextWindow: -100,
    });
    expect(m.nodes.length).toBe(2);
    expect(
      m.nodes.every((n) => Number.isFinite(n.tokens) && n.tokens >= 0),
    ).toBe(true);
    expect(m.totalTokens).toBeGreaterThanOrEqual(0);
    expect(m.contextWindow).toBe(24_000);
  });

  it("nodes 按 seq 升序（输入乱序也稳定）", () => {
    const m = measureSessionTokens({
      steps: [
        { seq: 10, role: "assistant", content: "later" },
        { seq: 2, role: "user", content: "earlier" },
      ],
    });
    expect(m.nodes.map((n) => n.seq)).toEqual([2, 10]);
  });

  it("resolveContextWindow：有限正数取整，否则回落 DEFAULT_CONTEXT_WINDOW.maxTokens", () => {
    expect(resolveContextWindow(128_000)).toBe(128_000);
    expect(resolveContextWindow(12.9)).toBe(12);
    expect(resolveContextWindow(0)).toBe(24_000);
    expect(resolveContextWindow(-1)).toBe(24_000);
    expect(resolveContextWindow(Number.NaN)).toBe(24_000);
    expect(resolveContextWindow(undefined)).toBe(24_000);
    expect(
      measureSessionTokens({ steps: [], contextWindow: 128_000 }).contextWindow,
    ).toBe(128_000);
  });
});
