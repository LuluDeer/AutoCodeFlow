/**
 * P4-E · 升级处置闭环（单测/内存替身，AGENTS §4.4 第 2 级）。
 *
 * 断言的是**判据与写入顺序**，不是 SQL 跑得通（那是 `test/orchestration-escalation-disposition.e2e-spec.ts`
 * 的真 PG 活）：为什么必须用 escalated 才可处置、403/409 是否零写入、租约用谁的
 * token 释放、resume 的安全判据、审计行与 span 里到底写了什么。
 */
import { ErrorCode } from "../../../../common/errors/error-codes";
import {
  ESCALATED_STATE,
  ESCALATION_DISPOSITION_ACTIONS,
  ESCALATION_DISPOSITION_AFTER_STATE,
  ESCALATION_DISPOSED_EVENT,
  breachedAtOf,
  escalatedForMsOf,
  escalationPendingNotification,
  isEscalationDispositionAction,
  toEscalationPendingItem,
} from "../intervention-escalation.util";
import { OrchestrationInterventionService } from "../orchestration-intervention.service";

const RUN = "11111111-1111-4111-8111-111111111111";
const NODE = "22222222-2222-4222-8222-222222222222";
const NODE_ID = "44444444-4444-4444-8444-444444444444";
const EMP = "33333333-3333-4333-8333-333333333333";
const CHILD = "55555555-5555-4555-8555-555555555555";
const BREACHED_AT = "2026-12-15T10:00:00.000Z";
const SLA_AT = "2026-12-15T09:30:00.000Z";

interface Write {
  sql: string;
  params: unknown[];
}

function harness(over: Record<string, unknown> = {}) {
  const state = {
    node: {
      id: NODE,
      run_id: RUN,
      node_id: NODE_ID,
      state: ESCALATED_STATE,
      attempt: 1,
      assigned_employee_id: EMP,
      assigned_clone_id: null,
      owner_user_id: 991,
      dedupe_key: "d1",
      result: { slaBreachedAt: BREACHED_AT },
      budget_allocation_id: "88888888-8888-4888-8888-888888888888",
      input_snapshot: { forkBudgetRu: "5" },
      sla_at: SLA_AT,
    },
    run: { id: RUN, trace_id: "t1", state: "running" },
    binding: {
      employee_id: EMP,
      clone_id: null,
      owner_user_id: 991,
      grant_snapshot: {},
      policy_version: "p4e-1",
      manager_employee_id: null,
      human_owner_user_id: 991,
    },
    duplicate: [] as unknown[],
    // 升级节点仍有 active 租约（reconciler 升级时故意不释放）——正是处置要处理的那条。
    lease: [
      {
        id: "lease-old",
        fencing_token: "7",
        expires_at: "2099-01-01T00:00:00.000Z",
      },
    ] as Array<Record<string, unknown>>,
    budgetReserved: [
      { id: "88888888-8888-4888-8888-888888888888" },
    ] as unknown[],
    tree: [] as unknown[],
    moved: [{ id: NODE }] as unknown[],
    /** 同一事务里按 node_run_id 返回各自的 agent_run 行（真实 DB 就是这样）。 */
    agentRuns: {} as Record<string, unknown[]>,
    pendingRows: [] as unknown[],
    total: 0,
    writes: [] as Write[],
    ...over,
  } as any;

  const fakeDs = {
    query: jest.fn(async (sql: string) => {
      // 顺序有意义：
      //  · 待处置计数（含 n."state" = 'escalated'）与「分配还有几个在途 holder」
      //    都是 count(*)，靠谓词区分；
      //  · 子树 CTE 的首行也是 `FROM "orchestration_node_run" WHERE ...`，
      //    先判 CTE 才不会把「子树」误当成「本节点」。
      if (/count\(\*\)::int/.test(sql) && /"state" = 'escalated'/.test(sql)) {
        return [{ total: state.total }];
      }
      if (/count\(\*\)::int/.test(sql)) return [{ n: 0 }];
      if (/WITH RECURSIVE "tree"/.test(sql)) return state.tree;
      if (/FROM "orchestration_node_run" n/.test(sql)) return state.pendingRows;
      if (/FROM "orchestration_node_run" WHERE/.test(sql)) return [state.node];
      if (/FROM "orchestration_run"/.test(sql)) return [state.run];
      if (/FROM "employee_node"/.test(sql)) return [state.binding];
      if (/FROM "orchestration_intervention"/.test(sql)) return state.duplicate;
      if (/WITH RECURSIVE "chain"/.test(sql)) return [];
      if (/FROM "resource_lease"/.test(sql)) return state.lease;
      if (/FROM "budget_allocation"/.test(sql)) return state.budgetReserved;
      return [];
    }),
    transaction: jest.fn(async (fn: (manager: unknown) => Promise<unknown>) =>
      fn({
        query: jest.fn(async (sql: string, params: unknown[] = []) => {
          state.writes.push({ sql, params });
          if (/UPDATE "orchestration_node_run"/.test(sql)) return state.moved;
          if (/UPDATE "agent_run"/.test(sql)) {
            return state.agentRuns[String(params[0])] ?? [];
          }
          return [];
        }),
      }),
    ),
  };
  const leases = {
    acquire: jest.fn(async () => ({ id: "lease-new", fencingToken: 8 })),
    // 真实 release 会**删掉**那一行；替身必须同样删，否则「释放后仍有 active
    // 租约 ⇒ fail-closed」这条兜底会在每个用例上误报（它本该只在释放失败时响）。
    release: jest.fn(async (leaseId: string) => {
      state.lease = (state.lease as Array<{ id: string }>).filter(
        (row) => row.id !== leaseId,
      );
    }),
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

function baseInput(action: "takeover" | "cancel" | "resume", key = "k1") {
  return {
    runId: RUN,
    nodeRunId: NODE,
    action,
    reason: "SLA 违约后人工处置",
    idempotencyKey: key,
    actor: admin,
  } as const;
}

/** 取事务里真正落库的干预行参数（INSERT 顺序见 intervention-sql.util.ts）。 */
function interventionParams(writes: Write[]): unknown[] | null {
  const write = writes.find((w) => /orchestration_intervention/.test(w.sql));
  return write ? write.params : null;
}

/** 取事务里写下的 intervention span payload。 */
function spanPayload(writes: Write[]): Record<string, unknown> | null {
  const write = writes.find((w) => /orchestration_trace_span/.test(w.sql));
  return write
    ? (JSON.parse(String(write.params[13])) as Record<string, unknown>)
    : null;
}

describe("P4-E 升级处置：动作映射（词表闭集内）", () => {
  it("三个处置都是既有六动作的子集，目标状态都在 chk_orch_node_run_state 里", () => {
    expect([...ESCALATION_DISPOSITION_ACTIONS]).toEqual([
      "takeover",
      "cancel",
      "resume",
    ]);
    expect(ESCALATION_DISPOSITION_AFTER_STATE).toEqual({
      takeover: "taken_over",
      cancel: "cancelled",
      resume: "queued",
    });
    for (const action of ESCALATION_DISPOSITION_ACTIONS) {
      expect([
        "pause",
        "resume",
        "retry",
        "reassign",
        "takeover",
        "cancel",
      ]).toContain(action);
    }
    // 没有「一键 succeeded」这种旁路值：词表里不存在它。
    expect(
      Object.values(ESCALATION_DISPOSITION_AFTER_STATE) as string[],
    ).not.toContain("succeeded");
    expect(isEscalationDispositionAction("retry")).toBe(false);
    expect(isEscalationDispositionAction("succeeded")).toBe(false);
  });

  it("词表外的动作：400 VALIDATION_FAILED，零查询零事务", async () => {
    const { service, fakeDs } = harness();
    await expect(
      service.disposeEscalation({
        ...baseInput("takeover"),
        action: "pause" as never,
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });
    expect(fakeDs.query).not.toHaveBeenCalled();
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });
});

describe("P4-E 升级处置：状态与授权闸（零写入）", () => {
  it("非 escalated 节点：409 escalation_not_escalated，零写入零释放", async () => {
    const { service, state, leases, fakeDs } = harness();
    state.node.state = "running";
    await expect(
      service.disposeEscalation(baseInput("takeover")),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "escalation_not_escalated" }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
    expect(leases.release).not.toHaveBeenCalled();
  });

  it("越权主体：403，且不释放租约、不写状态", async () => {
    const { service, leases, fakeDs } = harness();
    await expect(
      service.disposeEscalation({ ...baseInput("cancel"), actor: stranger }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED,
    });
    expect(leases.release).not.toHaveBeenCalled();
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("重复幂等键：409 原行回传，零事务", async () => {
    const { service, fakeDs, leases } = harness({
      duplicate: [{ id: "old", idempotency_key: "k1", action: "takeover" }],
    });
    await expect(
      service.disposeEscalation(baseInput("takeover")),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
      params: expect.objectContaining({ interventionId: "old" }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
    expect(leases.release).not.toHaveBeenCalled();
  });

  it("主动给出旧 token 但与 active 租约不符：409 FENCED 零写入", async () => {
    const { service, leases, fakeDs } = harness();
    await expect(
      service.disposeEscalation({
        ...baseInput("takeover"),
        expectedFencingToken: "9",
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.RESOURCE_LEASE_FENCED });
    expect(leases.release).not.toHaveBeenCalled();
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("给出一个租约行已不存在的旧 token：同样 409（旧 token 不得被默认放行）", async () => {
    const { service, leases, fakeDs } = harness({ lease: [] });
    await expect(
      service.disposeEscalation({
        ...baseInput("cancel"),
        expectedFencingToken: "7",
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.RESOURCE_LEASE_FENCED,
      params: expect.objectContaining({
        resourceKey: `node:${NODE}`,
      }),
    });
    expect(leases.release).not.toHaveBeenCalled();
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });
});

describe("P4-E 升级处置：三个动作的真实副作用", () => {
  it("takeover：用租约行自己的 token 释放，落 taken_over，不再换发引擎内租约", async () => {
    const { service, state, leases, fakeDs, budget } = harness();
    const handle = await service.disposeEscalation(baseInput("takeover"));

    expect(handle).toMatchObject({
      action: "takeover",
      beforeState: ESCALATED_STATE,
      afterState: "taken_over",
      escalatedForMs: expect.any(Number),
      breachedAt: BREACHED_AT,
      slaAt: SLA_AT,
      releasedLeaseIds: ["lease-old"],
      toEmployeeId: EMP,
      // ORCH-08：人接手后旁路释放本节点预留，结果如实记 budgetOp / releasedRu。
      budgetOp: "release",
      releasedRu: ["5.0000"],
    });
    // 强制释放用的是「行自己的 token」——不是调用方猜的值。
    expect(leases.release).toHaveBeenCalledWith("lease-old", "7");
    // taken_over 是终态：引擎不再派发它，因此不换发新租约（否则会误导派发方）。
    expect(leases.acquire).not.toHaveBeenCalled();
    // 预算：先退 fork 切片（无其他在途 holder 时才退剩余预留）。
    expect(budget.release).toHaveBeenCalledWith(
      "88888888-8888-4888-8888-888888888888",
      "5.0000",
      expect.anything(),
    );

    const params = interventionParams(state.writes);
    expect(params?.[3]).toBe("takeover");
    expect(params?.[7]).toBe(EMP); // to_employee_id：新的执行主体
    expect(params?.[8]).toBe("SLA 违约后人工处置");
    expect(params?.[10]).toBe(ESCALATED_STATE);
    expect(params?.[11]).toBe("taken_over");

    const payload = spanPayload(state.writes);
    expect(payload).toMatchObject({
      event: ESCALATION_DISPOSED_EVENT,
      action: "takeover",
      disposition: "takeover",
      beforeState: ESCALATED_STATE,
      afterState: "taken_over",
      breachedAt: BREACHED_AT,
      slaAt: SLA_AT,
      releasedLeaseIds: ["lease-old"],
    });
    // 状态处置 1 次 + fork 切片同源认领 1 次（认领与退钱同事务）。
    expect(fakeDs.transaction).toHaveBeenCalledTimes(2);
  });

  it("cancel：取消子树 + 释放预算预留 + 同事务取消 agent_run；不重新取租约", async () => {
    const { service, state, leases, budget } = harness({
      tree: [
        {
          id: CHILD,
          state: "running",
          budget_allocation_id: null,
          input_snapshot: {},
        },
        {
          id: "66666666-6666-4666-8666-666666666666",
          state: "cancelled",
          budget_allocation_id: null,
          input_snapshot: {},
        },
      ],
      agentRuns: { [NODE]: [{ id: "ar-1" }] },
    });
    const handle = await service.disposeEscalation(baseInput("cancel"));

    expect(handle).toMatchObject({
      action: "cancel",
      afterState: "cancelled",
      cancelledBranches: [CHILD],
      cancelledAgentRuns: ["ar-1"],
      // ruToText 统一补到 4 位小数（与 join/cancel 同口径）。
      releasedRu: ["5.0000"],
    });
    // 已终态的子树节点不再条件写（terminal 行不动）。
    const cancels = state.writes.filter(
      (w) =>
        /UPDATE "orchestration_node_run"/.test(w.sql) &&
        /'cancelled'/.test(w.sql),
    );
    expect(cancels.map((w) => w.params[0])).toEqual([NODE, CHILD]);
    expect(budget.release).toHaveBeenCalledWith(
      "88888888-8888-4888-8888-888888888888",
      "5.0000",
      expect.anything(),
    );
    // 下游不派发：取消不 acquire 新租约。
    expect(leases.acquire).not.toHaveBeenCalled();
    expect(interventionParams(state.writes)?.[11]).toBe("cancelled");
  });

  it("resume：判定安全后回 queued 并换发新 token（旧 token 立刻失效）", async () => {
    const { service, state, leases } = harness();
    const handle = await service.disposeEscalation(baseInput("resume"));

    expect(handle).toMatchObject({
      action: "resume",
      afterState: "queued",
      resumedNodeRunIds: [NODE],
      fencingToken: "8",
    });
    expect(leases.acquire).toHaveBeenCalledWith(
      `node:${NODE}`,
      NODE,
      300,
      "exclusive",
    );
    const resumed = state.writes.find((w) => /"state" = 'queued'/.test(w.sql));
    expect(resumed?.params[0]).toBe(NODE);
    // 只认 escalated 的条件写（不是「重置任意节点」的万能口子）。
    expect(resumed?.sql).toContain("'escalated'");
  });

  it("resume 的安全判据①：run 已终结 ⇒ 409 零写入（放回去也没人派发）", async () => {
    const { service, state, leases } = harness();
    state.run.state = "cancelled";
    await expect(
      service.disposeEscalation(baseInput("resume")),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({
        reason: "escalation_run_not_dispatchable",
      }),
    });
    expect(leases.acquire).not.toHaveBeenCalled();
    expect(state.writes).toHaveLength(0);
  });

  it("resume 的安全判据②：预算预留已被释放 ⇒ 409 ORCH_BUDGET_REQUIRED 零写入", async () => {
    const { service, state, leases } = harness({ budgetReserved: [] });
    await expect(
      service.disposeEscalation(baseInput("resume")),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_BUDGET_REQUIRED,
    });
    expect(leases.acquire).not.toHaveBeenCalled();
    expect(state.writes).toHaveLength(0);
  });

  it("并发第二个处置：条件写 0 行 ⇒ 409 escalation_race_lost 且补偿刚取到的租约", async () => {
    const { service, leases } = harness({ moved: [] });
    await expect(
      service.disposeEscalation(baseInput("resume")),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "escalation_race_lost" }),
    });
    // 输家必须把自己刚换发的租约还回去（否则赢家被自己的补偿卡住）。
    expect(leases.release).toHaveBeenCalledWith("lease-new", "8");
  });
});

describe("P4-E 待处置视图与通知载荷", () => {
  it("列表：同谓词计数 + 已升级时长 + 固定动作顺序", async () => {
    const now = new Date("2026-12-15T10:20:00.000Z");
    const { service, fakeDs } = harness({
      total: 3,
      pendingRows: [
        {
          nodeRunId: NODE,
          runId: RUN,
          nodeId: NODE_ID,
          state: ESCALATED_STATE,
          attempt: 1,
          slaAt: SLA_AT,
          result: { slaBreachedAt: BREACHED_AT },
          assignedEmployeeId: EMP,
          ownerUserId: 991,
          dedupeKey: "d1",
          runState: "running",
          traceId: "t1",
          nodeKey: "employee-a",
          nodeType: "employee_node",
        },
      ],
    });

    const page = await service.listPendingEscalations(
      { page: 1, pageSize: 20 },
      now,
    );
    expect(page.total).toBe(3);
    expect(page.data).toHaveLength(1);
    expect(page.data[0]).toMatchObject({
      nodeRunId: NODE,
      nodeKey: "employee-a",
      slaAt: SLA_AT,
      breachedAt: BREACHED_AT,
      // 20 分钟：用违约时刻算，不是 sla_at。
      escalatedForMs: 20 * 60_000,
      availableActions: ["takeover", "cancel", "resume"],
    });
    // 列表与计数各一次查询，参数同谓词（null = 不过滤 run）。
    const calls = fakeDs.query.mock.calls as unknown[][];
    const listCall = calls.find((call) =>
      /AS "nodeRunId"/.test(String(call[0])),
    );
    expect(listCall?.[1]).toEqual([null, 20, 0]);
    const countCall = calls.find((call) =>
      /count\(\*\)::int/.test(String(call[0])),
    );
    expect(countCall?.[1]).toEqual([null]);
  });

  it("列表支持按 run 过滤；页码越界被夹到合法区间", async () => {
    const { service, fakeDs } = harness({ pendingRows: [] });
    const page = await service.listPendingEscalations({
      runId: RUN,
      page: 999,
      pageSize: 999,
    });
    expect(page.page).toBe(100);
    expect(page.pageSize).toBe(100);
    const calls = fakeDs.query.mock.calls as unknown[][];
    const listCall = calls.find((call) =>
      /AS "nodeRunId"/.test(String(call[0])),
    );
    expect(listCall?.[1]).toEqual([RUN, 100, 99 * 100]);
  });

  it("keyset 起点（空 cursor）：多取一行判 hasMore，末页 nextCursor=null 且不带 OFFSET 参数", async () => {
    const secondNode = "55555555-5555-4555-8555-555555555555";
    const { service, fakeDs, state } = harness({
      total: 2,
      pendingRows: [
        {
          nodeRunId: NODE,
          runId: RUN,
          nodeId: NODE_ID,
          state: ESCALATED_STATE,
          attempt: 1,
          slaAt: SLA_AT,
          result: { slaBreachedAt: BREACHED_AT },
          assignedEmployeeId: EMP,
          ownerUserId: 991,
          dedupeKey: "d1",
          runState: "running",
          traceId: "t1",
          nodeKey: "employee-a",
          nodeType: "employee_node",
        },
        {
          nodeRunId: secondNode,
          runId: RUN,
          nodeId: NODE_ID,
          state: ESCALATED_STATE,
          attempt: 1,
          slaAt: "2026-12-15T09:31:00.000Z",
          result: { slaBreachedAt: "2026-12-15T10:01:00.000Z" },
          assignedEmployeeId: EMP,
          ownerUserId: 991,
          dedupeKey: "d2",
          runState: "running",
          traceId: "t1",
          nodeKey: "employee-b",
          nodeType: "employee_node",
        },
      ],
    });

    const page = await service.listPendingEscalations({
      page: 1,
      cursor: "",
      pageSize: 1,
    });
    expect(page.data).toHaveLength(1);
    expect(page.nextCursor).toBeTruthy();
    expect("nextCursor" in page).toBe(true);

    const calls = fakeDs.query.mock.calls as unknown[][];
    const listCall = calls.find((call) =>
      /\(n\."sla_at", n\."id"\) >/.test(String(call[0])),
    );
    // 起点游标 id 为 null；LIMIT = pageSize + 1（多取一行判 hasMore），无 OFFSET。
    expect(listCall?.[1]).toEqual([null, null, 2]);

    // 续页：把上一页 nextCursor 带回去，参数只绑游标行主键（sla_at 由子查询回表取）。
    state.pendingRows = state.pendingRows.slice(1);
    const second = await service.listPendingEscalations({
      page: 1,
      cursor: page.nextCursor ?? "",
      pageSize: 1,
    });
    expect(second.data).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    const secondCalls = fakeDs.query.mock.calls as unknown[][];
    const keysetCalls = secondCalls.filter((call) =>
      /\(n\."sla_at", n\."id"\) >/.test(String(call[0])),
    );
    const secondListCall = keysetCalls[keysetCalls.length - 1];
    expect(secondListCall?.[1][0]).toBeNull();
    expect(secondListCall?.[1][1]).toBe(NODE);
    expect(secondListCall?.[1][2]).toBe(2);
  });

  it("keyset 分支可叠加 runId 过滤；非法游标 400 且零列表查询", async () => {
    const { service, fakeDs } = harness({ pendingRows: [] });
    await expect(
      service.listPendingEscalations({
        page: 1,
        pageSize: 20,
        cursor: "!not-a-cursor!",
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });
    const calls = fakeDs.query.mock.calls as unknown[][];
    expect(
      calls.some((call) => /\(n\."sla_at", n\."id"\) >/.test(String(call[0]))),
    ).toBe(false);

    const ok = await service.listPendingEscalations({
      page: 1,
      runId: RUN,
      cursor: "",
      pageSize: 20,
    });
    expect(ok.total).toBe(0);
    expect(ok.nextCursor).toBeNull();
    const filtered = fakeDs.query.mock.calls as unknown[][];
    const listCall = filtered.find((call) =>
      /\(n\."sla_at", n\."id"\) >/.test(String(call[0])),
    );
    expect(listCall?.[1]).toEqual([RUN, null, 21]);
  });

  it("时刻解析失败不抛：breachedAt/escalatedForMs 为 null，列表仍然可读", () => {
    expect(breachedAtOf({ slaBreachedAt: "not-a-time" })).toBeNull();
    expect(breachedAtOf(null)).toBeNull();
    expect(breachedAtOf({})).toBeNull();
    const item = toEscalationPendingItem(
      {
        nodeRunId: NODE,
        runId: RUN,
        nodeId: NODE_ID,
        state: ESCALATED_STATE,
        attempt: "2",
        slaAt: "also-bad",
        result: { slaBreachedAt: "also-bad" },
        assignedEmployeeId: null,
        ownerUserId: null,
        dedupeKey: "d1",
        runState: "running",
        traceId: null,
        nodeKey: null,
        nodeType: null,
      },
      new Date("2026-12-15T10:20:00.000Z"),
    );
    expect(item).toMatchObject({
      attempt: 2,
      slaAt: null,
      breachedAt: null,
      escalatedForMs: null,
    });
    expect(
      escalatedForMsOf({}, SLA_AT, new Date("2026-12-15T10:00:00.000Z")),
    ).toBe(30 * 60_000);
  });

  it("通知载荷复用既有 NotificationPayload 形状（不新造总线）", () => {
    const payload = escalationPendingNotification({
      pendingCount: 2,
      oldest: {
        nodeRunId: NODE,
        runId: RUN,
        nodeKey: "employee-a",
        slaAt: SLA_AT,
        breachedAt: BREACHED_AT,
        escalatedForMs: 45 * 60_000,
      },
    });
    expect(payload.level).toBe("warning");
    expect(payload.title).toContain("escalation pending: 2");
    expect(payload.content).toContain(NODE);
    expect(payload.content).toContain(RUN);
    expect(payload.content).toContain("escalatedForMinutes=45");
    expect(payload.vars).toMatchObject({
      pendingCount: 2,
      oldestNodeRunId: NODE,
      oldestEscalatedForMinutes: 45,
    });
    // 载荷只带结构化事实：没有输入快照正文。
    expect(JSON.stringify(payload)).not.toContain("inputSnapshot");
  });
});
