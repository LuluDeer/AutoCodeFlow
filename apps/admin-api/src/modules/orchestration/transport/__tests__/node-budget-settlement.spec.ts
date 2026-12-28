import { Logger } from "@nestjs/common";

import { AgentNodeCompletionService } from "../agent-node-completion.service";
import { createFakeDb, type FakeDbInit } from "./transport-fake-db.helper";

/**
 * P4-D 结算金额来源单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 只钉「settle 金额从哪来」：会话真实用量 → RU → clamp 到节点上限，余量 release；
 * 失败分支仍然整笔 release 不 settle；无用量事实时 fail-safe 满额且必须留日志。
 * 真 PG 上的列值/幂等/并发由 `test/orchestration-node-budget-settle.e2e-spec.ts`
 * 覆盖——本文件不证明持久化行为。
 */
const USAGE_SQL_MARK = '"totalSteps"';

interface UsageRow {
  totalSteps?: unknown;
  totalTokensIn?: unknown;
  totalTokensOut?: unknown;
  totalToolCalls?: unknown;
  startedAt?: unknown;
  finishedAt?: unknown;
}

function makeHarness(
  init: FakeDbInit = {},
  usage?: { row?: UsageRow | null; fail?: boolean },
  config?: Record<string, string>,
) {
  const db = createFakeDb(init);
  const innerQuery = db.dataSource.query;
  const usageCalls: unknown[][] = [];
  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes(USAGE_SQL_MARK)) {
      usageCalls.push(params ?? []);
      if (usage?.fail) throw new Error("agent_sessions 读取失败");
      return usage?.row ? [{ ...usage.row }] : [];
    }
    return (innerQuery as (s: string, p?: unknown[]) => Promise<unknown>)(
      sql,
      params,
    );
  });
  db.dataSource.query = query as unknown as jest.Mock;

  const budget = {
    settle: jest.fn(async () => undefined),
    release: jest.fn(async () => undefined),
  };
  const leases = {
    renew: jest.fn(async () => undefined),
    release: jest.fn(async () => undefined),
  };
  const service = new AgentNodeCompletionService(
    db.dataSource as never,
    budget as never,
    leases as never,
    { get: (key: string) => config?.[key] } as never,
  );
  return { db, budget, leases, service, usageCalls };
}

const T0 = "2026-01-01T00:00:00.000Z";

describe("AgentNodeCompletionService · 结算金额来源（用量 → RU）", () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("用量 < 预留 ⇒ settle 换算值 + release 余量（不再满额）", async () => {
    const { db, budget, service, usageCalls } = makeHarness(
      { session: { status: "succeeded", resultJson: { conclusion: "ok" } } },
      {
        row: {
          totalSteps: 2,
          totalTokensIn: 1000,
          totalTokensOut: 0,
          totalToolCalls: 1,
          startedAt: T0,
          finishedAt: "2026-01-01T00:01:00.000Z",
        },
      },
    );

    const result = await service.reconcile({
      agentRunId: db.agentRun!.id,
      reason: "hook",
    });

    // 2×0.05 + 1×0.02 + 1min×0.01 = 0.13
    expect(result).toMatchObject({ action: "succeeded", budgetOp: "settle" });
    expect(budget.settle).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "0.1300",
      undefined,
      { scope: "node_run", nodeRunId: db.nodeRun.id },
    );
    expect(budget.release).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "4.8700",
    );
    expect(usageCalls).toHaveLength(1);
    expect(usageCalls[0]).toEqual([db.agentRun!.sessionId]);
  });

  it("用量 > 预留 ⇒ clamp 到预留全额且不再 release", async () => {
    const { db, budget, service } = makeHarness(
      { session: { status: "succeeded" } },
      { row: { totalSteps: 1000, totalTokensIn: 0, totalTokensOut: 0 } },
    );

    const result = await service.reconcile({
      agentRunId: db.agentRun!.id,
      reason: "hook",
    });

    expect(result).toMatchObject({ budgetOp: "settle" });
    expect(budget.settle).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "5.0000",
      undefined,
      { scope: "node_run", nodeRunId: db.nodeRun.id },
    );
    expect(budget.release).not.toHaveBeenCalled();
  });

  it("0 用量 ⇒ 不 settle、整笔 release（budgetOp=release）", async () => {
    const { db, budget, service } = makeHarness(
      { session: { status: "succeeded" } },
      {
        row: {
          totalSteps: 0,
          totalTokensIn: 0,
          totalTokensOut: 0,
          totalToolCalls: 0,
          startedAt: T0,
          finishedAt: T0,
        },
      },
    );

    const result = await service.reconcile({
      agentRunId: db.agentRun!.id,
      reason: "hook",
    });

    expect(result).toMatchObject({ budgetOp: "release" });
    expect(budget.settle).not.toHaveBeenCalled();
    expect(budget.release).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "5.0000",
    );
  });

  it("无用量事实（计数列全 NULL）⇒ fail-safe 满额 + warn 说明退化原因", async () => {
    const { db, budget, service } = makeHarness(
      { session: { status: "succeeded" } },
      {
        row: {
          totalSteps: null,
          totalTokensIn: null,
          totalTokensOut: null,
          totalToolCalls: null,
          startedAt: null,
          finishedAt: null,
        },
      },
    );

    const result = await service.reconcile({
      agentRunId: db.agentRun!.id,
      reason: "hook",
    });

    expect(result).toMatchObject({ budgetOp: "settle" });
    expect(budget.settle).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "5.0000",
      undefined,
      { scope: "node_run", nodeRunId: db.nodeRun.id },
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("usage unavailable"),
    );
  });

  it("会话行缺失（读回空）⇒ 同样走 fail-safe，且不是静默", async () => {
    const { db, budget, service } = makeHarness(
      { session: { status: "succeeded" } },
      { row: null },
    );

    await service.reconcile({ agentRunId: db.agentRun!.id, reason: "hook" });

    expect(budget.settle).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "5.0000",
      undefined,
      { scope: "node_run", nodeRunId: db.nodeRun.id },
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("usage unavailable"),
    );
  });

  it("用量查询抛错 ⇒ 不阻断终态，满额 fail-safe + warn", async () => {
    const { db, budget, service } = makeHarness(
      { session: { status: "succeeded" } },
      { fail: true },
    );

    const result = await service.reconcile({
      agentRunId: db.agentRun!.id,
      reason: "hook",
    });

    expect(result).toMatchObject({ action: "succeeded", budgetOp: "settle" });
    expect(db.nodeRun.state).toBe("succeeded");
    expect(budget.settle).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "5.0000",
      undefined,
      { scope: "node_run", nodeRunId: db.nodeRun.id },
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("usage read failed"),
    );
  });

  it("失败分支：即使会话有用量也不 settle，整笔 release", async () => {
    const { db, budget, service, usageCalls } = makeHarness(
      { session: { status: "failed", errorMessage: "boom" } },
      { row: { totalSteps: 9, totalTokensIn: 100, totalTokensOut: 100 } },
    );

    const result = await service.reconcile({
      agentRunId: db.agentRun!.id,
      reason: "hook",
    });

    expect(result).toMatchObject({ action: "failed", budgetOp: "release" });
    expect(budget.settle).not.toHaveBeenCalled();
    expect(budget.release).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "5.0000",
      expect.anything(),
    );
    // 失败分支根本不读用量（不产生额外 IO）。
    expect(usageCalls).toHaveLength(0);
  });

  it("重复终态：只有赢家那一次结算（幂等只结算一次）", async () => {
    const { db, budget, service } = makeHarness(
      { session: { status: "succeeded" } },
      { row: { totalSteps: 3, totalTokensIn: 0, totalTokensOut: 0 } },
    );

    const first = await service.reconcile({
      agentRunId: db.agentRun!.id,
      reason: "hook",
    });
    const second = await service.reconcile({
      agentRunId: db.agentRun!.id,
      reason: "sweep",
    });

    expect(first).toMatchObject({ action: "succeeded", won: true });
    expect(second).toMatchObject({
      action: "idempotent_terminal",
      won: false,
      budgetOp: null,
    });
    // 3 步 × 0.05 = 0.15
    expect(budget.settle).toHaveBeenCalledTimes(1);
    expect(budget.settle).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "0.1500",
      undefined,
      { scope: "node_run", nodeRunId: db.nodeRun.id },
    );
  });

  it("ConfigService 覆盖定价：结算金额随系数变化", async () => {
    const { db, budget, service } = makeHarness(
      { session: { status: "succeeded" } },
      { row: { totalSteps: 1, totalTokensIn: 0, totalTokensOut: 0 } },
      { ACF_ORCH_RU_PER_STEP: "1.2" },
    );

    await service.reconcile({ agentRunId: db.agentRun!.id, reason: "hook" });

    expect(budget.settle).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "1.2000",
      undefined,
      { scope: "node_run", nodeRunId: db.nodeRun.id },
    );
    expect(budget.release).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "3.8000",
    );
  });

  it("settle 抛错：终态不被撤销，余量仍尝试归还，budgetOp 降级为 release", async () => {
    const { db, budget, service } = makeHarness(
      { session: { status: "succeeded" } },
      { row: { totalSteps: 2, totalTokensIn: 0, totalTokensOut: 0 } },
    );
    budget.settle.mockRejectedValueOnce(new Error("settle exceeds reserved"));

    const result = await service.reconcile({
      agentRunId: db.agentRun!.id,
      reason: "hook",
    });

    expect(result).toMatchObject({ action: "succeeded", won: true });
    expect(db.nodeRun.state).toBe("succeeded");
    expect(budget.release).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "4.9000",
    );
    expect(result.budgetOp).toBe("release");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("settle failed"));
  });

  it("fork 切片：上限取 inputSnapshot.forkBudgetRu，用量低于切片时只结切片内金额", async () => {
    const { db, budget, service } = makeHarness(
      {
        session: { status: "succeeded" },
        nodeRun: { inputSnapshot: { forkBudgetRu: "1.0000" } },
      },
      { row: { totalSteps: 100 } },
    );

    await service.reconcile({ agentRunId: db.agentRun!.id, reason: "hook" });

    // 100 步 = 5 RU，但切片只有 1.0000 ⇒ 夹到切片
    expect(budget.settle).toHaveBeenCalledWith(
      db.nodeRun.budgetAllocationId,
      "1.0000",
      undefined,
      { scope: "node_run", nodeRunId: db.nodeRun.id },
    );
    expect(budget.release).not.toHaveBeenCalled();
  });
});
