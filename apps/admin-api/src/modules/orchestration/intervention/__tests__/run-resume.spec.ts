import { ErrorCode } from "../../../../common/errors/error-codes";
import { mergeResumeBranches } from "../intervention-branch.util";
import {
  INTERVENTION_KEY_MAX_LENGTH,
  nodeResumeIdempotencyKey,
} from "../intervention-sql.util";
import { OrchestrationInterventionService } from "../orchestration-intervention.service";

const RUN = "99999999-9999-4999-8999-999999999999";
const EMP = "33333333-3333-4333-8333-333333333333";
const ALLOC = "88888888-8888-4888-8888-888888888888";
const ALLOC_B = "77777777-7777-4777-8777-777777777777";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NODE_A = "11111111-1111-4111-8111-111111111111";
const NODE_B = "22222222-2222-4222-8222-222222222222";
const NODE_C = "44444444-4444-4444-8444-444444444444";
const NODE_X = "55555555-5555-4555-8555-555555555555";
const NODE_Y = "66666666-6666-4666-8666-666666666666";
const NODE_Z = "12121212-1212-4212-8212-121212121212";

function nodeRow(
  id: string,
  nodeId: string,
  over: Record<string, unknown> = {},
) {
  return {
    id,
    run_id: RUN,
    node_id: nodeId,
    state: "blocked",
    attempt: 1,
    assigned_employee_id: EMP,
    assigned_clone_id: null,
    owner_user_id: 991,
    result: { verdict: "allow" },
    dedupe_key: `nr-${id}`,
    budget_allocation_id: ALLOC,
    input_snapshot: {},
    ...over,
  };
}

function binding() {
  return {
    employee_id: EMP,
    clone_id: null,
    owner_user_id: 991,
    grant_snapshot: {},
    policy_version: "p4b-1",
    manager_employee_id: null,
    human_owner_user_id: 991,
  };
}

/** 内存替身：按 SQL 形状分流，记录写入参数与租约调用（真实 PG 在 run-resume.real-pg.spec.ts）。 */
function harness(over: Record<string, unknown> = {}) {
  const state = {
    run: { id: RUN, trace_id: "t1", state: "paused" } as Record<
      string,
      unknown
    >,
    blockedNodes: [] as Array<Record<string, unknown>>,
    nodesById: {} as Record<string, Record<string, unknown>>,
    duplicate: [] as unknown[],
    bindings: {} as Record<string, Record<string, unknown> | undefined>,
    reserved: {} as Record<string, unknown[] | undefined>,
    defaultReserved: [{ id: ALLOC }] as unknown[],
    leaseRows: {} as Record<string, Record<string, unknown> | undefined>,
    holderLeases: {} as Record<string, unknown[]>,
    edges: {} as Record<string, unknown[]>,
    runNodes: [] as unknown[],
    managerChain: [] as unknown[],
    runUpdateRows: [{ id: RUN }] as unknown[],
    nodeUpdateRows: {} as Record<string, unknown[] | undefined>,
    writes: [] as Array<{ sql: string; params: unknown[] }>,
    interventions: [] as Array<{ sql: string; params: unknown[] }>,
    spans: [] as Array<{ sql: string; params: unknown[] }>,
    acquired: [] as Array<{ id: string; token: string; holder: string }>,
    ...over,
  } as any;

  const fakeDs = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (/FROM "orchestration_run"/.test(sql)) return [state.run];
      if (
        /FROM "orchestration_node_run"\s+WHERE "run_id" = \$1::uuid AND "state" = 'blocked'/.test(
          sql,
        )
      ) {
        return state.blockedNodes;
      }
      if (
        /SELECT "state" FROM "orchestration_node_run" WHERE "id" = \$1::uuid/.test(
          sql,
        )
      ) {
        const node =
          state.nodesById[String(params?.[0])] ??
          state.blockedNodes.find((row: any) => row.id === params?.[0]);
        return node ? [{ state: node.state }] : [];
      }
      if (/FROM "orchestration_node_run" WHERE "id" = \$1::uuid/.test(sql)) {
        const node = state.nodesById[String(params?.[0])];
        return node ? [node] : [];
      }
      if (
        /FROM "orchestration_node_run" WHERE "run_id" = \$1::uuid/.test(sql)
      ) {
        return state.runNodes;
      }
      if (/FROM "orchestration_edge"/.test(sql)) {
        return state.edges[String(params?.[0])] ?? [];
      }
      if (/FROM "employee_node"/.test(sql)) {
        const row = state.bindings[String(params?.[0])];
        return row ? [row] : [];
      }
      if (/FROM "orchestration_intervention"/.test(sql)) {
        return state.duplicate;
      }
      if (/FROM "budget_allocation"/.test(sql)) {
        const key = String(params?.[0]);
        if (key in state.reserved) return state.reserved[key] ?? [];
        return state.defaultReserved;
      }
      if (/FROM "resource_lease"/.test(sql)) {
        if (/holder_run_id/.test(sql)) {
          return state.holderLeases[String(params?.[0])] ?? [];
        }
        const row = state.leaseRows[String(params?.[0])];
        return row ? [row] : [];
      }
      if (/WITH RECURSIVE "chain"/.test(sql)) return state.managerChain;
      return [];
    }),
    transaction: jest.fn(async (fn: (manager: unknown) => Promise<unknown>) =>
      fn({
        query: jest.fn(async (sql: string, params?: unknown[]) => {
          state.writes.push({ sql, params: params ?? [] });
          if (/INSERT INTO "orchestration_intervention"/.test(sql)) {
            state.interventions.push({ sql, params: params ?? [] });
            return [];
          }
          if (/INSERT INTO "orchestration_trace_span"/.test(sql)) {
            state.spans.push({ sql, params: params ?? [] });
            return [];
          }
          if (/UPDATE "orchestration_run" SET "state" = 'running'/.test(sql)) {
            return state.runUpdateRows;
          }
          if (/SET "state" = 'queued'/.test(sql)) {
            const id = String(params?.[0]);
            if (id in state.nodeUpdateRows) {
              return state.nodeUpdateRows[id] ?? [];
            }
            const node = state.blockedNodes.find((row: any) => row.id === id);
            return node && node.state === "blocked" ? [{ id }] : [];
          }
          return fakeDs.query(sql, params);
        }),
      }),
    ),
  };

  let token = 20;
  const leases = {
    acquire: jest.fn(
      async (key: string, holder: string, _ttl: number, _mode: string) => {
        const fencingToken = ++token;
        const id = `lease-${holder}`;
        state.acquired.push({
          id,
          token: String(fencingToken),
          holder,
        });
        return { id, fencingToken };
      },
    ),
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

describe("P4 run 级批量 resume（单测/内存替身）", () => {
  it("3 个 blocked 节点一次恢复：全部 queued/run running、逐节点轮转租约与双粒度审计", async () => {
    const nodes = [nodeRow(A, NODE_A), nodeRow(B, NODE_B), nodeRow(C, NODE_C)];
    const { service, state, leases, budget } = harness({
      blockedNodes: nodes,
      bindings: {
        [NODE_A]: binding(),
        [NODE_B]: binding(),
        [NODE_C]: binding(),
      },
    });

    const handle = await service.resumeRun({
      runId: RUN,
      reason: "批量恢复",
      idempotencyKey: "rk-1",
      actor: admin,
    });

    expect(handle).toMatchObject({
      action: "resume",
      runId: RUN,
      nodeRunId: null,
      beforeState: "blocked",
      afterState: "queued",
      attempt: 1,
      idempotent: false,
      idempotencyKey: "rk-1",
      runBeforeState: "paused",
      runAfterState: "running",
    });
    expect(handle.resumedNodeRunIds).toEqual([A, B, C]);
    expect(handle.resumedNodes).toHaveLength(3);
    for (const [id, nodeId] of [
      [A, NODE_A],
      [B, NODE_B],
      [C, NODE_C],
    ] as const) {
      expect(
        handle.resumedNodes.find((node) => node.nodeRunId === id),
      ).toMatchObject({
        nodeRunId: id,
        nodeId,
        beforeState: "blocked",
        afterState: "queued",
        attempt: 1,
        fencingToken: expect.any(String),
        fencingRotated: true,
        budgetAllocationId: ALLOC,
        idempotencyKey: `rk-1:${id}`,
        branches: { resumed: [], skipped: [] },
      });
    }
    expect(handle.fencingToken).toBe(handle.resumedNodes[0].fencingToken);
    expect(handle.branches).toEqual({ resumed: [], skipped: [] });

    // 租约：每个节点一次 acquire（TTL 300 / exclusive），不释放。
    expect(leases.acquire).toHaveBeenCalledTimes(3);
    for (const id of [A, B, C]) {
      expect(leases.acquire).toHaveBeenCalledWith(
        `node:${id}`,
        id,
        300,
        "exclusive",
      );
    }
    expect(leases.release).not.toHaveBeenCalled();

    // 状态写：run paused→running 一次，节点 blocked→queued 三次。
    expect(
      state.writes.filter((entry: any) =>
        /UPDATE "orchestration_run" SET "state" = 'running'/.test(entry.sql),
      ),
    ).toHaveLength(1);
    const nodeUpdates = state.writes.filter((entry: any) =>
      /SET "state" = 'queued'/.test(entry.sql),
    );
    expect(nodeUpdates.map((entry: any) => entry.params[0])).toEqual([A, B, C]);

    // 审计：1 条 run 级（node_run_id=NULL，原始 key）+ 3 条节点级（派生 key）。
    expect(state.interventions).toHaveLength(4);
    const runRow = state.interventions.find(
      (entry: any) => entry.params[2] === null,
    );
    expect(runRow?.params).toEqual([
      handle.id,
      RUN,
      null,
      "resume",
      1,
      EMP,
      null,
      null,
      "批量恢复",
      "rk-1",
      "paused",
      "running",
    ]);
    const nodeRows = state.interventions.filter(
      (entry: any) => entry.params[2] !== null,
    );
    expect(nodeRows).toHaveLength(3);
    for (const [id] of [[A], [B], [C]] as const) {
      const row = nodeRows.find((entry: any) => entry.params[2] === id);
      expect(row?.params).toEqual([
        expect.any(String),
        RUN,
        id,
        "resume",
        1,
        EMP,
        EMP,
        null,
        "批量恢复",
        `rk-1:${id}`,
        "blocked",
        "queued",
      ]);
    }
    expect(
      new Set(state.interventions.map((entry: any) => entry.params[9])).size,
    ).toBe(4);

    // span：1 条 run 级 + 3 条节点级，run 级 payload 带 resumedNodeRunIds。
    expect(state.spans).toHaveLength(4);
    const runSpan = state.spans.find(
      (entry: any) => JSON.parse(String(entry.params[13])).scope === "run",
    );
    expect(runSpan?.params[2]).toBe(handle.spanId);
    expect(JSON.parse(String(runSpan?.params[13]))).toMatchObject({
      action: "resume",
      scope: "run",
      beforeState: "paused",
      afterState: "running",
      resumedNodeRunIds: [A, B, C],
      nodeCount: 3,
    });
    expect(budget.release).not.toHaveBeenCalled();
  });

  it("出边条件按节点重算并聚合：resumed/skipped 去重，不新建 node_run", async () => {
    const nodes = [nodeRow(A, NODE_A), nodeRow(B, NODE_B)];
    const { service, state } = harness({
      blockedNodes: nodes,
      bindings: { [NODE_A]: binding(), [NODE_B]: binding() },
      edges: {
        [NODE_A]: [
          {
            to_node_id: NODE_X,
            branch_key: "approved",
            condition: { verdict: "allow" },
          },
          { to_node_id: NODE_Y, branch_key: null, condition: {} },
        ],
        [NODE_B]: [
          { to_node_id: NODE_Y, branch_key: null, condition: {} },
          {
            to_node_id: NODE_Z,
            branch_key: "deny",
            condition: { verdict: "deny" },
          },
        ],
      },
      runNodes: [
        { id: "succ-x", node_id: NODE_X, state: "created" },
        { id: "succ-y", node_id: NODE_Y, state: "succeeded" },
        { id: "succ-z", node_id: NODE_Z, state: "created" },
      ],
    });
    state.blockedNodes[1].result = { verdict: "deny" };

    const handle = await service.resumeRun({
      runId: RUN,
      reason: "重算分支",
      idempotencyKey: "rk-branches",
      actor: admin,
    });

    expect(handle.branches).toEqual({
      resumed: ["succ-x", "succ-z"],
      skipped: ["succ-y"],
    });
    expect(
      handle.resumedNodes.find((node) => node.nodeRunId === A)?.branches,
    ).toEqual({ resumed: ["succ-x"], skipped: ["succ-y"] });
    expect(
      handle.resumedNodes.find((node) => node.nodeRunId === B)?.branches,
    ).toEqual({ resumed: ["succ-z"], skipped: ["succ-y"] });
    expect(
      state.writes.some((entry: any) =>
        /INSERT INTO "orchestration_node_run"/.test(entry.sql),
      ),
    ).toBe(false);
  });

  it("任一节点预算预留缺失：409 ORCH_BUDGET_REQUIRED，零事务/零租约/零写", async () => {
    const nodes = [
      nodeRow(A, NODE_A, { budget_allocation_id: ALLOC }),
      nodeRow(B, NODE_B, { budget_allocation_id: ALLOC_B }),
    ];
    const { service, state, fakeDs, leases } = harness({
      blockedNodes: nodes,
      bindings: { [NODE_A]: binding(), [NODE_B]: binding() },
      reserved: { [ALLOC]: [{ id: ALLOC }], [ALLOC_B]: [] },
    });

    await expect(
      service.resumeRun({
        runId: RUN,
        reason: "缺预算",
        idempotencyKey: "rk-budget",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_BUDGET_REQUIRED,
      params: expect.objectContaining({
        nodeRunId: B,
        budgetAllocationId: ALLOC_B,
      }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
    expect(leases.acquire).not.toHaveBeenCalled();
    expect(state.writes).toHaveLength(0);
    expect(state.interventions).toHaveLength(0);
  });

  it("节点数超过 RUN_OPERATION_MAX_NODES：409 run_resume_too_large，零事务/零租约", async () => {
    const nodes = Array.from({ length: 501 }, (_, index) =>
      nodeRow(
        `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        NODE_A,
      ),
    );
    const { service, state, fakeDs, leases } = harness({ blockedNodes: nodes });

    await expect(
      service.resumeRun({
        runId: RUN,
        reason: "超限",
        idempotencyKey: "rk-big",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({
        reason: "run_resume_too_large",
        nodeCount: 501,
        maxNodes: 500,
      }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
    expect(leases.acquire).not.toHaveBeenCalled();
    expect(state.writes).toHaveLength(0);
  });

  it("run 非 paused / paused 但无 blocked 节点：409 ORCH_NODE_NOT_RUNNABLE 且 reason 明确", async () => {
    const running = harness({
      run: { id: RUN, trace_id: "t1", state: "running" },
    });
    await expect(
      running.service.resumeRun({
        runId: RUN,
        reason: "非暂停",
        idempotencyKey: "rk-running",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "resume_not_paused" }),
    });
    expect(running.fakeDs.transaction).not.toHaveBeenCalled();

    const empty = harness({ blockedNodes: [] });
    await expect(
      empty.service.resumeRun({
        runId: RUN,
        reason: "无 blocked",
        idempotencyKey: "rk-empty",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "resume_no_blocked_nodes" }),
    });
    expect(empty.fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("无权主体 403 且零事务/零租约；owner 可恢复自己的 run", async () => {
    const nodes = [nodeRow(A, NODE_A), nodeRow(B, NODE_B)];
    const denied = harness({
      blockedNodes: nodes,
      bindings: { [NODE_A]: binding(), [NODE_B]: binding() },
    });
    await expect(
      denied.service.resumeRun({
        runId: RUN,
        reason: "越权",
        idempotencyKey: "rk-403",
        actor: stranger,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED,
    });
    expect(denied.fakeDs.transaction).not.toHaveBeenCalled();
    expect(denied.leases.acquire).not.toHaveBeenCalled();

    const owner = harness({
      blockedNodes: nodes,
      bindings: { [NODE_A]: binding(), [NODE_B]: binding() },
    });
    await expect(
      owner.service.resumeRun({
        runId: RUN,
        reason: "owner 恢复",
        idempotencyKey: "rk-owner",
        actor: { userId: 991, role: "user", employeeId: null },
      }),
    ).resolves.toMatchObject({
      action: "resume",
      resumedNodeRunIds: [A, B],
    });
    expect(owner.leases.acquire).toHaveBeenCalledTimes(2);
  });

  it("重复 idempotencyKey：409 ORCH_INTERVENTION_ALREADY_RESOLVED 原行，零事务", async () => {
    const { service, fakeDs, leases } = harness({
      blockedNodes: [nodeRow(A, NODE_A)],
      duplicate: [
        { id: "old-run-row", idempotency_key: "rk-dup", action: "resume" },
      ],
    });
    await expect(
      service.resumeRun({
        runId: RUN,
        reason: "重放",
        idempotencyKey: "rk-dup",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
      params: expect.objectContaining({ interventionId: "old-run-row" }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
    expect(leases.acquire).not.toHaveBeenCalled();
  });

  it("锁序：节点条件写先于 run 写，节点 0 行 ⇒ 轮转与 run 写都还没发生", async () => {
    const nodes = [nodeRow(A, NODE_A), nodeRow(B, NODE_B)];
    const { service, state, leases } = harness({
      blockedNodes: nodes,
      nodesById: {
        [A]: nodeRow(A, NODE_A, { state: "blocked" }),
        [B]: nodeRow(B, NODE_B, { state: "blocked" }),
      },
      bindings: { [NODE_A]: binding(), [NODE_B]: binding() },
      nodeUpdateRows: { [B]: [] },
    });

    await expect(
      service.resumeRun({
        runId: RUN,
        reason: "节点写失败",
        idempotencyKey: "rk-node-first",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ nodeRunId: B }),
    });

    // 「先节点后 run」是可判定事实：run 写根本没被执行，租约也没轮转
    // （否则本事务会持 run 行去等节点行，与 pause 构成 AB/BA 死锁）。
    expect(
      state.writes.some((write) =>
        /UPDATE "orchestration_run" SET "state" = 'running'/.test(write.sql),
      ),
    ).toBe(false);
    expect(leases.acquire).not.toHaveBeenCalled();
    expect(leases.release).not.toHaveBeenCalled();
    expect(state.acquired).toHaveLength(0);
  });

  it("run 条件写在轮转后失败：仍 blocked 的节点租约全部补偿，queued 的并发赢家租约保留", async () => {
    const nodes = [nodeRow(A, NODE_A), nodeRow(B, NODE_B)];
    const { service, state, leases } = harness({
      blockedNodes: nodes,
      nodesById: {
        [A]: nodeRow(A, NODE_A, { state: "blocked" }),
        [B]: nodeRow(B, NODE_B, { state: "blocked" }),
      },
      bindings: { [NODE_A]: binding(), [NODE_B]: binding() },
      runUpdateRows: [],
    });

    await expect(
      service.resumeRun({
        runId: RUN,
        reason: "run 写失败",
        idempotencyKey: "rk-compensate",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "resume_not_paused" }),
    });
    expect(leases.acquire).toHaveBeenCalledTimes(2);
    const acquired = state.acquired as Array<{
      id: string;
      token: string;
      holder: string;
    }>;
    expect(leases.release).toHaveBeenCalledTimes(2);
    for (const lease of acquired) {
      expect(leases.release).toHaveBeenCalledWith(lease.id, lease.token);
    }

    // 并发赢家已把 A 恢复成 queued：补偿不得删掉 A 的租约，只归还仍 blocked 的 B。
    const raced = harness({
      blockedNodes: nodes,
      nodesById: {
        [A]: nodeRow(A, NODE_A, { state: "queued" }),
        [B]: nodeRow(B, NODE_B, { state: "blocked" }),
      },
      bindings: { [NODE_A]: binding(), [NODE_B]: binding() },
      runUpdateRows: [],
    });
    await expect(
      raced.service.resumeRun({
        runId: RUN,
        reason: "并发竞态",
        idempotencyKey: "rk-raced",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
    });
    expect(raced.leases.release).toHaveBeenCalledTimes(1);
    const keptHolder = raced.state.acquired[0].holder;
    expect(keptHolder).toBe(A);
    expect(raced.leases.release).toHaveBeenCalledWith(
      raced.state.acquired[1].id,
      raced.state.acquired[1].token,
    );
  });

  it("派生幂等键：短键为 key:nodeRunId，超 256 列宽走定长摘要且不碰撞", () => {
    expect(nodeResumeIdempotencyKey("rk", A)).toBe(`rk:${A}`);
    const longKey = "k".repeat(INTERVENTION_KEY_MAX_LENGTH);
    const derived = nodeResumeIdempotencyKey(longKey, A);
    expect(derived.length).toBeLessThanOrEqual(INTERVENTION_KEY_MAX_LENGTH);
    expect(derived).toContain(A);
    expect(derived).not.toContain(longKey);
    expect(nodeResumeIdempotencyKey(longKey, A)).toBe(derived);
    expect(nodeResumeIdempotencyKey(`${longKey}x`, A)).not.toBe(derived);
    expect(nodeResumeIdempotencyKey(longKey, B)).not.toBe(derived);
  });

  it("mergeResumeBranches：按首次出现顺序去重聚合", () => {
    expect(
      mergeResumeBranches([
        { resumed: ["x", "y"], skipped: ["s"] },
        { resumed: ["y", "z"], skipped: ["s", "t"] },
      ]),
    ).toEqual({ resumed: ["x", "y", "z"], skipped: ["s", "t"] });
  });
});
