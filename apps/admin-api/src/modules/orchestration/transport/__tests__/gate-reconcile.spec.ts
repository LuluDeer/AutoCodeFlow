/**
 * P4-E · 闸门自愈对账（decided-but-running / delivered-but-running）单测。
 *
 * AGENTS §4.4 第 2 级：内存替身只证明**分支逻辑**成立（候选行 → 收口输入构造 →
 * 幂等/让位/fail-safe 分支）；真实条件写、约束、预算与租约收口由
 * `test/orchestration-gate-selfheal.e2e-spec.ts` 的真 PG e2e 覆盖。
 *
 * 这里刻意**不**伪造 SQL：`finalizeNode` 是注入点，替身只回答两条候选集查询
 * （按导出的 SQL 常量严格匹配），从而把「自愈有没有按人工路径的口径收口」变成
 * 可以逐字段断言的入参。
 */
import type { GateFinalizeOutcome } from "../node-gate-support.util";
import {
  GATE_RECONCILE_LIMIT_DEFAULT,
  GATE_RECONCILE_LIMIT_MAX,
  SELECT_DECIDED_HUMAN_APPROVAL_NODES_SQL,
  SELECT_DELIVERED_WAIT_EVENT_NODES_SQL,
  reconcileDecidedGates,
  resolveGateReconcileLimit,
  type DecidedGateNodeRow,
  type DeliveredWaitEventNodeRow,
} from "../gate-reconcile-support.util";

const NODE_RUN = "55555555-5555-5555-5555-555555555555";

interface FakeScan {
  decided?: DecidedGateNodeRow[];
  delivered?: DeliveredWaitEventNodeRow[];
}

function decidedRow(
  overrides: Partial<DecidedGateNodeRow> = {},
): DecidedGateNodeRow {
  return {
    nodeRunId: NODE_RUN,
    attempt: 1,
    budgetAllocationId: null,
    inputSnapshot: {},
    decisionId: "d-1",
    ticketStatus: "decided",
    chosen: "allow",
    rationale: "通用裁决面判的",
    needsHuman: false,
    ...overrides,
  };
}

function deliveredRow(
  overrides: Partial<DeliveredWaitEventNodeRow> = {},
): DeliveredWaitEventNodeRow {
  return {
    nodeRunId: NODE_RUN,
    attempt: 1,
    budgetAllocationId: null,
    inputSnapshot: {},
    result: {
      gate: "wait_event",
      gateDeliveryReceipt: "delivered",
      eventKey: "deploy.done",
      receivedAt: "2030-01-01T00:00:00.000Z",
      eventPayload: { sha: "abc123" },
      attempt: 1,
    },
    ...overrides,
  };
}

function makeDeps(scan: FakeScan = {}) {
  const query = jest.fn(async (sql: string): Promise<unknown> => {
    if (sql === SELECT_DECIDED_HUMAN_APPROVAL_NODES_SQL) {
      return scan.decided ?? [];
    }
    if (sql === SELECT_DELIVERED_WAIT_EVENT_NODES_SQL) {
      return scan.delivered ?? [];
    }
    throw new Error(
      "gate-reconcile 单测只允许两条候选集查询，收到：" +
        sql.replace(/\s+/g, " ").slice(0, 80),
    );
  });
  // `jest.Mock`（而非 jest.fn 的窄类型）：`mock.calls[i][1]` 要能按输入对象断言，
  // 各例又各自改写返回值（settle / release / won:false）。
  const finalizeNode: jest.Mock = jest.fn(
    async (): Promise<GateFinalizeOutcome> => ({
      won: true,
      nodeState: "succeeded",
      checkpointSeq: 2,
      budgetOp: "settle",
      leaseReleased: true,
    }),
  );
  return {
    query,
    finalizeNode,
    deps: {
      dataSource: { query } as never,
      budget: { settle: jest.fn(), release: jest.fn() } as never,
      leases: { release: jest.fn() } as never,
      warn: jest.fn(),
      finalizeNode: finalizeNode as never,
    },
  };
}

describe("reconcileDecidedGates（闸门自愈）", () => {
  it("审批单已 decided 但节点仍 running（allow）⇒ 按人工路径口径收口成 succeeded", async () => {
    const { deps, finalizeNode } = makeDeps({ decided: [decidedRow()] });

    const result = await reconcileDecidedGates(deps);

    expect(finalizeNode).toHaveBeenCalledTimes(1);
    const input = finalizeNode.mock.calls[0][1] as Record<string, unknown>;
    expect(input).toMatchObject({
      nodeRunId: NODE_RUN,
      attempt: 1,
      nodeState: "succeeded",
      errorCode: null,
      reason: "human_approval_reconcile_allow",
    });
    // 收口语义必须与人工处置同形：结果/检查点游标都带 decision 与锚点，
    // 且同一个事务里把单据推到 applied。
    expect(input.result).toMatchObject({
      gate: "human_approval",
      decision: "allow",
      decisionId: "d-1",
      reconciled: true,
    });
    expect(input.cursor).toMatchObject({
      gate: "human_approval",
      decisionId: "d-1",
      approvalKey: "gate:human_approval:" + NODE_RUN + ":1",
      decision: "allow",
    });
    expect(typeof input.afterTerminal).toBe("function");
    expect(result).toMatchObject({
      scanned: 1,
      skipped: 0,
      failed: [],
      healed: [
        {
          nodeRunId: NODE_RUN,
          gate: "human_approval",
          nodeState: "succeeded",
          checkpointSeq: 2,
          budgetOp: "settle",
          leaseReleased: true,
        },
      ],
    });
  });

  it("审批单 decide 成 deny ⇒ failed + ORCH_HUMAN_APPROVAL_DENIED（与人工 deny 相同）", async () => {
    const { deps, finalizeNode } = makeDeps({
      decided: [decidedRow({ chosen: "deny", decisionId: "d-2" })],
    });
    finalizeNode.mockResolvedValue({
      won: true,
      nodeState: "failed",
      checkpointSeq: 3,
      budgetOp: "release",
      leaseReleased: true,
    });

    const result = await reconcileDecidedGates(deps);

    const input = finalizeNode.mock.calls[0][1] as Record<string, unknown>;
    expect(input).toMatchObject({
      nodeState: "failed",
      errorCode: "ORCH_HUMAN_APPROVAL_DENIED",
      reason: "human_approval_reconcile_deny",
    });
    expect((input.result as Record<string, unknown>).errorCode).toBe(
      "ORCH_HUMAN_APPROVAL_DENIED",
    );
    expect(result.healed[0]).toMatchObject({
      nodeState: "failed",
      budgetOp: "release",
    });
  });

  it("审批单仍 proposed（不在候选集）⇒ 零动作", async () => {
    const { deps, finalizeNode } = makeDeps({ decided: [] });

    const result = await reconcileDecidedGates(deps);

    expect(finalizeNode).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      scanned: 0,
      healed: [],
      skipped: 0,
      failed: [],
    });
  });

  it("节点已终态（不在候选集）⇒ 重复扫描零新增", async () => {
    const { deps, finalizeNode } = makeDeps({ decided: [], delivered: [] });

    const first = await reconcileDecidedGates(deps);
    const second = await reconcileDecidedGates(deps);

    for (const pass of [first, second]) {
      expect(pass).toMatchObject({
        scanned: 0,
        healed: [],
        skipped: 0,
        failed: [],
      });
    }
    expect(finalizeNode).not.toHaveBeenCalled();
  });

  it("单条异常不影响其余（失败的进计数与日志，成功照收）", async () => {
    const first = decidedRow({
      nodeRunId: "aaaaaaaa-0000-0000-0000-000000000001",
    });
    const second = decidedRow({
      nodeRunId: "aaaaaaaa-0000-0000-0000-000000000002",
    });
    const { deps, finalizeNode } = makeDeps({ decided: [first, second] });
    finalizeNode
      .mockRejectedValueOnce(new Error("boom: db 连接断了"))
      .mockResolvedValueOnce({
        won: true,
        nodeState: "succeeded",
        checkpointSeq: 4,
        budgetOp: "settle",
        leaseReleased: true,
      });

    const result = await reconcileDecidedGates(deps);

    expect(result.failed).toEqual([
      {
        nodeRunId: first.nodeRunId,
        gate: "human_approval",
        reason: "boom: db 连接断了",
      },
    ]);
    expect(result.healed.map((row) => row.nodeRunId)).toEqual([
      second.nodeRunId,
    ]);
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(String(deps.warn.mock.calls[0][0])).toContain(first.nodeRunId);
  });

  it("条件写 0 行（并发赢家抢先收口）⇒ 计入 skipped，不计 healed", async () => {
    const { deps, finalizeNode } = makeDeps({ decided: [decidedRow()] });
    finalizeNode.mockResolvedValue({
      won: false,
      nodeState: "succeeded",
      checkpointSeq: null,
      budgetOp: null,
      leaseReleased: false,
    });

    const result = await reconcileDecidedGates(deps);

    expect(result).toMatchObject({ scanned: 1, skipped: 1, healed: [] });
  });

  it("wait_event 回执已 delivered ⇒ 收口 succeeded 并保留事件载荷", async () => {
    const { deps, finalizeNode } = makeDeps({ delivered: [deliveredRow()] });

    const result = await reconcileDecidedGates(deps);

    const input = finalizeNode.mock.calls[0][1] as Record<string, unknown>;
    expect(input).toMatchObject({
      nodeRunId: NODE_RUN,
      nodeState: "succeeded",
      errorCode: null,
      reason: "wait_event_reconcile_delivered",
    });
    expect(input.result).toMatchObject({
      gate: "wait_event",
      eventKey: "deploy.done",
      eventPayload: { sha: "abc123" },
      receivedAt: "2030-01-01T00:00:00.000Z",
    });
    expect(input.cursor).toMatchObject({
      gate: "wait_event",
      eventKey: "deploy.done",
      approvalKey: "gate:wait_event:" + NODE_RUN + ":1",
    });
    expect(result.healed[0]).toMatchObject({
      gate: "wait_event",
      nodeState: "succeeded",
    });
  });

  it("候选集查询报错 ⇒ 只记日志，另一条候选集照跑（fail-safe）", async () => {
    const { deps, finalizeNode, query } = makeDeps({
      delivered: [deliveredRow()],
    });
    query.mockImplementation(async (sql: string): Promise<unknown> => {
      if (sql === SELECT_DECIDED_HUMAN_APPROVAL_NODES_SQL) {
        throw new Error("scan failed: timeout");
      }
      if (sql === SELECT_DELIVERED_WAIT_EVENT_NODES_SQL) {
        return [deliveredRow()];
      }
      throw new Error("unexpected sql");
    });

    const result = await reconcileDecidedGates(deps);

    expect(finalizeNode).toHaveBeenCalledTimes(1);
    expect(result.healed).toHaveLength(1);
    expect(result.failed).toEqual([]);
    expect(
      deps.warn.mock.calls.map((call) => String(call[0])).join("\n"),
    ).toContain("gate self-heal scan failed (human_approval)");
  });

  it("扫描上限有界（默认值与硬上限）", () => {
    expect(resolveGateReconcileLimit({})).toBe(GATE_RECONCILE_LIMIT_DEFAULT);
    expect(resolveGateReconcileLimit({ limit: 0 })).toBe(
      GATE_RECONCILE_LIMIT_DEFAULT,
    );
    expect(resolveGateReconcileLimit({ limit: 7 })).toBe(7);
    expect(resolveGateReconcileLimit({ limit: 10_000 })).toBe(
      GATE_RECONCILE_LIMIT_MAX,
    );
  });
});
