import { ErrorCode } from "../../../../common/errors/error-codes";
import {
  OrchestrationJoinService,
  evaluateJoinStrategy,
} from "../orchestration-join.service";

const RUN = "11111111-1111-4111-8111-111111111111";
const PARENT = "22222222-2222-4222-8222-222222222222";
const NODE = "33333333-3333-4333-8333-333333333333";
const ALLOC = "44444444-4444-4444-8444-444444444444";
const BO = "55555555-5555-4555-8555-555555555555";

function makeHarness(over: Record<string, unknown> = {}) {
  const state = {
    parent: {
      id: PARENT,
      run_id: RUN,
      node_id: NODE,
      state: "running",
      join_policy: "all",
      assigned_employee_id: null,
      assigned_clone_id: null,
      owner_user_id: 991,
      input_snapshot: { policyVersion: "p4b-1" },
      budget_allocation_id: ALLOC,
    },
    node: {
      id: NODE,
      node_type: "employee_node",
      join_policy: "all",
      config: {},
    },
    binding: {
      employee_id: "66666666-6666-4666-8666-666666666666",
      clone_id: null,
      owner_user_id: 991,
      grant_snapshot: { tools: ["read", "write"] },
      policy_version: "p4b-1",
      manager_employee_id: null,
      human_owner_user_id: 991,
    },
    trace: { trace_id: "trace-1" },
    spans: [] as Array<{ span_id: string; payload: Record<string, unknown> }>,
    merges: [] as unknown[],
    branches: [] as unknown[],
    inserts: [] as string[],
    txQueries: [] as Array<{ sql: string; params?: unknown[] }>,
    ...over,
  } as any;

  const fakeDs = {
    query: jest.fn(async (sql: string) => {
      if (/FROM "orchestration_node_run" WHERE "id"/.test(sql))
        return [state.parent];
      if (/FROM "orchestration_node" WHERE/.test(sql)) return [state.node];
      if (/FROM "employee_node" WHERE/.test(sql)) return [state.binding];
      if (/FROM "orchestration_run"/.test(sql)) {
        return sql.includes("root_work_item_id")
          ? [{ root_work_item_id: "77777777-7777-4777-8777-777777777777" }]
          : [state.trace];
      }
      if (/FROM "orchestration_trace_span"/.test(sql)) return state.spans;
      if (/FROM "merge_decision"/.test(sql)) return state.merges;
      if (/forkParentNodeRunId/.test(sql)) return state.branches;
      return [];
    }),
    transaction: jest.fn(async (fn: (manager: unknown) => Promise<unknown>) =>
      fn({
        query: jest.fn(async (sql: string, params?: unknown[]) => {
          state.inserts.push(sql);
          state.txQueries.push({ sql, params });
          return [];
        }),
      }),
    ),
  };
  const budget = {
    reserve: jest.fn(async () => ({})),
    release: jest.fn(async () => ({})),
  };
  const leases = { release: jest.fn(async () => undefined) };
  return {
    service: new OrchestrationJoinService(
      fakeDs as any,
      budget as any,
      leases as any,
      null,
    ),
    state,
    fakeDs,
    budget,
    leases,
  };
}

function child(over: Record<string, unknown> = {}) {
  return {
    nodeId: "88888888-8888-4888-8888-888888888888",
    employeeId: "66666666-6666-4666-8666-666666666666",
    cloneId: null,
    businessObjectId: BO,
    messageIds: ["m1"],
    memoryVersion: "mem-1",
    policyVersion: "p4b-1",
    grantSnapshot: { tools: ["read"] },
    budgetRu: "1.0000",
    ...over,
  } as any;
}

describe("P4-B fork/join service（单测/内存替身）", () => {
  it("三策略纯判定：all/any/brain 与 pending 分支", () => {
    const branch = (id: string, state: string) => ({
      nodeRunId: id,
      state,
      result: null,
      budgetRu: null,
    });
    expect(
      evaluateJoinStrategy("all", [
        branch("a", "succeeded"),
        branch("b", "succeeded"),
      ]),
    ).toMatchObject({ outcome: "success", chosen: "all" });
    expect(
      evaluateJoinStrategy("all", [
        branch("a", "succeeded"),
        branch("b", "failed"),
      ]),
    ).toMatchObject({ outcome: "failed", chosen: "none" });
    expect(
      evaluateJoinStrategy("any", [
        branch("a", "running"),
        branch("b", "succeeded"),
      ]),
    ).toMatchObject({ outcome: "success", chosen: "b" });
    expect(
      evaluateJoinStrategy("any", [
        branch("a", "failed"),
        branch("b", "failed"),
      ]),
    ).toMatchObject({ outcome: "failed" });
    expect(
      evaluateJoinStrategy("brain", [
        branch("a", "succeeded"),
        branch("b", "running"),
      ]),
    ).toMatchObject({ outcome: "pending" });
  });

  it("fork 四层快照：缺层返回 422 ORCH_FORK_SNAPSHOT_INVALID 且带 layer", async () => {
    const { service } = makeHarness();
    await expect(
      service.fork(RUN, PARENT, [
        child({ grantSnapshot: { tools: ["read", "admin"] } }),
      ]),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_FORK_SNAPSHOT_INVALID,
      params: expect.objectContaining({ layer: "grant" }),
    });
  });

  it("fork 成功：先逐子预留，再落子 node_run/work_item/fork span", async () => {
    const { service, state, budget } = makeHarness();
    const handle = await service.fork(RUN, PARENT, [
      child(),
      child({ dedupeKey: "b" }),
    ]);
    expect(budget.reserve).toHaveBeenCalledTimes(2);
    expect(handle.children).toHaveLength(2);
    expect(
      state.inserts.some((sql: string) =>
        sql.includes('INSERT INTO "work_item"'),
      ),
    ).toBe(true);
    expect(
      state.inserts.some((sql: string) =>
        sql.includes('INSERT INTO "orchestration_node_run"'),
      ),
    ).toBe(true);
    // dispatch worker 依赖子节点 input_snapshot.workItemId 取执行工作项：
    // 每个 fork 子节点的快照必须带上它刚生成的 child work item id。
    const nodeRunInserts = state.txQueries.filter((q: { sql: string }) =>
      q.sql.includes('INSERT INTO "orchestration_node_run"'),
    );
    expect(nodeRunInserts).toHaveLength(2);
    for (const [index, query] of nodeRunInserts.entries()) {
      const snapshot = JSON.parse(String(query.params?.[7]));
      expect(snapshot).toMatchObject({
        forkParentNodeRunId: PARENT,
        workItemId: handle.children[index].workItemId,
      });
    }
    expect(
      state.inserts.some((sql: string) =>
        sql.includes('"orchestration_trace_span"'),
      ),
    ).toBe(true);
  });

  it("reportResult 重复幂等键：读回 span 中原结果，零事务", async () => {
    const { service, fakeDs } = makeHarness({
      spans: [
        {
          span_id: "join:1",
          payload: { result: { mergeDecisionId: "m1", idempotent: false } },
        },
      ],
    });
    const result = await service.reportResult(PARENT, { ok: true }, "idem-1");
    expect(result).toMatchObject({ mergeDecisionId: "m1", idempotent: true });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("非法 join 策略：400 ORCH_JOIN_STRATEGY_INVALID", async () => {
    const { service, state } = makeHarness();
    state.node.node_type = "script";
    await expect(
      service.reportResult(PARENT, {}, "idem-2"),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_JOIN_STRATEGY_INVALID,
    });
  });

  it("brain 缺裁决端口/裁决结果：409 ORCH_BRAIN_DECISION_REQUIRED", async () => {
    const { service, state } = makeHarness();
    state.parent.join_policy = "brain";
    state.branches = [
      { id: "a", state: "succeeded", result: {}, input_snapshot: {} },
      { id: "b", state: "failed", result: {}, input_snapshot: {} },
    ];
    await expect(
      service.reportResult(PARENT, {}, "idem-3"),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_BRAIN_DECISION_REQUIRED,
    });
  });
});
