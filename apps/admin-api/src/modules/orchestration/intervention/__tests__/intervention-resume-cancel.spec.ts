import { ErrorCode } from "../../../../common/errors/error-codes";
import { OrchestrationInterventionService } from "../orchestration-intervention.service";

const RUN = "11111111-1111-4111-8111-111111111111";
const NODE = "22222222-2222-4222-8222-222222222222";
const EMP = "33333333-3333-4333-8333-333333333333";
const ALLOC = "99999999-9999-4999-8999-999999999999";
const SUCC_A = "55555555-5555-4555-8555-555555555555";
const SUCC_B = "66666666-6666-4666-8666-666666666666";
const SUCC_NODE_A = "77777777-7777-4777-8777-777777777777";
const SUCC_NODE_B = "88888888-8888-4888-8888-888888888888";
const CHILD_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHILD_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** active 租约的过期时刻（rotateLease 只对未过期租约强制 token）。 */
const ACTIVE_LEASE_EXPIRY = "2099-01-01T00:00:00.000Z";

function nodeRow(over: Record<string, unknown> = {}) {
  return {
    id: NODE,
    run_id: RUN,
    node_id: SUCC_NODE_A,
    state: "blocked",
    attempt: 1,
    assigned_employee_id: EMP,
    assigned_clone_id: null,
    owner_user_id: 991,
    result: { verdict: "allow" },
    dedupe_key: "d1",
    budget_allocation_id: ALLOC,
    input_snapshot: { forkBudgetRu: "1.0000" },
    ...over,
  };
}

/** 内存替身：按 SQL 形态分流，事务内记录写入顺序与参数（断言实际副作用）。 */
function harness(over: Record<string, unknown> = {}) {
  const state = {
    node: nodeRow(),
    run: { id: RUN, trace_id: "t1", state: "paused" },
    binding: {
      employee_id: EMP,
      clone_id: null,
      owner_user_id: 991,
      grant_snapshot: {},
      policy_version: "p4b-1",
      manager_employee_id: null,
      human_owner_user_id: 991,
    },
    duplicate: [] as unknown[],
    leaseRows: {} as Record<string, Record<string, unknown>>,
    holderLeases: {} as Record<string, Array<Record<string, unknown>>>,
    reserved: [{ id: ALLOC }] as unknown[],
    edges: [] as Array<Record<string, unknown>>,
    nodes: [] as Array<Record<string, unknown>>,
    children: [] as Array<Record<string, unknown>>,
    cancelRows: {} as Record<string, unknown[] | undefined>,
    writes: [] as Array<{ sql: string; params: unknown[] }>,
    claimedSlices: [] as string[],
    ...over,
  } as any;

  const fakeDs = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (/WITH RECURSIVE "tree"/.test(sql)) return [state.children];
      if (
        /FROM "orchestration_node_run"\s+WHERE "run_id" = \$1::uuid AND "state" = 'blocked'/.test(
          sql,
        )
      ) {
        return state.node.state === "blocked" ? [state.node] : [];
      }
      if (/FROM "orchestration_node_run" WHERE "id" = \$1::uuid/.test(sql)) {
        return [state.node];
      }
      if (
        /FROM "orchestration_node_run" WHERE "run_id" = \$1::uuid/.test(sql)
      ) {
        return state.nodes;
      }
      if (/FROM "orchestration_edge"/.test(sql)) return state.edges;
      if (/FROM "orchestration_run"/.test(sql)) return [state.run];
      if (/FROM "employee_node"/.test(sql)) return [state.binding];
      if (/FROM "orchestration_intervention"/.test(sql)) return state.duplicate;
      if (/FROM "budget_allocation"/.test(sql)) return state.reserved;
      if (/FROM "resource_lease"/.test(sql)) {
        if (/holder_run_id/.test(sql)) {
          return state.holderLeases[String(params?.[0])] ?? [];
        }
        const row = state.leaseRows[String(params?.[0])];
        return row ? [row] : [];
      }
      if (/WITH RECURSIVE "chain"/.test(sql)) return [];
      if (/FROM "employee" WHERE/.test(sql)) return [];
      return [];
    }),
    transaction: jest.fn(async (fn: (manager: unknown) => Promise<unknown>) =>
      fn({
        query: jest.fn(async (sql: string, params?: unknown[]) => {
          state.writes.push({ sql, params: params ?? [] });
          if (/forkBudgetReleased/.test(sql) && /jsonb_set/.test(sql)) {
            const id = String(params?.[0]);
            if (state.claimedSlices.includes(id)) return [];
            state.claimedSlices.push(id);
            return [{ id }];
          }
          if (/INSERT INTO "orchestration_trace_span"/.test(sql)) return [];
          if (/INSERT INTO "orchestration_intervention"/.test(sql)) {
            if (state.duplicate.length === 0) {
              state.duplicate = [{ id: String(params?.[0]) }];
            }
            return [];
          }
          if (/UPDATE "agent_run"/.test(sql)) {
            return [{ id: `agent-run-${String(params?.[0]).slice(0, 4)}` }];
          }
          if (/SET "state" = 'cancelled'/.test(sql)) {
            const id = String(params?.[0]);
            const seeded = state.cancelRows[id];
            return seeded ?? [{ id }];
          }
          if (/SET "state" = 'queued'/.test(sql)) {
            return state.node.state === "blocked" ? [{ id: NODE }] : [];
          }
          if (/UPDATE "orchestration_run" SET "state" = 'running'/.test(sql)) {
            return state.run.state === "paused" ? [{ id: RUN }] : [];
          }
          // 事务内的读（出边条件重算）复用同一份替身。
          return fakeDs.query(sql, params);
        }),
      }),
    ),
  };
  const leases = {
    acquire: jest.fn(async () => ({ id: "lease-2", fencingToken: 9 })),
    release: jest.fn(async () => undefined),
  };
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
const stranger = { userId: 999, role: "user", employeeId: null };

function spanPayload(state: any): Record<string, unknown> {
  const write = state.writes.find((entry: any) =>
    /INSERT INTO "orchestration_trace_span"/.test(entry.sql),
  );
  expect(write).toBeDefined();
  return JSON.parse(String(write.params[13]));
}

function interventionParams(state: any): unknown[] {
  const write = state.writes.find((entry: any) =>
    /INSERT INTO "orchestration_intervention"/.test(entry.sql),
  );
  expect(write).toBeDefined();
  return write.params;
}

describe("ADR-053 resume（单测/内存替身）", () => {
  const base = {
    runId: RUN,
    reason: "恢复派发",
    idempotencyKey: "resume-1",
    actor: admin,
  };

  it("paused+blocked → queued/running：换发租约、写干预与 span、不动 attempt", async () => {
    const { service, state, leases, budget } = harness();
    const handle = await service.resume({ ...base, expectedFencingToken: "7" });

    expect(handle).toMatchObject({
      action: "resume",
      beforeState: "blocked",
      afterState: "queued",
      fencingToken: "9",
      attempt: 1,
      idempotent: false,
    });
    expect(
      state.writes.some((entry: any) =>
        /SET "state" = 'queued'/.test(entry.sql),
      ),
    ).toBe(true);
    expect(
      state.writes.some((entry: any) =>
        /UPDATE "orchestration_run" SET "state" = 'running'/.test(entry.sql),
      ),
    ).toBe(true);
    expect(interventionParams(state)).toEqual([
      expect.any(String),
      RUN,
      NODE,
      "resume",
      1,
      EMP,
      EMP,
      null,
      "恢复派发",
      "resume-1",
      "blocked",
      "queued",
    ]);
    expect(spanPayload(state)).toMatchObject({
      action: "resume",
      beforeState: "blocked",
      afterState: "queued",
      fencingRotated: true,
    });
    expect(leases.acquire).toHaveBeenCalledWith(
      `node:${NODE}`,
      NODE,
      300,
      "exclusive",
    );
    expect(budget.release).not.toHaveBeenCalled();
  });

  it("非 paused：409 ORCH_NODE_NOT_RUNNABLE，零事务、零租约", async () => {
    const { service, fakeDs, leases } = harness({
      run: { id: RUN, trace_id: "t1", state: "running" },
    });
    await expect(
      service.resume({ ...base, idempotencyKey: "not-paused" }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "resume_not_paused" }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
    expect(leases.acquire).not.toHaveBeenCalled();
  });

  it("预算预留已释放：409 ORCH_BUDGET_REQUIRED，不把节点放回 queued", async () => {
    const { service, fakeDs } = harness({ reserved: [] });
    await expect(
      service.resume({ ...base, idempotencyKey: "no-budget" }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_BUDGET_REQUIRED,
      params: expect.objectContaining({ budgetAllocationId: ALLOC }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("旧 fencing token：409 RESOURCE_LEASE_FENCED，零事务", async () => {
    const { service, fakeDs } = harness({
      leaseRows: {
        [`node:${NODE}`]: {
          id: "lease-1",
          fencing_token: "7",
          expires_at: ACTIVE_LEASE_EXPIRY,
        },
      },
    });
    await expect(
      service.resume({
        ...base,
        idempotencyKey: "stale",
        expectedFencingToken: "8",
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.RESOURCE_LEASE_FENCED });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("出边条件重算：命中的未收敛分支记 resumed，已终态分支记 skipped", async () => {
    const { service, state } = harness({
      edges: [
        {
          to_node_id: SUCC_NODE_A,
          branch_key: "approved",
          condition: { verdict: "allow" },
        },
        { to_node_id: SUCC_NODE_B, branch_key: null, condition: {} },
        {
          to_node_id: SUCC_NODE_B,
          branch_key: "deny",
          condition: { verdict: "deny" },
        },
      ],
      nodes: [
        { id: SUCC_A, node_id: SUCC_NODE_A, state: "created" },
        { id: SUCC_B, node_id: SUCC_NODE_B, state: "succeeded" },
      ],
    });
    const handle = await service.resume({
      ...base,
      idempotencyKey: "branches",
    });
    expect(handle.branches).toEqual({
      resumed: [SUCC_A],
      skipped: [SUCC_B],
    });
    expect(spanPayload(state)).toMatchObject({
      resumedBranches: [SUCC_A],
      skippedBranches: [SUCC_B],
    });
    // 只判定不造行：恢复路径不得插入 node_run（派发方负责物化后继）。
    expect(
      state.writes.some((entry: any) =>
        /INSERT INTO "orchestration_node_run"/.test(entry.sql),
      ),
    ).toBe(false);
  });

  it("重复幂等键：409 原行，零事务", async () => {
    const { service, fakeDs } = harness({
      duplicate: [{ id: "old", idempotency_key: "dup" }],
    });
    await expect(
      service.resume({ ...base, idempotencyKey: "dup" }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
      params: expect.objectContaining({ interventionId: "old" }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("无权主体：403，零事务（resume 属 owner/manager/ADMIN）", async () => {
    const { service, fakeDs } = harness();
    await expect(
      service.resume({
        ...base,
        idempotencyKey: "no-right",
        actor: stranger,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED,
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });
});

describe("ADR-053 cancel（单测/内存替身）", () => {
  const base = {
    nodeRunId: NODE,
    reason: "取消分支",
    idempotencyKey: "cancel-1",
    actor: admin,
  };

  it("取消目标与 fork 子树：逐层条件写 + 释放预算/租约，写干预与 span", async () => {
    const { service, state, leases, budget } = harness({
      node: nodeRow({ state: "running" }),
      children: [
        {
          id: CHILD_1,
          run_id: RUN,
          node_id: SUCC_NODE_B,
          state: "created",
          budget_allocation_id: ALLOC,
          input_snapshot: { forkBudgetRu: "1.0000" },
          dedupe_key: "c1",
        },
        {
          id: CHILD_2,
          run_id: RUN,
          node_id: SUCC_NODE_B,
          state: "succeeded",
          budget_allocation_id: ALLOC,
          input_snapshot: { forkBudgetRu: "1.0000" },
          dedupe_key: "c2",
        },
      ],
      leaseRows: {
        [`node:${NODE}`]: {
          id: "lease-1",
          fencing_token: "7",
          expires_at: ACTIVE_LEASE_EXPIRY,
        },
      },
      holderLeases: {
        [NODE]: [{ id: "lease-1", fencing_token: "7" }],
        [CHILD_1]: [{ id: "lease-child-1", fencing_token: "5" }],
      },
    });
    const handle = await service.cancel({ ...base, expectedFencingToken: "7" });

    expect(handle).toMatchObject({
      action: "cancel",
      beforeState: "running",
      afterState: "cancelled",
      cancelledBranches: [CHILD_1],
      releasedRu: ["1.0000", "1.0000"],
      idempotent: false,
    });
    const cancels = state.writes.filter(
      (entry: any) =>
        /UPDATE "orchestration_node_run"/.test(entry.sql) &&
        /SET "state" = 'cancelled'/.test(entry.sql),
    );
    expect(cancels.map((entry: any) => entry.params[0])).toEqual([
      NODE,
      CHILD_1,
    ]);
    expect(budget.release).toHaveBeenCalledTimes(2);
    expect(budget.release).toHaveBeenCalledWith(
      ALLOC,
      "1.0000",
      expect.anything(),
    );
    expect(leases.release).toHaveBeenCalledWith("lease-1", "7");
    expect(handle.releasedLeaseIds).toEqual(["lease-1", "lease-child-1"]);
    expect(handle.cancelledAgentRuns).toHaveLength(2);
    expect(interventionParams(state)).toEqual([
      expect.any(String),
      RUN,
      NODE,
      "cancel",
      1,
      EMP,
      EMP,
      null,
      "取消分支",
      "cancel-1",
      "running",
      "cancelled",
    ]);
    expect(spanPayload(state)).toMatchObject({
      action: "cancel",
      cancelledBranches: [CHILD_1],
      subtreeSize: 2,
      idempotentCancel: false,
    });
  });

  it("终态 cancelled 幂等：不重复释放预算/租约，只补一条 before=after 的审计行", async () => {
    const { service, state, leases, budget } = harness({
      node: nodeRow({ state: "cancelled" }),
    });
    const handle = await service.cancel({ ...base, idempotencyKey: "again" });
    expect(handle).toMatchObject({
      beforeState: "cancelled",
      afterState: "cancelled",
      idempotent: true,
      cancelledBranches: [],
      releasedRu: [],
    });
    expect(
      state.writes.some((entry: any) =>
        /SET "state" = 'cancelled'/.test(entry.sql),
      ),
    ).toBe(false);
    expect(budget.release).not.toHaveBeenCalled();
    expect(leases.release).not.toHaveBeenCalled();
    expect(interventionParams(state)).toEqual([
      expect.any(String),
      RUN,
      NODE,
      "cancel",
      1,
      EMP,
      EMP,
      null,
      "取消分支",
      "again",
      "cancelled",
      "cancelled",
    ]);
  });

  it("旧 holder fencing：无 token 或 token 不匹配 ⇒ 409，零事务、零取消", async () => {
    const { service, fakeDs } = harness({
      node: nodeRow({ state: "running" }),
      leaseRows: {
        [`node:${NODE}`]: {
          id: "lease-1",
          fencing_token: "7",
          expires_at: ACTIVE_LEASE_EXPIRY,
        },
      },
    });
    await expect(
      service.cancel({ ...base, idempotencyKey: "stale" }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.RESOURCE_LEASE_FENCED });
    await expect(
      service.cancel({
        ...base,
        idempotencyKey: "stale-2",
        expectedFencingToken: "6",
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.RESOURCE_LEASE_FENCED });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("并发已改状态：目标行 0 行 ⇒ 409 ORCH_NODE_NOT_RUNNABLE", async () => {
    const { service } = harness({
      node: nodeRow({ state: "running" }),
      cancelRows: { [NODE]: [] },
    });
    await expect(
      service.cancel({ ...base, idempotencyKey: "raced" }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "cancel_not_runnable" }),
    });
  });

  it("无权主体：403，零事务", async () => {
    const { service, fakeDs } = harness();
    await expect(
      service.cancel({
        ...base,
        idempotencyKey: "no-right",
        actor: stranger,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED,
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });
});
