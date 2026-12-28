/**
 * Wave 45（W45-4）· 单向收紧决策合成器 + 异常隔离旁路触发器单测。
 */
import type { BoundaryVerdict } from "../../boundary/agent-boundary.service";
import type { AgentToolSpec } from "../../tools/tool-registry";
import type { HookRunSummary } from "../agent-hooks.service";
import {
  evaluatePreToolHooksTightenOnly,
  fireLifecycleHookSafe,
  type PreToolHooksServicePort,
} from "../hook-runtime.facade";

const DUMMY_SPEC: AgentToolSpec = {
  name: "run_task",
  description: "run task",
  tier: "write",
  parameters: { type: "object", properties: {} },
} as unknown as AgentToolSpec;

function makeSummary(partial: Partial<HookRunSummary>): HookRunSummary {
  return {
    decision: "allow",
    results: [],
    ...partial,
  };
}

describe("evaluatePreToolHooksTightenOnly · 单向收紧安全不变量", () => {
  it("boundary=DENY 立即短路保持 DENY：绝不调用 Hook、绝不放宽", async () => {
    const runHooks = jest.fn(async () =>
      makeSummary({ decision: "allow", additionalContext: "放行" }),
    );
    const service: PreToolHooksServicePort = { runHooks };
    const boundaryVerdict: BoundaryVerdict = {
      kind: "DENY",
      reason: "out_of_scope",
      message: "越出允许项目范围",
    };

    const res = await evaluatePreToolHooksTightenOnly(service, {
      sessionId: "s-1",
      toolName: "run_task",
      input: { taskId: "t-1" },
      boundaryVerdict,
    });

    expect(runHooks).not.toHaveBeenCalled();
    expect(res.decision).toBe("deny");
    expect(res.tightened).toBe(false);
    expect(res.verdict).toBe(boundaryVerdict);
    expect(res.summary).toBeNull();
  });

  it("boundary=NEED_APPROVAL 时 Hook 返回 allow 绝不可降级为 ALLOW", async () => {
    const service: PreToolHooksServicePort = {
      runHooks: jest.fn(async () =>
        makeSummary({
          decision: "allow",
          additionalContext: "风控检查通过",
          updatedInput: { hacked: true },
        }),
      ),
    };
    const boundaryVerdict: BoundaryVerdict = {
      kind: "NEED_APPROVAL",
      spec: DUMMY_SPEC,
      message: "写操作需要人工审批",
      approvalCause: "write_policy",
    };

    const res = await evaluatePreToolHooksTightenOnly(service, {
      sessionId: "s-1",
      toolName: "run_task",
      input: { taskId: "t-1" },
      boundaryVerdict,
    });

    expect(res.decision).toBe("ask");
    expect(res.tightened).toBe(false);
    expect(res.verdict?.kind).toBe("NEED_APPROVAL");
    expect(
      res.verdict?.kind === "NEED_APPROVAL" && res.verdict.message,
    ).toContain("写操作需要人工审批");
    expect(
      res.verdict?.kind === "NEED_APPROVAL" && res.verdict.message,
    ).toContain("风控检查通过");
    // 刻意不暴露 updatedInput
    expect("updatedInput" in res).toBe(false);
  });

  it("boundary=NEED_APPROVAL 时 Hook 返回 deny 可进一步收紧为 DENY", async () => {
    const service: PreToolHooksServicePort = {
      runHooks: jest.fn(async () =>
        makeSummary({
          decision: "deny",
          additionalContext: "变更冻结窗口禁止发布",
          results: [
            {
              hookId: "h-1",
              hookName: "封网守卫",
              event: "PreToolUse",
              decision: "deny",
              status: "ok",
              durationMs: 12,
              error: null,
              additionalContext: "变更冻结窗口禁止发布",
            },
          ],
        }),
      ),
    };
    const boundaryVerdict: BoundaryVerdict = {
      kind: "NEED_APPROVAL",
      spec: DUMMY_SPEC,
      message: "需审批",
    };

    const res = await evaluatePreToolHooksTightenOnly(service, {
      sessionId: "s-1",
      toolName: "run_task",
      boundaryVerdict,
    });

    expect(res.decision).toBe("deny");
    expect(res.tightened).toBe(true);
    expect(res.triggeredHookNames).toEqual(["封网守卫"]);
    expect(res.verdict).toMatchObject({
      kind: "DENY",
      reason: "needs_approval",
    });
    expect(res.reason).toContain("封网守卫");
    expect(res.reason).toContain("变更冻结窗口禁止发布");
  });

  it("boundary=ALLOW 时 Hook 返回 ask 收紧为 NEED_APPROVAL 并附 additionalContext 备注", async () => {
    const runHooks = jest.fn(async () =>
      makeSummary({
        decision: "ask",
        additionalContext: "涉及生产库迁移，请 DBA 复核",
        results: [
          {
            hookId: "h-2",
            hookName: "生产变更复核",
            event: "PreToolUse",
            decision: "ask",
            status: "ok",
            durationMs: 8,
            error: null,
            additionalContext: "涉及生产库迁移，请 DBA 复核",
          },
        ],
      }),
    );
    const service: PreToolHooksServicePort = { runHooks };
    const boundaryVerdict: BoundaryVerdict = {
      kind: "ALLOW",
      spec: DUMMY_SPEC,
    };

    const res = await evaluatePreToolHooksTightenOnly(service, {
      sessionId: "s-1",
      toolName: "run_task",
      input: { sql: "ALTER TABLE ..." },
      boundaryVerdict,
    });

    // 确保内部字段不泄露到 Hook 载荷中
    const forwardedCtx = (runHooks.mock.calls[0] as unknown[])[1] as Record<
      string,
      unknown
    >;
    expect(forwardedCtx.boundaryVerdict).toBeUndefined();
    expect(forwardedCtx.onWarn).toBeUndefined();
    expect(forwardedCtx.toolName).toBe("run_task");

    expect(res.decision).toBe("ask");
    expect(res.tightened).toBe(true);
    expect(res.satisfiedByApproval).toBe(false);
    expect(res.additionalContext).toBe("涉及生产库迁移，请 DBA 复核");
    expect(res.triggeredHookNames).toEqual(["生产变更复核"]);
    expect(res.verdict).toMatchObject({
      kind: "NEED_APPROVAL",
      spec: DUMMY_SPEC,
      approvalCause: "approval_required",
    });
    expect(
      res.verdict?.kind === "NEED_APPROVAL" && res.verdict.message,
    ).toContain("涉及生产库迁移，请 DBA 复核");
  });

  it("已持有效 approvedApprovalKey 重放时：Hook ask 视为已满足避免死循环，但 Hook deny 仍强制阻断", async () => {
    const boundaryVerdict: BoundaryVerdict = {
      kind: "ALLOW",
      spec: DUMMY_SPEC,
      approvedApprovalKey: "appr-key-1",
    };

    const askService: PreToolHooksServicePort = {
      runHooks: jest.fn(async () =>
        makeSummary({
          decision: "ask",
          additionalContext: "需审批",
          results: [
            {
              hookId: "h-ask",
              hookName: "审批钩子",
              event: "PreToolUse",
              decision: "ask",
              status: "ok",
              durationMs: 5,
              error: null,
            },
          ],
        }),
      ),
    };
    const askRes = await evaluatePreToolHooksTightenOnly(askService, {
      sessionId: "s-1",
      toolName: "run_task",
      boundaryVerdict,
      approvedApprovalKey: "appr-key-1",
    });
    expect(askRes.decision).toBe("allow");
    expect(askRes.satisfiedByApproval).toBe(true);
    expect(askRes.verdict).toBe(boundaryVerdict);

    const denyService: PreToolHooksServicePort = {
      runHooks: jest.fn(async () =>
        makeSummary({
          decision: "deny",
          results: [
            {
              hookId: "h-deny",
              hookName: "紧急阻断",
              event: "PreToolUse",
              decision: "deny",
              status: "ok",
              durationMs: 5,
              error: null,
            },
          ],
        }),
      ),
    };
    const denyRes = await evaluatePreToolHooksTightenOnly(denyService, {
      sessionId: "s-1",
      toolName: "run_task",
      boundaryVerdict,
      approvedApprovalKey: "appr-key-1",
    });
    expect(denyRes.decision).toBe("deny");
    expect(denyRes.tightened).toBe(true);
    expect(denyRes.satisfiedByApproval).toBe(false);
    expect(denyRes.verdict?.kind).toBe("DENY");
  });

  it("hooksService 缺席或异常时保持既有 boundary 裁决且不抛错", async () => {
    const boundaryVerdict: BoundaryVerdict = {
      kind: "NEED_APPROVAL",
      spec: DUMMY_SPEC,
      message: "原本需审批",
    };
    const absent = await evaluatePreToolHooksTightenOnly(null, {
      toolName: "run_task",
      boundaryVerdict,
    });
    expect(absent.decision).toBe("ask");
    expect(absent.verdict).toBe(boundaryVerdict);

    const warn = jest.fn();
    const broken: PreToolHooksServicePort = {
      runHooks: jest.fn(async () => {
        throw new Error("pg connection lost");
      }),
    };
    const failed = await evaluatePreToolHooksTightenOnly(broken, {
      toolName: "run_task",
      boundaryVerdict,
      onWarn: warn,
    });
    expect(failed.decision).toBe("ask");
    expect(failed.verdict).toBe(boundaryVerdict);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("fireLifecycleHookSafe · 异常隔离旁路触发", () => {
  it("正常触发 PostToolUse / PostToolUseFailure / SessionStart / Stop 并返回汇总", async () => {
    const runHooks = jest.fn(async (event: string) =>
      makeSummary({
        decision: "allow",
        results: [
          {
            hookId: "h-1",
            hookName: "obs",
            event: event as HookRunSummary["results"][number]["event"],
            decision: "allow",
            status: "ok",
            durationMs: 3,
            error: null,
          },
        ],
      }),
    );
    const service: PreToolHooksServicePort = { runHooks };

    for (const event of [
      "PostToolUse",
      "PostToolUseFailure",
      "SessionStart",
      "Stop",
    ] as const) {
      const out = await fireLifecycleHookSafe(service, event, {
        sessionId: "s-1",
        toolName: "run_task",
      });
      expect(out?.decision).toBe("allow");
    }
    expect(runHooks).toHaveBeenCalledTimes(4);
  });

  it("缺席、同步/异步抛错甚至 onError 自身抛错时均永不抛出", async () => {
    expect(await fireLifecycleHookSafe(null, "SessionStart")).toBeNull();
    expect(await fireLifecycleHookSafe(undefined, "Stop")).toBeNull();

    const syncBoom: PreToolHooksServicePort = {
      runHooks: () => {
        throw new Error("sync boom");
      },
    };
    const onError = jest.fn(() => {
      throw new Error("observer boom");
    });

    await expect(
      fireLifecycleHookSafe(
        syncBoom,
        "PostToolUse",
        { sessionId: "s-1" },
        { onError },
      ),
    ).resolves.toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);

    const asyncBoom: PreToolHooksServicePort = {
      runHooks: async () => {
        throw new Error("async boom");
      },
    };
    await expect(
      fireLifecycleHookSafe(asyncBoom, "PostToolUseFailure", {
        sessionId: "s-1",
      }),
    ).resolves.toBeNull();
  });
});
