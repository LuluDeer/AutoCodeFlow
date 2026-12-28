/**
 * P1-1 · 自动重跑到点扫描（内存替身级别）。
 *
 * 钉住：退避未到不动写、到点按 `failed → created` 的条件写推进、到上限进死信
 * 且**不写状态**、条件写落败不重复推进；以及 cron 入口的 LeaderGate 与异常闸。
 */

import {
  RETRY_SWEEP_LIMIT_DEFAULT,
  OrchestrationRetrySweepService,
} from "../orchestration-retry-sweep.service";

const NODE_RUN = "55555555-5555-4555-8555-555555555555";
const OTHER_RUN = "66666666-6666-4666-8666-666666666666";
const NODE = "77777777-7777-4777-8777-777777777777";

interface Candidate {
  nodeRunId: string;
  runId: string;
  nodeId: string;
  attempt: number | string;
  finishedAt: string | null;
  maxAttempts: number | string;
  humanRetries: number | string | null;
}

function candidate(over: Partial<Candidate> = {}): Candidate {
  return {
    nodeRunId: NODE_RUN,
    runId: OTHER_RUN,
    nodeId: NODE,
    attempt: 1,
    finishedAt: "2026-12-26T00:00:00.000Z",
    maxAttempts: 3,
    humanRetries: 0,
    ...over,
  };
}

function harness(
  rows: Candidate[] = [],
  options: { deadLetters?: Candidate[]; written?: unknown[] } = {},
) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const ds = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      if (sql.includes('"resource_lease"')) return rows;
      if (sql.includes('"attempt" - COALESCE')) {
        return options.deadLetters ?? [];
      }
      if (/UPDATE "orchestration_node_run"/.test(sql)) {
        return options.written ?? [{ id: NODE_RUN }];
      }
      return [];
    }),
  };
  return {
    service: new OrchestrationRetrySweepService(ds as any, null),
    ds,
    calls,
    sqlCalls: () => calls.map((c) => c.sql),
    updateCalls: () =>
      calls.filter((c) => /UPDATE "orchestration_node_run"/.test(c.sql)),
  };
}

describe("P1-1 自动重跑 sweep（单测/内存替身）", () => {
  it("退避已到期：按既有 failed → created 条件写推进一次 attempt", async () => {
    const now = new Date("2026-12-26T00:10:00.000Z");
    // 无候选 ⇒ 一拍空转（cron 常态），不产生任何写入。
    const empty = await harness().service.sweepDueAutoRetries(now, {});
    expect(empty).toMatchObject({ scanned: 0, promoted: [], deadLettered: [] });

    const dueRun = harness([candidate()]);
    const due = await dueRun.service.sweepDueAutoRetries(now, {});
    expect(due.scanned).toBe(1);
    expect(due.promoted).toHaveLength(1);
    expect(due.promoted[0]).toMatchObject({
      nodeRunId: NODE_RUN,
      fromAttempt: 1,
      toAttempt: 2,
    });
    expect(due.promoted[0].delayMs).toBeGreaterThan(0);
    expect(due.promoted[0].dueAt).toBeTruthy();

    const written = dueRun.updateCalls();
    expect(written).toHaveLength(1);
    // 复用人工 retry 那条条件写：参数是 [节点实例 id, 重跑前的 attempt]。
    expect(written[0].params).toEqual([NODE_RUN, 1]);
    expect(written[0].sql).toContain("\"state\" = 'failed'");
  });

  it("退避未到：只是记 skipped，不动写（同一个 finished_at 每拍重算同一到期时刻）", async () => {
    const justFailed = harness([
      candidate({ finishedAt: "2026-12-26T00:10:00.000Z" }),
    ]);
    const result = await justFailed.service.sweepDueAutoRetries(
      new Date("2026-12-26T00:10:00.000Z"),
      {},
    );
    expect(result.promoted).toHaveLength(0);
    expect(result.skipped).toEqual([
      { nodeRunId: NODE_RUN, reason: "backoff_pending" },
    ]);
    expect(justFailed.updateCalls()).toHaveLength(0);
  });

  it("自动额度到上限：进死信（可查询），不写状态、不删行", async () => {
    const exhausted = harness([candidate({ attempt: 3, maxAttempts: 3 })]);
    const result = await exhausted.service.sweepDueAutoRetries(
      new Date("2026-12-26T00:10:00.000Z"),
      {},
    );
    expect(result.promoted).toHaveLength(0);
    expect(result.deadLettered).toEqual([
      {
        nodeRunId: NODE_RUN,
        attempt: 3,
        maxAttempts: 3,
        autoAttempts: 3,
      },
    ]);
    expect(exhausted.updateCalls()).toHaveLength(0);
  });

  it("人工重跑不烧自动额度：attempt=3 但其中 2 次是人点的 ⇒ 自动仍可再跑一次", async () => {
    const shifted = harness([
      candidate({ attempt: 3, maxAttempts: 3, humanRetries: 2 }),
    ]);
    const result = await shifted.service.sweepDueAutoRetries(
      new Date("2026-12-26T00:10:00.000Z"),
      {},
    );
    expect(result.deadLettered).toHaveLength(0);
    expect(result.promoted[0]).toMatchObject({
      fromAttempt: 3,
      toAttempt: 4,
    });
    expect(shifted.updateCalls()[0].params).toEqual([NODE_RUN, 3]);
  });

  it("缺 finished_at：不按「就当刚失败」猜，记 skipped 等人工/下一拍", async () => {
    const missing = harness([candidate({ finishedAt: null })]);
    const result = await missing.service.sweepDueAutoRetries(
      new Date("2026-12-26T00:10:00.000Z"),
      {},
    );
    expect(result.skipped).toEqual([
      { nodeRunId: NODE_RUN, reason: "finished_at_missing" },
    ]);
    expect(missing.updateCalls()).toHaveLength(0);
  });

  it("条件写落败（人刚点了 retry / 另一实例先推进）：记 raced，不重复推进", async () => {
    const raced = harness([candidate()], { written: [] });
    const result = await raced.service.sweepDueAutoRetries(
      new Date("2026-12-26T00:10:00.000Z"),
      {},
    );
    expect(result.promoted).toHaveLength(0);
    expect(result.skipped).toEqual([{ nodeRunId: NODE_RUN, reason: "raced" }]);
  });

  it("单条写入异常不吞掉整拍：记 write_failed，其余候选照常推进", async () => {
    const rows = [
      candidate(),
      candidate({ nodeRunId: "88888888-8888-4888-8888-888888888888" }),
    ];
    const calls: string[] = [];
    const ds = {
      query: jest.fn(async (sql: string) => {
        calls.push(sql);
        if (sql.includes('"resource_lease"')) return rows;
        if (/UPDATE "orchestration_node_run"/.test(sql)) {
          if (calls.filter((s) => /UPDATE/.test(s)).length === 1) {
            throw new Error("pg gone");
          }
          return [{ id: "x" }];
        }
        return [];
      }),
    };
    const service = new OrchestrationRetrySweepService(ds as any, null);
    const result = await service.sweepDueAutoRetries(
      new Date("2026-12-26T00:10:00.000Z"),
      {},
    );
    expect(result.skipped).toEqual([
      { nodeRunId: NODE_RUN, reason: "write_failed" },
    ]);
    expect(result.promoted).toHaveLength(1);
  });

  it("死信查询面：把 attempt / maxAttempts / humanRetries 原样带出（不返回结论）", async () => {
    const dead = harness([], {
      deadLetters: [candidate({ attempt: 2, maxAttempts: 2, humanRetries: 0 })],
    });
    const list = await dead.service.listDeadLetters();
    expect(list).toEqual([
      {
        nodeRunId: NODE_RUN,
        attempt: 2,
        maxAttempts: 2,
        humanRetries: 0,
        finishedAt: new Date("2026-12-26T00:00:00.000Z").toISOString(),
      },
    ]);
  });

  it("cron 入口：非 leader 不扫（多实例只有一个写入者）", async () => {
    const ds = { query: jest.fn(async () => []) };
    const service = new OrchestrationRetrySweepService(
      ds as any,
      {
        isLeader: false,
      } as any,
    );
    await service.handleAutoRetryCron();
    expect(ds.query).not.toHaveBeenCalled();

    const leaderDs = { query: jest.fn(async () => []) };
    const leader = new OrchestrationRetrySweepService(
      leaderDs as any,
      {
        isLeader: true,
      } as any,
    );
    await leader.handleAutoRetryCron();
    expect(leaderDs.query).toHaveBeenCalledTimes(1);
  });

  it("cron 入口异常被 guardedCron 吞掉（不变成 unhandledRejection 打死进程）", async () => {
    const ds = {
      query: jest.fn(async () => {
        throw new Error("statement_timeout");
      }),
    };
    const service = new OrchestrationRetrySweepService(ds as any, null);
    await expect(service.handleAutoRetryCron()).resolves.toBeUndefined();
  });

  it("limit 口径：默认值 + 硬上限（不允许无界扫描）", async () => {
    const bounded = harness([candidate()]);
    await bounded.service.sweepDueAutoRetries(
      new Date("2026-12-26T00:10:00.000Z"),
      {
        limit: 999,
      },
    );
    expect(bounded.sqlCalls()[0]).toContain("LIMIT $1::int");
    // 候选查询的 limit 参数已夹到硬上限 200。
    expect(bounded.calls[0].params?.[0]).toBe(200);
    expect(RETRY_SWEEP_LIMIT_DEFAULT).toBe(50);
  });
});
