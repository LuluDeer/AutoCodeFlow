/**
 * claim-at-source：fork 切片预算释放的同源认领（单测/内存替身，AGENTS §4.4 第 2 级）。
 *
 * 内存替身只模拟一条 node_run 行和一条 allocation 的 reserved；事务提交/回滚
 * 通过「draft 只在回调成功时写回 committed」表达，不假装真的 PG 隔离级别。
 * 真 PG 并发由下一轮的 e2e 复验覆盖。
 */
import { SELECT_ORPHAN_NODE_SLICES_SQL } from "../orchestration-budget-reclaim.util";
import {
  CLAIM_FORK_BUDGET_RELEASE_SQL,
  claimForkBudgetRelease,
} from "../fork-budget-release-claim.util";

const NODE = "33333333-3333-4333-8333-333333333333";
const ALLOC = "44444444-4444-4444-8444-444444444444";
const RU = "2.0000";

interface FakeRow {
  id: string;
  state: string;
  allocationId: string;
  forkRu: string;
  inputSnapshot: Record<string, unknown> | null;
}

interface ReleaseCall {
  allocationId: string;
  ru: string;
  manager: unknown;
}

function makeFake(initialSnapshot: Record<string, unknown> | null = {}) {
  const committed: { row: FakeRow; reserved: number } = {
    row: {
      id: NODE,
      state: "cancelled",
      allocationId: ALLOC,
      forkRu: RU,
      inputSnapshot: initialSnapshot,
    },
    reserved: 10,
  };
  const releaseCalls: ReleaseCall[] = [];
  const claimManagers: unknown[] = [];
  const queryLog: Array<{ sql: string; params: unknown[] }> = [];

  const ds = {
    transaction: jest.fn(async (work: (manager: any) => Promise<unknown>) => {
      const draft: { row: FakeRow; reserved: number } = JSON.parse(
        JSON.stringify(committed),
      );
      const manager = {
        query: jest.fn(async (sql: string, params: unknown[] = []) => {
          queryLog.push({ sql, params });
          if (sql === CLAIM_FORK_BUDGET_RELEASE_SQL) {
            if (params[0] !== draft.row.id) return [];
            if (draft.row.inputSnapshot?.forkBudgetReleased !== undefined) {
              return [];
            }
            draft.row.inputSnapshot = {
              ...(draft.row.inputSnapshot ?? {}),
              forkBudgetReleased: true,
            };
            claimManagers.push(manager);
            return [{ id: draft.row.id }];
          }
          if (sql === SELECT_ORPHAN_NODE_SLICES_SQL) {
            const snap = draft.row.inputSnapshot;
            if (
              draft.row.state !== "cancelled" ||
              snap?.forkBudgetReleased !== undefined
            ) {
              return [];
            }
            draft.row.inputSnapshot = {
              ...(snap ?? {}),
              forkBudgetReleased: true,
            };
            return [
              {
                node_run_id: draft.row.id,
                allocation_id: draft.row.allocationId,
                fork_budget_ru: draft.row.forkRu,
              },
            ];
          }
          if (sql === "FAKE_RELEASE_SQL") {
            draft.reserved -= Number(params[1]);
            return [];
          }
          throw new Error(`fake db: 未覆盖的 SQL → ${sql.slice(0, 100)}`);
        }),
      };
      const result = await work(manager);
      // 只有回调正常返回才提交；抛错 ⇒ draft 整体丢弃（marker 与钱一起回滚）。
      committed.row = draft.row;
      committed.reserved = draft.reserved;
      return result;
    }),
  };

  const budget = {
    release: jest.fn(async (allocationId: string, ru: string, manager: any) => {
      releaseCalls.push({ allocationId, ru, manager });
      await manager.query("FAKE_RELEASE_SQL", [allocationId, ru]);
    }),
  };

  /** sweep 原路径：候选 SQL 命中后才 release（认领 SQL 本身已写 marker）。 */
  async function sweepOnce(): Promise<number> {
    return ds.transaction(async (manager) => {
      const rows = await manager.query(SELECT_ORPHAN_NODE_SLICES_SQL, [
        new Date(Date.now() - 5 * 60_000),
        1,
      ]);
      for (const row of rows as Array<{
        allocation_id: string;
        fork_budget_ru: string;
      }>) {
        await budget.release(row.allocation_id, row.fork_budget_ru, manager);
      }
      return rows.length;
    }) as Promise<number>;
  }

  return {
    ds,
    budget,
    committed,
    releaseCalls,
    claimManagers,
    queryLog,
    sweepOnce,
  };
}

describe("claimForkBudgetRelease · claim-at-source（内存替身）", () => {
  it("① any-join 取消分支同源认领后，marker 已写且 sweep 候选 SQL 不再命中，钱只退一次", async () => {
    const f = makeFake();
    const result = await claimForkBudgetRelease(
      { dataSource: f.ds as any, budget: f.budget as any },
      { nodeRunId: NODE, allocationId: ALLOC, forkBudgetRu: RU },
    );
    expect(result).toEqual({ claimed: true, released: true });
    expect(f.committed.row.inputSnapshot).toMatchObject({
      forkBudgetReleased: true,
    });
    expect(f.committed.reserved).toBe(8);
    expect(SELECT_ORPHAN_NODE_SLICES_SQL).toContain(
      "forkBudgetReleased' IS NULL",
    );

    const swept = await f.sweepOnce();
    expect(swept).toBe(0);
    expect(f.budget.release).toHaveBeenCalledTimes(1);
    expect(f.committed.reserved).toBe(8);
  });

  it("② sweep 与上游认领竞争：无论谁先到，只有一方 release（不会二次扣别的 holder）", async () => {
    // sweep 先认领：上游 helper 必须整条腿 no-op。
    const sweepFirst = makeFake();
    expect(await sweepFirst.sweepOnce()).toBe(1);
    const skipped = await claimForkBudgetRelease(
      { dataSource: sweepFirst.ds as any, budget: sweepFirst.budget as any },
      { nodeRunId: NODE, allocationId: ALLOC, forkBudgetRu: RU },
    );
    expect(skipped).toEqual({ claimed: false, released: false });
    expect(sweepFirst.budget.release).toHaveBeenCalledTimes(1);
    expect(sweepFirst.committed.reserved).toBe(8);

    // 上游先认领：sweep 候选 0 行，钱也只退一次。
    const upstreamFirst = makeFake();
    expect(
      await claimForkBudgetRelease(
        {
          dataSource: upstreamFirst.ds as any,
          budget: upstreamFirst.budget as any,
        },
        { nodeRunId: NODE, allocationId: ALLOC, forkBudgetRu: RU },
      ),
    ).toEqual({ claimed: true, released: true });
    expect(await upstreamFirst.sweepOnce()).toBe(0);
    expect(upstreamFirst.budget.release).toHaveBeenCalledTimes(1);
    expect(upstreamFirst.committed.reserved).toBe(8);
  });

  it("③ marker 已 true 时幂等 no-op：不写认领 UPDATE、不调 release", async () => {
    const f = makeFake({ forkBudgetReleased: true });
    const result = await claimForkBudgetRelease(
      { dataSource: f.ds as any, budget: f.budget as any },
      { nodeRunId: NODE, allocationId: ALLOC, forkBudgetRu: RU },
    );
    expect(result).toEqual({ claimed: false, released: false });
    expect(f.budget.release).not.toHaveBeenCalled();
    expect(f.queryLog).toHaveLength(1);
    expect(f.queryLog[0].sql).toBe(CLAIM_FORK_BUDGET_RELEASE_SQL);
  });

  it("④ release 失败：同一事务回滚，marker 不落、钱不动（绝无 marker=true 但钱没退）", async () => {
    const f = makeFake(null);
    const failure = new Error("release exceeds reserved");
    f.budget.release.mockImplementationOnce(async () => {
      throw failure;
    });
    await expect(
      claimForkBudgetRelease(
        { dataSource: f.ds as any, budget: f.budget as any },
        { nodeRunId: NODE, allocationId: ALLOC, forkBudgetRu: RU },
      ),
    ).rejects.toBe(failure);
    expect(f.committed.row.inputSnapshot).toBeNull();
    expect(f.committed.reserved).toBe(10);
    // 认领与退钱必须共用同一个 manager，否则回滚无法覆盖两条写。
    const releaseCall = f.budget.release.mock.calls[0];
    expect(releaseCall).toBeDefined();
    expect(releaseCall[2]).toBe(f.claimManagers[0]);
  });

  it("⑤ 真 TypeORM/pg 的零行形状 [[], 0]：整条腿 no-op，不调用 release", async () => {
    const f = makeFake();
    // 真 TypeORM/pg 的 manager.query 返回 [rows, rowCount]；零行不是 []。
    f.ds.transaction.mockImplementationOnce(async (work: any) => {
      const manager = {
        query: jest.fn(async () => [[], 0]),
      };
      return work(manager);
    });
    const result = await claimForkBudgetRelease(
      { dataSource: f.ds as any, budget: f.budget as any },
      { nodeRunId: NODE, allocationId: ALLOC, forkBudgetRu: RU },
    );
    expect(result).toEqual({ claimed: false, released: false });
    expect(f.budget.release).not.toHaveBeenCalled();
  });
});
