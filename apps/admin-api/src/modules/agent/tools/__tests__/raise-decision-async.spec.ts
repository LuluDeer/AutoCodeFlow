import {
  RAISE_DECISION_ASYNC_BLOCKING_HINT,
  RAISE_DECISION_ASYNC_TOOL_NAME,
  RAISE_DECISION_ASYNC_TOOL_SPEC,
  executeRaiseDecisionAsync,
  type RaiseDecisionAsyncDeps,
  type RaiseDecisionAsyncResult,
} from "../raise-decision-async";

/**
 * `raise_decision_async` 单测（无 DI、无 DB）。
 *
 * 钉住三件事：
 *  - spec 形状：read tier / 不绑资源 / 5 个必填参数 / 自由文本字段；
 *  - 返回体**必须**带 `blocking: true` 与未决项语义（无人值守会话不等回执）；
 *  - 缺会话上下文时零写入（不调用落库口）。
 */

const SESSION_ID = "s-1";

function makeDecision(
  overrides: Partial<RaiseDecisionAsyncResult> = {},
): RaiseDecisionAsyncResult {
  return {
    id: "d-1",
    status: "proposed",
    kind: "fact",
    subjectType: "customer",
    subjectId: "acct-1",
    question: "预算以哪个为准？",
    options: [{ key: "A" }, { key: "B" }],
    slaAt: "2026-01-01T00:30:00.000Z",
    ...overrides,
  };
}

function makeDeps(result: RaiseDecisionAsyncResult = makeDecision()) {
  const raiseFromSession = jest.fn(async () => result);
  const deps: RaiseDecisionAsyncDeps = { raiseFromSession };
  return { deps, raiseFromSession };
}

const validArgs = {
  kind: "fact",
  subjectType: "customer",
  subjectId: "acct-1",
  question: "预算以哪个为准？",
  options: [
    { key: "A", label: "10 万", impact: "保守" },
    { key: "B", label: "8 万", impact: "激进" },
  ],
};

describe("raise_decision_async · spec", () => {
  it("名字与 raise_decision 区分开（无人值守侧的独立入口）", () => {
    expect(RAISE_DECISION_ASYNC_TOOL_SPEC.name).toBe("raise_decision_async");
    expect(RAISE_DECISION_ASYNC_TOOL_NAME).toBe("raise_decision_async");
    expect(RAISE_DECISION_ASYNC_TOOL_SPEC.name).not.toBe("raise_decision");
  });

  it("read tier、效果在调用内收敛、不绑定既有资源（与 raise_decision 同口径）", () => {
    expect(RAISE_DECISION_ASYNC_TOOL_SPEC.tier).toBe("read");
    expect(RAISE_DECISION_ASYNC_TOOL_SPEC.effectBound).toBe("call");
    expect(RAISE_DECISION_ASYNC_TOOL_SPEC.resourceKind).toBe("none");
    // 刻意不挂逐工具审批：它就是升级通道本身，挂审批等于通道自己先要批。
    expect(RAISE_DECISION_ASYNC_TOOL_SPEC.approvalRequired).toBeUndefined();
    expect(RAISE_DECISION_ASYNC_TOOL_SPEC.hardDisabled).toBeUndefined();
  });

  it("参数契约：5 个必填、options 至少 2 项、不接受额外字段", () => {
    const params = RAISE_DECISION_ASYNC_TOOL_SPEC.parameters as {
      type: string;
      required: string[];
      additionalProperties: boolean;
      properties: Record<string, any>;
    };
    expect(params.type).toBe("object");
    expect(params.additionalProperties).toBe(false);
    expect(params.required).toEqual([
      "kind",
      "subjectType",
      "subjectId",
      "question",
      "options",
    ]);
    expect(params.properties.kind.enum).toEqual(["fact", "strategy"]);
    expect(params.properties.options.minItems).toBe(2);
    // 身份类字段一个都不许出现在参数里（服务端从会话快照读 employeeId）。
    expect(Object.keys(params.properties)).not.toContain("employeeId");
    expect(Object.keys(params.properties)).not.toContain("sessionId");
  });

  it("自由文本字段声明齐（question / options / evidence 会带换行与符号）", () => {
    expect(RAISE_DECISION_ASYNC_TOOL_SPEC.freeTextFields).toEqual([
      "question",
      "options",
      "evidence",
    ]);
  });
});

describe("raise_decision_async · 执行体", () => {
  it("返回体带 blocking: true 与未决项提示（不等回执、要说清谁还没答）", async () => {
    const { deps, raiseFromSession } = makeDeps();

    const result = await executeRaiseDecisionAsync(
      validArgs,
      { sessionId: SESSION_ID },
      deps,
    );

    expect(result.blocking).toBe(true);
    expect(result.blockingHint).toBe(RAISE_DECISION_ASYNC_BLOCKING_HINT);
    // 提示必须同时讲清「没拿到回执」「不会挂起」「超时谁接管」。
    expect(RAISE_DECISION_ASYNC_BLOCKING_HINT).toContain("没有拿到回执");
    expect(RAISE_DECISION_ASYNC_BLOCKING_HINT).toContain("不会挂起等待");
    expect(RAISE_DECISION_ASYNC_BLOCKING_HINT).toContain("升级链");
    expect(result.awaiting).toEqual({
      status: "proposed",
      answeredBy: null,
      escalateAfter: "2026-01-01T00:30:00.000Z",
      onTimeout: "manager_takeover_or_human",
    });
    // 落库只发生一次，参数原样透传给服务层（校验只有一份实现）。
    expect(raiseFromSession).toHaveBeenCalledTimes(1);
    expect(raiseFromSession).toHaveBeenCalledWith(validArgs, SESSION_ID);
    expect(result).toMatchObject({
      ok: true,
      decisionId: "d-1",
      status: "proposed",
      optionKeys: ["A", "B"],
      slaAt: "2026-01-01T00:30:00.000Z",
    });
  });

  it("缺会话上下文：抛错且零写入（不假装请示已登记）", async () => {
    const { deps, raiseFromSession } = makeDeps();

    await expect(
      executeRaiseDecisionAsync(validArgs, {}, deps),
    ).rejects.toThrow(/缺少服务端会话上下文/);
    await expect(
      executeRaiseDecisionAsync(validArgs, undefined, deps),
    ).rejects.toThrow(/缺少服务端会话上下文/);
    expect(raiseFromSession).not.toHaveBeenCalled();
  });

  it("参数不是对象：抛错且零写入", async () => {
    const { deps, raiseFromSession } = makeDeps();

    await expect(
      executeRaiseDecisionAsync(null, { sessionId: SESSION_ID }, deps),
    ).rejects.toThrow(/参数必须是 JSON object/);
    expect(raiseFromSession).not.toHaveBeenCalled();
  });

  it("服务层拒绝（零写入）：错误原样上抛，不包装成成功", async () => {
    const deps: RaiseDecisionAsyncDeps = {
      raiseFromSession: jest.fn(async () => {
        throw new Error("raise_decision: options 至少 2 项");
      }),
    };

    await expect(
      executeRaiseDecisionAsync(validArgs, { sessionId: SESSION_ID }, deps),
    ).rejects.toThrow(/options 至少 2 项/);
  });
});
