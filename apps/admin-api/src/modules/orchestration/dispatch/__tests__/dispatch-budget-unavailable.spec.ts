import { Logger } from "@nestjs/common";

import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import {
  BUDGET_UNAVAILABLE_REASONS,
  MARK_BUDGET_DEFERRAL_SQL,
} from "../budget-unavailable.util";
import type { NodeStartHandle, StartNodeRunDto } from "../dto/dispatch.dto";
import { OrchestrationDispatchService } from "../orchestration-dispatch.service";
import {
  SELECT_DISPATCH_CANDIDATES_SQL,
  type DispatchCandidateRow,
} from "../orchestration-dispatch.util";

/**
 * P0-2 · dispatch worker 的「预算不可用」收口单测（AGENTS §4.4 第 2 级：假 repo）。
 *
 * 断言的是**条件写**与**幂等**，不是日志文案：
 *   · 暂时态：state 不动，只写 result.dispatch.budget 退避标记（重复扫到只写一次）；
 *   · 终态：queued → blocked + sla_at + 一条 decision span（重复扫到不再写第二条）；
 *   · 收口写自身失败不误判终态，批次继续。
 * 真实 PG 的约束（chk_orch_node_run_sla、唯一索引）由 real-pg spec 覆盖。
 */

const RUN = "11111111-1111-4111-8111-111111111111";
const NODE_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ALLOCATION = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const NODE_A = "22222222-2222-4222-8222-222222222222";
const NODE_B = "33333333-3333-4333-8333-333333333333";
const WORK_ITEM = "88888888-8888-4888-8888-888888888888";
const EMPLOYEE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NOW = new Date("2026-12-26T00:00:00.000Z");
const BLOCK_SLA_MS = 30 * 60 * 1000;

function candidate(
  overrides: Partial<DispatchCandidateRow> = {},
): DispatchCandidateRow {
  return {
    nodeRunId: NODE_A,
    runId: RUN,
    nodeId: NODE_ID,
    attempt: 1,
    state: "queued",
    assignedEmployeeId: EMPLOYEE,
    assignedCloneId: null,
    ownerUserId: 991,
    inputSnapshot: { workItemId: WORK_ITEM },
    budgetAllocationId: ALLOCATION,
    dedupeKey: "n-a",
    rootWorkItemId: WORK_ITEM,
    runState: "running",
    traceId: "trace-" + RUN,
    nodeConfig: { employeeId: EMPLOYEE, policyVersion: "p4b-1" },
    hasIncomingEdge: false,
    ...overrides,
  };
}

function handleFor(nodeRunId: string, dto: StartNodeRunDto): NodeStartHandle {
  return {
    nodeRunId,
    runId: RUN,
    attempt: 1,
    state: "running",
    resourceKey: "node:" + nodeRunId,
    leaseId: "lease-1",
    fencingToken: 7,
    traceId: "trace-" + RUN,
    actor: {},
    agentRunId: "agent-" + nodeRunId,
    spanId: "node.start:" + nodeRunId + ":1",
    workItemId: dto.workItemId,
    employeeId: dto.employeeId ?? EMPLOYEE,
    cloneId: null,
    inputSnapshot: dto.inputSnapshot ?? {},
    correlationId: null,
    idempotent: false,
  };
}

const startBudget = async (nodeRunId: string): Promise<NodeStartHandle> => {
  throw new AppError(ErrorCode.ORCH_BUDGET_REQUIRED, { nodeRunId });
};

interface FakeStore {
  candidates: DispatchCandidateRow[];
  /** 探针返回的 reserved 原文；undefined = allocation 行不存在。 */
  reserved?: string;
  probeFails?: boolean;
  storedDeferCount: number;
  blocked: boolean;
  deferWrites: Array<{
    nodeRunId: string;
    patch: Record<string, unknown>;
    count: number;
  }>;
  blockWrites: Array<{
    nodeRunId: string;
    slaAt: string;
    patch: Record<string, unknown>;
  }>;
  spans: Array<{ sql: string; params: unknown[] }>;
  candidateSql: string[];
}

function fakeStore(overrides: Partial<FakeStore> = {}): FakeStore {
  return {
    candidates: [],
    storedDeferCount: 0,
    blocked: false,
    deferWrites: [],
    blockWrites: [],
    spans: [],
    candidateSql: [],
    ...overrides,
  };
}

function makeService(
  store: FakeStore,
  start: (
    nodeRunId: string,
    dto: StartNodeRunDto,
  ) => Promise<NodeStartHandle> = async (nodeRunId, dto) =>
    handleFor(nodeRunId, dto),
) {
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('AS "reserved"')) {
      if (store.probeFails) throw new Error("probe boom");
      return store.reserved === undefined ? [] : [{ reserved: store.reserved }];
    }
    if (sql === MARK_BUDGET_DEFERRAL_SQL) {
      const count = Number(params[2]);
      // 条件写的内存替身：deferCount 单调，重复扫到命中 0 行。
      if (count <= store.storedDeferCount) return [];
      store.storedDeferCount = count;
      store.deferWrites.push({
        nodeRunId: String(params[0]),
        patch: JSON.parse(String(params[1])) as Record<string, unknown>,
        count,
      });
      return [{ id: params[0] }];
    }
    if (sql === SELECT_DISPATCH_CANDIDATES_SQL) {
      store.candidateSql.push(sql);
      return store.candidates;
    }
    return [];
  });
  const managerQuery = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("SET \"state\" = 'blocked'")) {
      // state 谓词的替身：已经 blocked 就命中 0 行。
      if (store.blocked) return [];
      store.blocked = true;
      store.blockWrites.push({
        nodeRunId: String(params[0]),
        slaAt: String(params[1]),
        patch: JSON.parse(String(params[2])) as Record<string, unknown>,
      });
      return [{ id: params[0] }];
    }
    if (sql.includes("orchestration_trace_span")) {
      store.spans.push({ sql, params });
      return [];
    }
    throw new Error("unexpected manager SQL: " + sql.slice(0, 48));
  });
  const dataSource = {
    query,
    transaction: (fn: (manager: unknown) => Promise<unknown>) =>
      fn({ query: managerQuery }),
  };
  const runtime = { start: jest.fn(start) };
  const service = new OrchestrationDispatchService(
    dataSource as never,
    runtime as never,
  );
  return { service, runtime, query, managerQuery };
}

describe("OrchestrationDispatchService · 预算不可用的收口", () => {
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => undefined);
    warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it("情形 a（还没预留）：不改 state，只写退避标记，并留一条带 nodeRunId/runId/reason 的日志", async () => {
    const store = fakeStore({
      candidates: [candidate({ budgetAllocationId: null })],
    });
    const { service, runtime } = makeService(store, startBudget);

    const result = await service.dispatchQueued(NOW);

    expect(runtime.start).toHaveBeenCalledTimes(1);
    expect(result.skipped).toEqual([
      { nodeRunId: NODE_A, reason: "budget_required" },
    ]);
    // 暂时态绝不动状态、绝不写 trace。
    expect(store.blockWrites).toEqual([]);
    expect(store.spans).toEqual([]);
    expect(store.deferWrites).toHaveLength(1);
    expect(store.deferWrites[0].patch).toMatchObject({
      reason: BUDGET_UNAVAILABLE_REASONS.reservationPending,
      needsHuman: false,
      deferCount: 1,
      deferredSince: NOW.toISOString(),
    });
    expect(Number(store.deferWrites[0].patch.nextEligibleAtMs)).toBe(
      NOW.getTime() + 30_000,
    );
    expect(logSpy).toHaveBeenCalledTimes(1);
    const logged = String(logSpy.mock.calls[0][0]);
    expect(logged).toContain(NODE_A);
    expect(logged).toContain(RUN);
    expect(logged).toContain(BUDGET_UNAVAILABLE_REASONS.reservationPending);
    // 「不再占队首」的判据就在候选 SQL 里。
    expect(store.candidateSql[0]).toContain("nextEligibleAtMs");
  });

  it("幂等（暂时态）：同一 node_run 同一拍被扫两次，退避标记只写一次、日志只记一条", async () => {
    const store = fakeStore({
      candidates: [candidate({ budgetAllocationId: null })],
    });
    const { service, runtime } = makeService(store, startBudget);

    await service.dispatchQueued(NOW);
    const second = await service.dispatchQueued(NOW);

    expect(second.skipped).toEqual([
      { nodeRunId: NODE_A, reason: "budget_required" },
    ]);
    expect(runtime.start).toHaveBeenCalledTimes(2);
    expect(store.deferWrites).toHaveLength(1);
    expect(logSpy).toHaveBeenCalledTimes(1);
  });

  it("情形 b（reserved = 0）：条件写 queued → blocked + sla_at，并写一条 decision span", async () => {
    const store = fakeStore({
      candidates: [candidate()],
      reserved: "0.0000",
    });
    const { service } = makeService(store, startBudget);

    const result = await service.dispatchQueued(NOW);

    expect(result.skipped).toEqual([
      { nodeRunId: NODE_A, reason: BUDGET_UNAVAILABLE_REASONS.exhausted },
    ]);
    expect(store.deferWrites).toEqual([]);
    expect(store.blockWrites).toHaveLength(1);
    expect(store.blockWrites[0].nodeRunId).toBe(NODE_A);
    // blocked 必带期限（DDL chk_orch_node_run_sla）；节点没配 sla_ms 就用 30 分钟兜底。
    expect(store.blockWrites[0].slaAt).toBe(
      new Date(NOW.getTime() + BLOCK_SLA_MS).toISOString(),
    );
    expect(store.blockWrites[0].patch).toMatchObject({
      reason: "budget_exhausted",
      needsHuman: true,
      slaAt: new Date(NOW.getTime() + BLOCK_SLA_MS).toISOString(),
    });
    expect(store.spans).toHaveLength(1);
    const span = store.spans[0];
    expect(String(span.params[2])).toMatch(/^decision:/);
    expect(span.params[15]).toBe("decision");
    expect(JSON.parse(String(span.params[16]))).toMatchObject({
      event: "node.budget_unavailable",
      reason: "budget_exhausted",
      needsHuman: true,
      budgetAllocationId: ALLOCATION,
    });
  });

  it("幂等（终态）：重复扫到命中 0 行 ⇒ 不再改状态、不再写第二条 trace", async () => {
    const store = fakeStore({
      candidates: [candidate()],
      reserved: "0.0000",
    });
    const { service } = makeService(store, startBudget);

    await service.dispatchQueued(NOW);
    const second = await service.dispatchQueued(NOW);

    expect(second.skipped).toEqual([
      { nodeRunId: NODE_A, reason: BUDGET_UNAVAILABLE_REASONS.exhausted },
    ]);
    expect(store.blockWrites).toHaveLength(1);
    expect(store.spans).toHaveLength(1);
  });

  it("情形 b（allocation 行不存在）：终态 budget_allocation_missing", async () => {
    const store = fakeStore({ candidates: [candidate()] });
    const { service } = makeService(store, startBudget);

    const result = await service.dispatchQueued(NOW);

    expect(result.skipped).toEqual([
      {
        nodeRunId: NODE_A,
        reason: BUDGET_UNAVAILABLE_REASONS.allocationMissing,
      },
    ]);
    expect(store.blockWrites).toHaveLength(1);
    expect(store.spans).toHaveLength(1);
  });

  it("暂时态用尽有界重试：退化成终态 budget_reservation_timeout 而不是继续沉默", async () => {
    const store = fakeStore({
      candidates: [
        candidate({
          budgetAllocationId: null,
          result: {
            dispatch: {
              budget: {
                deferCount: 8,
                deferredSince: NOW.toISOString(),
                nextEligibleAtMs: NOW.getTime() - 1,
              },
            },
          },
        }),
      ],
    });
    const { service } = makeService(store, startBudget);

    const result = await service.dispatchQueued(NOW);

    expect(result.skipped).toEqual([
      {
        nodeRunId: NODE_A,
        reason: BUDGET_UNAVAILABLE_REASONS.reservationTimeout,
      },
    ]);
    expect(store.deferWrites).toEqual([]);
    expect(store.blockWrites).toHaveLength(1);
    expect(store.spans).toHaveLength(1);
  });

  it("节点 config 的 slaMs 优先作为 blocked 期限来源", async () => {
    const store = fakeStore({
      candidates: [
        candidate({ nodeConfig: { employeeId: EMPLOYEE, slaMs: 60_000 } }),
      ],
      reserved: "0",
    });
    const { service } = makeService(store, startBudget);

    await service.dispatchQueued(NOW);

    expect(store.blockWrites[0].slaAt).toBe(
      new Date(NOW.getTime() + 60_000).toISOString(),
    );
    expect(JSON.parse(String(store.spans[0].params[16]))).toMatchObject({
      deadlineSource: "config",
    });
  });

  it("节点定义声明 sla_ms：blocked 期限用它，而不是兜底 30 分钟", async () => {
    const store = fakeStore({
      candidates: [candidate({ nodeSlaMs: 90_000 })],
      reserved: "0.0000",
    });
    const { service } = makeService(store, startBudget);

    await service.dispatchQueued(NOW);

    expect(store.blockWrites[0].slaAt).toBe(
      new Date(NOW.getTime() + 90_000).toISOString(),
    );
    expect(JSON.parse(String(store.spans[0].params[16]))).toMatchObject({
      deadlineSource: "node_sla_ms",
    });
  });

  it("run 没有 trace_id：仍然落 blocked 终态，只是不写 span（不抛）", async () => {
    const store = fakeStore({
      candidates: [candidate({ traceId: null })],
      reserved: "0.0000",
    });
    const { service } = makeService(store, startBudget);

    const result = await service.dispatchQueued(NOW);

    expect(result.skipped).toEqual([
      { nodeRunId: NODE_A, reason: BUDGET_UNAVAILABLE_REASONS.exhausted },
    ]);
    expect(store.blockWrites).toHaveLength(1);
    expect(store.spans).toEqual([]);
  });

  it("收口写自身失败：不误判终态、批次继续（skipped 保持 budget_required）", async () => {
    const start = async (
      nodeRunId: string,
      dto: StartNodeRunDto,
    ): Promise<NodeStartHandle> => {
      if (nodeRunId === NODE_A) {
        throw new AppError(ErrorCode.ORCH_BUDGET_REQUIRED, { nodeRunId });
      }
      return handleFor(nodeRunId, dto);
    };
    const store = fakeStore({
      candidates: [
        candidate(),
        candidate({ nodeRunId: NODE_B, dedupeKey: "n-b" }),
      ],
      probeFails: true,
    });
    const { service } = makeService(store, start);

    const result = await service.dispatchQueued(NOW);

    expect(result.started).toHaveLength(1);
    expect(result.started[0].nodeRunId).toBe(NODE_B);
    expect(result.skipped).toEqual([
      { nodeRunId: NODE_A, reason: "budget_required" },
    ]);
    expect(store.deferWrites).toEqual([]);
    expect(store.blockWrites).toEqual([]);
    expect(warnSpy).toHaveBeenCalled();
  });
});
