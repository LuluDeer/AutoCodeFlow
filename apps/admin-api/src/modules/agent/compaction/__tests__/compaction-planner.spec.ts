import {
  DEFAULT_RETAIN_TAIL,
  DEFAULT_THRESHOLD_RATIO,
  estimateCompactionSummaryTokens,
  estimateCompactionTokens,
  planCompaction,
  splitsToolCallPair,
  type CompactionPlannerStep,
} from "../compaction-planner";
import { buildFallbackCompactionSummary } from "../compaction-summary";

function userSteps(count: number, chars = 400): CompactionPlannerStep[] {
  return Array.from({ length: count }, (_, i) => ({
    seq: i + 2,
    role: "user",
    content: "a".repeat(chars),
  }));
}

function baseSteps(): CompactionPlannerStep[] {
  return [{ seq: 1, role: "system", content: "rules" }, ...userSteps(12)];
}

describe("compaction-planner · 阈值边界", () => {
  it("默认常量：thresholdRatio=0.8，retainTail=8", () => {
    expect(DEFAULT_THRESHOLD_RATIO).toBe(0.8);
    expect(DEFAULT_RETAIN_TAIL).toBe(8);
  });

  it("tokenBefore 严格大于阈值才 needed；等于阈值不触发", () => {
    const steps = baseSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    expect(tokenBefore).toBeGreaterThan(0);

    const atThreshold = planCompaction(steps, {
      contextWindow: tokenBefore,
      thresholdRatio: 1,
      retainTail: 4,
    });
    expect(atThreshold.needed).toBe(false);
    expect(atThreshold.shadowedSeqs).toEqual([]);
    expect(atThreshold.tokenAfter).toBe(tokenBefore);
    expect(atThreshold.reason).toBe("below-threshold");

    const aboveThreshold = planCompaction(steps, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
      retainTail: 4,
    });
    expect(aboveThreshold.needed).toBe(true);
    expect(aboveThreshold.reason).toBeNull();
    expect(aboveThreshold.tokenBefore).toBe(tokenBefore);
    expect(aboveThreshold.tokenAfter).toBeLessThan(tokenBefore);
  });

  it("默认 0.8 比例生效：threshold = contextWindow * 0.8", () => {
    const steps = baseSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    // tokenBefore / 0.8 是恰好等于阈值的窗口 → 不触发。
    const exact = planCompaction(steps, { contextWindow: tokenBefore / 0.8 });
    expect(exact.needed).toBe(false);
    const below = planCompaction(steps, {
      contextWindow: tokenBefore / 0.8 - 0.01,
    });
    expect(below.needed).toBe(true);
  });

  it("needed 时输出 startSeq/endSeq/shadowedSeqs/tokenBefore/tokenAfter 且保留尾部", () => {
    const steps = baseSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    const plan = planCompaction(steps, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
      retainTail: 4,
    });
    expect(plan.needed).toBe(true);
    expect(plan.startSeq).toBe(Math.min(...plan.shadowedSeqs));
    expect(plan.endSeq).toBe(Math.max(...plan.shadowedSeqs));
    expect(plan.shadowedSeqs).toEqual(
      [...plan.shadowedSeqs].sort((a, b) => a - b),
    );
    expect(plan.shadowedSeqs).not.toContain(1); // system 不 shadow
    expect(plan.retainedSeqs.length).toBeGreaterThanOrEqual(4);
    expect(plan.retainedSeqs).toContain(steps[steps.length - 1].seq);
    expect(plan.tokenAfter).toBeGreaterThanOrEqual(0);
    expect(plan.tokenAfter).toBeLessThan(plan.tokenBefore);
  });

  it("summaryText 计入 tokenAfter（摘要本身也占窗口）", () => {
    const steps = baseSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    const noSummary = planCompaction(steps, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
      retainTail: 4,
    });
    const withSummary = planCompaction(steps, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
      retainTail: 4,
      summaryText: "这是一条摘要",
    });
    expect(withSummary.tokenAfter - noSummary.tokenAfter).toBe(
      estimateCompactionSummaryTokens("这是一条摘要"),
    );
  });

  it("retainTail 覆盖全部消息时没有安全切点 → skipped (no-safe-cut)", () => {
    const steps = baseSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    const plan = planCompaction(steps, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
      retainTail: 999,
    });
    expect(plan.needed).toBe(false);
    expect(plan.reason).toBe("no-safe-cut");
  });
});

describe("compaction-planner · 不拆 tool_call 配对", () => {
  function toolSteps(): CompactionPlannerStep[] {
    return [
      { seq: 1, role: "system", content: "rules" },
      { seq: 2, role: "user", content: "u1" },
      {
        seq: 3,
        role: "assistant",
        content: "",
        toolCallsJson: [
          {
            id: "call_1",
            type: "function",
            function: { name: "read_file", arguments: "{}" },
          },
        ],
      },
      { seq: 4, role: "tool", content: "result 1", toolCallId: "call_1" },
      { seq: 5, role: "user", content: "u2" },
      { seq: 6, role: "assistant", content: "answer" },
      { seq: 7, role: "user", content: "u3" },
      {
        seq: 8,
        role: "assistant",
        content: "",
        toolCallsJson: [
          {
            id: "call_2",
            type: "function",
            function: { name: "grep", arguments: "{}" },
          },
        ],
      },
      { seq: 9, role: "tool", content: "result 2", toolCallId: "call_2" },
      { seq: 10, role: "user", content: "u4" },
    ];
  }

  it("assistant 的 tool_call id 与对应 tool 结果永远在同一侧", () => {
    const steps = toolSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    const plan = planCompaction(steps, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
      retainTail: 2,
    });
    expect(plan.needed).toBe(true);
    const shadowed = new Set(plan.shadowedSeqs);
    for (const step of steps) {
      if (step.role !== "assistant" || !Array.isArray(step.toolCallsJson))
        continue;
      for (const raw of step.toolCallsJson) {
        const id = (raw as { id?: string }).id;
        const tool = steps.find(
          (s) => s.role === "tool" && s.toolCallId === id,
        );
        expect(tool).toBeDefined();
        expect(shadowed.has(step.seq)).toBe(shadowed.has(tool!.seq));
      }
    }
    // 若按「最后 2 条消息」朴素切，会在 seq 8 的 assistant 与 seq 9 的
    // tool 应答之间切一刀（split=true）；planner 的组边界避免它。
    expect(splitsToolCallPair(steps, 8)).toBe(true);
    expect(splitsToolCallPair(steps, 7)).toBe(false);
  });

  it("切点只在组边界：所有已选 shadow 的 tool 配对完整", () => {
    const steps = toolSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    for (const retainTail of [2, 3, 4, 5, 6]) {
      const plan = planCompaction(steps, {
        contextWindow: tokenBefore - 1,
        thresholdRatio: 1,
        retainTail,
      });
      if (!plan.needed) continue;
      const shadowed = new Set(plan.shadowedSeqs);
      for (const step of steps) {
        if (step.role === "tool" && step.toolCallId) {
          const owner = steps.find(
            (s) =>
              s.role === "assistant" &&
              Array.isArray(s.toolCallsJson) &&
              s.toolCallsJson.some(
                (c) => (c as { id?: string }).id === step.toolCallId,
              ),
          );
          expect(owner).toBeDefined();
          expect(shadowed.has(step.seq)).toBe(shadowed.has(owner!.seq));
        }
      }
    }
  });
});

describe("compaction-summary · 确定性 fallback", () => {
  it("只摘录原文（同输入同输出），并带 seq/role", () => {
    const steps: CompactionPlannerStep[] = [
      { seq: 2, role: "user", content: "请帮我查日志" },
      { seq: 3, role: "assistant", content: "好的" },
    ];
    const a = buildFallbackCompactionSummary(steps, [2, 3]);
    const b = buildFallbackCompactionSummary(steps, [3, 2]);
    expect(a).toBe(b);
    expect(a).toContain("seq 2 user");
    expect(a).toContain("请帮我查日志");
    expect(a).toContain("seq 3 assistant");
  });

  it("受 maxChars 上限约束，超长时截断", () => {
    const steps: CompactionPlannerStep[] = [
      { seq: 2, role: "user", content: "x".repeat(1000) },
    ];
    const out = buildFallbackCompactionSummary(steps, [2], 100);
    expect(out.length).toBeLessThanOrEqual(100);
    expect(out.endsWith("…")).toBe(true);
  });
});
