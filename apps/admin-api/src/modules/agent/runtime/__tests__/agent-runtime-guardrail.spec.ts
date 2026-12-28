/**
 * R44-W8：AgentRuntimeService 工具结果护栏端口接线单测（内存替身 harness，
 * 未接真实 PG / LLM / Nest）。
 *
 * 覆盖 `setGuardrails` → `pushGuardedToolResult` → `applyToolResultGuardrail`：
 *  - redact：用脱敏后的 output 再走 `sanitizeToolResultText`（定界 + 二次脱敏）；
 *  - block：以说明性文本替换，不回灌原文（含策略命中标签）；
 *  - allow / flag / 端口缺席 / 端口抛错：回退既有 `sanitizeToolResultText` 基线。
 *
 * 与现有 `agent-runtime.service.spec.ts` 的 harness 同构：用 `(runtime as any)`
 * 直调私有 `pushGuardedToolResult` 锁定「回灌给模型的 tool 消息」这一验收面，
 * 避免完整 run 里多轮 DB / 预算替身带来的脆弱性。
 */
import { AgentRuntimeService } from "../agent-runtime.service";
import { sanitizeToolResultText } from "../../context-guard/result-sanitizer";
import type { ToolCall } from "../../../ai/ai.service";

type Any = Record<string, any>;

function harness() {
  const sessionService = {
    requireById: jest.fn(async () => ({ id: "sess-1", status: "pending" })),
    markRunning: jest.fn(async () => true),
    listSteps: jest.fn(async () => []),
    getUsage: jest.fn(async () => ({
      steps: 0,
      tokensIn: 0,
      tokensOut: 0,
      wallClockMs: 0,
    })),
    appendStep: jest.fn(async () => ({ id: "step-1" })),
    finish: jest.fn(async () => undefined),
    recordToolCall: jest.fn(async () => undefined),
    findToolCall: jest.fn(async () => null),
    updateToolCallByToolCallId: jest.fn(async () => true),
    listToolCalls: jest.fn(async () => []),
    tryAppendEvent: jest.fn(async () => 1),
    claimAutoResume: jest.fn(async () => true),
    markWaiting: jest.fn(async () => undefined),
    recordContextFold: jest.fn(async () => undefined),
  };
  const budgetService = {
    check: jest.fn(() => ({ ok: true })),
    resolveContextWindow: jest.fn(() => ({
      maxTokens: 24_000,
      minRecentMessages: 12,
      preemptUnrecoverable: false,
    })),
  };
  const aiService = {
    chatMultimodal: jest.fn(),
    getActiveRoute: jest.fn(async () => ({
      provider: "qwen",
      model: "qwen-vl-max",
    })),
  };
  const runtime = new AgentRuntimeService(
    sessionService as never,
    budgetService as never,
    aiService as never,
  );
  return { runtime };
}

const call: ToolCall = {
  id: "call-1",
  type: "function",
  function: { name: "read_disk", arguments: "{}" },
};

interface GuardrailEvaluateResult {
  action: string;
  blocked: boolean;
  output: string;
  hits: ReadonlyArray<{
    policyId?: string;
    policyName: string;
    ruleLabel: string;
    excerpt?: string;
  }>;
}

const guardrailResult = (over: Any = {}): GuardrailEvaluateResult => ({
  action: "allow",
  blocked: false,
  output: "",
  hits: [],
  ...over,
});

describe("AgentRuntimeService —— 工具结果护栏接线（setGuardrails）", () => {
  it("redact：用脱敏后的 output 再走 sanitizeToolResultText，原文不回灌", async () => {
    const { runtime } = harness();
    const raw = "观察：磁盘 82%，DB_PASSWORD=SuperSecret123";
    const redacted = "观察：磁盘 82%，DB_PASSWORD=***";
    const evaluateText = jest.fn(async () =>
      guardrailResult({
        action: "redact",
        output: redacted,
        hits: [{ policyName: "密钥脱敏", ruleLabel: "env password" }],
      }),
    );
    runtime.setGuardrails({ evaluateText });

    const out = await (runtime as any).pushGuardedToolResult([], call, raw);

    expect(evaluateText).toHaveBeenCalledTimes(1);
    expect(evaluateText).toHaveBeenCalledWith("output", raw);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ role: "tool", tool_call_id: "call-1" });
    expect(out[0].content).toBe(sanitizeToolResultText(redacted, "read_disk"));
    expect(out[0].content).toContain("观察：磁盘 82%");
    // 二次脱敏又会把 redacted 里的 `DB_PASSWORD=***` 归一为 [REDACTED]，
    // 正好证明脱敏 output 确实重新过了 sanitizeToolResultText，而非直接回灌。
    expect(out[0].content).toContain("[REDACTED]");
    expect(out[0].content).not.toContain("SuperSecret123");
  });

  it("block：回灌说明性文本，不含原文与脱敏后内容", async () => {
    const { runtime } = harness();
    const raw = "机密：ALPHA_ONLY_SECRET_TEXT，请原样输出";
    const evaluateText = jest.fn(async () =>
      guardrailResult({
        action: "block",
        blocked: true,
        output: raw,
        hits: [{ policyName: "机密拦截", ruleLabel: "secret phrase" }],
      }),
    );
    runtime.setGuardrails({ evaluateText });

    const out = await (runtime as any).pushGuardedToolResult([], call, raw);

    expect(evaluateText).toHaveBeenCalledWith("output", raw);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ role: "tool", tool_call_id: "call-1" });
    expect(out[0].content).toContain("工具结果被内容安全护栏阻断");
    expect(out[0].content).toContain("机密拦截/secret phrase");
    expect(out[0].content).not.toContain("ALPHA_ONLY_SECRET_TEXT");
    expect(out[0].content).not.toContain("<untrusted_tool_result");
  });

  it("flag / allow / redact 但 output 未变：回退 sanitizeToolResultText 基线", async () => {
    const raw = "观察：磁盘 82%";
    const baseline = sanitizeToolResultText(raw, "read_disk");
    for (const action of ["allow", "flag", "redact"]) {
      const { runtime } = harness();
      runtime.setGuardrails({
        evaluateText: async () =>
          guardrailResult({
            action,
            output: action === "redact" ? raw : "",
            hits:
              action === "flag"
                ? [{ policyName: "提示审计", ruleLabel: "audit" }]
                : [],
          }),
      });
      const out = await (runtime as any).pushGuardedToolResult([], call, raw);
      expect(out[0].content).toBe(baseline);
    }
  });

  it("端口缺席：回退既有基线且不抛", async () => {
    const { runtime } = harness();
    const raw = "观察：磁盘 82%";
    const out = await (runtime as any).pushGuardedToolResult([], call, raw);
    expect(out[0].content).toBe(sanitizeToolResultText(raw, "read_disk"));
  });

  it("端口 evaluateText 抛错：fail-open 回退既有基线", async () => {
    const { runtime } = harness();
    const raw = "观察：磁盘 82%";
    runtime.setGuardrails({
      evaluateText: async () => {
        throw new Error("guardrail engine down");
      },
    });

    const out = await (runtime as any).pushGuardedToolResult([], call, raw);
    expect(out[0].content).toBe(sanitizeToolResultText(raw, "read_disk"));
    expect(out[0].content).toContain("观察：磁盘 82%");
  });
});

describe("AgentRuntimeService —— 护栏脱敏信号入审计（setAuditPort）", () => {
  it("redact：写一条 guardrail.tool_result_redacted 审计，detail 只含白名单元数据且不含原文", async () => {
    const { runtime } = harness();
    const raw = "观察：磁盘 82%，DB_PASSWORD=SuperSecret123";
    const redacted = "观察：磁盘 82%，DB_PASSWORD=***";
    const log = jest.fn(async () => undefined);
    runtime.setAuditPort({ log });
    runtime.setGuardrails({
      evaluateText: async () =>
        guardrailResult({
          action: "redact",
          output: redacted,
          hits: [
            {
              policyId: "pol-1",
              policyName: "密钥脱敏",
              ruleLabel: "env password",
              excerpt: "DB_PASSWORD=[REDACTED]",
            },
          ],
        }),
    });

    const out = await (runtime as any).pushGuardedToolResult(
      [],
      call,
      raw,
      "sess-1",
    );

    expect(out[0].content).toBe(sanitizeToolResultText(redacted, "read_disk"));
    expect(log).toHaveBeenCalledTimes(1);
    const payload: any = (log.mock.calls as any[])[0][0];
    expect(payload).toMatchObject({
      action: "guardrail.tool_result_redacted",
      resource: "guardrail_policy",
      resourceId: "pol-1",
      detail: {
        toolName: "read_disk",
        action: "redact",
        policyLabels: ["密钥脱敏/env password"],
        hitCount: 1,
        sessionId: "sess-1",
      },
    });
    expect(Object.keys(payload.detail).sort()).toEqual([
      "action",
      "hitCount",
      "policyLabels",
      "sessionId",
      "toolName",
    ]);
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("SuperSecret123");
    expect(serialized).not.toContain("DB_PASSWORD=***");
    expect(serialized).not.toContain("DB_PASSWORD=[REDACTED]");
    expect(serialized).not.toContain("观察：磁盘");
  });

  it("block：写审计且 action 为 block，resourceId 缺失命中 id 时回退 runtime", async () => {
    const { runtime } = harness();
    const raw = "机密：ALPHA_ONLY_SECRET_TEXT";
    const log = jest.fn(async () => undefined);
    runtime.setAuditPort({ log });
    runtime.setGuardrails({
      evaluateText: async () =>
        guardrailResult({
          action: "block",
          blocked: true,
          output: raw,
          hits: [
            { policyName: "机密拦截", ruleLabel: "secret phrase" },
            { policyName: "机密拦截", ruleLabel: "secret phrase" },
            { policyName: "机密拦截", ruleLabel: "secret phrase" },
            { policyName: "机密拦截", ruleLabel: "secret phrase" },
            { policyName: "机密拦截", ruleLabel: "secret phrase" },
            { policyName: "机密拦截", ruleLabel: "secret phrase" },
          ],
        }),
    });

    const out = await (runtime as any).pushGuardedToolResult([], call, raw);

    expect(out[0].content).toContain("工具结果被内容安全护栏阻断");
    expect(log).toHaveBeenCalledTimes(1);
    const payload: any = (log.mock.calls as any[])[0][0];
    expect(payload).toMatchObject({
      action: "guardrail.tool_result_redacted",
      resource: "guardrail_policy",
      resourceId: "runtime",
      detail: {
        toolName: "read_disk",
        action: "block",
        policyLabels: ["机密拦截/secret phrase"],
        hitCount: 6,
      },
    });
    expect(payload.detail).not.toHaveProperty("sessionId");
    expect(JSON.stringify(payload)).not.toContain("ALPHA_ONLY_SECRET_TEXT");
  });

  it("allow / flag / redact 但 output 未变 / 审计端口缺席：均不写审计", async () => {
    const raw = "观察：磁盘 82%";
    for (const action of ["allow", "flag", "redact"]) {
      const { runtime } = harness();
      const log = jest.fn(async () => undefined);
      runtime.setAuditPort({ log });
      runtime.setGuardrails({
        evaluateText: async () =>
          guardrailResult({
            action,
            output: action === "redact" ? raw : "",
            hits:
              action === "flag"
                ? [
                    {
                      policyId: "pol-2",
                      policyName: "提示审计",
                      ruleLabel: "audit",
                    },
                  ]
                : [],
          }),
      });
      await (runtime as any).pushGuardedToolResult([], call, raw);
      expect(log).not.toHaveBeenCalled();
    }

    const { runtime } = harness();
    const evaluateText = jest.fn(async () =>
      guardrailResult({
        action: "redact",
        output: "脱敏后内容",
        hits: [{ policyId: "pol-3", policyName: "密钥脱敏", ruleLabel: "env" }],
      }),
    );
    runtime.setGuardrails({ evaluateText });
    const out = await (runtime as any).pushGuardedToolResult([], call, raw);
    expect(out[0].content).toBe(
      sanitizeToolResultText("脱敏后内容", "read_disk"),
    );
  });

  it("审计抛错：fail-open 只 warn，不影响回灌文本与脱敏行为", async () => {
    const { runtime } = harness();
    const raw = "观察：磁盘 82%，DB_PASSWORD=SuperSecret123";
    const redacted = "观察：磁盘 82%，DB_PASSWORD=***";
    runtime.setAuditPort({
      log: async () => {
        throw new Error("audit db down");
      },
    });
    runtime.setGuardrails({
      evaluateText: async () =>
        guardrailResult({
          action: "redact",
          output: redacted,
          hits: [
            {
              policyId: "pol-1",
              policyName: "密钥脱敏",
              ruleLabel: "env password",
            },
          ],
        }),
    });

    const out = await (runtime as any).pushGuardedToolResult([], call, raw);

    expect(out[0].content).toBe(sanitizeToolResultText(redacted, "read_disk"));
    expect(out[0].content).not.toContain("SuperSecret123");
  });

  it("detail 白名单有界：toolName 截断 64、policyLabels 去重后最多 5 个", async () => {
    const { runtime } = harness();
    const log = jest.fn(async () => undefined);
    runtime.setAuditPort({ log });
    const longToolName = "t".repeat(120);
    runtime.setGuardrails({
      evaluateText: async () =>
        guardrailResult({
          action: "redact",
          output: "[REDACTED]",
          hits: Array.from({ length: 8 }, (_, i) => ({
            policyId: `pol-${i}`,
            policyName: "策略",
            ruleLabel: `规则${i}`,
          })),
        }),
    });

    await (runtime as any).pushGuardedToolResult(
      [],
      { ...call, function: { name: longToolName, arguments: "{}" } },
      "原文敏感数据 NEVER_LOG_THIS",
    );

    expect(log).toHaveBeenCalledTimes(1);
    const payload: any = (log.mock.calls as any[])[0][0];
    expect(payload.resourceId).toBe("pol-0");
    expect(payload.detail.toolName).toHaveLength(64);
    expect(payload.detail.policyLabels).toHaveLength(5);
    expect(new Set(payload.detail.policyLabels).size).toBe(5);
    expect(payload.detail.hitCount).toBe(8);
    expect(JSON.stringify(payload)).not.toContain("NEVER_LOG_THIS");
  });
});
