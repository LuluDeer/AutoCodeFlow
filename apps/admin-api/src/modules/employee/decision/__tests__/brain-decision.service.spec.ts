import { BrainDecisionService, isRedTier } from "../brain-decision.service";
import type { EmployeeDecision } from "../../entities/employee-decision.entity";

function row(overrides: Partial<EmployeeDecision> = {}): EmployeeDecision {
  return {
    id: "d-1",
    employeeId: "e-1",
    cloneId: "c-1",
    threadId: "t-1",
    kind: "fact",
    subjectType: "customer",
    subjectId: "acct-1",
    question: "预算以哪个为准？",
    options: [
      { key: "A", label: "10 万", impact: "保守" },
      { key: "B", label: "8 万", impact: "激进" },
    ],
    chosen: null,
    rationale: null,
    policyVersion: null,
    status: "proposed",
    decidedBy: null,
    needsHuman: false,
    slaAt: new Date(),
    // 迁移 1790000000365：升级链两列（缺省「未升级」，见 escalation 迁移头注）。
    escalatedToEmployeeId: null,
    escalatedAt: null,
    createdAt: new Date(),
    decidedAt: null,
    ...overrides,
  };
}

function harness(
  opts: {
    approvalPolicy?: unknown;
    aiContent?: string;
    aiThrow?: boolean;
  } = {},
) {
  const decision = row();
  const version = {
    id: "v-uuid-3",
    employeeId: "e-1",
    version: 3,
    status: "published",
    personaPrompt: "谨慎的财务助理",
    approvalPolicy: opts.approvalPolicy ?? {
      tiers: [{ action: "notify.send", tier: "yellow" }],
    },
  };
  const versions = {
    findOne: jest.fn(async () => version),
  };
  const employees = {
    findOne: jest.fn(async () => ({ id: "e-1", currentVersionId: version.id })),
  };
  const ai = {
    chatMultimodal: jest.fn(async () => {
      if (opts.aiThrow) throw new Error("provider down");
      return {
        content:
          opts.aiContent ??
          '```json\n{"chosen":"A","rationale":"以书面记录为准","confidence":0.91}\n```',
        usage: { tokensIn: 10, tokensOut: 10 },
        model: "stub",
      };
    }),
  };
  const decisions = {
    getEntity: jest.fn(async () => decision),
    get: jest.fn(async () => ({ ...decision })),
    markNeedsHuman: jest.fn(async (_id: string, reason: string) => ({
      ...decision,
      needsHuman: true,
      markReason: reason,
    })),
    applyBrain: jest.fn(
      async (_id: string, input: Record<string, unknown>) => ({
        ...decision,
        status: "decided",
        decidedBy: "brain",
        ...input,
      }),
    ),
  };
  const service = new BrainDecisionService(
    versions as never,
    employees as never,
    ai as never,
    decisions as never,
  );
  return { service, decision, version, versions, employees, ai, decisions };
}

describe("isRedTier", () => {
  it("只认 red 且命中 subject/kind 的动作", () => {
    expect(
      isRedTier(
        { tiers: [{ action: "customer.refund", tier: "red" }] },
        { subjectType: "customer", subjectId: "acct-1", kind: "strategy" },
      ),
    ).toBe(true);
    expect(
      isRedTier(
        { tiers: [{ action: "notify.send", tier: "red" }] },
        { subjectType: "customer", subjectId: "acct-1", kind: "fact" },
      ),
    ).toBe(false);
    expect(
      isRedTier(
        { tiers: { "decision.resolve": "red" } },
        { subjectType: "order", subjectId: "o-1", kind: "fact" },
      ),
    ).toBe(true);
  });
});

describe("BrainDecisionService.decide", () => {
  it("合法 JSON + 高置信 → decided/brain/policy_version", async () => {
    const h = harness();
    const result = await h.service.decide("d-1");
    expect(result.status).toBe("decided");
    expect(h.decisions.applyBrain).toHaveBeenCalledWith(
      "d-1",
      expect.objectContaining({
        chosen: "A",
        rationale: "以书面记录为准",
        policyVersion: "v3",
        brainVersion: "v-uuid-3",
      }),
    );
    expect(h.decisions.markNeedsHuman).not.toHaveBeenCalled();
  });

  it("低置信 fail-closed（保持 proposed + needsHuman）", async () => {
    const h = harness({
      aiContent: '{"chosen":"A","rationale":"ok","confidence":0.5}',
    });
    await h.service.decide("d-1");
    expect(h.decisions.applyBrain).not.toHaveBeenCalled();
    expect(h.decisions.markNeedsHuman).toHaveBeenCalledWith(
      "d-1",
      "AI_LOW_CONFIDENCE",
    );
  });

  it("AI 调用失败 fail-closed", async () => {
    const h = harness({ aiThrow: true });
    await h.service.decide("d-1");
    expect(h.decisions.applyBrain).not.toHaveBeenCalled();
    expect(h.decisions.markNeedsHuman).toHaveBeenCalledWith(
      "d-1",
      "AI_CALL_FAILED",
    );
  });

  it("chosen 不在 options / JSON 非法 → fail-closed", async () => {
    const badChoice = harness({
      aiContent: '{"chosen":"C","rationale":"x","confidence":0.9}',
    });
    await badChoice.service.decide("d-1");
    expect(badChoice.decisions.markNeedsHuman).toHaveBeenCalledWith(
      "d-1",
      "AI_CHOSEN_NOT_IN_OPTIONS",
    );
    const badJson = harness({ aiContent: "不是 JSON" });
    await badJson.service.decide("d-1");
    expect(badJson.decisions.markNeedsHuman).toHaveBeenCalledWith(
      "d-1",
      "AI_JSON_INVALID",
    );
  });

  it("红档拒绝 brain（不调 AI，只能人工）", async () => {
    const h = harness({
      approvalPolicy: {
        tiers: [{ action: "customer.fact", tier: "red" }],
      },
    });
    const result = await h.service.decide("d-1");
    expect(h.ai.chatMultimodal).not.toHaveBeenCalled();
    expect(h.decisions.applyBrain).not.toHaveBeenCalled();
    expect(h.decisions.markNeedsHuman).toHaveBeenCalledWith(
      "d-1",
      "RED_TIER_HUMAN_ONLY",
    );
    expect((result as { needsHuman?: boolean }).needsHuman).toBe(true);
  });
});
