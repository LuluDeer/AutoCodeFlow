import { Logger } from "@nestjs/common";

import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import {
  RUN_BUDGET_REASONS,
  SELECT_ACTIVE_RUN_BUDGET_SQL,
} from "../../budget/run-budget-gate.util";
import {
  RUN_BUDGET_RUN_LIMIT_CONFIG_KEY,
  RUN_LIMIT_SOURCE_LABELS,
} from "../../budget/run-budget-limit.util";
import { SELECT_ORPHAN_NODE_SLICES_SQL } from "../../sweep/orchestration-budget-reclaim.util";
import {
  OrchestrationJoinService,
  evaluateJoinStrategy,
} from "../orchestration-join.service";

const RUN = "11111111-1111-4111-8111-111111111111";
const PARENT = "22222222-2222-4222-8222-222222222222";
const NODE = "33333333-3333-4333-8333-333333333333";
const ALLOC = "44444444-4444-4444-8444-444444444444";
const BO = "55555555-5555-4555-8555-555555555555";

function makeHarness(
  over: Record<string, unknown> = {},
  systemConfig: { findOne: (key: string) => Promise<unknown> } | null = null,
) {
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
    // P0 · 预留前判定读的那一行（默认够用；各用例按需要覆盖）。
    allocation: {
      scope: "run",
      scopeId: RUN,
      amountRu: "100.0000",
      reserved: "0.0000",
      settled: "0.0000",
    } as Record<string, unknown> | null,
    // P0 · run 级上限的来源①（scope='run' + scope_id=<runId> + period @> now()）。
    // 默认也给一行宽额度，保证既有 fork 用例的判定口径不变（仍 allow）。
    runAllocation: {
      amountRu: "100.0000",
      reserved: "0.0000",
      settled: "0.0000",
    } as Record<string, unknown> | null,
    merges: [] as unknown[],
    branches: [] as unknown[],
    inserts: [] as string[],
    txQueries: [] as Array<{ sql: string; params?: unknown[] }>,
    queries: [] as Array<{ sql: string; params?: unknown[] }>,
    agentRunCancels: [] as string[],
    ...over,
  } as any;

  const fakeDs = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      state.queries.push({ sql, params });
      // 在途分支条件写：内存里按真实谓词（state = ANY($2)）结算，0 行即零新增。
      if (
        /UPDATE "orchestration_node_run"/.test(sql) &&
        /"state" = ANY/.test(sql)
      ) {
        const branch = state.branches.find(
          (row: any) => row.id === params?.[0],
        );
        const cancellable = (params?.[1] as string[] | undefined) ?? [];
        if (!branch || !cancellable.includes(branch.state)) return [];
        branch.state = "cancelled";
        return [{ id: branch.id }];
      }
      if (/UPDATE "agent_run"/.test(sql)) {
        state.agentRunCancels.push(String(params?.[0]));
        return [];
      }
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
      // P0 · run 级上限的来源①：run-scope 分配行（事务前只读）。
      if (sql === SELECT_ACTIVE_RUN_BUDGET_SQL) {
        return state.runAllocation ? [state.runAllocation] : [];
      }
      if (/forkParentNodeRunId/.test(sql)) return state.branches;
      if (sql === SELECT_ORPHAN_NODE_SLICES_SQL) {
        return state.branches
          .filter(
            (row: any) =>
              row.state === "cancelled" &&
              row.input_snapshot?.forkBudgetRu &&
              row.input_snapshot?.forkBudgetReleased === undefined,
          )
          .slice(0, Number(params?.[1] ?? 1))
          .map((row: any) => ({
            node_run_id: row.id,
            allocation_id: row.budget_allocation_id,
            fork_budget_ru: row.input_snapshot.forkBudgetRu,
          }));
      }
      return [];
    }),
    transaction: jest.fn(async (fn: (manager: unknown) => Promise<unknown>) =>
      fn({
        query: jest.fn(async (sql: string, params?: unknown[]) => {
          state.inserts.push(sql);
          state.txQueries.push({ sql, params });
          if (
            sql.includes("'forkBudgetReleased'") &&
            sql.includes("jsonb_set")
          ) {
            const branch = state.branches.find(
              (row: any) => row.id === params?.[0],
            );
            if (
              !branch ||
              branch.input_snapshot?.forkBudgetReleased !== undefined
            ) {
              return [];
            }
            branch.input_snapshot = {
              ...(branch.input_snapshot ?? {}),
              forkBudgetReleased: true,
            };
            return [{ id: branch.id }];
          }
          if (sql.includes('FROM "orchestration_run"')) {
            return [{ state: "running" }];
          }
          if (
            sql.includes('"state" = ANY') ||
            sql.includes('UPDATE "agent_run"')
          ) {
            return fakeDs.query(sql, params);
          }
          // 幂等读回依赖 join span；内存替身里把写出的 span 落进可查列表。
          if (
            /INSERT INTO "orchestration_trace_span"/.test(sql) &&
            Array.isArray(params)
          ) {
            state.spans.push({
              span_id: String(params[2]),
              payload: JSON.parse(String(params[16])) as Record<
                string,
                unknown
              >,
            });
          }
          // P0 · run 级上限的来源①：run-scope 分配行（按 scope + scope_id + period 查）。
          if (sql === SELECT_ACTIVE_RUN_BUDGET_SQL) {
            return state.runAllocation ? [state.runAllocation] : [];
          }
          // P0 · 预留前判定对 budget_allocation 的只读 SELECT（按 id 读被扣行）。
          if (/FROM "budget_allocation"/.test(sql) && Array.isArray(params)) {
            return state.allocation ? [state.allocation] : [];
          }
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
      systemConfig as any,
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

  it("P0 · fork 预留前 deny：不调 reserve、不建任何节点事实行，reason 稳定", async () => {
    const { service, state, budget } = makeHarness({
      allocation: {
        scope: "run",
        scopeId: RUN,
        amountRu: "1.0000",
        reserved: "1.0000",
        settled: "0.0000",
      },
    });
    await expect(
      service.fork(RUN, PARENT, [child({ budgetRu: "0.5000" })]),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED,
      params: expect.objectContaining({
        layer: "employee_budget",
        scope: "run",
        scopeId: RUN,
        requestedRu: "0.5000",
        availableRu: "0.0000",
        reason: RUN_BUDGET_REASONS.exceeded,
      }),
    });
    // 额度不够 ⇒ 不预留，也不留任何节点事实行（事务回滚前就没写）。
    expect(budget.reserve).not.toHaveBeenCalled();
    expect(
      state.inserts.some((sql: string) =>
        sql.includes('INSERT INTO "orchestration_node_run"'),
      ),
    ).toBe(false);
    expect(
      state.inserts.some((sql: string) =>
        sql.includes('INSERT INTO "work_item"'),
      ),
    ).toBe(false);
  });

  it("P0 · fork degrade：仍预留，但把 verdict 记进既有 fork span", async () => {
    const { service, state, budget } = makeHarness({
      allocation: {
        scope: "run",
        scopeId: RUN,
        amountRu: "10.0000",
        reserved: "0.0000",
        settled: "8.0000",
      },
    });
    const handle = await service.fork(RUN, PARENT, [child()]);
    expect(handle.children).toHaveLength(1);
    expect(budget.reserve).toHaveBeenCalledTimes(1);
    const forkSpan = state.spans.find(
      (span: { payload: Record<string, unknown> }) =>
        Boolean(span.payload?.budgetGate),
    );
    expect(forkSpan?.payload).toMatchObject({
      childCount: 1,
      budgetGate: {
        allocationId: ALLOC,
        verdict: "degrade",
        reason: RUN_BUDGET_REASONS.settledNearLimit,
        checked: 1,
        degraded: 1,
        requestedRu: ["1.0000"],
      },
    });
  });

  it("P0 · 账本自己判预算耗尽：409 原样上抛，不改写成快照非法", async () => {
    const { service, budget } = makeHarness();
    budget.reserve.mockRejectedValueOnce(
      new AppError(ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED, {
        layer: "employee_budget",
        scope: "employee",
        scopeId: "emp-A",
        availableRu: 0,
        requestedRu: 1,
      }),
    );
    await expect(service.fork(RUN, PARENT, [child()])).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED,
      params: expect.objectContaining({
        layer: "employee_budget",
        scope: "employee",
      }),
    });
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

  describe("在途分支取消：只认 running/queued（与 merge 侧同判据）", () => {
    const branch = (id: string, state: string) => ({
      id,
      state,
      result: {},
      input_snapshot: {},
      budget_allocation_id: null,
    });
    const stateMap = (state: any) =>
      Object.fromEntries(
        state.branches.map((row: { id: string; state: string }) => [
          row.id,
          row.state,
        ]),
      );

    it("any 已有成功分支：running/queued 取消，escalated/blocked 与已终态一格不动", async () => {
      const { service, state } = makeHarness();
      state.parent.join_policy = "any";
      state.node.join_policy = "any";
      state.branches = [
        branch("b-succeeded", "succeeded"),
        branch("b-running", "running"),
        branch("b-queued", "queued"),
        branch("b-escalated", "escalated"),
        branch("b-blocked", "blocked"),
        branch("b-failed", "failed"),
        branch("b-cancelled", "cancelled"),
        branch("b-taken", "taken_over"),
      ];

      const handle = await service.reportResult(PARENT, {}, "idem-cancel-set");

      expect(handle).toMatchObject({
        outcome: "success",
        chosen: "b-succeeded",
        idempotent: false,
      });
      expect([...handle.cancelledNodeRunIds].sort()).toEqual([
        "b-queued",
        "b-running",
      ]);
      expect(stateMap(state)).toEqual({
        "b-succeeded": "succeeded",
        "b-running": "cancelled",
        "b-queued": "cancelled",
        "b-escalated": "escalated",
        "b-blocked": "blocked",
        "b-failed": "failed",
        "b-cancelled": "cancelled",
        "b-taken": "taken_over",
      });
      // DB 谓词本身也只认 running/queued：0 行即零新增，不靠调用方过滤。
      const cancelQueries = state.queries.filter(
        (q: { sql: string }) =>
          /UPDATE "orchestration_node_run"/.test(q.sql) &&
          /"state" = ANY/.test(q.sql),
      );
      expect(cancelQueries).toHaveLength(2);
      for (const query of cancelQueries) {
        expect(query.params?.[1]).toEqual(["running", "queued"]);
      }
      // 短路取消的分支在 join 事务内同时终止 agent_run。
      expect([...state.agentRunCancels].sort()).toEqual([
        "b-queued",
        "b-running",
      ]);
    });

    it("any 取消分支：fork 切片同源认领后 marker 落库，sweep 候选为零（不二次 release）", async () => {
      const { service, state, budget, fakeDs } = makeHarness();
      state.parent.join_policy = "any";
      state.node.join_policy = "any";
      state.branches = [
        {
          id: "b-win",
          state: "succeeded",
          result: {},
          input_snapshot: {},
          budget_allocation_id: null,
        },
        {
          id: "b-loser",
          state: "running",
          result: {},
          input_snapshot: { forkBudgetRu: "1.0000" },
          budget_allocation_id: ALLOC,
        },
      ];

      const handle = await service.reportResult(PARENT, {}, "idem-fork-claim");

      expect(handle.cancelledNodeRunIds).toEqual(["b-loser"]);
      expect(budget.release).toHaveBeenCalledWith(
        ALLOC,
        "1.0000",
        expect.anything(),
      );
      expect(
        state.branches.find((row: any) => row.id === "b-loser").input_snapshot
          .forkBudgetReleased,
      ).toBe(true);
      const sweepCandidates = await fakeDs.query(
        SELECT_ORPHAN_NODE_SLICES_SQL,
        [new Date(), 200],
      );
      expect(sweepCandidates).toEqual([]);
      expect(budget.release).toHaveBeenCalledTimes(1);
    });

    it("all 存在 escalated 分支：判定 failed 但不自动取消人工态（旧判据会误取消）", async () => {
      const { service, state } = makeHarness();
      state.parent.join_policy = "all";
      state.node.join_policy = "all";
      state.branches = [
        branch("b-ok", "succeeded"),
        branch("b-escalated", "escalated"),
      ];

      const handle = await service.reportResult(PARENT, {}, "idem-escalated");

      expect(handle).toMatchObject({ outcome: "failed", chosen: "none" });
      expect(handle.cancelledNodeRunIds).toEqual([]);
      expect(stateMap(state)).toEqual({
        "b-ok": "succeeded",
        "b-escalated": "escalated",
      });
      expect(
        state.queries.some((q: { sql: string }) => /"state" = ANY/.test(q.sql)),
      ).toBe(false);
      expect(state.agentRunCancels).toEqual([]);
    });

    it("重复执行幂等：第二次零新增取消、状态与 agent_run 不变", async () => {
      const { service, state } = makeHarness();
      state.parent.join_policy = "any";
      state.node.join_policy = "any";
      state.branches = [
        branch("b-ok", "succeeded"),
        branch("b-running", "running"),
        branch("b-escalated", "escalated"),
      ];

      const first = await service.reportResult(PARENT, {}, "idem-repeat");
      expect(first.idempotent).toBe(false);
      expect(first.cancelledNodeRunIds).toEqual(["b-running"]);
      const cancelCount = state.queries.filter((q: { sql: string }) =>
        /"state" = ANY/.test(q.sql),
      ).length;

      const second = await service.reportResult(PARENT, {}, "idem-repeat");
      expect(second.idempotent).toBe(true);
      expect(second.cancelledNodeRunIds).toEqual(["b-running"]);
      expect(
        state.queries.filter((q: { sql: string }) =>
          /"state" = ANY/.test(q.sql),
        ),
      ).toHaveLength(cancelCount);
      expect(state.agentRunCancels).toEqual(["b-running"]);
      expect(stateMap(state)).toEqual({
        "b-ok": "succeeded",
        "b-running": "cancelled",
        "b-escalated": "escalated",
      });
    });
  });
});

/** 配置读面的内存替身：键存在（值任意，含非法值）。 */
function configOf(value: unknown) {
  return {
    findOne: jest.fn(async (key: string) => ({ key, value })),
  };
}

/**
 * P0 · run 级上限的来源（fork 预留前，内存替身第 2 级）。
 *
 * 只证明「上限来源的优先级 + deny 在写任何事实行之前生效」；不证明真实 PG 上的
 * 并发 / 约束行为——那由账本的条件 UPDATE 与真 PG spec 兜底。
 */
describe("P0 · fork 的 run 级上限来源（行 > 键 > 缺失）", () => {
  const warnSpy = () =>
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

  it("deny：run-scope 分配行比被扣行紧 ⇒ 预留前抛 409，行优先于键", async () => {
    const { service, state, budget } = makeHarness(
      {
        // 被扣行自己是 work_item 且有 100 RU 余量：不足以放行——上限在 run 层。
        allocation: {
          scope: "work_item",
          scopeId: ALLOC,
          amountRu: "100.0000",
          reserved: "0.0000",
          settled: "0.0000",
        },
        runAllocation: {
          amountRu: "5.0000",
          reserved: "4.5000",
          settled: "0.0000",
        },
      },
      // 键给到 1000：若键优先就 allow ⇒ 本用例同时证明「行 > 键」。
      configOf("1000.0000"),
    );

    await expect(
      service.fork(RUN, PARENT, [child({ budgetRu: "1.0000" })]),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED,
      params: expect.objectContaining({
        layer: "employee_budget",
        scope: "run",
        scopeId: RUN,
        requestedRu: "1.0000",
        availableRu: "0.5000",
        reason: RUN_BUDGET_REASONS.exceeded,
      }),
    });
    // 写任何事实行之前就失败：不预留、不建 node_run / work_item。
    expect(budget.reserve).not.toHaveBeenCalled();
    expect(
      state.inserts.some((sql: string) =>
        sql.includes('INSERT INTO "orchestration_node_run"'),
      ),
    ).toBe(false);
    expect(
      state.inserts.some((sql: string) =>
        sql.includes('INSERT INTO "work_item"'),
      ),
    ).toBe(false);
  });

  it("deny：没有 run 分配行时由可选配置键给出上限，错误点名 run + runId", async () => {
    const { service, budget } = makeHarness(
      {
        allocation: {
          scope: "work_item",
          scopeId: ALLOC,
          amountRu: "100.0000",
          reserved: "1.0000",
          settled: "0.0000",
        },
        runAllocation: null,
      },
      configOf("1.0000"),
    );

    await expect(
      service.fork(RUN, PARENT, [child({ budgetRu: "1.0000" })]),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED,
      params: expect.objectContaining({
        layer: "employee_budget",
        scope: "run",
        scopeId: RUN,
        availableRu: "0.0000",
        reason: RUN_BUDGET_REASONS.exceeded,
      }),
    });
    expect(budget.reserve).not.toHaveBeenCalled();
  });

  it("allow：两个来源都没有 ⇒ 不收紧，但 span 记 limit_missing 与查过的来源", async () => {
    const { service, state, budget } = makeHarness(
      {
        allocation: {
          scope: "work_item",
          scopeId: ALLOC,
          amountRu: "100.0000",
          reserved: "0.0000",
          settled: "0.0000",
        },
        runAllocation: null,
      },
      // 缺 key 时 SystemConfigService.findOne 抛 CONFIG_ITEM_NOT_FOUND——常态而非错误。
      {
        findOne: jest.fn(async () => {
          throw new Error("CONFIG_ITEM_NOT_FOUND");
        }),
      },
    );

    const handle = await service.fork(RUN, PARENT, [child()]);
    expect(handle.children).toHaveLength(1);
    expect(budget.reserve).toHaveBeenCalledTimes(1);
    const forkSpan = state.spans.find(
      (span: { payload: Record<string, unknown> }) =>
        Boolean(span.payload?.budgetGate),
    );
    expect(forkSpan?.payload.budgetGate).toMatchObject({
      verdict: "allow",
      runLimit: {
        source: "none",
        limitRu: null,
        limitMissing: true,
        configInvalid: null,
        checkedSources: [
          RUN_LIMIT_SOURCE_LABELS.allocation,
          RUN_LIMIT_SOURCE_LABELS.configKey,
        ],
      },
    });
  });

  it("键值非法：仍 allow（不把配置写错判成拒绝），span 留痕 + 日志点名键与值", async () => {
    const warn = warnSpy();
    try {
      const { service, state, budget } = makeHarness(
        {
          allocation: {
            scope: "work_item",
            scopeId: ALLOC,
            amountRu: "100.0000",
            reserved: "0.0000",
            settled: "0.0000",
          },
          runAllocation: null,
        },
        configOf("abc"),
      );

      await service.fork(RUN, PARENT, [child()]);
      expect(budget.reserve).toHaveBeenCalledTimes(1);
      const forkSpan = state.spans.find(
        (span: { payload: Record<string, unknown> }) =>
          Boolean(span.payload?.budgetGate),
      );
      expect(forkSpan?.payload.budgetGate).toMatchObject({
        verdict: "allow",
        reason: RUN_BUDGET_REASONS.limitInvalid,
        runLimit: { source: "none", limitMissing: true, configRaw: "abc" },
      });
      const evidence = (
        forkSpan?.payload.budgetGate as {
          runLimit?: { configInvalid?: string | null };
        }
      ).runLimit;
      expect(String(evidence?.configInvalid ?? "")).toContain("abc");
      // 配置写错必须能被日志点名（键 + 值 + 原因）。
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = String(warn.mock.calls[0]?.[0] ?? "");
      expect(logged).toContain(RUN_BUDGET_RUN_LIMIT_CONFIG_KEY);
      expect(logged).toContain("abc");
    } finally {
      warn.mockRestore();
    }
  });
});
