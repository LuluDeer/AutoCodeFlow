import { ErrorCode } from "../../../../common/errors/error-codes";
import { OrchestrationInterventionService } from "../orchestration-intervention.service";
import { CANCEL_AGENT_RUN_SQL } from "../intervention-reclaim.util";

/**
 * 跨 run 预算回收（cancel 扩展）的纯单测/内存替身。
 * 真 PG 的落库断言在 sweep/__tests__/reclaim.real-pg.spec.ts。
 */

const RUN = "11111111-1111-4111-8111-111111111111";
const NODE = "22222222-2222-4222-8222-222222222222";
const EMP = "33333333-3333-4333-8333-333333333333";
const ALLOC = "99999999-9999-4999-8999-999999999999";
const CHILD_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHILD_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function nodeRow(over: Record<string, unknown> = {}) {
  return {
    id: NODE,
    run_id: RUN,
    node_id: "77777777-7777-4777-8777-777777777777",
    state: "running",
    attempt: 1,
    assigned_employee_id: EMP,
    assigned_clone_id: null,
    owner_user_id: 991,
    result: null,
    dedupe_key: "root",
    budget_allocation_id: ALLOC,
    input_snapshot: { forkBudgetRu: "1.0000" },
    ...over,
  };
}

function harness(over: Record<string, unknown> = {}) {
  const state = {
    node: nodeRow(),
    run: { id: RUN, trace_id: "t1", state: "running" },
    binding: null as unknown,
    tree: [] as Array<Record<string, unknown>>,
    holderLeases: {} as Record<string, Array<Record<string, unknown>>>,
    alloc: null as Record<string, unknown> | null,
    activeHolders: 0,
    cancelledAgentRuns: [] as string[],
    writes: [] as Array<{ sql: string; params: unknown[] }>,
    ...over,
  } as any;

  const fakeDs = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (/WITH RECURSIVE "tree"/.test(sql)) return [state.tree];
      if (/FROM "orchestration_node_run" WHERE "id" = \$1::uuid/.test(sql)) {
        return [state.node];
      }
      if (/FROM "orchestration_run"/.test(sql)) return [state.run];
      if (/FROM "employee_node"/.test(sql))
        return state.binding ? [state.binding] : [];
      if (/FROM "orchestration_intervention"/.test(sql)) return [];
      if (/SELECT "id","scope","reserved"/.test(sql)) {
        return state.alloc ? [state.alloc] : [];
      }
      if (/SELECT count\(\*\)::int/.test(sql)) {
        return [{ n: state.activeHolders }];
      }
      if (/FROM "resource_lease"/.test(sql)) {
        if (/holder_run_id/.test(sql)) {
          return state.holderLeases[String(params?.[0])] ?? [];
        }
        return [];
      }
      return [];
    }),
    transaction: jest.fn(async (fn: (manager: unknown) => Promise<unknown>) =>
      fn({
        query: jest.fn(async (sql: string, params?: unknown[]) => {
          state.writes.push({ sql, params: params ?? [] });
          if (/UPDATE "agent_run"/.test(sql)) {
            const ids = [String(params?.[0])];
            state.cancelledAgentRuns.push(...ids);
            return ids.map((id) => ({ id }));
          }
          if (/SET "state" = 'cancelled'/.test(sql)) {
            return [{ id: String(params?.[0]) }];
          }
          if (/INSERT INTO "orchestration_intervention"/.test(sql)) return [];
          if (/INSERT INTO "orchestration_trace_span"/.test(sql)) return [];
          return [];
        }),
      }),
    ),
  };
  const leases = { release: jest.fn(async () => undefined) };
  const budget = { release: jest.fn(async () => ({})) };
  return {
    service: new OrchestrationInterventionService(
      fakeDs as any,
      leases as any,
      budget as any,
    ),
    state,
    fakeDs,
    leases,
    budget,
  };
}

const admin = { userId: 1, role: "admin", employeeId: EMP };
const base = {
  nodeRunId: NODE,
  reason: "跨 run 回收",
  idempotencyKey: "reclaim-1",
  actor: admin,
};

describe("跨 run 预算回收 · cancel 扩展（单测/内存替身）", () => {
  it("running/queued 子树节点不再被跳过：全部条件写 cancelled + agent_run 终止", async () => {
    const { service, state } = harness({
      tree: [
        {
          id: CHILD_1,
          run_id: RUN,
          node_id: NODE,
          state: "running",
          budget_allocation_id: ALLOC,
          input_snapshot: { forkBudgetRu: "0.5000" },
          dedupe_key: "c1",
          depth: 1,
        },
        {
          id: CHILD_2,
          run_id: RUN,
          node_id: NODE,
          state: "queued",
          budget_allocation_id: ALLOC,
          input_snapshot: { forkBudgetRu: "0.5000" },
          dedupe_key: "c2",
          depth: 1,
        },
      ],
    });
    const handle = await service.cancel(base);
    expect(handle.cancelledBranches).toEqual([CHILD_1, CHILD_2]);
    expect(
      state.writes.filter(
        (w) =>
          /UPDATE "orchestration_node_run"/.test(w.sql) &&
          /'cancelled'/.test(w.sql),
      ),
    ).toHaveLength(3);
    expect(state.cancelledAgentRuns).toEqual([NODE, CHILD_1, CHILD_2]);
  });

  it("agent_run 的取消是带前置状态的条件写（终态/已取消不重复）", () => {
    expect(CANCEL_AGENT_RUN_SQL).toContain('"state" NOT IN');
    expect(CANCEL_AGENT_RUN_SQL).toContain("'cancelled'");
  });

  it("按 holderRunId 释放租约（不只 node: 前缀一个 resource_key）", async () => {
    const { service, leases } = harness({
      holderLeases: {
        [NODE]: [
          { id: "lease-a", resource_key: "node:<id>", fencing_token: "7" },
          { id: "lease-b", resource_key: "work-item:x", fencing_token: "8" },
        ],
      },
    });
    const handle = await service.cancel(base);
    expect(leases.release).toHaveBeenCalledWith("lease-a", "7");
    expect(leases.release).toHaveBeenCalledWith("lease-b", "8");
    expect(handle.releasedLeaseIds).toEqual(["lease-a", "lease-b"]);
  });

  it("无 forkBudgetRu 的根：全 alloc 无在途 holder ⇒ 剩余 reserved 一并 release 归零", async () => {
    const { service, state, budget } = harness({
      node: nodeRow({ input_snapshot: {} }),
      alloc: { id: ALLOC, scope: "run", reserved: "2.0000" },
      activeHolders: 0,
    });
    const handle = await service.cancel(base);
    expect(budget.release).toHaveBeenCalledWith(ALLOC, "2.0000");
    expect(handle.releasedRu).toContain("2.0000");
    expect(state.writes.length).toBeGreaterThan(0);
  });

  it("节点数超限：fail-closed，零事务、零取消", async () => {
    const tree = Array.from({ length: 501 }, (_, i) => ({
      id: `child-${i}`,
      state: "created",
      depth: 1,
    }));
    const { service, fakeDs } = harness({ tree });
    await expect(service.cancel(base)).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "cancel_subtree_too_large" }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("深度超限：fail-closed，零事务、零取消", async () => {
    const { service, fakeDs } = harness({
      tree: [{ id: CHILD_1, state: "created", depth: 33 }],
    });
    await expect(service.cancel(base)).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "cancel_subtree_too_deep" }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });
});
