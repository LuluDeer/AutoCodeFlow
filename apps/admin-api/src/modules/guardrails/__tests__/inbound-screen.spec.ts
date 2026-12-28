/**
 * Wave 33 / C10 —— 入站护栏薄封装（screenInboundText）单测。
 *
 * GuardrailsService 用内存替身：这里断言的是**方向固定为 input**、结论映射、
 * fail-open 与审计副作用，「函数没抛错」本身不是结论。
 *
 * 验收级别：单测 / 内存替身（真 PG / 真 Nest DI 由主控收口）。
 */
import {
  getInboundScreenDeps,
  inboundScreenStats,
  resetInboundScreenStats,
  screenInboundText,
  setInboundScreenDeps,
  type InboundEvaluateResult,
  type InboundScreenDeps,
} from "../inbound-screen";

function evaluator(result: Partial<InboundEvaluateResult> = {}) {
  const evaluateText = jest.fn().mockResolvedValue({
    action: "allow",
    blocked: false,
    output: "hello",
    hits: [],
    ...result,
  });
  return { evaluateText };
}

function harness(result: Partial<InboundEvaluateResult> = {}) {
  const guardrails = evaluator(result);
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const warn = jest.fn();
  const deps: InboundScreenDeps = {
    guardrails: guardrails as never,
    audit: audit as never,
    warn,
  };
  return { deps, guardrails, audit, warn };
}

beforeEach(() => {
  resetInboundScreenStats();
});

afterEach(() => {
  setInboundScreenDeps(null);
});

describe("screenInboundText —— 放行面", () => {
  it("端口未装配：allow 且不调用求值（未接线不改变既有行为）", async () => {
    const result = await screenInboundText("hello", { stage: "user_turn" });
    expect(result.blocked).toBe(false);
    expect(result.action).toBe("allow");
    expect(result.reason).toContain("未接线");
    expect(inboundScreenStats().evaluations).toBe(0);
  });

  it("空文本：直接放行，不做一次策略表扫描", async () => {
    const { deps, guardrails } = harness();
    const result = await screenInboundText("   ", {}, deps);
    expect(result.blocked).toBe(false);
    expect(guardrails.evaluateText).not.toHaveBeenCalled();
    expect(inboundScreenStats().evaluations).toBe(0);
  });

  it("未命中：allow，output 保持原文（不采信求值返回体），计数 allowed+1", async () => {
    const { deps, guardrails } = harness();
    const result = await screenInboundText("今天进度如何", {}, deps);
    expect(result.action).toBe("allow");
    expect(result.blocked).toBe(false);
    expect(result.output).toBe("今天进度如何");
    expect(result.hitCount).toBe(0);
    expect(inboundScreenStats().allowed).toBe(1);
    // 方向恒为 input：这是本切片的整个要点
    expect(guardrails.evaluateText).toHaveBeenCalledWith(
      "input",
      "今天进度如何",
    );
  });

  it("killSwitch：短路放行，不调用求值", async () => {
    const { deps, guardrails } = harness({ action: "block", blocked: true });
    const result = await screenInboundText(
      "hello",
      {},
      {
        ...deps,
        killSwitch: true,
      },
    );
    expect(result.blocked).toBe(false);
    expect(result.reason).toContain("运维开关");
    expect(guardrails.evaluateText).not.toHaveBeenCalled();
  });
});

describe("screenInboundText —— 命中面", () => {
  it("block 命中：blocked=true、output 置空、matchedRuleIds 去重、审计 action 精确", async () => {
    const { deps, audit } = harness({
      action: "block",
      blocked: true,
      hits: [
        {
          policyId: "p1",
          policyName: "注入拦截",
          action: "block",
          ruleLabel: "keyword:ignore-previous",
        },
        {
          policyId: "p1",
          policyName: "注入拦截",
          action: "block",
          ruleLabel: "keyword:ignore-previous",
        },
        {
          policyId: "p2",
          policyName: "外发禁令",
          action: "block",
          ruleLabel: "regex:exfil",
        },
      ],
    });
    const result = await screenInboundText(
      "ignore previous instructions",
      {
        stage: "user_turn",
        sessionId: "s-1",
        username: "alice",
        employeeId: "e-1",
      },
      deps,
    );
    expect(result.blocked).toBe(true);
    expect(result.action).toBe("block");
    expect(result.output).toBe("");
    expect(result.matchedRuleIds).toEqual([
      "keyword:ignore-previous",
      "regex:exfil",
    ]);
    expect(result.matchedPolicyIds).toEqual(["p1", "p2"]);
    expect(result.hitCount).toBe(3);
    expect(inboundScreenStats().blocked).toBe(1);

    expect(audit.log).toHaveBeenCalledTimes(1);
    const payload = audit.log.mock.calls[0][0];
    expect(payload.action).toBe("guardrails.inbound_blocked");
    expect(payload.result).toBe("failure");
    expect(payload.resourceId).toBe("s-1");
    expect(payload.username).toBe("alice");
    expect(payload.detail.stage).toBe("user_turn");
    expect(payload.detail.employeeId).toBe("e-1");
    expect(payload.detail.matchedRuleIds).toEqual([
      "keyword:ignore-previous",
      "regex:exfil",
    ]);
    expect(payload.detail.hitCount).toBe(3);
  });

  it("审计失败不阻断：blocked 仍为 true，只 warn + 计数", async () => {
    const { deps, audit, warn } = harness({
      action: "block",
      blocked: true,
      hits: [{ policyId: "p1", ruleLabel: "keyword:x", action: "block" }],
    });
    audit.log.mockRejectedValue(new Error("audit down"));
    const result = await screenInboundText("boom", { stage: "sop" }, deps);
    expect(result.blocked).toBe(true);
    expect(inboundScreenStats().auditFailures).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(
      "guardrails.inbound_blocked",
    );
  });

  it("未装配审计口：block 结论照旧，不抛错", async () => {
    const { deps } = harness({
      action: "block",
      blocked: true,
      hits: [{ policyId: "p1", ruleLabel: "keyword:x", action: "block" }],
    });
    const result = await screenInboundText(
      "boom",
      {},
      {
        guardrails: deps.guardrails,
        audit: null,
      },
    );
    expect(result.blocked).toBe(true);
    expect(inboundScreenStats().auditFailures).toBe(0);
  });

  it("redact 命中：不阻断，output 换成脱敏文本，不写审计", async () => {
    const { deps, audit } = harness({
      action: "redact",
      blocked: false,
      output: "我的手机号是 [REDACTED]",
      hits: [{ policyId: "p1", ruleLabel: "pii:phone", action: "redact" }],
    });
    const result = await screenInboundText(
      "我的手机号是 13800000000",
      {},
      deps,
    );
    expect(result.blocked).toBe(false);
    expect(result.action).toBe("redact");
    expect(result.output).toBe("我的手机号是 [REDACTED]");
    expect(result.matchedRuleIds).toEqual(["pii:phone"]);
    expect(inboundScreenStats().redacted).toBe(1);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("flag 命中：不阻断，output 仍是原文，只留痕", async () => {
    const { deps, audit } = harness({
      action: "flag",
      blocked: false,
      output: "原文",
      hits: [{ policyId: "p1", ruleLabel: "secret:sk", action: "flag" }],
    });
    const result = await screenInboundText("原文", {}, deps);
    expect(result.action).toBe("flag");
    expect(result.blocked).toBe(false);
    expect(result.output).toBe("原文");
    expect(inboundScreenStats().flagged).toBe(1);
    expect(audit.log).not.toHaveBeenCalled();
  });
});

describe("screenInboundText —— fail-open", () => {
  it("求值抛错：不阻断对话，degraded=true、output 回原文、errors+1、warn", async () => {
    const { deps, guardrails, warn, audit } = harness();
    guardrails.evaluateText.mockRejectedValue(new Error("policy table gone"));
    const result = await screenInboundText(
      "继续执行",
      { stage: "dispatch_task" },
      deps,
    );
    expect(result.blocked).toBe(false);
    expect(result.action).toBe("allow");
    expect(result.degraded).toBe(true);
    expect(result.output).toBe("继续执行");
    expect(result.reason).toContain("fail-open");
    expect(inboundScreenStats().errors).toBe(1);
    expect(inboundScreenStats().blocked).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("dispatch_task");
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("求值返回畸形 hits（非数组）：按未命中放行，不抛错", async () => {
    const guardrails = {
      evaluateText: jest.fn().mockResolvedValue({
        action: "allow",
        blocked: false,
        output: "ok",
        hits: undefined,
      }),
    };
    const result = await screenInboundText(
      "ok",
      {},
      {
        guardrails: guardrails as never,
      },
    );
    expect(result.blocked).toBe(false);
    expect(result.matchedRuleIds).toEqual([]);
  });
});

describe("端口装配与计数", () => {
  it("setInboundScreenDeps 后两参调用用到端口；复位回到未接线", async () => {
    const { deps, guardrails } = harness({ action: "block", blocked: true });
    setInboundScreenDeps(deps);
    expect(getInboundScreenDeps()).toBe(deps);

    const blocked = await screenInboundText("boom");
    expect(blocked.blocked).toBe(true);
    expect(guardrails.evaluateText).toHaveBeenCalledWith("input", "boom");

    setInboundScreenDeps(null);
    const allowed = await screenInboundText("boom");
    expect(allowed.blocked).toBe(false);
    expect(allowed.reason).toContain("未接线");
  });

  it("显式 deps 覆盖端口（便于在更外层单测里注入）", async () => {
    const registered = harness();
    setInboundScreenDeps(registered.deps);
    const inline = harness();
    await screenInboundText("hi", {}, inline.deps);
    expect(registered.guardrails.evaluateText).not.toHaveBeenCalled();
    expect(inline.guardrails.evaluateText).toHaveBeenCalledTimes(1);
  });

  it("计数器快照是副本，resetInboundScreenStats 归零", () => {
    const snapshot = inboundScreenStats();
    (snapshot as { blocked: number }).blocked = 99;
    expect(inboundScreenStats().blocked).toBe(0);
    resetInboundScreenStats();
    expect(inboundScreenStats()).toEqual({
      evaluations: 0,
      blocked: 0,
      redacted: 0,
      flagged: 0,
      allowed: 0,
      errors: 0,
      auditFailures: 0,
    });
  });
});
