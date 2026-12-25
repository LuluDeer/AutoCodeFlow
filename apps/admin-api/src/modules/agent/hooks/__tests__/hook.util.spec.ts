/**
 * Wave 21（w21-hooks）· hook.util 纯函数单测。
 */
import {
  HOOK_EVENTS,
  HookMatcherError,
  aggregateHookDecisions,
  hookEventMatches,
  isHookDecision,
  isHookDecisionBlocked,
  parseHookOutput,
} from "../hook.util";

describe("hook.util · 事件值域与 matcher", () => {
  it("七个生命周期事件齐备（P1-5 约定）", () => {
    expect(HOOK_EVENTS).toEqual([
      "PreToolUse",
      "PostToolUse",
      "PostToolUseFailure",
      "PermissionRequest",
      "UserPromptSubmit",
      "SessionStart",
      "Stop",
    ]);
  });

  it("空 matcher / null / undefined 表示匹配全部", () => {
    expect(hookEventMatches("PreToolUse", "", "Bash")).toBe(true);
    expect(hookEventMatches("PreToolUse", "   ", "Read")).toBe(true);
    expect(hookEventMatches("PreToolUse", null, "Read")).toBe(true);
    expect(hookEventMatches("PreToolUse", undefined, "Read")).toBe(true);
    expect(hookEventMatches("SessionStart", "", undefined)).toBe(true);
  });

  it("非空 matcher 按正则匹配 toolName（子串语义、可用锚点）", () => {
    expect(hookEventMatches("PreToolUse", "Bash|Write", "Bash")).toBe(true);
    expect(hookEventMatches("PreToolUse", "Bash|Write", "Write")).toBe(true);
    expect(hookEventMatches("PreToolUse", "Bash|Write", "Read")).toBe(false);
    expect(hookEventMatches("PreToolUse", "^Bash$", "BashTool")).toBe(false);
    expect(hookEventMatches("PreToolUse", "^Bash$", "Bash")).toBe(true);
    expect(hookEventMatches("PostToolUseFailure", "mcp__.*", "mcp__x")).toBe(
      true,
    );
  });

  it("tool 类事件缺 toolName 时非空 matcher 不命中；非 tool 事件回落到事件名", () => {
    expect(hookEventMatches("PreToolUse", "Bash", undefined)).toBe(false);
    expect(hookEventMatches("SessionStart", "Session.*", undefined)).toBe(true);
    expect(hookEventMatches("Stop", "Stop", undefined)).toBe(true);
  });

  it("非法正则抛 HookMatcherError", () => {
    expect(() => hookEventMatches("PreToolUse", "[", "Bash")).toThrow(
      HookMatcherError,
    );
    expect(() => hookEventMatches("PreToolUse", "(", "Bash")).toThrow(
      /Hook matcher 正则无效/,
    );
  });
});

describe("hook.util · parseHookOutput", () => {
  it("解析完整 JSON 输出（decision / additionalContext / updatedInput）", () => {
    expect(
      parseHookOutput(
        JSON.stringify({
          decision: "deny",
          additionalContext: "不要执行",
          updatedInput: { path: "/safe" },
        }),
      ),
    ).toEqual({
      decision: "deny",
      additionalContext: "不要执行",
      updatedInput: { path: "/safe" },
    });
  });

  it("无 decision 的 JSON 默认 allow；未知字段忽略", () => {
    expect(parseHookOutput('{"additionalContext":"补充"}')).toEqual({
      decision: "allow",
      additionalContext: "补充",
    });
    expect(parseHookOutput('{"foo":1,"decision":"ask"}')).toEqual({
      decision: "ask",
    });
  });

  it("非 JSON / 空串 / 非对象 JSON 回落 allow 且无 extra", () => {
    for (const stdout of [
      "not-json",
      "",
      "   ",
      "null",
      "[]",
      "true",
      '{"decision":',
    ]) {
      const parsed = parseHookOutput(stdout);
      expect(parsed).toEqual({ decision: "allow" });
      expect("additionalContext" in parsed).toBe(false);
      expect("updatedInput" in parsed).toBe(false);
    }
    expect(parseHookOutput(null)).toEqual({ decision: "allow" });
  });

  it("已知字段类型错误不抛、按 allow 回落", () => {
    expect(
      parseHookOutput(
        '{"decision":"block","additionalContext":3,"updatedInput":[]}',
      ),
    ).toEqual({ decision: "allow" });
    expect(
      parseHookOutput('{"decision":"allow","additionalContext":"x"}'),
    ).toEqual({ decision: "allow", additionalContext: "x" });
  });
});

describe("hook.util · aggregateHookDecisions", () => {
  it("deny > ask > allow 优先级严格成立", () => {
    expect(aggregateHookDecisions([]).decision).toBe("allow");
    expect(
      aggregateHookDecisions([{ decision: "allow" }, { decision: "ask" }])
        .decision,
    ).toBe("ask");
    expect(
      aggregateHookDecisions([
        { decision: "allow" },
        { decision: "ask" },
        { decision: "deny" },
      ]).decision,
    ).toBe("deny");
    expect(
      aggregateHookDecisions([{ decision: "deny" }, { decision: "allow" }])
        .decision,
    ).toBe("deny");
  });

  it("按顺序合并 additionalContext 与 updatedInput（后者覆盖同名键）", () => {
    const out = aggregateHookDecisions([
      {
        decision: "allow",
        additionalContext: "第一条",
        updatedInput: { a: 1, b: 1 },
      },
      { decision: "ask", additionalContext: "第二条" },
      { decision: "allow", updatedInput: { b: 2, c: 3 } },
    ]);
    expect(out.decision).toBe("ask");
    expect(out.additionalContext).toBe("第一条\n第二条");
    expect(out.updatedInput).toEqual({ a: 1, b: 2, c: 3 });
  });

  it("无上下文 / 无 updatedInput 时不带对应键", () => {
    const out = aggregateHookDecisions([{ decision: "allow" }]);
    expect(out).toEqual({ decision: "allow" });
    expect(Object.keys(out)).toEqual(["decision"]);
  });

  it("isHookDecision 与 isHookDecisionBlocked 的边界", () => {
    expect(isHookDecision("deny")).toBe(true);
    expect(isHookDecision("block")).toBe(false);
    expect(isHookDecisionBlocked("deny")).toBe(true);
    expect(isHookDecisionBlocked("ask")).toBe(false);
    expect(isHookDecisionBlocked("allow")).toBe(false);
    expect(isHookDecisionBlocked(null)).toBe(false);
  });
});
