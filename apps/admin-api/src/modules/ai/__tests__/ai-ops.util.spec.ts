/**
 * W3-2：配额 / 指纹 / 流式切换纯函数单测。
 */
import {
  estimateInputTokens,
  fingerprintSecret,
  periodBucketKey,
  ruleMatchesScope,
} from "../ai-quota.util";
import {
  isNonSwitchable,
  markNonSwitchable,
  shouldSwitchCandidate,
} from "../ai-fallback";

describe("periodBucketKey", () => {
  it("day 桶取 UTC+8 日历日", () => {
    const at = new Date("2026-12-24T01:30:00+08:00");
    expect(periodBucketKey("day", at)).toBe("2026-12-24");
    expect(periodBucketKey("month", at)).toBe("2026-12");
  });

  it("UTC 深夜折算到 UTC+8 当日", () => {
    // 2026-12-24 02:00 UTC = 10:00 +08，同日
    const at = new Date("2026-12-24T02:00:00Z");
    expect(periodBucketKey("day", at)).toBe("2026-12-24");
  });
});

describe("estimateInputTokens", () => {
  it("文本字符数 / 4，至少 1", () => {
    expect(
      estimateInputTokens([{ role: "user", content: "x".repeat(40) }]),
    ).toBe(10);
    expect(estimateInputTokens([{ role: "user", content: "" }])).toBe(1);
  });

  it("数组 content 只累加 text 片段", () => {
    const n = estimateInputTokens([
      {
        role: "user",
        content: [
          { type: "text", text: "a".repeat(20) },
          { type: "image_url", imageUrl: { url: "https://x/y.png" } } as any,
        ],
      },
    ]);
    expect(n).toBe(5);
  });
});

describe("fingerprintSecret", () => {
  it("同一明文稳定输出 16 位 hex", () => {
    const a = fingerprintSecret("sk-abc");
    const b = fingerprintSecret("sk-abc");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it("不同明文指纹不同；trim 后取指纹", () => {
    expect(fingerprintSecret("sk-abc")).not.toBe(fingerprintSecret("sk-abd"));
    expect(fingerprintSecret(" sk-abc ")).toBe(fingerprintSecret("sk-abc"));
  });
});

describe("ruleMatchesScope", () => {
  const base = {
    purpose: "agent" as const,
    targetType: "purpose" as const,
    targetId: null,
  };
  it("purpose 全局规则命中任意同用途调用", () => {
    expect(ruleMatchesScope(base, { purpose: "agent", providerId: "p1" })).toBe(
      true,
    );
  });

  it("provider 规则只命中指定端点", () => {
    const rule = { ...base, targetType: "provider" as const, targetId: "p1" };
    expect(ruleMatchesScope(rule, { purpose: "agent", providerId: "p1" })).toBe(
      true,
    );
    expect(ruleMatchesScope(rule, { purpose: "agent", providerId: "p2" })).toBe(
      false,
    );
  });

  it("user 规则只命中指定调用方", () => {
    const rule = { ...base, targetType: "user" as const, targetId: "u7" };
    expect(
      ruleMatchesScope(rule, {
        purpose: "agent",
        providerId: "p1",
        callerUserId: "u7",
      }),
    ).toBe(true);
    expect(
      ruleMatchesScope(rule, {
        purpose: "agent",
        providerId: "p1",
        callerUserId: "u8",
      }),
    ).toBe(false);
  });
});

describe("shouldSwitchCandidate", () => {
  it("未产出且可重试才切换", () => {
    expect(shouldSwitchCandidate(false, true)).toBe(true);
    expect(shouldSwitchCandidate(true, true)).toBe(false);
    expect(shouldSwitchCandidate(false, false)).toBe(false);
    expect(shouldSwitchCandidate(true, false)).toBe(false);
  });
});

describe("markNonSwitchable / isNonSwitchable", () => {
  it("标记后可被读取；非对象错误不崩", () => {
    const err = new Error("boom");
    markNonSwitchable(err);
    expect(isNonSwitchable(err)).toBe(true);
    expect(isNonSwitchable("string")).toBe(false);
  });
});
