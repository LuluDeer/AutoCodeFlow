import { NotFoundException } from "@nestjs/common";

import {
  AGENT_CONTEXT_FOLD_LEDGER_MAX,
  AgentSessionService,
  AppendStepRejectedError,
  computeReviewKey,
  safeTokenCount,
} from "../agent-session.service";
import {
  AGENT_TERMINAL_STATUSES,
  type AgentContextFoldLedgerEntry,
} from "../../entities/agent-session.entity";
import {
  getRuntimeCountersSnapshot,
  resetRuntimeMetrics,
} from "../../../metrics/runtime-metrics-entry";

/** TypeORM 惯用 fake：createQueryBuilder 链式桩。 */
function qbChain(result: unknown = { affected: 1 }) {
  const qb: Record<string, jest.Mock> = {};
  qb.update = jest.fn().mockReturnThis();
  qb.set = jest.fn().mockReturnThis();
  qb.where = jest.fn().mockReturnThis();
  qb.andWhere = jest.fn().mockReturnThis();
  qb.orderBy = jest.fn().mockReturnThis();
  qb.skip = jest.fn().mockReturnThis();
  qb.take = jest.fn().mockReturnThis();
  qb.select = jest.fn().mockReturnThis();
  qb.execute = jest.fn(async () => result);
  qb.getRawOne = jest.fn(async () => ({ maxSeq: 2 }));
  qb.getManyAndCount = jest.fn(async () => [[{ id: "row-1" }], 1]);
  return qb;
}

function harness(sessionRow: Record<string, unknown> | null = { id: "s-1" }) {
  const sessionQb = qbChain();
  const listQb = qbChain();
  const sessions: Record<string, unknown> = {
    create: jest.fn((v: unknown) => ({ id: "s-new", ...(v as object) })),
    save: jest.fn(async (v: unknown) => ({ ...(v as object), id: "s-new" })),
    findOne: jest.fn(async (): Promise<unknown> => sessionRow),
    // ADR-027（替身保真）：update 必须返回 `{ affected }`——否则「条件写命中/未命中」
    // 这条分支在测试里无法表达（返回 undefined ⇒ 被当成未命中），守卫等于没测。
    update: jest.fn(async () => ({ affected: 1 })),
    find: jest.fn(async () => [{ id: "child-1" }]),
    createQueryBuilder: jest.fn((alias?: string) =>
      alias === "s" ? listQb : sessionQb,
    ),
    manager: {
      transaction: jest.fn(async (cb: (em: unknown) => Promise<unknown>) =>
        cb(em),
      ),
    },
  };
  const emQb = qbChain();
  // ADR-027（替身保真）：em 必须是**同一个**对象，用例才能改写它的返回。
  // C2 的拒绝分支要在条件写未命中后按 findOne 读回状态来区分
  // 「已终态」与「行不存在」——默认 null（行不存在）由用例按需覆盖。
  const em = {
    createQueryBuilder: jest.fn(() => emQb),
    create: jest.fn((_cls: unknown, v: unknown) => ({
      id: "step-3",
      ...(v as object),
    })),
    save: jest.fn(async (v: unknown) => v),
    findOne: jest.fn(async (): Promise<unknown> => null),
  };
  const toolCalls = {
    create: jest.fn((v: unknown) => ({ id: "tc-1", ...(v as object) })),
    save: jest.fn(async (v: unknown) => v),
    find: jest.fn(async () => [{ id: "tc-1" }]),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const budgetService = {
    resolveBudget: jest.fn(() => ({
      maxSteps: 40,
      maxTokens: 1000,
      wallClockMs: 60000,
      maxToolCalls: 20,
    })),
  };
  const notify = {
    sessionFinished: jest.fn(async () => undefined),
    staleSweepConverged: jest.fn(async () => undefined),
  };
  const svc = new AgentSessionService(
    sessions as never,
    { find: jest.fn(async () => [{ id: "step-1" }]) } as never,
    toolCalls as never,
    budgetService as never,
    notify as never,
  );
  return {
    svc,
    sessions,
    sessionQb,
    listQb,
    emQb,
    em,
    toolCalls,
    budgetService,
    notify,
  };
}

describe("AgentSessionService · 创建与查询", () => {
  it("create：缺省字段归 null/safe default，budget 缺省走 resolveBudget", async () => {
    const h = harness();
    const out = await h.svc.create({
      kind: "incident",
      triggerSource: "manual",
    });
    expect(out).toMatchObject({
      kind: "incident",
      status: "pending",
      title: null,
      parentSessionId: null,
      scopeJson: {},
      budgetJson: {
        maxSteps: 40,
        maxTokens: 1000,
        wallClockMs: 60000,
        maxToolCalls: 20,
      },
      totalSteps: 0,
      totalToolCalls: 0,
    });
    expect(h.budgetService.resolveBudget).toHaveBeenCalled();
  });

  it("create：显式 title/parent/context/scope/budget 逐项落位", async () => {
    const h = harness();
    await h.svc.create({
      kind: "sop_review",
      triggerSource: "clarification",
      title: "T",
      parentSessionId: "p-1",
      context: { a: 1 },
      scope: { sops: ["sop-1"] },
      budget: { maxSteps: 1, maxTokens: 2, wallClockMs: 3, maxToolCalls: 4 },
    });
    expect(h.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        parentSessionId: "p-1",
        contextJson: { a: 1 },
        scopeJson: { sops: ["sop-1"] },
        budgetJson: {
          maxSteps: 1,
          maxTokens: 2,
          wallClockMs: 3,
          maxToolCalls: 4,
        },
      }),
    );
  });

  it("create：只有 sop_review + 四锚点齐全才写 reviewKey（64 hex，bump 参与）", async () => {
    const context = {
      sopId: "sop-1",
      cardHash: "card-1",
      contentHash: "hash-1",
      bump: "minor" as const,
    };
    const h = harness();
    await h.svc.create({
      kind: "sop_review",
      triggerSource: "workbench.release-approval",
      createdBy: "user:alice",
      context,
    });
    const written = (h.sessions.create as jest.Mock).mock.calls[0][0];
    expect(written.reviewKey).toMatch(/^[0-9a-f]{64}$/);
    expect(written.reviewKey).toBe(
      computeReviewKey({ createdBy: "user:alice", context }),
    );

    const h2 = harness();
    await h2.svc.create({
      kind: "sop_review",
      triggerSource: "workbench.release-approval",
      createdBy: "user:alice",
      context: { ...context, bump: "major" },
    });
    expect(
      (h2.sessions.create as jest.Mock).mock.calls[0][0].reviewKey,
    ).not.toBe(written.reviewKey);
  });

  it("create：其它 kind / 锚点缺失 / bump 非法一律 reviewKey=null（零行为变化）", async () => {
    const cases: Array<Parameters<AgentSessionService["create"]>[0]> = [
      { kind: "incident", triggerSource: "manual" },
      {
        kind: "incident",
        triggerSource: "manual",
        createdBy: "user:alice",
        context: {
          sopId: "sop-1",
          cardHash: "card-1",
          contentHash: "hash-1",
        },
      },
      {
        kind: "sop_review",
        triggerSource: "manual",
        createdBy: "user:alice",
        context: { sopId: "sop-1", cardHash: "card-1" },
      },
      {
        kind: "sop_review",
        triggerSource: "manual",
        createdBy: null,
        context: {
          sopId: "sop-1",
          cardHash: "card-1",
          contentHash: "hash-1",
        },
      },
      {
        kind: "sop_review",
        triggerSource: "manual",
        createdBy: "user:alice",
        context: {
          sopId: "sop-1",
          cardHash: "card-1",
          contentHash: "hash-1",
          bump: "invalid",
        },
      },
    ];
    for (const input of cases) {
      const h = harness();
      await h.svc.create(input);
      expect(
        (h.sessions.create as jest.Mock).mock.calls[0][0].reviewKey,
      ).toBeNull();
    }
  });

  it("create：23505 命中 reviewKey 唯一索引 ⇒ 按 reviewKey 回读既有会话（幂等）", async () => {
    const h = harness({ id: "existing-sop-review" });
    const context = {
      sopId: "sop-1",
      cardHash: "card-1",
      contentHash: "hash-1",
    };
    const dup = Object.assign(new Error("duplicate key"), {
      code: "23505",
      constraint: "uq_agent_sessions_reviewKey",
    });
    (h.sessions.save as jest.Mock).mockRejectedValueOnce(dup);
    const appendSpy = jest.spyOn(h.svc as never, "tryAppendEvent");

    const out = await h.svc.create({
      kind: "sop_review",
      triggerSource: "workbench.release-approval",
      createdBy: "user:alice",
      context,
    });

    expect(out).toEqual({ id: "existing-sop-review" });
    expect(h.sessions.findOne).toHaveBeenCalledWith({
      where: {
        reviewKey: computeReviewKey({
          createdBy: "user:alice",
          context,
        }),
      },
    });
    // 本次没有新建会话 ⇒ 不能多记一条 session_context_recorded 事件。
    expect(appendSpy).not.toHaveBeenCalled();
  });

  it("create：23505 撞**别的**约束 / 查不到行 ⇒ 原样抛出（反证）", async () => {
    const context = {
      sopId: "sop-1",
      cardHash: "card-1",
      contentHash: "hash-1",
    };
    const input = {
      kind: "sop_review" as const,
      triggerSource: "workbench.release-approval",
      createdBy: "user:alice",
      context,
    };
    const other = Object.assign(new Error("other unique"), {
      code: "23505",
      constraint: "uq_something_else",
    });
    const h = harness({ id: "existing-sop-review" });
    (h.sessions.save as jest.Mock).mockRejectedValueOnce(other);
    await expect(h.svc.create(input)).rejects.toBe(other);
    expect(h.sessions.findOne).not.toHaveBeenCalled();

    // 约束名缺失（unknown）时只有真能按 reviewKey 查到行才吞，否则照样抛。
    const unknown = Object.assign(new Error("unknown constraint"), {
      code: "23505",
    });
    const h2 = harness(null);
    (h2.sessions.save as jest.Mock).mockRejectedValueOnce(unknown);
    await expect(h2.svc.create(input)).rejects.toBe(unknown);
  });

  it("requireById：找不到抛 NotFound", async () => {
    const h = harness(null);
    await expect(h.svc.requireById("nope")).rejects.toThrow(NotFoundException);
    const ok = harness({ id: "s-1" });
    await expect(ok.svc.requireById("s-1")).resolves.toEqual({ id: "s-1" });
  });

  it("list：kind/status 过滤接线，page/pageSize 钳位", async () => {
    const h = harness();
    await h.svc.list({
      kind: "incident",
      status: "running",
      page: 3,
      pageSize: 999,
    });
    expect(h.listQb.andWhere).toHaveBeenCalledWith("s.kind = :kind", {
      kind: "incident",
    });
    expect(h.listQb.andWhere).toHaveBeenCalledWith("s.status = :status", {
      status: "running",
    });
    expect(h.listQb.skip).toHaveBeenCalledWith(2 * 100);
    expect(h.listQb.take).toHaveBeenCalledWith(100);
    h.listQb.andWhere.mockClear();
    const out = await h.svc.list({});
    expect(out).toEqual({ items: [{ id: "row-1" }], total: 1 });
    expect(h.listQb.andWhere).not.toHaveBeenCalled();
  });

  it("list：NaN/Infinity page/pageSize 安全回落默认 1/20（穿透钳制会炸 500）", async () => {
    // HTTP 层 parseInt("abc")=NaN 会穿透 Math.max/Math.min（Math.max(1,NaN)=NaN），
    // NaN 直达 skip/take——必须视同未传回落默认，而不是让 Prisma/TypeORM 500，
    // 也不是 400（对齐前端「深链非法值回落默认」契约）。
    for (const evil of [
      NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      const h = harness();
      await h.svc.list({ page: evil, pageSize: evil });
      expect(h.listQb.skip).toHaveBeenCalledWith(0);
      expect(h.listQb.take).toHaveBeenCalledWith(20);
    }
  });

  it("list：合法 page/pageSize 不受 NaN 守卫影响（原值照用）", async () => {
    const h = harness();
    await h.svc.list({ page: 2, pageSize: 50 });
    expect(h.listQb.skip).toHaveBeenCalledWith(50);
    expect(h.listQb.take).toHaveBeenCalledWith(50);
  });

  it("list：page 超上限 10000 钳到 10000（F-54，对齐 NETOPT-3④ 口径，不 400）", async () => {
    // ?page=99999999 此前生成 OFFSET ~2e9 的深 OFFSET + 全量 COUNT。超限值
    // 钳到上限（安全回落语义，与 NaN 回落同一契约：不 400），skip =
    // (10000-1)*pageSize。
    const h = harness();
    await h.svc.list({ page: 99999999, pageSize: 20 });
    expect(h.listQb.skip).toHaveBeenCalledWith(9999 * 20);
    expect(h.listQb.take).toHaveBeenCalledWith(20);
    // 边界内不钳：10000 本身原样。
    const h2 = harness();
    await h2.svc.list({ page: 10000, pageSize: 20 });
    expect(h2.listQb.skip).toHaveBeenCalledWith(9999 * 20);
  });

  it("findChildren / listSteps / listToolCalls 透传排序读取", async () => {
    const h = harness();
    await expect(h.svc.findChildren("p-1")).resolves.toEqual([
      { id: "child-1" },
    ]);
    await expect(h.svc.listSteps("s-1")).resolves.toEqual([{ id: "step-1" }]);
    await expect(h.svc.listToolCalls("s-1")).resolves.toEqual([{ id: "tc-1" }]);
  });
});

describe("AgentSessionService · 状态迁移（幂等语义）", () => {
  it("markRunning：首次置 startedAt；已有 startedAt 不重置（墙钟不可续命）", async () => {
    const fresh = harness({ id: "s-1", startedAt: null });
    await fresh.svc.markRunning("s-1");
    expect(fresh.sessionQb.set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "running",
        startedAt: expect.any(Date),
      }),
    );

    const resumed = harness({ id: "s-1", startedAt: new Date("2026-01-01") });
    await resumed.svc.markRunning("s-1");
    expect(resumed.sessionQb.set).toHaveBeenCalledWith({
      status: "running",
      waitingFor: null,
    });
  });

  it("markRunning：CAS where 排除 running 与全部终态（B-8 双保险）", async () => {
    const h = harness({ id: "s-1", startedAt: null });
    await h.svc.markRunning("s-1");
    expect(h.sessionQb.where).toHaveBeenCalledWith(
      "id = :id AND status <> 'running' AND status NOT IN (:...terminal)",
      { id: "s-1", terminal: AGENT_TERMINAL_STATUSES },
    );
  });

  it("markWaiting：不设 finishedAt（非终态）", async () => {
    const h = harness();
    await h.svc.markWaiting("s-1", "clarification_reply");
    // R36：WHERE 带「非终态」——防止把已收敛的会话翻回 waiting_input
    expect(h.sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s-1", status: expect.anything() }),
      { status: "waiting_input", waitingFor: "clarification_reply" },
    );
  });

  it("finish：会话不存在静默返回；已终态幂等短路", async () => {
    const missing = harness(null);
    await missing.svc.finish("s-1", "succeeded");
    expect(missing.sessions.update).not.toHaveBeenCalled();
    expect(missing.notify.sessionFinished).not.toHaveBeenCalled();

    for (const terminal of AGENT_TERMINAL_STATUSES) {
      const done = harness({ id: "s-1", kind: "incident", status: terminal });
      await done.svc.finish("s-1", "failed", { errorMessage: "x" });
      expect(done.sessions.update).not.toHaveBeenCalled();
      expect(done.notify.sessionFinished).not.toHaveBeenCalled();
    }
  });

  it("finish：正常路径更新 + 通知传更新后的快照（静默语义读新 summary）", async () => {
    const h = harness({
      id: "s-1",
      kind: "incident",
      status: "running",
      totalSteps: 3,
      totalTokensIn: 10,
      totalTokensOut: 20,
      resultJson: { old: true },
      summary: "old",
    });
    await h.svc.finish("s-1", "succeeded", {
      result: { verdict: "ok" },
      summary: "done",
    });
    // R36：WHERE 必须带「非终态」前置条件——这才是幂等的实现方式（ADR-026）
    expect(h.sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s-1", status: expect.anything() }),
      expect.objectContaining({
        status: "succeeded",
        finishedAt: expect.any(Date),
        waitingFor: null,
        resultJson: { verdict: "ok" },
        summary: "done",
      }),
    );
    expect(h.notify.sessionFinished).toHaveBeenCalledWith(
      expect.objectContaining({ status: "succeeded", summary: "done" }),
    );
  });

  it("finish：result/summary 缺省回落既有值", async () => {
    const h = harness({
      id: "s-1",
      kind: "incident",
      status: "running",
      resultJson: { keep: 1 },
      summary: "keep",
    });
    await h.svc.finish("s-1", "aborted");
    expect(h.sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s-1", status: expect.anything() }),
      expect.objectContaining({ resultJson: { keep: 1 }, summary: "keep" }),
    );
  });
});

describe("AgentSessionService · 步骤与用量（同事务收敛）", () => {
  it("appendStep：seq = MAX+1，缺省字段归 0/null；用量与 step 同事务累加", async () => {
    resetRuntimeMetrics();
    const h = harness();
    const step = await h.svc.appendStep("s-1", {
      role: "assistant",
      content: "hi",
      provider: "qwen",
      model: "qwen-vl-max",
      tokensIn: 12,
      tokensOut: 34,
    });
    expect(step).toMatchObject({ seq: 3, role: "assistant", tokensIn: 12 });
    const setArg = h.emQb.set.mock.calls[0][0] as Record<string, () => string>;
    expect(setArg.totalTokensIn()).toContain("12");
    expect(setArg.totalTokensOut()).toContain("34");
    expect(setArg.totalSteps()).toContain("totalSteps");

    // 观测审计 P1：令牌指标的增量必须是**令牌数**（12/34），不是步数（1/1）。
    // 此前它只是「有令牌的 LLM 步数」，成本对账会低 2~3 个数量级。
    const tokens = getRuntimeCountersSnapshot().get(
      "autoflow_agent_tokens_total",
    );
    expect(
      tokens?.get(
        JSON.stringify({
          provider: "qwen",
          model: "qwen-vl-max",
          direction: "in",
        }),
      ),
    ).toBe(12);
    expect(
      tokens?.get(
        JSON.stringify({
          provider: "qwen",
          model: "qwen-vl-max",
          direction: "out",
        }),
      ),
    ).toBe(34);
  });

  it("appendStep：tokens 缺省为 0（不记令牌指标分支）", async () => {
    const h = harness();
    const step = await h.svc.appendStep("s-1", { role: "user" });
    expect(step).toMatchObject({ tokensIn: 0, tokensOut: 0, latencyMs: 0 });
  });

  it("appendStep：字符串数字正常入库（Number 收敛），恶意串不破坏 SQL（B-4）", async () => {
    const h = harness();
    // 上游 usage 返回字符串数字——收敛后按数值拼接
    await h.svc.appendStep("s-1", {
      role: "assistant",
      tokensIn: "12" as unknown as number,
      tokensOut: "34" as unknown as number,
    });
    let setArg = h.emQb.set.mock.calls[0][0] as Record<string, () => string>;
    expect(setArg.totalTokensIn()).toBe('"totalTokensIn" + 12');
    expect(setArg.totalTokensOut()).toBe('"totalTokensOut" + 34');

    // 恶意串 / NaN / 负数 → 0，SQL 表达式不被注入
    for (const evil of ["1; DROP TABLE agent_sessions--", NaN, -5]) {
      const hi = harness();
      await hi.svc.appendStep("s-1", {
        role: "assistant",
        tokensIn: evil as unknown as number,
        tokensOut: evil as unknown as number,
      });
      setArg = hi.emQb.set.mock.calls[0][0] as Record<string, () => string>;
      expect(setArg.totalTokensIn()).toBe('"totalTokensIn" + 0');
      expect(setArg.totalTokensOut()).toBe('"totalTokensOut" + 0');
    }
  });

  it("safeTokenCount：收敛语义单测（有限正数保留，其余归 0）", () => {
    expect(safeTokenCount(7)).toBe(7);
    expect(safeTokenCount("42")).toBe(42);
    expect(safeTokenCount(0)).toBe(0);
    expect(safeTokenCount(undefined)).toBe(0);
    expect(safeTokenCount(null)).toBe(0);
    expect(safeTokenCount(-1)).toBe(0);
    expect(safeTokenCount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(safeTokenCount("1; DROP TABLE agent_sessions--")).toBe(0);
  });

  it("recordToolCall：denied 尝试同样落库，但**不**累加 totalToolCalls（A3）", async () => {
    const h = harness();
    await h.svc.recordToolCall({
      sessionId: "s-1",
      toolName: "trigger_task",
      tier: "write",
      status: "denied",
      args: { taskId: "t-1" },
      errorMessage: "out_of_scope",
    });
    expect(h.toolCalls.create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "denied",
        resultTruncated: false,
        durationMs: 0,
      }),
    );
    // 审计行必须留（谁尝试了什么），但预算口径是「真正执行的调用数」
    expect(h.toolCalls.save).toHaveBeenCalled();
    expect(h.sessionQb.set).not.toHaveBeenCalled();
  });

  it("recordToolCall：awaiting_approval / ok / error 仍累加（审批后真执行走 update 路径，不会二次累加）", async () => {
    const h = harness();
    for (const status of ["awaiting_approval", "ok", "error"] as const) {
      await h.svc.recordToolCall({
        sessionId: "s-1",
        toolName: "update_task",
        tier: "write",
        status,
      });
    }
    expect(h.sessionQb.set).toHaveBeenCalledTimes(3);
    expect(h.sessionQb.set).toHaveBeenCalledWith(
      expect.objectContaining({ totalToolCalls: expect.anything() }),
    );
  });

  it("A3 场景：一批 3 个调用里第 1 个进审批 → totalToolCalls 只 +1", async () => {
    const h = harness();
    // 运行时对同一批记账的顺序：第 1 个挂起（awaiting_approval），后两个因
    // 「等审批」被记 denied。denied 也累加的话，3 次尝试吃掉 3 格配额，而
    // 真正执行的只有 0 次——与 countPriorCalls 排除 denied 的口径互相矛盾。
    for (const status of ["awaiting_approval", "denied", "denied"] as const) {
      await h.svc.recordToolCall({
        sessionId: "s-1",
        toolName: "sop_publish",
        tier: "write",
        status,
      });
    }
    expect(h.sessionQb.set).toHaveBeenCalledTimes(1);
  });

  it("getUsage：从 DB 重读真实用量（不信内存副本）；行缺失回 0/null", async () => {
    const h = harness({
      id: "s-1",
      totalSteps: 4,
      totalTokensIn: 100,
      totalTokensOut: 200,
      totalToolCalls: 5,
      startedAt: new Date("2026-01-01"),
    });
    await expect(h.svc.getUsage({ id: "s-1" } as never)).resolves.toEqual({
      steps: 4,
      tokensIn: 100,
      tokensOut: 200,
      toolCalls: 5,
      startedAt: new Date("2026-01-01"),
    });
    const missing = harness(null);
    await expect(missing.svc.getUsage({ id: "s-1" } as never)).resolves.toEqual(
      {
        steps: 0,
        tokensIn: 0,
        tokensOut: 0,
        toolCalls: 0,
        startedAt: null,
      },
    );
  });
});

// ── R36（ADR-026）：终态收敛的条件写 ──────────────────────────────────────
// 这一类缺陷在单线程测试里永远绿：先 findOne 看快照再 update({id}) 与「条件写」
// 在没有并发时行为完全相同。故这里直接驱动「条件未命中」的那条分支。
describe("AgentSessionService · finish/markWaiting 的并发收敛", () => {
  it("finish：条件写未命中（别人已收敛）→ 不再通知、不重复计数", async () => {
    const h = harness({ id: "s-1", status: "running", kind: "sop" });
    // 快照仍是非终态（所以能走到 update），但落库时条件未命中 = 并发方先赢
    (h.sessions.update as jest.Mock).mockResolvedValueOnce({ affected: 0 });

    await h.svc.finish("s-1", "succeeded", { summary: "late" });

    // 关键断言：输了竞争就**不能**发终态通知（否则用户收到两条「任务已完成」）
    expect(h.notify.sessionFinished).not.toHaveBeenCalled();
  });

  it("markWaiting：会话已终态时条件未命中 → 不把终态翻回 waiting_input", async () => {
    const h = harness({ id: "s-1", status: "running", kind: "sop" });
    (h.sessions.update as jest.Mock).mockResolvedValueOnce({ affected: 0 });
    await h.svc.markWaiting("s-1", "clarification_reply");
    // WHERE 里必须带非终态前置条件（否则终态可被翻回）
    const where = (h.sessions.update as jest.Mock).mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(where.status).toBeDefined();
  });
});

describe("AgentSessionService · 陈旧 running 清扫（GAP-2）", () => {
  it("超阈 running → 条件写收敛 failed（errorMessage 指明可 resume）", async () => {
    const h = harness();
    (h.sessions.find as jest.Mock).mockResolvedValueOnce([
      { id: "stale-1" },
      { id: "stale-2" },
    ]);
    const swept = await h.svc.sweepStaleRunning(
      new Date("2026-10-29T00:00:00Z"),
    );
    expect(swept).toEqual(["stale-1", "stale-2"]);
    // find 只找 running 且 updatedAt 早于阈值（心跳语义：30 分钟无步进）
    const findArg = (h.sessions.find as jest.Mock).mock.calls[0][0] as {
      where: { status: string; updatedAt: { type: string; value: Date } };
      take: number;
    };
    expect(findArg.where.status).toBe("running");
    expect(findArg.where.updatedAt.type).toBe("lessThan");
    expect(findArg.take).toBeLessThanOrEqual(1000);
    // 收敛是**条件写**：WHERE 钉 status=running（与运行中 finish 竞态让位）
    const [where, patch] = (h.sessions.update as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(where).toMatchObject({ id: "stale-1", status: "running" });
    expect(patch.status).toBe("failed");
    expect(String(patch.errorMessage)).toContain("resume");
    expect(patch.finishedAt).toBeDefined();
    // RT-4：清理路径也要进告警体系（一条聚合，不是每会话一条）
    expect(h.notify.staleSweepConverged).toHaveBeenCalledTimes(1);
    expect(h.notify.staleSweepConverged).toHaveBeenCalledWith(
      ["stale-1", "stale-2"],
      30,
    );
  });

  it("RT-4：无陈旧 running 时不发通知", async () => {
    const h = harness();
    (h.sessions.find as jest.Mock).mockResolvedValueOnce([]);
    await h.svc.sweepStaleRunning();
    expect(h.notify.staleSweepConverged).not.toHaveBeenCalled();
  });

  it("无陈旧 running → 零更新调用", async () => {
    const h = harness();
    (h.sessions.find as jest.Mock).mockResolvedValueOnce([]);
    await h.svc.sweepStaleRunning();
    expect(h.sessions.update).not.toHaveBeenCalled();
  });

  it("cron 入口：非 Leader 跳过；Leader 正常执行；异常吞掉不炸", async () => {
    // 非 Leader：直接跳过（sweep 未被调用）
    const h1 = harness();
    (h1.sessions.find as jest.Mock).mockResolvedValue([]);
    const gated = new AgentSessionService(
      h1.sessions as never,
      h1.svc["steps"] as never,
      h1.svc["toolCalls"] as never,
      h1.svc["budgetService"] as never,
      h1.svc["notify"] as never,
      { isLeader: false } as never,
    );
    await gated.handleStaleRunningSweep();
    expect(h1.sessions.find).not.toHaveBeenCalled();

    // Leader：正常执行
    const h2 = harness();
    (h2.sessions.find as jest.Mock).mockResolvedValue([]);
    const leader = new AgentSessionService(
      h2.sessions as never,
      h2.svc["steps"] as never,
      h2.svc["toolCalls"] as never,
      h2.svc["budgetService"] as never,
      h2.svc["notify"] as never,
      { isLeader: true } as never,
    );
    await leader.handleStaleRunningSweep();
    expect(h2.sessions.find).toHaveBeenCalled();

    // gate 缺席（@Optional 单测装配）→ 门禁不生效；sweep 抛错被吞不炸
    const h3 = harness();
    (h3.sessions.find as jest.Mock).mockRejectedValueOnce(new Error("db down"));
    await expect(h3.svc.handleStaleRunningSweep()).resolves.toBeUndefined();
  });

  /**
   * PK-19 / 发现 2（P1）：三段清扫必须由**同一个** cron、**同一道** Leader 门禁驱动。
   *
   * 三段各自的**收敛判据**已在「审批超时收口（PK-19）」「等待输入超时收口
   * （PK-19 续）」逐条覆盖；这一组钉的是**接线**——修复前的现场是「两段实现完好、
   * 生产零调用点」（`expireStalePending` 的唯一调用者是 `sweepStaleApprovals`，
   * 而它没有调用点）⇒ 审批单超 7 天仍 pending、会话永久 waiting_input、`resume`
   * 被 controller 永久挡成 `AGENT_SESSION_PENDING_APPROVAL`。**单独调用**那三个
   * 方法永远抓不到这一点（既有 cron 入口用例只断言 `sessions.find` 被调，只证明
   * 第一段跑过），断言面必须落在「cron 入口是否真的驱动了后两段」。
   *
   * 装配沿用本文件既有形态（`harness()` + 直接 new 注入 leaderGate / approvals）。
   */
  const wiredCron = (leader: boolean) => {
    const h = harness();
    (h.sessions.find as jest.Mock).mockResolvedValue([]);
    const expireStalePending = jest.fn(async () => ({
      expired: 0,
      sessionIds: [] as string[],
    }));
    const svc = new AgentSessionService(
      h.sessions as never,
      h.svc["steps"] as never,
      h.svc["toolCalls"] as never,
      h.svc["budgetService"] as never,
      h.svc["notify"] as never,
      { isLeader: leader } as never,
      {
        expireStalePending,
        hasPendingForSession: jest.fn(async () => false),
        hasPendingOrGrantedForSession: jest.fn(async () => false),
      } as never,
    );
    // 后两段 stub 掉实现：断言只落在接线事实（真实收敛由各自用例覆盖）。
    const running = jest.spyOn(svc, "sweepStaleRunning").mockResolvedValue([]);
    const abandoned = jest
      .spyOn(svc, "sweepAbandonedWaitingInput")
      .mockResolvedValue(0);
    return { h, svc, expireStalePending, running, abandoned };
  };

  it("Leader 命中：一次 cron 依次驱动三段清扫（running → approvals → waiting_input）", async () => {
    const { svc, expireStalePending, running, abandoned } = wiredCron(true);

    await svc.handleStaleRunningSweep();

    expect(expireStalePending).toHaveBeenCalledTimes(1);
    expect(running).toHaveBeenCalledTimes(1);
    expect(abandoned).toHaveBeenCalledTimes(1);
    // 「依次」不是措辞：第三段对「waitingFor 是审批且仍挂 pending/granted 单」的
    // 会话显式跳过；审批段先跑，本拍刚 expired 的会话才能在同一拍被收口。
    expect(running.mock.invocationCallOrder[0]).toBeLessThan(
      expireStalePending.mock.invocationCallOrder[0],
    );
    expect(expireStalePending.mock.invocationCallOrder[0]).toBeLessThan(
      abandoned.mock.invocationCallOrder[0],
    );
  });

  it("Leader 未命中：三段全部 0 次（同一道门禁，不放过任何一段）", async () => {
    const { h, svc, expireStalePending, running, abandoned } = wiredCron(false);

    await svc.handleStaleRunningSweep();

    expect(expireStalePending).not.toHaveBeenCalled();
    expect(running).not.toHaveBeenCalled();
    expect(abandoned).not.toHaveBeenCalled();
    expect(h.sessions.find).not.toHaveBeenCalled();
  });

  it("隔离：审批段抛错只 log.error（带方法名）并继续下一段，不让 cron 整体 reject", async () => {
    const { svc, abandoned } = wiredCron(true);
    const errorSpy = jest
      .spyOn(
        (svc as unknown as { logger: { error: (m: string) => void } }).logger,
        "error",
      )
      .mockImplementation(() => {});
    jest
      .spyOn(svc, "sweepStaleApprovals")
      .mockRejectedValueOnce(new Error("approvals table gone"));

    await expect(svc.handleStaleRunningSweep()).resolves.toBeUndefined();

    // 一条失败不阻断其余（「维护扫描不互相拖挂」）——第三段仍然跑
    expect(abandoned).toHaveBeenCalledTimes(1);
    // 且失败**不静默**：日志里点得到是哪一段（否则「cron 在跑但某段死了」不可查）
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0][0])).toContain("sweepStaleApprovals");
    expect(String(errorSpy.mock.calls[0][0])).toContain("approvals table gone");
  });
});

/**
 * GAP-3 / GAP-6 的状态迁移原语。
 *
 * 两个方法都是「条件写」而非「读后写」：多副本同时判定时必须只有一个赢家，
 * 否则自动续跑会变成 N 次补跑、恢复会变成状态机倒退。
 */
describe("AgentSessionService · 自动续跑额度与重开（GAP-3/GAP-6）", () => {
  it("claimAutoResume：条件写 autoResumeCount < 1 且非终态，命中即赢", async () => {
    const h = harness();
    await expect(h.svc.claimAutoResume("s-1")).resolves.toBe(true);

    // 递增必须是 SQL 表达式（读后写会丢并发更新）
    const set = h.sessionQb.set.mock.calls[0][0] as Record<string, unknown>;
    expect(typeof set.autoResumeCount).toBe("function");
    expect(h.sessionQb.where).toHaveBeenCalledWith(
      'id = :id AND "autoResumeCount" < :limit AND status NOT IN (:...terminal)',
      { id: "s-1", limit: 1, terminal: [...AGENT_TERMINAL_STATUSES] },
    );
  });

  it("claimAutoResume：额度耗尽（affected=0）→ false，调用方按普通 failed 收敛", async () => {
    const h = harness();
    h.sessionQb.execute.mockResolvedValueOnce({ affected: 0 });
    await expect(h.svc.claimAutoResume("s-1")).resolves.toBe(false);
  });

  it("claimAutoResume：非法 max 回落 1（脏配置不能变成无限补跑）", async () => {
    const h = harness();
    await h.svc.claimAutoResume("s-1", 0);
    expect(h.sessionQb.where).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ limit: 1 }),
    );
  });

  it("reopenForResume：条件写重开 failed/budget_exceeded → pending，且上下文已被清理时拒绝（数据审计 #2）", async () => {
    const h = harness();
    await expect(h.svc.reopenForResume("s-1")).resolves.toBe(true);

    // RT-2：人工恢复给新的墙钟窗口（成本闸门仍累计）
    expect(h.sessionQb.set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "pending",
        waitingFor: null,
        startedAt: expect.any(Date),
        finishedAt: null,
      }),
    );
    // 数据审计 #2：steps 已被保留期清理的会话不得重开（EXISTS 条件写
    // 同时消掉「检查→删除→重开」的竞态）
    expect(h.sessionQb.where).toHaveBeenCalledWith(
      "id = :id AND status IN (:...resumable)",
      { id: "s-1", resumable: ["failed", "budget_exceeded"] },
    );
    expect(h.sessionQb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining("EXISTS"),
    );

    h.sessionQb.execute.mockResolvedValueOnce({ affected: 0 });
    await expect(h.svc.reopenForResume("s-1")).resolves.toBe(false);
  });
});

describe("AgentSessionService · 唤醒凭据（RT-3）", () => {
  it("带 expectWaitingFor 时 CAS 追加 waitingFor 谓词；不带时不追加", async () => {
    const h = harness();
    await h.svc.markRunning("s-1", { expectWaitingFor: "auto_resume" });
    expect(h.sessionQb.andWhere).toHaveBeenCalledWith(
      '"waitingFor" IS NOT DISTINCT FROM :expect',
      { expect: "auto_resume" },
    );

    const plain = harness();
    await plain.svc.markRunning("s-1");
    expect(plain.sessionQb.andWhere).not.toHaveBeenCalled();
  });
});

/**
 * 数据审计 #1 / TOOLS-02：恢复语义与就地更新台账。
 */
describe("AgentSessionService · 恢复墙钟与台账就地更新", () => {
  it("从 waiting_input 恢复 → 写新 startedAt（等待时间不计入工作预算）", async () => {
    const h = harness({
      id: "s-1",
      status: "waiting_input",
      startedAt: new Date("2026-01-01T00:00:00Z"),
    });
    await h.svc.markRunning("s-1");
    expect(h.sessionQb.set).toHaveBeenCalledWith(
      expect.objectContaining({ startedAt: expect.any(Date) }),
    );

    // 非挂起态（pending / failed 重开后 pending）不重开窗口
    const plain = harness({
      id: "s-1",
      status: "pending",
      startedAt: new Date("2026-01-01T00:00:00Z"),
    });
    await plain.svc.markRunning("s-1");
    expect(plain.sessionQb.set).toHaveBeenCalledWith({
      status: "running",
      waitingFor: null,
    });
  });

  it("updateToolCallByToolCallId：按 (sessionId, toolCallId) 就地更新，不重复累加工具计数", async () => {
    const h = harness();
    await expect(
      h.svc.updateToolCallByToolCallId("s-1", "c1", {
        toolName: "get_task",
        tier: "read",
        status: "ok",
        result: { ok: true },
      }),
    ).resolves.toBe(true);

    expect(h.toolCalls.update).toHaveBeenCalledWith(
      { sessionId: "s-1", toolCallId: "c1" },
      expect.objectContaining({ status: "ok", resultJson: { ok: true } }),
    );
    // 挂起时那一行已经计过一次；就地更新不能再自增 totalToolCalls
    expect(h.sessionQb.set).not.toHaveBeenCalled();

    (h.toolCalls.update as jest.Mock).mockResolvedValueOnce({ affected: 0 });
    await expect(
      h.svc.updateToolCallByToolCallId("s-1", "c1", {
        toolName: "get_task",
        tier: "read",
        status: "ok",
      }),
    ).resolves.toBe(false);
  });
});

/**
 * 数据审计 #3：appendStep 的 seq 冲突重试。
 *
 * 注释承诺「唯一约束会让后者失败并重试」，实现此前没有重试——23505 逃出
 * run() 后被 processor 吞掉，会话停在 running 直到 30 分钟清扫，且被误报
 * 成「进程崩溃」。并发来源真实存在（清扫判死 → 人工 resume → 旧 worker
 * 的慢工具批刚好结束继续写 step）。
 */
describe("AgentSessionService · appendStep 序列冲突重试（数据审计 #3）", () => {
  it("23505 → 重算 MAX(seq) 重试并成功（不会冒出异常）", async () => {
    const h = harness();
    const tx = (h.sessions.manager as { transaction: jest.Mock }).transaction;
    tx.mockRejectedValueOnce(
      Object.assign(new Error("dup"), { code: "23505" }),
    );

    const step = await h.svc.appendStep("s-1", { role: "assistant" });

    expect(step).toMatchObject({ role: "assistant" });
    // 3 = 2 次步骤尝试（第 1 次撞 23505，第 2 次重算 MAX(seq) 后成功）
    //   + 1 次 `step_appended` 事件追加（S7-G1：事件写在 step 事务**之外**，
    //     见 appendStep 的注释——PG 事务一旦有语句报错就会 aborted，在事务里
    //     catch 一个失败的事件插入，提交时仍会失败，等于把旁路做成主链）。
    expect(tx).toHaveBeenCalledTimes(3);
  });

  it("重试耗尽 → 抛错（由 run() 的兜底收敛为 failed，而不是永久 running）", async () => {
    const h = harness();
    const tx = (h.sessions.manager as { transaction: jest.Mock }).transaction;
    tx.mockRejectedValue(Object.assign(new Error("dup"), { code: "23505" }));

    await expect(
      h.svc.appendStep("s-1", { role: "assistant" }),
    ).rejects.toThrow("dup");
    expect(tx).toHaveBeenCalledTimes(3);
  });

  it("非唯一冲突错误不重试（避免把死锁/连接错误变成挂起）", async () => {
    const h = harness();
    const tx = (h.sessions.manager as { transaction: jest.Mock }).transaction;
    tx.mockRejectedValueOnce(new Error("connection reset"));

    await expect(
      h.svc.appendStep("s-1", { role: "assistant" }),
    ).rejects.toThrow("connection reset");
    expect(tx).toHaveBeenCalledTimes(1);
  });
});

/**
 * C2（S3 会话持久化切片）：终态会话不得再被追加。
 *
 * 场景：陈旧清扫判死 / 人工 abort / 并发 finish 把会话收敛成终态，而旧 worker
 * 手里的 LLM 回合或慢工具批还在往回写 step。旧实现只按 id 更新计数 ⇒ step 照落、
 * 计数照涨，页面出现「status=succeeded 但步数还在增长」，而 finish 的非终态条件写
 * 拒绝改写终态 ⇒ 状态与事实永久矛盾。
 */
describe("AgentSessionService · 终态会话拒绝追加（C2）", () => {
  const lastAndWhere = (emQb: ReturnType<typeof qbChain>) => {
    const calls = emQb.andWhere.mock.calls;
    return calls[calls.length - 1] as [string, Record<string, unknown>];
  };

  it("status=succeeded：条件写命中 0 行 → 抛可识别错误，计数不增长、令牌不入账", async () => {
    resetRuntimeMetrics();
    const h = harness();
    // 条件写未命中 = 没有「仍处于非终态」的会话行
    h.emQb.execute.mockResolvedValueOnce({ affected: 0 });
    h.em.findOne.mockResolvedValueOnce({ id: "s-1", status: "succeeded" });

    const err = await h.svc
      .appendStep("s-1", { role: "assistant", tokensIn: 7, tokensOut: 9 })
      .catch((e: unknown) => e);

    // ① 抛出可识别错误（不是静默返回一个 step，让调用方误以为追加成功）
    expect(err).toBeInstanceOf(AppendStepRejectedError);
    expect((err as AppendStepRejectedError).status).toBe("succeeded");
    // ② totalSteps 的自增与用量累加在**同一条** UPDATE 里，它命中 0 行 ⇒
    //    计数一个都没涨；且整个事务回滚，刚 save 的 step 也不落
    expect(h.emQb.set).toHaveBeenCalledWith(
      expect.objectContaining({ totalSteps: expect.any(Function) }),
    );
    // ③ 令牌指标（成本归因）在拒绝时不得入账——抛点在两处 recordRuntime 之前
    expect(
      getRuntimeCountersSnapshot().get("autoflow_agent_tokens_total"),
    ).toBe(undefined);
  });

  it("终态谓词覆盖**全部**终态，且与 AGENT_TERMINAL_STATUSES 同源（不手抄枚举）", async () => {
    const h = harness();
    h.emQb.execute.mockResolvedValueOnce({ affected: 0 });
    h.em.findOne.mockResolvedValueOnce({ id: "s-1", status: "failed" });

    await h.svc.appendStep("s-1", { role: "user" }).catch(() => undefined);

    const [sql, params] = lastAndWhere(h.emQb);
    expect(sql).toBe("status NOT IN (:...terminal)");
    expect(params.terminal).toBe(AGENT_TERMINAL_STATUSES);
    expect(params.terminal).toEqual([
      "succeeded",
      "failed",
      "aborted",
      "budget_exceeded",
    ]);
  });

  it("会话行已不存在（被保留策略清理）→ 同样拒绝，status 为 null", async () => {
    const h = harness();
    h.emQb.execute.mockResolvedValueOnce({ affected: 0 });
    h.em.findOne.mockResolvedValueOnce(null);

    const err = await h.svc
      .appendStep("s-1", { role: "assistant" })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppendStepRejectedError);
    expect((err as AppendStepRejectedError).status).toBeNull();
  });

  it("正常路径（非终态会话）追加行为不变：谓词照带，返回 step 与计数累加照旧", async () => {
    resetRuntimeMetrics();
    const h = harness(); // emQb.execute 默认 { affected: 1 }
    const step = await h.svc.appendStep("s-1", {
      role: "assistant",
      content: "hi",
      provider: "qwen",
      model: "qwen-vl-max",
      tokensIn: 12,
      tokensOut: 34,
    });

    expect(step).toMatchObject({ seq: 3, role: "assistant", tokensIn: 12 });
    expect(lastAndWhere(h.emQb)[1].terminal).toBe(AGENT_TERMINAL_STATUSES);
    const setArg = h.emQb.set.mock.calls[0][0] as Record<string, () => string>;
    expect(setArg.totalSteps()).toContain("totalSteps");
    expect(setArg.totalTokensIn()).toContain("12");
    expect(h.em.findOne).not.toHaveBeenCalled();
  });
});

/**
 * C2：`agent_tool_calls.stateChangedAt`（状态迁移时间戳）。
 *
 * 写路径只有 recordToolCall（插入）与 updateToolCallByToolCallId（就地更新）
 * 两处——两处都必须置位，否则「status 变了但时间戳没变」会让崩溃点判定读到
 * 假证据。
 */
describe("AgentSessionService · 工具调用状态迁移时间戳（C2）", () => {
  it("in_flight 落行后读回 stateChangedAt 非空（插入路径）", async () => {
    const h = harness();
    const saved = await h.svc.recordToolCall({
      sessionId: "s-1",
      stepId: "step-1",
      toolCallId: "call-1",
      toolName: "trigger_task",
      tier: "write",
      status: "in_flight",
    });

    expect(saved.stateChangedAt).toBeInstanceOf(Date);
    expect(h.toolCalls.create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "in_flight",
        stateChangedAt: expect.any(Date),
      }),
    );
  });

  it("未显式传时刻的路径（denied/awaiting_approval）由写入口兜底置位", async () => {
    const h = harness();
    for (const status of ["denied", "awaiting_approval"] as const) {
      const saved = await h.svc.recordToolCall({
        sessionId: "s-1",
        toolName: "deploy_app",
        tier: "dangerous",
        status,
      });
      expect(saved.stateChangedAt).toBeInstanceOf(Date);
    }
  });

  it("就地更新（awaiting_approval → in_flight）时时间戳与 status 同一次 UPDATE", async () => {
    const h = harness();
    await h.svc.updateToolCallByToolCallId("s-1", "call-1", {
      toolName: "trigger_task",
      tier: "write",
      status: "in_flight",
      stateChangedAt: new Date(),
    });

    expect(h.toolCalls.update).toHaveBeenCalledWith(
      { sessionId: "s-1", toolCallId: "call-1" },
      expect.objectContaining({
        status: "in_flight",
        stateChangedAt: expect.any(Date),
      }),
    );
  });

  it("就地更新缺省时刻时兜底 now()（没有任何更新路径能漏掉它）", async () => {
    const h = harness();
    await h.svc.updateToolCallByToolCallId("s-1", "call-1", {
      toolName: "get_task",
      tier: "read",
      status: "ok",
    });

    expect(h.toolCalls.update).toHaveBeenCalledWith(
      { sessionId: "s-1", toolCallId: "call-1" },
      expect.objectContaining({ stateChangedAt: expect.any(Date) }),
    );
  });
});

/**
 * OBS3-02（第 3 轮观测审计）：工具指标 label 必须有界。
 *
 * `tool` 直接取模型返回的函数名 = 把 Prometheus 基数交给模型：每个幻觉名字
 * 都是一条永久 series。写入侧把不在工具注册表里的名字归并为 "unknown"。
 */
describe("AgentSessionService · 工具指标 label 有界化（OBS3-02）", () => {
  const labelsFor = (sessionId: string, toolName: string) => {
    resetRuntimeMetrics();
    const h = harness();
    return h.svc
      .recordToolCall({
        sessionId,
        toolName,
        tier: "read",
        status: "ok",
      })
      .then(() => {
        const snap = getRuntimeCountersSnapshot().get(
          "autoflow_agent_tool_calls_total",
        );
        return [...(snap?.keys() ?? [])].map((k) => JSON.parse(k));
      });
  };

  it("注册表里的工具名原样进 label", async () => {
    const labels = await labelsFor("s-1", "get_task");
    expect(labels).toEqual([{ tool: "get_task", tier: "read", status: "ok" }]);
  });

  it("模型编造的工具名归并为 unknown（不新增 series）", async () => {
    const labels = await labelsFor("s-1", "definitely_not_a_tool_42");
    expect(labels).toEqual([{ tool: "unknown", tier: "read", status: "ok" }]);
  });

  it("同一会话里连续编造不同名字也只产生一条 unknown series", async () => {
    resetRuntimeMetrics();
    const h = harness();
    for (const name of ["fake_a", "fake_b", "fake_c"]) {
      await h.svc.recordToolCall({
        sessionId: "s-1",
        toolName: name,
        tier: "read",
        status: "ok",
      });
    }
    const snap = getRuntimeCountersSnapshot().get(
      "autoflow_agent_tool_calls_total",
    );
    expect(snap?.size).toBe(1);
    expect(
      snap?.get(
        JSON.stringify({ tool: "unknown", tier: "read", status: "ok" }),
      ),
    ).toBe(3);
  });
});

/**
 * PK-19：审批单 TTL 收口（sweepStaleApprovals）。
 *
 * pending 单没有 TTL 时，没人点的审批会让会话永久 waiting_input。
 * 判定三要素：① 仍 waiting_input；② waitingFor 是审批；③ 已无 pending 单。
 */
describe("AgentSessionService · 审批超时收口（PK-19）", () => {
  const makeService = (opts: {
    sessions: Record<string, jest.Mock>;
    approvals: Record<string, jest.Mock> | null;
    notify?: Record<string, jest.Mock>;
  }) =>
    new AgentSessionService(
      opts.sessions as never,
      { find: jest.fn(async () => []) } as never,
      {
        create: jest.fn(),
        save: jest.fn(),
        find: jest.fn(),
        update: jest.fn(),
      } as never,
      { resolveBudget: jest.fn() } as never,
      (opts.notify ?? { sessionFinished: jest.fn() }) as never,
      null,
      (opts.approvals ?? null) as never,
    );

  it("没有 approvals 依赖时安全跳过", async () => {
    const svc = makeService({
      sessions: { findOne: jest.fn(), update: jest.fn() },
      approvals: null,
    });
    await expect(svc.sweepStaleApprovals()).resolves.toBe(0);
  });

  it("无陈旧单时不触碰会话", async () => {
    const sessions = { findOne: jest.fn(), update: jest.fn() };
    const svc = makeService({
      sessions,
      approvals: {
        expireStalePending: jest.fn(async () => ({
          expired: 0,
          sessionIds: [],
        })),
        hasPendingForSession: jest.fn(),
        hasPendingOrGrantedForSession: jest.fn(),
      },
    });
    await expect(svc.sweepStaleApprovals()).resolves.toBe(0);
    expect(sessions.findOne).not.toHaveBeenCalled();
  });

  it("会话仍挂在超时审批上 → 收敛为 failed（带可读原因）", async () => {
    const sessions = {
      findOne: jest.fn(async () => ({
        id: "s1",
        kind: "ops_watch",
        status: "waiting_input",
        waitingFor: "等待审批 apr-s1-x",
        totalSteps: 3,
        totalTokensIn: 10,
        totalTokensOut: 5,
        resultJson: null,
        summary: null,
      })),
      update: jest.fn(async () => ({ affected: 1 })),
    };
    const notify = { sessionFinished: jest.fn(async () => undefined) };
    const svc = makeService({
      sessions,
      notify,
      approvals: {
        expireStalePending: jest.fn(async () => ({
          expired: 1,
          sessionIds: ["s1"],
        })),
        hasPendingForSession: jest.fn(async () => false),
      },
    });

    await expect(svc.sweepStaleApprovals()).resolves.toBe(1);
    expect(sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s1" }),
      expect.objectContaining({
        status: "failed",
        errorMessage: expect.stringContaining("审批超时"),
      }),
    );
  });

  it("waitingFor 不是审批（澄清/自动续跑）时不收敛", async () => {
    const sessions = {
      findOne: jest.fn(async () => ({
        id: "s2",
        status: "waiting_input",
        waitingFor: "等待澄清 apr-x",
      })),
      update: jest.fn(),
    };
    const svc = makeService({
      sessions,
      approvals: {
        expireStalePending: jest.fn(async () => ({
          expired: 1,
          sessionIds: ["s2"],
        })),
        hasPendingForSession: jest.fn(async () => false),
      },
    });
    await expect(svc.sweepStaleApprovals()).resolves.toBe(0);
    expect(sessions.update).not.toHaveBeenCalled();
  });
});

/** PK-19 续：waiting_input 会话 30 天总上限。 */
describe("AgentSessionService · 等待输入超时收口（PK-19 续）", () => {
  const make = (
    sessions: Record<string, jest.Mock>,
    approvals: Record<string, jest.Mock> | null,
  ) =>
    new AgentSessionService(
      sessions as never,
      { find: jest.fn(async () => []) } as never,
      {
        create: jest.fn(),
        save: jest.fn(),
        find: jest.fn(),
        update: jest.fn(),
      } as never,
      { resolveBudget: jest.fn() } as never,
      { sessionFinished: jest.fn() } as never,
      null,
      approvals as never,
    );

  it("没有陈旧 waiting_input → 0，不触达会话", async () => {
    const sessions = {
      find: jest.fn(async () => []),
      findOne: jest.fn(),
      update: jest.fn(),
    };
    const svc = make(sessions, null);
    await expect(svc.sweepAbandonedWaitingInput()).resolves.toBe(0);
    expect(sessions.findOne).not.toHaveBeenCalled();
  });

  it("等待澄清超过 30 天 → 收敛 failed", async () => {
    const sessions = {
      find: jest.fn(async () => [{ id: "s1", waitingFor: "等待澄清 q-1" }]),
      findOne: jest.fn(async () => ({
        id: "s1",
        kind: "ops_watch",
        status: "waiting_input",
        waitingFor: "等待澄清 q-1",
        totalSteps: 1,
        totalTokensIn: 1,
        totalTokensOut: 1,
        resultJson: null,
        summary: null,
      })),
      update: jest.fn(async () => ({ affected: 1 })),
    };
    const svc = make(sessions, null);
    await expect(svc.sweepAbandonedWaitingInput()).resolves.toBe(1);
    expect(sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s1" }),
      expect.objectContaining({
        status: "failed",
        errorMessage: expect.stringContaining("等待输入超时"),
      }),
    );
  });

  it("仍挂着未过期审批的会话跳过（交给审批 TTL 流程）", async () => {
    const sessions = {
      find: jest.fn(async () => [{ id: "s2", waitingFor: "等待审批 apr-1" }]),
      findOne: jest.fn(),
      update: jest.fn(),
    };
    const approvals = {
      hasPendingForSession: jest.fn(async () => true),
      hasPendingOrGrantedForSession: jest.fn(async () => true),
      expireStalePending: jest.fn(),
    };
    const svc = make(sessions, approvals);
    await expect(svc.sweepAbandonedWaitingInput()).resolves.toBe(0);
    expect(sessions.update).not.toHaveBeenCalled();
  });

  it("waitingFor='等待审批' 且有 granted 未消费单 → 跳过不收敛（resolves 0，update 未调用）", async () => {
    const sessions = {
      find: jest.fn(async () => [
        { id: "s3", waitingFor: "等待审批 apr-granted" },
      ]),
      findOne: jest.fn(),
      update: jest.fn(),
    };
    const approvals = {
      hasPendingForSession: jest.fn(async () => false),
      hasPendingOrGrantedForSession: jest.fn(async () => true),
    };
    const svc = make(sessions, approvals);
    await expect(svc.sweepAbandonedWaitingInput()).resolves.toBe(0);
    expect(sessions.update).not.toHaveBeenCalled();
    expect(approvals.hasPendingOrGrantedForSession).toHaveBeenCalledWith("s3");
  });
});

/** G4：会话发起人落库（审批四眼原则的数据基础）。 */
describe("AgentSessionService · createdBy（G4）", () => {
  it("create 记录 createdBy；缺省为 null（存量/未知）", async () => {
    const { svc, sessions } = harness();
    await svc.create({
      kind: "chat",
      triggerSource: "user:alice",
      createdBy: "user:alice",
    });
    expect(sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ createdBy: "user:alice" }),
    );

    await svc.create({ kind: "chat", triggerSource: "cron" });
    expect(sessions.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ createdBy: null }),
    );
  });
});

/**
 * S2-A2：折叠账本的**落库口**（判据与编排不在这里）。
 *
 * 三条纪律在这一层必须成立，否则「连续不收敛」这条判据在生产里会静默失效：
 *   ① 账本与计数**同一次写入**（分开写会让「记了账本但没记 streak」的窗口暴露
 *      给下一轮，判据就永远差一轮）；
 *   ② 账本**有界**（会话行永不删除 ⇒ 写入侧不封顶就是无界增长，这是「不建新表」
 *      必须自己付的代价）；
 *   ③ 写必须**条件化**（ADR-026：会话可能已被清扫/abort 收敛，不能把账本追加到
 *      一个已结束的会话上）。
 */
describe("AgentSessionService · 折叠账本与连续不收敛计数（S2-A2）", () => {
  const entry = (
    over: Partial<AgentContextFoldLedgerEntry> = {},
  ): AgentContextFoldLedgerEntry => ({
    turnSeq: 3,
    tokensBefore: 5_400,
    tokensAfter: 5_300,
    foldedMessages: 2,
    foldedToolCallIds: ["c1"],
    digestHash: "a".repeat(64),
    maxTokens: 2_500,
    streakAfter: 1,
    ...over,
  });

  it("有账本行：追加到 jsonb 尾部，并把计数一并推进（一次条件写）", async () => {
    const h = harness({
      id: "s-1",
      contextFoldStreak: 0,
      contextFoldLedger: [entry({ turnSeq: 2, streakAfter: 1 })],
    });

    await h.svc.recordContextFold("s-1", {
      streak: 2,
      entry: entry({ streakAfter: 2 }),
    });

    const updateMock = h.sessions.update as jest.Mock;
    const [where, patch] = updateMock.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    // ADR-026：where 不能只有 id（必须先排除已终态）
    expect(Object.keys(where).sort()).toEqual(["id", "status"]);
    expect(where.id).toBe("s-1");
    // 计数与账本同一次 update ⇒ 不存在「记了账本没记 streak」的中间态
    expect(patch.contextFoldStreak).toBe(2);
    const ledger = patch.contextFoldLedger as AgentContextFoldLedgerEntry[];
    expect(ledger.map((e) => e.turnSeq)).toEqual([2, 3]);
    expect(ledger[1]).toMatchObject({
      streakAfter: 2,
      foldedToolCallIds: ["c1"],
    });
  });

  it("有界：超过 AGENT_CONTEXT_FOLD_LEDGER_MAX 时只留最近 N 条（丢最旧的）", async () => {
    const full = Array.from({ length: AGENT_CONTEXT_FOLD_LEDGER_MAX }, (_, i) =>
      entry({ turnSeq: i + 1 }),
    );
    const h = harness({ id: "s-1", contextFoldLedger: full });

    await h.svc.recordContextFold("s-1", { streak: 2, entry: entry() });

    const patch = (h.sessions.update as jest.Mock).mock.calls[0][1] as Record<
      string,
      unknown
    >;
    const ledger = patch.contextFoldLedger as AgentContextFoldLedgerEntry[];
    expect(ledger).toHaveLength(AGENT_CONTEXT_FOLD_LEDGER_MAX);
    // 第 1 条（turnSeq=1）被挤掉，最后一条是新行
    expect(ledger[0].turnSeq).toBe(2);
    expect(ledger[ledger.length - 1]).toEqual(entry());
  });

  it("清零路径：不读会话行、不写账本，只在计数非 0 时写一条 0（避免每轮白写）", async () => {
    const h = harness();

    await h.svc.recordContextFold("s-1", { streak: 0 });

    expect(h.sessions.findOne).not.toHaveBeenCalled();
    expect(h.sessions.update).not.toHaveBeenCalled();
    // 谓词带 `<> 0`：0→0 的写会白费往返并刷新 updatedAt（陈旧清扫的心跳）
    expect(h.sessionQb.set).toHaveBeenCalledWith({ contextFoldStreak: 0 });
    expect(h.sessionQb.where).toHaveBeenCalledWith(
      "id = :id AND status NOT IN (:...terminal)",
      { id: "s-1", terminal: [...AGENT_TERMINAL_STATUSES] },
    );
    expect(h.sessionQb.andWhere).toHaveBeenCalledWith(
      '"contextFoldStreak" <> 0',
    );
  });

  it("会话行已不存在（被清理）→ 只告警、不写：账本不能凭空长出一行孤儿", async () => {
    const h = harness(null);

    await h.svc.recordContextFold("s-1", { streak: 1, entry: entry() });

    expect(h.sessions.update).not.toHaveBeenCalled();
  });

  it("与 finish 撞车（条件写 affected=0）→ 让位，不抛（收敛方已经赢了）", async () => {
    const h = harness({ id: "s-1" });
    (h.sessions.update as jest.Mock).mockResolvedValueOnce({ affected: 0 });

    await expect(
      h.svc.recordContextFold("s-1", { streak: 1, entry: entry() }),
    ).resolves.toBeUndefined();
  });

  it("脏 streak（负数/NaN）落库前收敛为 0（判据只在纯函数里算，存储不猜）", async () => {
    const h = harness({ id: "s-1" });

    await h.svc.recordContextFold("s-1", {
      streak: Number.NaN,
      entry: entry({ streakAfter: 0 }),
    });

    const patch = (h.sessions.update as jest.Mock).mock.calls[0][1] as Record<
      string,
      unknown
    >;
    expect(patch.contextFoldStreak).toBe(0);
  });
});
