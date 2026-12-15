import { ErrorCode } from "../../../../common/errors/error-codes";
import { OrchestrationInterventionService } from "../orchestration-intervention.service";

const RUN = "11111111-1111-4111-8111-111111111111";
const EMP = "33333333-3333-4333-8333-333333333333";

function nodeRow(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    run_id: RUN,
    node_id: "44444444-4444-4444-8444-444444444444",
    state: "running",
    attempt: 1,
    assigned_employee_id: EMP,
    assigned_clone_id: null,
    owner_user_id: 991,
    result: null,
    dedupe_key: `d-${id.slice(0, 4)}`,
    budget_allocation_id: null,
    input_snapshot: {},
    ...over,
  };
}

/**
 * 内存替身：按 SQL 形状分派，记录「写了什么」。run 级暂停/回收的断言重点是
 * 顺序与副作用（先释放租约、再条件写、最后落审计），不看真实 PG 语义——那部分
 * 由 runreclaim.real-pg.spec.ts 覆盖。
 */
function harness(over: Record<string, unknown> = {}) {
  const state = {
    run: { id: RUN, trace_id: "t1", state: "running" } as Record<
      string,
      unknown
    >,
    liveNodes: [] as Array<Record<string, unknown>>,
    duplicate: [] as unknown[],
    leases: [] as Array<Record<string, unknown>>,
    pausedRows: [] as Array<{ id: string }>,
    runPauseRows: [{ id: RUN }] as Array<{ id: string }>,
    cancelNodeRows: [{ id: "ok" }] as Array<{ id: string }>,
    runCancelRows: [{ id: RUN }] as Array<{ id: string }>,
    agentRows: [] as Array<{ id: string }>,
    managerChain: [] as unknown[],
    writes: [] as string[],
    interventions: [] as unknown[][],
    spans: [] as Array<{ sql: string; params: unknown[] }>,
    ...over,
  } as any;

  const matchRun = (sql: string) => /FROM "orchestration_run"/.test(sql);

  const fakeDs = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('"run_id" = $1::uuid') && sql.includes("SELECT"))
        return state.liveNodes;
      if (matchRun(sql)) return [state.run];
      if (/FROM "orchestration_intervention"/.test(sql)) return state.duplicate;
      if (/FROM "resource_lease"/.test(sql)) return state.leases;
      if (/WITH RECURSIVE "chain"/.test(sql)) return state.managerChain;
      if (/FROM "budget_allocation"/.test(sql)) return [];
      if (/FROM "orchestration_node_run"/.test(sql)) return [];
      return [];
    }),
    transaction: jest.fn(async (fn: (manager: unknown) => Promise<unknown>) =>
      fn({
        query: jest.fn(async (sql: string, params?: unknown[]) => {
          state.writes.push(sql);
          if (/INSERT INTO "orchestration_intervention"/.test(sql)) {
            state.interventions.push(params as unknown[]);
            return [];
          }
          if (/INSERT INTO "orchestration_trace_span"/.test(sql)) {
            state.spans.push({ sql, params: params as unknown[] });
            return [];
          }
          if (/UPDATE "orchestration_node_run"/.test(sql)) {
            if (sql.includes('"sla_at" = $2::timestamptz'))
              return state.pausedRows;
            if (sql.includes("'cancelled'")) return state.cancelNodeRows;
            return [];
          }
          if (/UPDATE "orchestration_run"/.test(sql)) {
            if (sql.includes("'cancelled'")) return state.runCancelRows;
            return state.runPauseRows;
          }
          if (/UPDATE "agent_run"/.test(sql)) return state.agentRows;
          return [];
        }),
      }),
    ),
  };
  const leases = {
    acquire: jest.fn(async () => ({ id: "lease-2", fencingToken: 8 })),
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
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("P4 整 run 暂停/回收 service（单测/内存替身）", () => {
  it("pauseRun：一次条件写覆盖全部在途节点，返回实际被改的 id 并释放各自租约", async () => {
    const { service, state, leases } = harness({
      liveNodes: [nodeRow(A), nodeRow(B)],
      leases: [{ id: "lease-a", fencing_token: "3" }],
    });
    state.pausedRows = [{ id: A }, { id: B }];

    const handle = await service.pauseRun({
      runId: RUN,
      reason: "整 run 暂停",
      idempotencyKey: "rp",
      actor: admin,
    });

    expect(handle).toMatchObject({
      action: "pause",
      runId: RUN,
      nodeRunId: null,
      beforeState: "running",
      afterState: "paused",
      idempotent: false,
    });
    expect(handle.pausedNodeRunIds.sort()).toEqual([A, B].sort());
    // 每个在途节点都查一次租约（按 holderRunId），并释放查到的行。
    expect(leases.release).toHaveBeenCalledWith("lease-a", "3");
    // 节点写用「run_id + state NOT IN (...blocked)」的条件写，不是逐节点循环。
    const pauseWrite = state.writes.find((sql: string) =>
      sql.includes('"sla_at" = $2::timestamptz'),
    );
    expect(pauseWrite).toContain('"run_id" = $1::uuid');
    expect(pauseWrite).toContain("'blocked'");
    expect(
      state.writes.filter((sql: string) =>
        sql.includes('"sla_at" = $2::timestamptz'),
      ),
    ).toHaveLength(1);
  });

  it("pauseRun：span/干预行落在 run 维度（node_run_id=NULL）且带 pausedNodeRunIds", async () => {
    const { service, state } = harness({ liveNodes: [nodeRow(A)] });
    state.pausedRows = [{ id: A }];

    await service.pauseRun({
      runId: RUN,
      reason: "审计口径",
      idempotencyKey: "rp-span",
      actor: admin,
    });

    expect(state.interventions).toHaveLength(1);
    const params = state.interventions[0];
    expect(params[1]).toBe(RUN); // run_id
    expect(params[2]).toBeNull(); // node_run_id：run 维度
    expect(params[3]).toBe("pause");
    expect(params[10]).toBe("running"); // before_state
    expect(params[11]).toBe("paused"); // after_state
    expect(state.spans).toHaveLength(1);
    const payload = JSON.parse(String(state.spans[0].params[13]));
    expect(payload).toMatchObject({
      action: "pause",
      scope: "run",
      beforeState: "running",
      afterState: "paused",
      pausedNodeRunIds: [A],
    });
  });

  it("pauseRun：任一在途节点不归该主体管 ⇒ 403 且零事务、零租约释放", async () => {
    const { service, fakeDs, leases } = harness({
      liveNodes: [
        nodeRow(A, { owner_user_id: 991 }),
        nodeRow(B, { owner_user_id: 555 }),
      ],
      leases: [{ id: "lease-a", fencing_token: "3" }],
    });

    await expect(
      service.pauseRun({
        runId: RUN,
        reason: "越权整 run",
        idempotencyKey: "rp-403",
        actor: { userId: 991, role: "user", employeeId: null },
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED,
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
    expect(leases.release).not.toHaveBeenCalled();
  });

  it("pauseRun：终态 run ⇒ 409 run_not_pausable，零事务", async () => {
    const { service, fakeDs } = harness({
      run: { id: RUN, trace_id: "t1", state: "cancelled" },
      liveNodes: [],
    });
    await expect(
      service.pauseRun({
        runId: RUN,
        reason: "取消后再暂停",
        idempotencyKey: "rp-dead",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "run_not_pausable" }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("cancelRun：超限（>500 在途节点）⇒ 409 且零写、零释放", async () => {
    const liveNodes = Array.from({ length: 501 }, (_, index) =>
      nodeRow(`n${index}`),
    );
    const { service, fakeDs, leases, budget, state } = harness({ liveNodes });

    await expect(
      service.cancelRun({
        runId: RUN,
        reason: "超限",
        idempotencyKey: "rc-big",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({
        reason: "run_cancel_too_large",
        nodeCount: 501,
        maxNodes: 500,
      }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
    expect(leases.release).not.toHaveBeenCalled();
    expect(budget.release).not.toHaveBeenCalled();
    expect(state.writes).toHaveLength(0);
  });

  it("cancelRun：逐节点条件写 + 同事务 agent_run，事务后才释放租约/预算", async () => {
    const { service, state, leases, budget } = harness({
      liveNodes: [
        nodeRow(A, { budget_allocation_id: null }),
        nodeRow(B, { budget_allocation_id: null }),
      ],
      leases: [{ id: "lease-a", fencing_token: "3" }],
    });
    state.cancelNodeRows = [{ id: A }, { id: B }];
    state.agentRows = [{ id: "ar-1" }];

    const handle = await service.cancelRun({
      runId: RUN,
      reason: "整 run 回收",
      idempotencyKey: "rc",
      actor: admin,
    });

    expect(handle).toMatchObject({
      action: "cancel",
      afterState: "cancelled",
      idempotent: false,
    });
    expect(handle.cancelledNodeRunIds.sort()).toEqual([A, B].sort());
    expect(
      state.writes.filter(
        (sql: string) =>
          sql.includes("SET \"state\" = 'cancelled'") &&
          sql.includes("orchestration_node_run"),
      ),
    ).toHaveLength(2);
    expect(
      state.writes.some((sql: string) => sql.includes('UPDATE "agent_run"')),
    ).toBe(true);
    expect(
      state.writes.some(
        (sql: string) =>
          sql.includes("orchestration_run") && sql.includes("'cancelled'"),
      ),
    ).toBe(true);
    expect(leases.release).toHaveBeenCalledWith("lease-a", "3");
    // 预算是按节点切片释放；本用例切片为空 ⇒ 不该调 budget.release。
    expect(budget.release).not.toHaveBeenCalled();
  });

  it("cancelRun：run 已 cancelled ⇒ 只补一条干预行，不重复释放", async () => {
    const { service, state, leases, budget } = harness({
      run: { id: RUN, trace_id: "t1", state: "cancelled" },
      liveNodes: [],
    });

    const handle = await service.cancelRun({
      runId: RUN,
      reason: "重复取消",
      idempotencyKey: "rc-idem",
      actor: admin,
    });

    expect(handle).toMatchObject({
      action: "cancel",
      beforeState: "cancelled",
      afterState: "cancelled",
      idempotent: true,
      idempotentRunCancel: true,
      cancelledNodeRunIds: [],
      releasedRu: [],
      releasedLeaseIds: [],
    });
    expect(state.interventions).toHaveLength(1);
    expect(
      state.writes.some((sql: string) =>
        sql.includes("SET \"state\" = 'cancelled'"),
      ),
    ).toBe(false);
    expect(leases.release).not.toHaveBeenCalled();
    expect(budget.release).not.toHaveBeenCalled();
  });

  it("cancelRun：终态 run 且无在途节点时，非 ADMIN 403（不许往别人的 run 写审计行）", async () => {
    const { service, fakeDs } = harness({
      run: { id: RUN, trace_id: "t1", state: "succeeded" },
      liveNodes: [],
    });
    await expect(
      service.cancelRun({
        runId: RUN,
        reason: "越权补行",
        idempotencyKey: "rc-403",
        actor: { userId: 999, role: "user", employeeId: null },
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED,
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });
});
