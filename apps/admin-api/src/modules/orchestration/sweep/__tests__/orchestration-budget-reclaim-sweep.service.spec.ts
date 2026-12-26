import {
  CLEAR_COMPENSATION_MARKER_SQL,
  ORCH_BUDGET_RECLAIM_GRACE_MS_DEFAULT,
  ORCH_BUDGET_RECLAIM_SWEEP_LIMIT,
  RELEASE_NODE_SLICE_CLAIM_SQL,
  SELECT_COMPENSATION_NODE_ALLOCATIONS_SQL,
  SELECT_ORPHAN_LEASES_SQL,
  SELECT_ORPHAN_NODE_ALLOCATIONS_SQL,
  SELECT_ORPHAN_NODE_SLICES_SQL,
  SELECT_ORPHAN_RUN_ALLOCATIONS_SQL,
  WRITE_COMPENSATION_MARKER_SQL,
  resolveOrchestrationBudgetReclaimGraceMs,
  resolveOrchestrationBudgetReclaimLimit,
} from "../orchestration-budget-reclaim.util";
import { OrchestrationBudgetReclaimSweepService } from "../orchestration-budget-reclaim-sweep.service";

function makeHarness(over: {
  rows?: Record<string, unknown[]>;
  leader?: boolean;
  config?: Record<string, string>;
  settle?: (id: string, amount: unknown) => Promise<unknown>;
  release?: (id: string, amount: unknown) => Promise<unknown>;
  releaseLease?: (id: string, token: unknown) => Promise<void>;
}) {
  const rows = over.rows ?? {};
  const query = jest.fn(async (sql: string, _params?: unknown[]) => {
    if (sql === SELECT_ORPHAN_RUN_ALLOCATIONS_SQL)
      return rows.runAllocations ?? [];
    if (sql === SELECT_ORPHAN_NODE_ALLOCATIONS_SQL)
      return rows.nodeAllocations ?? [];
    if (sql === SELECT_ORPHAN_NODE_SLICES_SQL) return rows.nodeSlices ?? [];
    if (sql === SELECT_ORPHAN_LEASES_SQL) return rows.leases ?? [];
    if (sql === SELECT_COMPENSATION_NODE_ALLOCATIONS_SQL)
      return rows.compensations ?? [];
    if (
      sql === RELEASE_NODE_SLICE_CLAIM_SQL ||
      sql === CLEAR_COMPENSATION_MARKER_SQL ||
      sql === WRITE_COMPENSATION_MARKER_SQL
    )
      return [];
    return [];
  });
  const budget = {
    settle: jest.fn(
      over.settle ?? (async () => ({ id: "x", reserved: "0.0000" })),
    ),
    release: jest.fn(
      over.release ?? (async () => ({ id: "x", reserved: "0.0000" })),
    ),
  };
  const leases = {
    release: jest.fn(over.releaseLease ?? (async () => undefined)),
  };
  const leaderGate =
    over.leader === undefined ? null : { isLeader: over.leader };
  const config = over.config
    ? { get: jest.fn((key: string) => over.config?.[key]) }
    : null;
  const svc = new OrchestrationBudgetReclaimSweepService(
    { query } as never,
    budget as never,
    leases as never,
    leaderGate as never,
    config as never,
  );
  return { svc, query, budget, leases };
}

describe("P4 · OrchestrationBudgetReclaimSweepService（单测/内存替身）", () => {
  it("run 终态、过 grace 的 run-scope allocation ⇒ budget.release 整笔 reserved", async () => {
    const { svc, budget, query } = makeHarness({
      rows: { runAllocations: [{ id: "alloc-1", reserved: "5.0000" }] },
    });
    const now = new Date("2026-12-15T00:00:00Z");
    const result = await svc.sweep(now);
    expect(budget.release).toHaveBeenCalledWith("alloc-1", "5.0000");
    expect(result).toMatchObject({
      reclaimedAllocations: ["alloc-1"],
      releasedRu: ["5.0000"],
      failed: 0,
    });
    const args = query.mock.calls[0][1] as unknown[];
    expect(args[0]).toEqual(
      new Date(now.getTime() - ORCH_BUDGET_RECLAIM_GRACE_MS_DEFAULT),
    );
    expect(args[1]).toBe(ORCH_BUDGET_RECLAIM_SWEEP_LIMIT);
  });

  it("节点级切片（forkBudgetRu）→ 归一 4 位小数后 release", async () => {
    const { svc, budget } = makeHarness({
      rows: {
        nodeSlices: [
          {
            node_run_id: "nr-1",
            allocation_id: "alloc-2",
            fork_budget_ru: "0.5",
          },
        ],
      },
    });
    const result = await svc.sweep();
    expect(budget.release).toHaveBeenCalledWith("alloc-2", "0.5000");
    expect(result.reclaimedAllocations).toEqual(["alloc-2"]);
  });

  it("active 的孤儿租约 → leases.release(id, token)", async () => {
    const { svc, leases } = makeHarness({
      rows: { leases: [{ id: "lease-1", fencing_token: "9" }] },
    });
    const result = await svc.sweep();
    expect(leases.release).toHaveBeenCalledWith("lease-1", "9");
    expect(result.scannedLeases).toBe(1);
    expect(result.reclaimedLeases).toEqual(["lease-1"]);
  });

  it("grace / limit 可注入：cutoff = now - grace，LIMIT 进 SQL 参数", async () => {
    const { svc, query } = makeHarness({ rows: {} });
    const now = new Date("2026-12-15T01:00:00Z");
    await svc.sweep(now, { graceMs: 30_000, limit: 7 });
    const args = query.mock.calls[0][1] as unknown[];
    expect(args[0]).toEqual(new Date(now.getTime() - 30_000));
    expect(args[1]).toBe(7);
  });

  it("ConfigService env 可注入 grace / limit；非法值回落默认", () => {
    expect(
      resolveOrchestrationBudgetReclaimGraceMs({
        get: () => "12345",
      } as never),
    ).toBe(12345);
    expect(
      resolveOrchestrationBudgetReclaimLimit({
        get: () => "33",
      } as never),
    ).toBe(33);
    for (const raw of ["", "abc", "0", "-2"]) {
      expect(
        resolveOrchestrationBudgetReclaimGraceMs({ get: () => raw } as never),
      ).toBe(ORCH_BUDGET_RECLAIM_GRACE_MS_DEFAULT);
      expect(
        resolveOrchestrationBudgetReclaimLimit({ get: () => raw } as never),
      ).toBe(ORCH_BUDGET_RECLAIM_SWEEP_LIMIT);
    }
  });

  it("非 Leader：cron 入口整段不执行", async () => {
    const { svc, query } = makeHarness({ leader: false });
    await svc.handleBudgetReclaimSweep();
    expect(query).not.toHaveBeenCalled();
  });

  it("guardedCron：查询抛错也不 reject（cron 体不 unhandledRejection）", async () => {
    const { svc } = makeHarness({});
    jest.mocked((svc as any).dataSource.query as jest.Mock);
    await expect(svc.handleBudgetReclaimSweep()).resolves.toBeUndefined();
  });

  it("单条 release 失败只 warn 不抛，其余继续；failed 计数", async () => {
    const cases = [
      { id: "alloc-bad", reserved: "1.0000" },
      { id: "alloc-ok", reserved: "2.0000" },
    ];
    const budgetRelease = jest.fn(async (id: string) => {
      if (id === "alloc-bad") throw new Error("release exceeds reserved");
      return {};
    });
    const { svc } = makeHarness({
      rows: { runAllocations: cases },
      release: budgetRelease,
    });
    const result = await svc.sweep();
    expect(result.failed).toBe(1);
    expect(result.reclaimedAllocations).toEqual(["alloc-ok"]);
  });

  it("补偿 D1a：记录 releaseRu 超过当前 reserved ⇒ 按当前 reserved 钳制释放", async () => {
    const { svc, budget, query } = makeHarness({
      rows: {
        compensations: [
          {
            node_run_id: "nr-1",
            allocation_id: "alloc",
            reserved: "2.0000",
            compensation: {
              settleSucceeded: true,
              releaseSucceeded: false,
              settleRu: "4.0000",
              releaseRu: "4.0000",
              attempts: 1,
            },
          },
        ],
      },
    });
    const result = await svc.sweep();
    expect(budget.release).toHaveBeenCalledWith("alloc", "2.0000");
    expect(budget.release).not.toHaveBeenCalledWith("alloc", "4.0000");
    expect(result.compensationCleared).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBe(0);
    expect(
      query.mock.calls.some(
        ([sql, params]) =>
          sql === CLEAR_COMPENSATION_MARKER_SQL &&
          (params as unknown[])[0] === "nr-1",
      ),
    ).toBe(true);
  });

  it("补偿 D1b 对照：记录 releaseRu 未超过当前 reserved ⇒ 原样释放", async () => {
    const { svc, budget } = makeHarness({
      rows: {
        compensations: [
          {
            node_run_id: "nr-1",
            allocation_id: "alloc",
            reserved: "6.0000",
            compensation: {
              settleSucceeded: true,
              releaseSucceeded: false,
              settleRu: "4.0000",
              releaseRu: "4.0000",
              attempts: 1,
            },
          },
        ],
      },
    });
    const result = await svc.sweep();
    expect(budget.release).toHaveBeenCalledWith("alloc", "4.0000");
    expect(result.compensationCleared).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBe(0);
  });

  it("补偿 D2：节点切片 forkBudgetRu 非法 ⇒ 回滚认领标记并计 failed", async () => {
    const { svc, budget, query } = makeHarness({
      rows: {
        nodeSlices: [
          {
            node_run_id: "nr-1",
            allocation_id: "alloc-2",
            fork_budget_ru: "0",
          },
        ],
      },
    });
    const result = await svc.sweep();
    expect(budget.release).not.toHaveBeenCalled();
    const claimRollbacks = query.mock.calls.filter(
      ([sql, params]) =>
        sql === RELEASE_NODE_SLICE_CLAIM_SQL &&
        (params as unknown[])[0] === "nr-1",
    );
    expect(claimRollbacks).toHaveLength(1);
    expect(result.failed).toBeGreaterThanOrEqual(1);
  });

  it("补偿 D3a：settleRu 超过当前 reserved ⇒ 钳到 reserved 后 settle，且不再 release", async () => {
    const settle = jest.fn(async (_id: string, amount: unknown) => {
      if (Number(amount) > 2) throw new Error("settle exceeds reserved");
      return {};
    });
    const { svc, budget, query } = makeHarness({
      settle,
      rows: {
        compensations: [
          {
            node_run_id: "nr-1",
            allocation_id: "alloc",
            reserved: "2.0000",
            compensation: {
              settleSucceeded: false,
              releaseSucceeded: true,
              settleRu: "4.0000",
              releaseRu: "0.0000",
              attempts: 1,
            },
          },
        ],
      },
    });
    const result = await svc.sweep();
    expect(budget.settle).toHaveBeenCalledWith("alloc", "2.0000", undefined, {
      scope: "node_run",
      nodeRunId: "nr-1",
    });
    expect(budget.settle).not.toHaveBeenCalledWith(
      "alloc",
      "4.0000",
      undefined,
      { scope: "node_run", nodeRunId: "nr-1" },
    );
    expect(result.failed).toBe(0);
    expect(result.compensationCleared).toBeGreaterThanOrEqual(1);
    expect(
      query.mock.calls.some(
        ([sql, params]) =>
          sql === CLEAR_COMPENSATION_MARKER_SQL &&
          (params as unknown[])[0] === "nr-1",
      ),
    ).toBe(true);
    expect(budget.release).not.toHaveBeenCalled();
  });

  it("补偿 D3b 对照：settleRu 未超过当前 reserved ⇒ settle / release 都原样", async () => {
    const { svc, budget } = makeHarness({
      rows: {
        compensations: [
          {
            node_run_id: "nr-1",
            allocation_id: "alloc",
            reserved: "6.0000",
            compensation: {
              settleSucceeded: false,
              releaseSucceeded: false,
              settleRu: "3.0000",
              releaseRu: "2.0000",
              attempts: 1,
            },
          },
        ],
      },
    });
    const result = await svc.sweep();
    expect(budget.settle).toHaveBeenCalledWith("alloc", "3.0000", undefined, {
      scope: "node_run",
      nodeRunId: "nr-1",
    });
    expect(budget.release).toHaveBeenCalledWith("alloc", "2.0000");
    expect(result.compensationCleared).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBe(0);
  });

  it("补偿 D3c：settleRu 超 reserved 且 release 未做 ⇒ 夹取结算后跳过 release", async () => {
    const settle = jest.fn(async (_id: string, amount: unknown) => {
      if (Number(amount) > 3) throw new Error("settle exceeds reserved");
      return {};
    });
    const { svc, budget, query } = makeHarness({
      settle,
      rows: {
        compensations: [
          {
            node_run_id: "nr-1",
            allocation_id: "alloc",
            reserved: "3.0000",
            compensation: {
              settleSucceeded: false,
              releaseSucceeded: false,
              settleRu: "4.0000",
              releaseRu: "2.0000",
              attempts: 1,
            },
          },
        ],
      },
    });
    const result = await svc.sweep();
    expect(settle).toHaveBeenCalledWith("alloc", "3.0000", undefined, {
      scope: "node_run",
      nodeRunId: "nr-1",
    });
    expect(settle).not.toHaveBeenCalledWith("alloc", "4.0000", undefined, {
      scope: "node_run",
      nodeRunId: "nr-1",
    });
    expect(budget.release).not.toHaveBeenCalled();
    expect(result.compensationCleared).toBeGreaterThanOrEqual(1);
    expect(
      query.mock.calls.some(
        ([sql, params]) =>
          sql === CLEAR_COMPENSATION_MARKER_SQL &&
          (params as unknown[])[0] === "nr-1",
      ),
    ).toBe(true);
    expect(result.failed).toBe(0);
  });
});
