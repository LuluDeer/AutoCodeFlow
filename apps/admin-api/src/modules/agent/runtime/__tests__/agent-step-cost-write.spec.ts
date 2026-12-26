/**
 * W40-6 / X-23：步骤成本与提示版本的**写入路径**单测。
 *
 * 三段覆盖（每一段都是「错一个就会静默错账」的判据）：
 *   ① 归一化：成本只接受有限非负整数（NaN / 负数 / 小数 ⇒ null），版本串 trim + 截断；
 *   ② `AgentSessionService.appendStep`：把写入点带下来的两列**原样落库**；
 *      没带 ⇒ **NULL（不是 0、不是空串）**——这就是读面「未记录」的来源；
 *   ③ `AgentRuntimeService.run`：模型步用**当次**路由与用量查价，查价口缺席 / 无价
 *      ⇒ 成本 NULL 但会话照常收敛（记账是旁路，不得影响主链）；提示版本写占位值。
 *
 * 验收级别：单测 / 内存替身（假仓储 + 假 TypeORM EntityManager + 假 LLM）。
 * 不证明真实 PG 上的 bigint 列写入语义——那条由迁移用例与真实 PG 套件覆盖。
 */
import { AgentModule } from "../../agent.module";
import { AgentRuntimeService } from "../agent-runtime.service";
import { AgentSessionService } from "../agent-session.service";
import { AgentStepCostService } from "../agent-step-cost.service";
import {
  AGENT_STEP_PROMPT_VERSION_UNVERSIONED,
  normalizeCostMicroUsd,
  normalizePromptVersion,
} from "../agent-step-meta";

type Any = Record<string, any>;

describe("agent-step-meta · 归一化（W40-6）", () => {
  it("成本：有限非负整数才留值，其余一律 null", () => {
    expect(normalizeCostMicroUsd(0)).toBe(0);
    expect(normalizeCostMicroUsd(7000)).toBe(7000);
    expect(normalizeCostMicroUsd(12.9)).toBe(12);
    expect(normalizeCostMicroUsd(-1)).toBeNull();
    expect(normalizeCostMicroUsd(Number.NaN)).toBeNull();
    expect(normalizeCostMicroUsd(Number.POSITIVE_INFINITY)).toBeNull();
    expect(normalizeCostMicroUsd(null)).toBeNull();
    expect(normalizeCostMicroUsd(undefined)).toBeNull();
  });

  it("版本串：trim 空串 ⇒ null，超长按列宽(64)截断，不哈希不改写", () => {
    expect(normalizePromptVersion("  v42  ")).toBe("v42");
    expect(normalizePromptVersion("   ")).toBeNull();
    expect(normalizePromptVersion(null)).toBeNull();
    const long = "x".repeat(80);
    expect(normalizePromptVersion(long)).toHaveLength(64);
    expect(normalizePromptVersion(AGENT_STEP_PROMPT_VERSION_UNVERSIONED)).toBe(
      "unversioned",
    );
  });
});

/* ── ② appendStep：两列原样落库，缺省即 NULL ─────────────────────── */

function qbChain(): Any {
  const qb: Any = {};
  for (const k of ["update", "set", "where", "andWhere", "select", "orderBy"]) {
    qb[k] = () => qb;
  }
  qb.execute = async () => ({ affected: 1 });
  qb.getRawOne = async () => ({ maxSeq: 0 });
  return qb;
}

function sessionHarness(): { svc: AgentSessionService; em: Any } {
  const qb = qbChain();
  const em: Any = {
    createQueryBuilder: () => qb,
    create: jest.fn((_cls: unknown, v: Any) => ({
      id: "step-1",
      seq: 1,
      ...v,
    })),
    save: async (v: unknown) => v,
    findOne: async () => ({ id: "s-1", status: "running" }),
  };
  const sessions: Any = {
    createQueryBuilder: () => qb,
    findOne: async () => ({ id: "s-1", status: "running" }),
    manager: {
      transaction: async (cb: (e: unknown) => Promise<unknown>) => cb(em),
    },
  };
  const svc = new AgentSessionService(
    sessions as never,
    { find: async () => [] } as never,
    { find: async () => [] } as never,
    { resolveBudget: () => ({}) } as never,
    { sessionFinished: async () => undefined } as never,
  );
  jest.spyOn(svc, "tryAppendEvent").mockResolvedValue(1 as never);
  return { svc, em };
}

const createdRow = (em: Any): Any => em.create.mock.calls[0][1] as Any;

describe("AgentSessionService.appendStep · 成本/提示版本落库（W40-6）", () => {
  it("写入点带下来的两列原样落库", async () => {
    const { svc, em } = sessionHarness();
    await svc.appendStep("s-1", {
      role: "assistant",
      content: "结论",
      tokensIn: 10,
      tokensOut: 5,
      provider: "qwen",
      model: "qwen-vl-max",
      costMicroUsd: 7000,
      promptVersion: "v42",
    });
    const row = createdRow(em);
    expect(row.costMicroUsd).toBe(7000);
    expect(row.promptVersion).toBe("v42");
  });

  it("没带 ⇒ NULL（不是 0、不是空串）：读面才能显示「未记录」", async () => {
    const { svc, em } = sessionHarness();
    await svc.appendStep("s-1", {
      role: "assistant",
      content: "结论",
      tokensIn: 10,
      tokensOut: 5,
    });
    const row = createdRow(em);
    expect(row.costMicroUsd).toBeNull();
    expect(row.costMicroUsd).not.toBe(0);
    expect(row.promptVersion).toBeNull();
    expect(row.promptVersion).not.toBe("");
  });

  it("非法值在落库前收敛（成本 -1 ⇒ NULL，超长版本串截断到 64）", async () => {
    const { svc, em } = sessionHarness();
    await svc.appendStep("s-1", {
      role: "assistant",
      costMicroUsd: -1,
      promptVersion: `${"v".repeat(70)}`,
    });
    const row = createdRow(em);
    expect(row.costMicroUsd).toBeNull();
    expect(String(row.promptVersion)).toHaveLength(64);
  });
});

describe("AgentModule · 查价口接线（W40-6）", () => {
  it("AgentStepCostService 必须是本模块的 provider（否则 onModuleInit 取不到、成本恒 NULL）", () => {
    const providers =
      (Reflect.getMetadata("providers", AgentModule) as unknown[]) ?? [];
    expect(providers).toContain(AgentStepCostService);
  });
});

/* ── ③ runtime 写入点：当次路由 + 当次用量，缺席即 NULL ──────────── */

function runtimeHarness(): {
  runtime: AgentRuntimeService;
  appended: Any[];
} {
  const session: Any = {
    id: "sess-cost",
    status: "pending",
    totalSteps: 0,
    budgetJson: null,
    contextJson: null,
    waitingFor: null,
    startedAt: new Date(),
    contextFoldStreak: 0,
  };
  const appended: Any[] = [];
  const sessionService = {
    requireById: jest.fn(async () => session),
    markRunning: jest.fn(async () => {
      session.status = "running";
      return true;
    }),
    listSteps: jest.fn(async () => []),
    listToolCalls: jest.fn(async () => []),
    getUsage: jest.fn(async () => ({
      steps: 0,
      tokensIn: 0,
      tokensOut: 0,
      wallClockMs: 0,
    })),
    appendStep: jest.fn(async (_id: string, input: Any) => {
      appended.push(input);
      return {
        id: `step-${appended.length}`,
        eventSeq: appended.length,
        ...input,
      };
    }),
    finish: jest.fn(async (_id: string, status: string) => {
      session.status = status;
    }),
    recordToolCall: jest.fn(async (input: Any) => input),
    tryAppendEvent: jest.fn(async () => 1),
    markWaiting: jest.fn(async () => undefined),
    claimAutoResume: jest.fn(async () => true),
    recordContextFold: jest.fn(async () => undefined),
    updateToolCallByToolCallId: jest.fn(async () => true),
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
    chatMultimodal: jest.fn(async () => ({
      content: "结论",
      toolCalls: [],
      usage: { tokensIn: 7, tokensOut: 3 },
      model: "qwen-vl-max",
    })),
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
  runtime.llmRetryOptions = { sleep: async () => undefined, random: () => 0.5 };
  return { runtime, appended };
}

const assistantStep = (appended: Any[]): Any =>
  appended.find((s) => s.role === "assistant") as Any;

describe("AgentRuntimeService.run · 模型步成本与提示版本（W40-6）", () => {
  it("有查价口：用**当次** provider/model/tokens 算出的成本落库，版本写占位值", async () => {
    const h = runtimeHarness();
    const resolver = jest.fn(async (_input: Any) => 4242);
    h.runtime.stepCostResolver = resolver;

    await h.runtime.run("sess-cost");

    expect(resolver).toHaveBeenCalledTimes(1);
    expect(resolver.mock.calls[0][0]).toEqual({
      provider: "qwen",
      model: "qwen-vl-max",
      tokensIn: 7,
      tokensOut: 3,
    });
    const step = assistantStep(h.appended);
    expect(step.costMicroUsd).toBe(4242);
    expect(step.promptVersion).toBe(AGENT_STEP_PROMPT_VERSION_UNVERSIONED);
  });

  it("无单价（查价口返回 null）⇒ 成本 NULL 而不是 0，会话照常收敛", async () => {
    const h = runtimeHarness();
    h.runtime.stepCostResolver = jest.fn(async () => null);

    const out = await h.runtime.run("sess-cost");

    const step = assistantStep(h.appended);
    expect(step.costMicroUsd).toBeNull();
    expect(step.costMicroUsd).not.toBe(0);
    expect(out).toMatchObject({ status: "succeeded" });
  });

  it("查价口缺席（单测/无价目表装配）⇒ 成本 NULL，主链逐字不变", async () => {
    const h = runtimeHarness();

    const out = await h.runtime.run("sess-cost");

    const step = assistantStep(h.appended);
    expect(step.costMicroUsd).toBeNull();
    expect(step.promptVersion).toBe(AGENT_STEP_PROMPT_VERSION_UNVERSIONED);
    expect(out).toMatchObject({ status: "succeeded" });
  });
});
