// ALLOW: P4-D 裁决节点单测：三策略判定 + 在途分支取消 + 等待期超时共 32 例集中在同一夹具（makeHarness 323 行）；按场景拆文件会复制三段替身 SQL，反而更难核对，拆分属独立测试重构（2026-12-15 实测 948 非注释行）。
import { ErrorCode } from "../../../../common/errors/error-codes";
import { DOMAIN_EVENTS } from "../../../../common/events/domain-events";
import type { OrchestrationDispatchAgentNodeInput } from "../../dispatch/orchestration-dispatch.port";
import type { OrchestrationBrainDecisionPort } from "../../join/dto/join.dto";
import type { OrchestrationNodeRoute } from "../script-sop-transport.adapter";
import { MergeDecisionTransportAdapter } from "../merge-decision-transport.adapter";

/**
 * P4-D T3 · `merge_decision` 传输适配器单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 只钉**分支语义**：分支聚合的面（fork 子节点优先 / 入边兜底）、三策略判定、
 * brain 端口的 fail-closed、人工态、幂等（重复 dispatch 零新增 + 终态条件写）、
 * fencing 409 零写入、DB CHECK 违反不吞。真 PG 约束、真事务串行、真 leases/
 * budget 服务的行为由 `test/orchestration-merge-node.e2e-spec.ts` 覆盖。
 *
 * 替身边界：`DataSource`（内存 SQL 语义）、`EmployeeBudgetService`（jest mock）、
 * `EmployeeLeaseService`（jest mock）、brain 端口（可控 stub）。被测算子
 * `evaluateJoinStrategy` 用的是生产实现（join 的纯判定面，未复制）。
 */
const NODE_RUN_ID = "55555555-5555-5555-5555-555555555555";
const RUN_ID = "66666666-6666-6666-6666-666666666666";
const NODE_ID = "77777777-7777-7777-7777-777777777777";
const AGENT_RUN_ID = "11111111-1111-1111-1111-111111111111";
const TRACE_ID = "15151515-1515-4515-8515-151515151515";
const ALLOCATION_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const BRANCH_A_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const BRANCH_B_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const BRANCH_NODE_A = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const BRANCH_NODE_B = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
/** 分支自己的预算分配（短路的退钱面按分支切片释放）。 */
const BRANCH_ALLOCATION_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
/** 分支持有的租约（按 holderRunId 释放，不只 node: 前缀）。 */
const BRANCH_LEASE_ID = "12121212-1212-4212-8212-121212121212";
/** queued 分支（还没被派发就赶上短路）。 */
const BRANCH_QUEUED_ID = "13131313-1313-4313-8313-131313131313";
const BRANCH_CANCELLED_ID = "14141414-1414-4414-8414-141414141414";
const BRANCH_TAKEN_OVER_ID = "16161616-1616-4616-8616-161616161616";

interface MergeRow {
  id: string;
  status: string;
  chosen: string | null;
  rationale: string | null;
  decidedBy: string | null;
  decisionId: string | null;
  policyVersion: string | null;
  slaAt: Date | null;
}

interface BranchSeed {
  nodeRunId: string;
  nodeId?: string;
  state: string;
  result?: Record<string, unknown> | null;
  forkBudgetRu?: string | null;
  /** 分支的 `budget_allocation_id`（null = 无独立分配，短路不释放预算）。 */
  allocationId?: string | null;
}

interface HarnessOptions {
  nodeRunState?: string;
  attempt?: number;
  /** `node_run.join_policy`（实例级覆盖）。 */
  joinPolicy?: string | null;
  /** `orchestration_node.join_policy`（定义级）。 */
  nodeJoinPolicy?: string | null;
  nodeType?: string;
  inputSnapshot?: Record<string, unknown>;
  forkBranches?: BranchSeed[];
  edgeBranches?: Array<{
    nodeId: string;
    nodeRunId?: string | null;
    state?: string | null;
    result?: Record<string, unknown> | null;
  }>;
  existingMerge?: Partial<MergeRow> | null;
  /** null = 没有有效租约（fencing 事实缺失）。 */
  leaseToken?: string | null;
  agentRun?: boolean;
  reserved?: string | null;
  /** `merge_decision` 写入抛 23514（CHECK 违反）。 */
  checkViolation?: boolean;
  brain?: OrchestrationBrainDecisionPort | null;
  /** `node_run.sla_at`（等待窗口到期时刻；null = 未配置）。 */
  slaAt?: Date | null;
  /** `node_run.started_at`（等待窗口的起算点）。 */
  startedAt?: Date;
}

function makeHarness(options: HarnessOptions = {}) {
  const state = {
    nodeRun: {
      id: NODE_RUN_ID,
      runId: RUN_ID,
      nodeId: NODE_ID,
      state: options.nodeRunState ?? "running",
      attempt: options.attempt ?? 1,
      joinPolicy: options.joinPolicy ?? null,
      inputSnapshot: options.inputSnapshot ?? { policyVersion: "pv-9" },
      budgetAllocationId: ALLOCATION_ID,
      ownerUserId: null as number | null,
      checkpointSeq: 0,
      startedAt: options.startedAt ?? new Date(),
      slaAt: options.slaAt ?? null,
    },
    merge: (options.existingMerge
      ? {
          id: "99999999-9999-4999-8999-999999999999",
          status: "proposed",
          chosen: null,
          rationale: null,
          decidedBy: null,
          decisionId: null,
          policyVersion: null,
          slaAt: null,
          ...options.existingMerge,
        }
      : null) as MergeRow | null,
    mergeInserts: 0,
    checkpoints: [] as Array<{ seq: number; kind: string }>,
    spans: [] as Array<{
      spanId: string;
      kind: string;
      payload: Record<string, unknown>;
    }>,
    writes: [] as string[],
    /** `merge_decision.branch_results` 的历次写入（解析后）。 */
    branchPayloads: [] as Array<Record<string, unknown>[]>,
    /** 被 merge 短路收敛的分支 node_run（条件写命中行）。 */
    cancelledBranches: [] as string[],
    /** fork 切片同源认领的赢家集合（marker 命中一次后其余认领 0 行）。 */
    claimedSlices: [] as string[],
    /** 被一并收敛的分支 agent_run。 */
    cancelledAgentRuns: [] as string[],
  };

  let leaseToken = options.leaseToken === undefined ? "7" : options.leaseToken;
  /** fork 分支的可变状态：取消后再 dispatch 必须读到 cancelled（幂等面）。 */
  const liveForkBranches = (options.forkBranches ?? []).map((branch) => ({
    ...branch,
  }));

  const query = jest.fn(async (sqlText: string, params: unknown[] = []) => {
    const w = sqlText.replace(/\s+/g, " ").trim();
    state.writes.push(w.slice(0, 90));

    if (w.includes("'forkBudgetReleased'") && w.includes("jsonb_set")) {
      const id = String(params[0]);
      if (state.claimedSlices.includes(id)) return [];
      state.claimedSlices.push(id);
      return [{ id }];
    }
    // graph 收束判定：本套件不验 graph.end，返回空 ⇒ 不写（零副作用）
    if (w.startsWith('SELECT "state" FROM "orchestration_node_run"')) return [];

    // 锁 node_run（终态判定）
    if (
      w.includes('FROM "orchestration_node_run"') &&
      w.includes("FOR UPDATE")
    ) {
      return [{ ...state.nodeRun }];
    }
    // 节点定义
    if (w.includes('FROM "orchestration_node" WHERE "id" = $1::uuid')) {
      return [
        {
          id: NODE_ID,
          nodeType: options.nodeType ?? "merge_decision",
          nodeKey: "merge-1",
          joinPolicy: options.nodeJoinPolicy ?? null,
          config: {},
        },
      ];
    }
    // 入边前驱
    if (w.includes('DISTINCT ON (edge."from_node_id")')) {
      return (options.edgeBranches ?? []).map((branch) => ({
        nodeId: branch.nodeId,
        branchKey: null,
        nodeKey: `up-${branch.nodeId.slice(0, 4)}`,
        nodeRunId: branch.nodeRunId ?? null,
        state: branch.state === undefined ? "running" : branch.state,
        result: branch.result ?? null,
      }));
    }
    // fork 子节点
    if (w.includes("->>'forkParentNodeRunId' = $1")) {
      return liveForkBranches.map((branch) => ({
        id: branch.nodeRunId,
        nodeId: branch.nodeId ?? BRANCH_NODE_A,
        state: branch.state,
        result: branch.result ?? null,
        inputSnapshot:
          branch.forkBudgetRu === undefined
            ? {}
            : { forkBudgetRu: branch.forkBudgetRu },
      }));
    }
    // node_run 整行（非 FOR UPDATE）
    if (
      w.includes('FROM "orchestration_node_run" WHERE "id" = $1::uuid') &&
      w.startsWith("SELECT")
    ) {
      return [{ ...state.nodeRun }];
    }
    // 分支持有的租约（短路取消按 holderRunId 逐条释放）。
    // 判据带上 `"resource_key"`：SELECT_ACTIVE_LEASE_SQL 同样按 holder_run_id 过滤，
    // 但它是 fencing 事实源（返回 fencingToken 别名），不能被这里截走。
    if (w.includes('"resource_key"') && w.includes('"holder_run_id" = $1')) {
      return [
        {
          id: BRANCH_LEASE_ID,
          resource_key: `node:${String(params[0])}`,
          fencing_token: "3",
        },
      ];
    }
    // 有效租约
    if (w.includes('FROM "resource_lease"')) {
      return leaseToken === null
        ? []
        : [{ fencingToken: leaseToken, expiresAt: new Date() }];
    }
    // agent_run（检查点 FK 与 span 主体）
    if (w.includes('FROM "agent_run"')) {
      if (options.agentRun === false) return [];
      return [
        {
          id: AGENT_RUN_ID,
          attempt: state.nodeRun.attempt,
          employeeId: "10101010-1010-4010-8010-101010101010",
          workItemId: "20202020-2020-4020-8020-202020202020",
          cloneId: null,
        },
      ];
    }
    // run trace
    if (w.includes('FROM "orchestration_run"')) {
      return [{ traceId: TRACE_ID, state: "running" }];
    }
    // 预算预留
    if (w.includes('FROM "budget_allocation"')) {
      return [
        {
          id: ALLOCATION_ID,
          reserved:
            options.reserved === undefined ? "5.0000" : options.reserved,
        },
      ];
    }
    // merge_decision 读
    if (w.includes('FROM "merge_decision" WHERE "node_run_id" = $1::uuid')) {
      return state.merge ? [{ ...state.merge }] : [];
    }
    // merge_decision 幂等建行
    if (w.includes('INSERT INTO "merge_decision"')) {
      if (options.checkViolation) {
        throw Object.assign(new Error("chk_merge_decided_fields violated"), {
          code: "23514",
          constraint: "chk_merge_decided_fields",
        });
      }
      if (state.merge) return [];
      state.branchPayloads.push(
        JSON.parse(String(params[4] ?? "[]")) as Array<Record<string, unknown>>,
      );
      state.mergeInserts += 1;
      state.merge = {
        id: String(params[0]),
        status: String(params[11]),
        chosen: (params[6] as string | null) ?? null,
        rationale: (params[7] as string | null) ?? null,
        decidedBy: (params[8] as string | null) ?? null,
        decisionId: (params[5] as string | null) ?? null,
        policyVersion: (params[9] as string | null) ?? null,
        slaAt: (params[10] as Date | null) ?? null,
      };
      return [{ id: state.merge.id }];
    }
    // merge_decision 刷新
    if (w.includes('UPDATE "merge_decision"')) {
      if (options.checkViolation) {
        throw Object.assign(new Error("chk_merge_decided_fields violated"), {
          code: "23514",
          constraint: "chk_merge_decided_fields",
        });
      }
      if (
        !state.merge ||
        (state.merge.status !== "proposed" && state.merge.status !== "decided")
      ) {
        return [];
      }
      state.branchPayloads.push(
        JSON.parse(String(params[1] ?? "[]")) as Array<Record<string, unknown>>,
      );
      state.merge.status = String(params[8]);
      state.merge.chosen = (params[3] as string | null) ?? null;
      state.merge.rationale = (params[4] as string | null) ?? null;
      state.merge.decidedBy = (params[5] as string | null) ?? null;
      state.merge.policyVersion = (params[6] as string | null) ?? null;
      state.merge.decisionId = (params[2] as string | null) ?? null;
      state.merge.slaAt = (params[7] as Date | null) ?? null;
      return [{ id: state.merge.id }];
    }
    // 等待期兜底：只补空值（`sla_at IS NULL`）
    if (
      w.includes('UPDATE "orchestration_node_run"') &&
      w.includes('SET "sla_at" = $2::timestamptz')
    ) {
      if (state.nodeRun.state !== "running" || state.nodeRun.slaAt) return [];
      state.nodeRun.slaAt = params[1] as Date;
      return [{ id: state.nodeRun.id }];
    }
    // 在途分支收敛：只认 running/queued，其余状态零新增
    if (
      w.startsWith('UPDATE "orchestration_node_run"') &&
      w.includes(`SET "state" = 'cancelled'`)
    ) {
      const branch = liveForkBranches.find(
        (candidate) => candidate.nodeRunId === String(params[0]),
      );
      if (!branch) return [];
      if (branch.state !== "running" && branch.state !== "queued") return [];
      branch.state = "cancelled";
      state.cancelledBranches.push(branch.nodeRunId);
      return [
        {
          id: branch.nodeRunId,
          attempt: 1,
          budgetAllocationId: branch.allocationId ?? null,
          inputSnapshot:
            branch.forkBudgetRu === undefined
              ? {}
              : { forkBudgetRu: branch.forkBudgetRu },
        },
      ];
    }
    // 分支的 agent_run 一并收敛（否则执行器仍会继续烧 token）
    if (w.startsWith('UPDATE "agent_run"')) {
      state.cancelledAgentRuns.push(String(params[0]));
      return [{ id: AGENT_RUN_ID }];
    }
    // 人工态（escalated）
    if (w.includes("SET \"state\" = 'escalated'")) {
      if (state.nodeRun.state !== "running") return [];
      state.nodeRun.state = "escalated";
      state.nodeRun.checkpointSeq += 1;
      return [{ checkpointSeq: state.nodeRun.checkpointSeq }];
    }
    // 终态条件写
    if (
      w.includes('UPDATE "orchestration_node_run"') &&
      w.includes('SET "state" = $2')
    ) {
      if (state.nodeRun.state !== "running") return [];
      state.nodeRun.state = String(params[1]);
      state.nodeRun.checkpointSeq = Math.max(
        state.nodeRun.checkpointSeq,
        Number(params[3]),
      );
      return [{ checkpointSeq: state.nodeRun.checkpointSeq }];
    }
    // 检查点
    if (w.includes('INSERT INTO "agent_checkpoint"')) {
      const seq = Number(params[3]);
      const kind = String(params[5]);
      if (state.checkpoints.some((cp) => cp.seq === seq)) return [];
      state.checkpoints.push({ seq, kind });
      return [{ seq }];
    }
    // span（node.end / join / decision 共用）
    if (w.includes('INSERT INTO "orchestration_trace_span"')) {
      state.spans.push({
        spanId: String(params[2]),
        kind: String(params[15]),
        payload: JSON.parse(String(params[16] ?? "{}")) as Record<
          string,
          unknown
        >,
      });
      return [];
    }
    throw new Error(`fake db: 未覆盖的 SQL → ${w.slice(0, 140)}`);
  });

  const dataSource = {
    query,
    transaction: jest.fn(
      async (work: (manager: { query: typeof query }) => Promise<unknown>) =>
        work({ query }),
    ),
    manager: { query },
  };
  const budget = {
    settle: jest.fn(async () => ({})),
    release: jest.fn(async () => ({})),
  };
  const leases = { release: jest.fn(async () => undefined) };
  const eventBus = { emit: jest.fn() };

  const adapter = new MergeDecisionTransportAdapter(
    dataSource as never,
    budget as never,
    leases as never,
    options.brain ?? null,
    null,
    eventBus as never,
  );
  return {
    adapter,
    dataSource,
    budget,
    leases,
    eventBus,
    state,
    /** 只保留非 SELECT 语句：断言「零写入」用。 */
    mutations: () =>
      state.writes.filter((w) => /^(INSERT|UPDATE|DELETE)/.test(w)),
    resetLease: (token: string | null) => {
      leaseToken = token;
    },
  };
}

function portInput(
  overrides: Partial<OrchestrationDispatchAgentNodeInput> = {},
): OrchestrationDispatchAgentNodeInput {
  return {
    nodeRunId: NODE_RUN_ID,
    runId: RUN_ID,
    nodeId: NODE_ID,
    attempt: 1,
    agentRunId: AGENT_RUN_ID,
    workItemId: "20202020-2020-4020-8020-202020202020",
    employeeId: "10101010-1010-4010-8010-101010101010",
    cloneId: null,
    ownerUserId: null,
    budgetAllocationId: ALLOCATION_ID,
    traceId: TRACE_ID,
    inputSnapshot: { policyVersion: "pv-9" },
    lease: { leaseId: "44444444-4444-4444-4444-444444444444", fencingToken: 7 },
    correlationId: null,
    ...overrides,
  };
}

const ROUTE: OrchestrationNodeRoute = {
  nodeType: "merge_decision",
  config: {},
  nodeKey: "merge-1",
};

const TWO_SUCCESS: BranchSeed[] = [
  {
    nodeRunId: BRANCH_A_ID,
    nodeId: BRANCH_NODE_A,
    state: "succeeded",
    forkBudgetRu: "1.0000",
  },
  {
    nodeRunId: BRANCH_B_ID,
    nodeId: BRANCH_NODE_B,
    state: "succeeded",
    forkBudgetRu: "1.0000",
  },
];

describe("MergeDecisionTransportAdapter · 分支聚合", () => {
  it("fork 子节点优先，且 branch_results 带 fork 预留额与产出", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      forkBranches: [
        { ...TWO_SUCCESS[0], result: { answer: "A" } },
        TWO_SUCCESS[1],
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.merge?.status).toBe("decided");
    const last = h.state.branchPayloads[h.state.branchPayloads.length - 1];
    expect(last).toHaveLength(2);
    expect(last[0]).toMatchObject({
      nodeRunId: BRANCH_A_ID,
      source: "fork",
      state: "succeeded",
      budgetRu: "1.0000",
      result: { answer: "A" },
    });
    // 缺结果的分支不得被凭空补出产出
    expect(last[1].result).toBeNull();
  });

  it("没有 fork 子节点时用入边前驱；未起跑的前驱记 not_started 并让判定停在 pending", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      edgeBranches: [
        { nodeId: BRANCH_NODE_A, nodeRunId: BRANCH_A_ID, state: "succeeded" },
        { nodeId: BRANCH_NODE_B, nodeRunId: null, state: null },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("running");
    expect(h.state.merge?.status).toBe("proposed");
    expect(h.state.checkpoints).toHaveLength(0);
    const last = h.state.branchPayloads[h.state.branchPayloads.length - 1];
    expect(last).toHaveLength(2);
    expect(last[0]).toMatchObject({ source: "edge", state: "succeeded" });
    // 未起跑的前驱：以 node_id 占位，state=not_started
    expect(last[1]).toMatchObject({
      source: "edge",
      state: "not_started",
      nodeRunId: BRANCH_NODE_B,
      result: null,
    });
  });
});

describe("MergeDecisionTransportAdapter · all 策略", () => {
  it("全部分支成功 ⇒ 节点 succeeded + decided 行字段齐备 + node_done + span + 结算 + 释放租约", async () => {
    const h = makeHarness({ joinPolicy: "all", forkBranches: TWO_SUCCESS });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("succeeded");
    // chk_merge_decided_fields：chosen / rationale / decided_by / policy_version 齐备
    expect(h.state.merge).toMatchObject({
      status: "decided",
      chosen: "all",
      decidedBy: "brain",
      policyVersion: "pv-9",
    });
    expect(h.state.merge?.rationale?.length ?? 0).toBeGreaterThan(0);
    expect(h.state.checkpoints).toEqual([{ seq: 1, kind: "node_done" }]);
    expect(h.state.spans.map((s) => s.kind)).toEqual(["join", "node.end"]);
    // 等待型节点：无会话用量事实 ⇒ 0 用量结算、整笔预留归还（裁决 3 口径）。
    expect(h.budget.settle).not.toHaveBeenCalled();
    expect(h.budget.release).toHaveBeenCalledWith(ALLOCATION_ID, "5.0000");
    expect(h.leases.release).toHaveBeenCalledTimes(1);
  });

  it("存在失败分支 ⇒ 节点 failed + decided(chosen=none) + node_failed + 预算释放", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      forkBranches: [
        TWO_SUCCESS[0],
        { nodeRunId: BRANCH_B_ID, nodeId: BRANCH_NODE_B, state: "failed" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("failed");
    expect(h.state.merge).toMatchObject({ status: "decided", chosen: "none" });
    expect(h.state.checkpoints).toEqual([{ seq: 1, kind: "node_failed" }]);
    expect(h.budget.release).toHaveBeenCalledWith(ALLOCATION_ID, "5.0000");
    expect(h.budget.settle).not.toHaveBeenCalled();
  });

  it("分支未齐备 ⇒ 节点保持 running、merge 停在 proposed、零终态写入", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      forkBranches: [
        TWO_SUCCESS[0],
        { nodeRunId: BRANCH_B_ID, state: "running" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("running");
    expect(h.state.merge?.status).toBe("proposed");
    expect(h.state.checkpoints).toHaveLength(0);
    expect(h.state.spans).toHaveLength(0);
    expect(h.budget.settle).not.toHaveBeenCalled();
    expect(h.budget.release).not.toHaveBeenCalled();
  });

  it("非法 join_policy ⇒ ORCH_JOIN_STRATEGY_INVALID 且零写入", async () => {
    const h = makeHarness({ joinPolicy: "last_write_wins" });
    await expect(
      h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_JOIN_STRATEGY_INVALID,
    });
    expect(h.mutations()).toEqual([]);
  });
});

describe("MergeDecisionTransportAdapter · any 策略", () => {
  it("任一分支成功即继续，chosen 指向成功的那个分支", async () => {
    const h = makeHarness({
      joinPolicy: "any",
      forkBranches: [
        { nodeRunId: BRANCH_A_ID, nodeId: BRANCH_NODE_A, state: "failed" },
        { nodeRunId: BRANCH_B_ID, nodeId: BRANCH_NODE_B, state: "succeeded" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("succeeded");
    expect(h.state.merge?.chosen).toBe(BRANCH_B_ID);
  });

  it("全部分支失败 ⇒ 节点 failed", async () => {
    const h = makeHarness({
      joinPolicy: "any",
      forkBranches: [
        { nodeRunId: BRANCH_A_ID, nodeId: BRANCH_NODE_A, state: "failed" },
        { nodeRunId: BRANCH_B_ID, nodeId: BRANCH_NODE_B, state: "failed" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("failed");
    expect(h.state.merge?.chosen).toBe("none");
  });
});

describe("MergeDecisionTransportAdapter · brain 策略 fail-closed", () => {
  it("端口缺席（未注册 adapter）⇒ 节点 escalated + sla_at，绝不 succeeded/applied", async () => {
    const h = makeHarness({
      joinPolicy: "brain",
      forkBranches: TWO_SUCCESS,
      brain: null,
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("escalated");
    expect(h.state.merge?.status).toBe("proposed");
    expect(h.state.merge?.chosen).toBeNull();
    // chk_orch_node_run_sla：blocked/escalated 必须带 sla_at
    expect(h.state.merge?.slaAt).toBeInstanceOf(Date);
    expect(h.state.checkpoints).toEqual([{ seq: 1, kind: "await_approval" }]);
    expect(h.state.spans.map((s) => s.kind)).toEqual(["decision", "join"]);
    expect(h.budget.settle).not.toHaveBeenCalled();
  });

  it("端口返回 null（红档/异常）⇒ 同样升级人工", async () => {
    const brain: OrchestrationBrainDecisionPort = {
      decide: jest.fn(async () => null),
    };
    const h = makeHarness({
      joinPolicy: "brain",
      forkBranches: TWO_SUCCESS,
      brain,
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("escalated");
    expect(h.state.merge?.status).toBe("proposed");
  });

  it("端口抛错也判 fail-closed（不把异常当通过）", async () => {
    const brain: OrchestrationBrainDecisionPort = {
      decide: jest.fn(async () => {
        throw new Error("ai timeout");
      }),
    };
    const h = makeHarness({
      joinPolicy: "brain",
      forkBranches: TWO_SUCCESS,
      brain,
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("escalated");
  });

  it("needsHuman=true ⇒ 人工态，不写 chosen/decided_by（不自动 applied）", async () => {
    const brain: OrchestrationBrainDecisionPort = {
      decide: jest.fn(async () => ({
        decisionId: "22222222-2222-4222-8222-222222222222",
        chosen: BRANCH_A_ID,
        rationale: "红档需人工",
        needsHuman: true,
        slaAt: new Date(Date.now() + 60_000),
      })),
    };
    const h = makeHarness({
      joinPolicy: "brain",
      forkBranches: TWO_SUCCESS,
      brain,
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("escalated");
    expect(h.state.merge).toMatchObject({ status: "proposed", chosen: null });
    expect(h.state.merge?.decisionId).toBe(
      "22222222-2222-4222-8222-222222222222",
    );
    expect(h.budget.settle).not.toHaveBeenCalled();
  });

  it("端口给出结论 ⇒ 节点 succeeded，chosen/decisionId 落库", async () => {
    const brain: OrchestrationBrainDecisionPort = {
      decide: jest.fn(async () => ({
        decisionId: "33333333-3333-4333-8333-333333333333",
        chosen: BRANCH_B_ID,
        rationale: "分支 B 覆盖更全",
        decidedBy: "brain" as const,
      })),
    };
    const h = makeHarness({
      joinPolicy: "brain",
      forkBranches: TWO_SUCCESS,
      brain,
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("succeeded");
    expect(h.state.merge).toMatchObject({
      status: "decided",
      chosen: BRANCH_B_ID,
      decisionId: "33333333-3333-4333-8333-333333333333",
    });
  });

  it("分支未齐备时不问端口（pending，零 AI 调用）", async () => {
    const decide = jest.fn(async () => null);
    const h = makeHarness({
      joinPolicy: "brain",
      forkBranches: [
        TWO_SUCCESS[0],
        { nodeRunId: BRANCH_B_ID, state: "running" },
      ],
      brain: { decide },
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(decide).not.toHaveBeenCalled();
    expect(h.state.nodeRun.state).toBe("running");
  });
});

describe("MergeDecisionTransportAdapter · 幂等与失败面", () => {
  it("重复 dispatch：不新增 merge 行、不重复结算（第二次因节点已终态早退）", async () => {
    const h = makeHarness({ joinPolicy: "all", forkBranches: TWO_SUCCESS });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);
    const firstMergeId = h.state.merge?.id;
    const checkpointCount = h.state.checkpoints.length;

    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.mergeInserts).toBe(1);
    expect(h.state.merge?.id).toBe(firstMergeId);
    expect(h.state.checkpoints).toHaveLength(checkpointCount);
    expect(h.budget.release).toHaveBeenCalledTimes(1);
  });

  it("已存在 decided 行 ⇒ 复用既有裁决（不调端口、不覆盖 chosen）", async () => {
    const decide = jest.fn(async () => null);
    const h = makeHarness({
      joinPolicy: "brain",
      forkBranches: TWO_SUCCESS,
      brain: { decide },
      existingMerge: {
        status: "decided",
        chosen: BRANCH_A_ID,
        rationale: "既有裁决",
        decidedBy: "human" as const,
        policyVersion: "pv-7",
      },
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(decide).not.toHaveBeenCalled();
    expect(h.state.nodeRun.state).toBe("succeeded");
    expect(h.state.merge?.chosen).toBe(BRANCH_A_ID);
    expect(h.state.mergeInserts).toBe(0);
  });

  it("已存在 proposed 行 ⇒ 同一行被刷新，不新增", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      forkBranches: TWO_SUCCESS,
      existingMerge: { status: "proposed" },
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.mergeInserts).toBe(0);
    expect(h.state.merge?.status).toBe("decided");
  });

  it("旧 fencing token ⇒ 409 ORCH_CHECKPOINT_FENCED 且零写入", async () => {
    const h = makeHarness({ joinPolicy: "all", forkBranches: TWO_SUCCESS });
    await expect(
      h.adapter.dispatchMergeDecisionNode(
        portInput({
          lease: {
            leaseId: "44444444-4444-4444-4444-444444444444",
            fencingToken: 6,
          },
        }),
        ROUTE,
      ),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });
    expect(h.state.nodeRun.state).toBe("running");
    expect(h.mutations()).toEqual([]);
  });

  it("租约缺失同样 409（没有 fencing 事实不允许改终态）", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      forkBranches: TWO_SUCCESS,
      leaseToken: null,
    });
    await expect(
      h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });
    expect(h.mutations()).toEqual([]);
  });

  it("attempt 不匹配 ⇒ ORCH_NODE_NOT_RUNNABLE 且零写入", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      attempt: 2,
      forkBranches: TWO_SUCCESS,
    });
    await expect(
      h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });
    expect(h.mutations()).toEqual([]);
  });

  it("DB CHECK 违反（23514）原样抛出，节点停在 running", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      forkBranches: TWO_SUCCESS,
      checkViolation: true,
    });
    await expect(
      h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE),
    ).rejects.toMatchObject({ code: "23514" });
    expect(h.state.nodeRun.state).toBe("running");
    expect(h.state.checkpoints).toHaveLength(0);
    expect(h.budget.settle).not.toHaveBeenCalled();
  });

  it("非 running 节点（已 escalated）⇒ 零写入早退，不抢判定", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      nodeRunState: "escalated",
      forkBranches: TWO_SUCCESS,
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);
    expect(h.mutations()).toEqual([]);
    // 一行 merge_decision 都没建（零新增即可见地表明「没抢判定」）
    expect(h.state.merge).toBeNull();
  });

  it("节点类型不是 merge_decision ⇒ ORCH_NODE_NOT_RUNNABLE 且不查库", async () => {
    const h = makeHarness({});
    await expect(
      h.adapter.dispatchMergeDecisionNode(portInput(), {
        ...ROUTE,
        nodeType: "script",
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });
    expect(h.state.writes).toEqual([]);
  });
});

/**
 * 等待期：merge 节点**没有会话载体**（等分支/等 brain），所以既不能被
 * reconciler 的「未绑定会话超宽限」判死（那是 lead 的 SELECT_RUNNING_NODES_SQL
 * 排除集问题，已在汇报里提请），也不能自己无限挂着——本适配器按 `sla_at`
 * 自己收口到 `escalated`。
 */
describe("MergeDecisionTransportAdapter · 等待期与超时收口", () => {
  it("分支未齐备且未配 sla_at ⇒ 保持 running，并补写 started_at+窗口 的到期时刻", async () => {
    const startedAt = new Date(Date.now() - 60_000);
    const h = makeHarness({
      joinPolicy: "all",
      startedAt,
      forkBranches: [
        TWO_SUCCESS[0],
        { nodeRunId: BRANCH_B_ID, state: "running" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("running");
    expect(h.state.merge?.status).toBe("proposed");
    expect(h.state.checkpoints).toHaveLength(0);
    // 到期时刻被补进节点行：sla_at 由 SLA sweep 与本地判定共用
    expect(h.state.nodeRun.slaAt).toBeInstanceOf(Date);
    const waitMs =
      (h.state.nodeRun.slaAt as Date).getTime() - startedAt.getTime();
    expect(waitMs).toBe(30 * 60 * 1000);
  });

  it("既有 sla_at 未到 ⇒ 不改写（迁移/start 写下的事实不能被重新派发冲掉）", async () => {
    const slaAt = new Date(Date.now() + 10 * 60_000);
    const h = makeHarness({
      joinPolicy: "all",
      slaAt,
      forkBranches: [
        TWO_SUCCESS[0],
        { nodeRunId: BRANCH_B_ID, state: "running" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("running");
    expect(h.state.nodeRun.slaAt).toBe(slaAt);
  });

  it("sla_at 已过 ⇒ 自己升级 escalated + await_approval 检查点，merge 留在 proposed", async () => {
    const slaAt = new Date(Date.now() - 60_000);
    const h = makeHarness({
      joinPolicy: "all",
      slaAt,
      forkBranches: [
        TWO_SUCCESS[0],
        { nodeRunId: BRANCH_B_ID, state: "running" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("escalated");
    expect(h.state.nodeRun.slaAt).toBe(slaAt);
    expect(h.state.merge).toMatchObject({ status: "proposed", chosen: null });
    expect(h.state.merge?.rationale).toContain("等待窗口已到期");
    expect(h.state.checkpoints).toEqual([{ seq: 1, kind: "await_approval" }]);
    // 超时升级不结算、不释放（等人工接手）
    expect(h.budget.settle).not.toHaveBeenCalled();
    expect(h.budget.release).not.toHaveBeenCalled();
    expect(h.leases.release).not.toHaveBeenCalled();
  });

  it("brain 等裁决同样受窗口约束（端口未被调用、窗口到期即升级）", async () => {
    const decide = jest.fn(async () => null);
    const h = makeHarness({
      joinPolicy: "brain",
      slaAt: new Date(Date.now() - 1_000),
      forkBranches: [
        TWO_SUCCESS[0],
        { nodeRunId: BRANCH_B_ID, state: "running" },
      ],
      brain: { decide },
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("escalated");
    expect(h.state.merge?.status).toBe("proposed");
    // 分支未齐备且窗口已过 ⇒ 直接人工，不再空等也不消费 AI 往返
    expect(decide).not.toHaveBeenCalled();
  });
});

/**
 * 短路取消：裁决一旦成立（any 有成功分支 / all 有失败分支 / brain 给出结论），
 * 其余仍在 `running`/`queued` 的 fork 子分支就没有产出价值——不收敛它们，它们
 * 会继续烧预算、占租约直到自己跑完或 SLA 到期。
 *
 * 三条边界逐条钉住：已终态不动、`escalated`/`blocked` 不动、重复裁决零新增。
 * 真 PG 上的取消列、预算归还、租约释放由 `test/orchestration-merge-node.e2e-spec.ts`
 * 覆盖（本套件是内存替身，只证明分支逻辑成立）。
 */
describe("MergeDecisionTransportAdapter · 在途兄弟分支短路取消", () => {
  it("any 有成功分支 ⇒ 其余 running/queued 分支收敛 cancelled，并释放各自的预算与租约", async () => {
    const h = makeHarness({
      joinPolicy: "any",
      forkBranches: [
        { ...TWO_SUCCESS[0] },
        {
          nodeRunId: BRANCH_B_ID,
          nodeId: BRANCH_NODE_B,
          state: "running",
          forkBudgetRu: "1.0000",
          allocationId: BRANCH_ALLOCATION_ID,
        },
        { nodeRunId: BRANCH_QUEUED_ID, nodeId: BRANCH_NODE_A, state: "queued" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("succeeded");
    expect(h.state.merge?.chosen).toBe(BRANCH_A_ID);
    // 两个在途分支被条件写收敛；成功分支不在其中（不会被二次改写）
    expect(h.state.cancelledBranches).toEqual([BRANCH_B_ID, BRANCH_QUEUED_ID]);
    expect(h.state.cancelledAgentRuns).toEqual([BRANCH_B_ID, BRANCH_QUEUED_ID]);
    // 归因落在分支自己的 node.end span（不伪造检查点：chk_checkpoint_kind 没有
    // 「被上游取消」这一类）
    expect(
      h.state.spans.filter((span) =>
        span.spanId.startsWith(`node.end:${BRANCH_B_ID}`),
      ),
    ).toEqual([
      expect.objectContaining({
        kind: "node.end",
        payload: expect.objectContaining({
          state: "cancelled",
          reason: "cancelled_by_merge_shortcircuit",
        }),
      }),
    ]);
    // join span 同时记下「谁赢、谁被收口」，一次裁决两个面在同一条 trace 上对上
    expect(
      h.state.spans.find((span) => span.kind === "join")?.payload,
    ).toMatchObject({
      chosen: BRANCH_A_ID,
      cancelledBranches: [BRANCH_B_ID, BRANCH_QUEUED_ID],
    });
    // 预算：merge 节点 0 用量整笔归还 + 分支自己的 fork 切片退回（无分配的 queued 分支不查）
    expect(h.budget.settle).not.toHaveBeenCalled();
    expect(h.budget.release).toHaveBeenCalledWith(ALLOCATION_ID, "5.0000");
    expect(h.budget.release).toHaveBeenCalledWith(
      BRANCH_ALLOCATION_ID,
      "1.0000",
      expect.anything(),
    );
    // 租约：merge 自己一条 + 每个被取消分支各一条
    expect(h.leases.release).toHaveBeenCalledTimes(3);
  });

  it("all 某分支已失败 ⇒ 立即 failed 短路，并取消仍在 running 的兄弟分支", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      forkBranches: [
        {
          nodeRunId: BRANCH_A_ID,
          nodeId: BRANCH_NODE_A,
          state: "failed",
          result: { error: "boom" },
        },
        {
          nodeRunId: BRANCH_B_ID,
          nodeId: BRANCH_NODE_B,
          state: "running",
          forkBudgetRu: "1.0000",
          allocationId: BRANCH_ALLOCATION_ID,
        },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("failed");
    expect(h.state.merge).toMatchObject({ status: "decided", chosen: "none" });
    expect(h.state.checkpoints).toEqual([{ seq: 1, kind: "node_failed" }]);
    expect(h.state.cancelledBranches).toEqual([BRANCH_B_ID]);
    // merge 节点退回全额预留 + 分支退回自己的切片
    expect(h.budget.release).toHaveBeenCalledWith(ALLOCATION_ID, "5.0000");
    expect(h.budget.release).toHaveBeenCalledWith(
      BRANCH_ALLOCATION_ID,
      "1.0000",
      expect.anything(),
    );
  });

  it("已终态分支一格不动（succeeded/failed/cancelled/taken_over 都不被改写）", async () => {
    const h = makeHarness({
      joinPolicy: "any",
      forkBranches: [
        { ...TWO_SUCCESS[0] },
        { nodeRunId: BRANCH_B_ID, state: "failed" },
        { nodeRunId: BRANCH_CANCELLED_ID, state: "cancelled" },
        { nodeRunId: BRANCH_TAKEN_OVER_ID, state: "taken_over" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("succeeded");
    expect(h.state.cancelledBranches).toEqual([]);
    expect(h.state.cancelledAgentRuns).toEqual([]);
    // 只有 merge 节点自己的 join/node.end，没有分支归因 span
    expect(h.state.spans.map((span) => span.kind)).toEqual([
      "join",
      "node.end",
    ]);
    // merge 节点自己整笔归还；终态分支一格不动。
    expect(h.budget.release).toHaveBeenCalledWith(ALLOCATION_ID, "5.0000");
    expect(h.budget.settle).not.toHaveBeenCalled();
    // 只有 merge 节点自己那条租约被释放
    expect(h.leases.release).toHaveBeenCalledTimes(1);
  });

  it("escalated / blocked 分支不被自动取消（人工介入中的「等」不能变成「已取消」）", async () => {
    const h = makeHarness({
      joinPolicy: "any",
      forkBranches: [
        { ...TWO_SUCCESS[0] },
        { nodeRunId: BRANCH_B_ID, state: "escalated" },
        { nodeRunId: BRANCH_QUEUED_ID, state: "blocked" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.nodeRun.state).toBe("succeeded");
    // 自动取消会把「等人审批」变成「已取消」：审批面凭空少一行、sla_at 的到期
    // 事实也失去意义，所以这两态只能由人工 resume/cancel 收敛。
    expect(h.state.cancelledBranches).toEqual([]);
    expect(h.state.cancelledAgentRuns).toEqual([]);
    // merge 节点自己整笔归还；escalated/blocked 分支不动。
    expect(h.budget.release).toHaveBeenCalledWith(ALLOCATION_ID, "5.0000");
    expect(
      h.state.spans.filter((span) => span.spanId.startsWith("node.end:")),
    ).toHaveLength(1);
  });

  it("重复裁决幂等：第二拍节点已终态早退，取消写入零新增", async () => {
    const h = makeHarness({
      joinPolicy: "any",
      forkBranches: [
        { ...TWO_SUCCESS[0] },
        {
          nodeRunId: BRANCH_B_ID,
          state: "running",
          forkBudgetRu: "1.0000",
          allocationId: BRANCH_ALLOCATION_ID,
        },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);
    expect(h.state.cancelledBranches).toEqual([BRANCH_B_ID]);
    const budgetReleaseCalls = h.budget.release.mock.calls.length;
    const leaseReleaseCalls = h.leases.release.mock.calls.length;

    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.state.cancelledBranches).toEqual([BRANCH_B_ID]);
    expect(h.state.cancelledAgentRuns).toEqual([BRANCH_B_ID]);
    expect(h.budget.release).toHaveBeenCalledTimes(budgetReleaseCalls);
    expect(h.leases.release).toHaveBeenCalledTimes(leaseReleaseCalls);
  });
});

/**
 * W3-7（R39 残余）：merge 裁决事件 `orchestration.merge.decided`。
 * 钉四件：终局 success/failed 各发一次、needs_human 发（带 outcome）、pending 不发、
 * 总线抛错 fail-open 不回滚主流程；重复裁决不重复发。
 */
describe("MergeDecisionTransportAdapter · W3-7 裁决事件", () => {
  it("全部分支成功 ⇒ 发一次 merge.decided（outcome=success，载荷锚点齐全）", async () => {
    const h = makeHarness({ joinPolicy: "all", forkBranches: TWO_SUCCESS });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.eventBus.emit).toHaveBeenCalledTimes(1);
    const [event, payload] = h.eventBus.emit.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(event).toBe(DOMAIN_EVENTS.ORCH_MERGE_DECIDED);
    expect(payload).toMatchObject({
      nodeRunId: NODE_RUN_ID,
      runId: RUN_ID,
      nodeId: NODE_ID,
      policy: "all",
      outcome: "success",
      status: "decided",
      chosen: "all",
      decidedBy: "brain",
      attempt: 1,
      decidedAt: expect.any(String),
    });
    expect(payload.mergeDecisionId).toBe(h.state.merge?.id);
    expect(typeof payload.reason).toBe("string");
  });

  it("存在失败分支 ⇒ 发一次 outcome=failed（chosen=none）", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      forkBranches: [
        TWO_SUCCESS[0],
        { nodeRunId: BRANCH_B_ID, nodeId: BRANCH_NODE_B, state: "failed" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.eventBus.emit).toHaveBeenCalledTimes(1);
    const [event, payload] = h.eventBus.emit.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(event).toBe(DOMAIN_EVENTS.ORCH_MERGE_DECIDED);
    expect(payload).toMatchObject({
      outcome: "failed",
      status: "decided",
      chosen: "none",
    });
  });

  it("分支未齐备（pending）⇒ 不发 merge.decided", async () => {
    const h = makeHarness({
      joinPolicy: "all",
      forkBranches: [
        TWO_SUCCESS[0],
        { nodeRunId: BRANCH_B_ID, state: "running" },
      ],
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.eventBus.emit).not.toHaveBeenCalled();
  });

  it("needs_human ⇒ 发一次 outcome=needs_human（status=proposed，chosen/decidedBy=null）", async () => {
    const brain: OrchestrationBrainDecisionPort = {
      decide: jest.fn(async () => ({
        decisionId: "22222222-2222-4222-8222-222222222222",
        chosen: BRANCH_A_ID,
        rationale: "红档需人工",
        needsHuman: true,
        slaAt: new Date(Date.now() + 60_000),
      })),
    };
    const h = makeHarness({
      joinPolicy: "brain",
      forkBranches: TWO_SUCCESS,
      brain,
    });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.eventBus.emit).toHaveBeenCalledTimes(1);
    const [event, payload] = h.eventBus.emit.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(event).toBe(DOMAIN_EVENTS.ORCH_MERGE_DECIDED);
    expect(payload).toMatchObject({
      outcome: "needs_human",
      status: "proposed",
      chosen: null,
      decidedBy: null,
      decisionId: "22222222-2222-4222-8222-222222222222",
    });
  });

  it("总线 emit 抛错 ⇒ 主流程仍成功（fail-open，不回滚终态）", async () => {
    const h = makeHarness({ joinPolicy: "all", forkBranches: TWO_SUCCESS });
    h.eventBus.emit.mockImplementationOnce(() => {
      throw new Error("bus down");
    });
    await expect(
      h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE),
    ).resolves.toBeUndefined();
    expect(h.state.nodeRun.state).toBe("succeeded");
    expect(h.budget.release).toHaveBeenCalledTimes(1);
  });

  it("重复 dispatch ⇒ 事件只发一次（第二拍终态早退，不重复发）", async () => {
    const h = makeHarness({ joinPolicy: "all", forkBranches: TWO_SUCCESS });
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);
    await h.adapter.dispatchMergeDecisionNode(portInput(), ROUTE);

    expect(h.eventBus.emit).toHaveBeenCalledTimes(1);
  });
});
