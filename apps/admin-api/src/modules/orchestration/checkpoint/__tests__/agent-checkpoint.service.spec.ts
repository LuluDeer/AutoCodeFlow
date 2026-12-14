import {
  AgentCheckpointService,
  RecoverCheckpointResult,
} from "../agent-checkpoint.service";

/** P4-B 检查点服务分支单测（第 2 级：内存替身）。真 PG 语义由 real-pg spec 覆盖。 */

const NODE = "11111111-1111-1111-1111-111111111111";
const RUN = "22222222-2222-2222-2222-222222222222";
const BUDGET = "44444444-4444-4444-4444-444444444444";
const TOKEN = "7";

interface CheckpointRow {
  id: string;
  run_id: string;
  node_run_id: string;
  seq: number;
  attempt: number;
  kind: string;
  cursor: Record<string, unknown>;
  event_seq: number | null;
  lease_fencing_token: string | null;
  budget_reserved_ru: string | null;
  created_at: Date;
}

function checkpointRow(overrides: Partial<CheckpointRow> = {}): CheckpointRow {
  return {
    id: "cp-1",
    run_id: RUN,
    node_run_id: NODE,
    seq: 1,
    attempt: 1,
    kind: "after_tool",
    cursor: { messageIds: ["m1"], eventSeq: 1 },
    event_seq: 1,
    lease_fencing_token: TOKEN,
    budget_reserved_ru: "5.0000",
    created_at: new Date("2026-12-14T00:00:00.000Z"),
    ...overrides,
  };
}

function makeHarness(
  options: {
    checkpointSeq?: number;
    seedCheckpoint?: CheckpointRow | null;
    noNodeRun?: boolean;
    noHolder?: boolean;
    noLease?: boolean;
    leaseToken?: string;
    leaseHolder?: string;
    noBudget?: boolean;
    budgetReserved?: string;
    throwOnInsert?: boolean;
  } = {},
) {
  const nodeRun = options.noNodeRun
    ? null
    : {
        id: NODE,
        run_id: RUN,
        node_id: "55555555-5555-5555-5555-555555555555",
        attempt: 1,
        checkpoint_seq: options.checkpointSeq ?? 0,
        budget_allocation_id: BUDGET,
        state: "running",
        sla_at: null as Date | null,
      };
  const checkpoints: CheckpointRow[] = options.seedCheckpoint
    ? [options.seedCheckpoint]
    : [];
  const spans: string[] = [];
  const calls: string[] = [];

  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    calls.push(sql);
    if (sql.includes('UPDATE "orchestration_node_run"')) {
      if (sql.includes('"state"')) {
        if (nodeRun) {
          nodeRun.state = "escalated";
          nodeRun.sla_at = new Date("2026-12-14T12:00:00.000Z");
        }
      } else if (nodeRun) {
        nodeRun.checkpoint_seq = Number(params?.[1]);
      }
      return [];
    }
    if (
      sql.includes('FROM "orchestration_node_run"') &&
      sql.includes("FOR UPDATE")
    ) {
      return nodeRun ? [nodeRun] : [];
    }
    if (sql.includes('SELECT "sla_at"')) {
      return [
        { sla_at: nodeRun?.sla_at ?? new Date("2026-12-14T12:00:00.000Z") },
      ];
    }
    if (sql.includes('SELECT "trace_id"')) return [{ traceId: "trace-1" }];
    if (sql.includes('FROM "agent_run"')) {
      if (options.noHolder) return [];
      return [
        {
          id: RUN,
          node_run_id: NODE,
          attempt: 1,
          idempotency_key: "idem-1",
        },
      ];
    }
    if (sql.includes('MAX("seq")')) {
      return [{ max: Math.max(0, ...checkpoints.map((row) => row.seq)) }];
    }
    if (sql.includes('INSERT INTO "agent_checkpoint"')) {
      if (options.throwOnInsert) throw new Error("injected insert failure");
      const saved = checkpointRow({
        id: String(params?.[0]),
        run_id: String(params?.[1]),
        node_run_id: String(params?.[2]),
        seq: Number(params?.[3]),
        attempt: Number(params?.[4]),
        kind: String(params?.[5]),
        cursor: JSON.parse(String(params?.[6])),
        event_seq: params?.[7] === null ? null : Number(params?.[7]),
        lease_fencing_token: String(params?.[8]),
        budget_reserved_ru: params?.[9] === null ? null : String(params?.[9]),
      });
      checkpoints.push(saved);
      return [saved];
    }
    if (sql.includes('INSERT INTO "orchestration_trace_span"')) {
      spans.push("checkpoint.write");
      return [];
    }
    if (sql.includes('FROM "agent_checkpoint"')) {
      return [...checkpoints].sort((a, b) => b.seq - a.seq).slice(0, 1);
    }
    if (sql.includes('FROM "resource_lease"')) {
      return options.noLease
        ? []
        : [
            {
              id: "lease-1",
              resource_key: String(params?.[0]),
              holder_run_id: options.leaseHolder ?? NODE,
              fencing_token: options.leaseToken ?? TOKEN,
              expires_at: new Date("2099-01-01T00:00:00.000Z"),
            },
          ];
    }
    if (sql.includes('FROM "budget_allocation"')) {
      return options.noBudget
        ? []
        : [{ id: BUDGET, reserved: options.budgetReserved ?? "5.0000" }];
    }
    return [];
  });

  const dataSource = {
    query,
    transaction: jest.fn(
      async (fn: (m: { query: typeof query }) => Promise<unknown>) =>
        fn({ query }),
    ),
  };
  return {
    service: new AgentCheckpointService(dataSource as never),
    query,
    calls,
    spans,
    checkpoints,
    nodeRun,
    transaction: dataSource.transaction,
  };
}

function commitDto(overrides: Record<string, unknown> = {}) {
  return {
    runId: RUN,
    nodeRunId: NODE,
    attempt: 1,
    seq: 1,
    kind: "after_tool" as const,
    cursor: { messageIds: ["m1"], eventSeq: 1 },
    eventSeq: 1,
    fencingToken: TOKEN,
    budgetReservedRu: 5,
    traceId: "trace-1",
    ...overrides,
  };
}

function isFailure(
  result: RecoverCheckpointResult,
): result is Extract<RecoverCheckpointResult, { ok: false }> {
  return !result.ok;
}

describe("AgentCheckpointService（P4-B §1）", () => {
  it("commit 成功：checkpoint + seq 推进 + trace span 同事务", async () => {
    const h = makeHarness();
    const saved = await h.service.commit(commitDto());
    expect(saved.seq).toBe(1);
    expect(h.nodeRun?.checkpoint_seq).toBe(1);
    expect(h.spans).toHaveLength(1);
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it("seq <= checkpoint_seq：409 且零写入", async () => {
    const h = makeHarness({ checkpointSeq: 3 });
    await expect(h.service.commit(commitDto({ seq: 3 }))).rejects.toMatchObject(
      {
        errorCode: "ORCH_CHECKPOINT_SEQ_CONFLICT",
      },
    );
    expect(h.checkpoints).toHaveLength(0);
    expect(h.spans).toHaveLength(0);
    expect(h.nodeRun?.checkpoint_seq).toBe(3);
  });

  it("fencingToken 不匹配：409 FENCED 且零写入", async () => {
    const h = makeHarness({ leaseToken: "8" });
    await expect(h.service.commit(commitDto())).rejects.toMatchObject({
      errorCode: "ORCH_CHECKPOINT_FENCED",
    });
    expect(h.checkpoints).toHaveLength(0);
    expect(h.nodeRun?.checkpoint_seq).toBe(0);
  });

  it("agent_run holder 不匹配：409 FENCED 且零写入", async () => {
    const h = makeHarness({ noHolder: true });
    await expect(h.service.commit(commitDto())).rejects.toMatchObject({
      errorCode: "ORCH_CHECKPOINT_FENCED",
    });
    expect(h.checkpoints).toHaveLength(0);
  });

  it("findLatest 只读 max(seq) 已提交行", async () => {
    const h = makeHarness({
      seedCheckpoint: checkpointRow({ seq: 9, kind: "node_done" }),
    });
    const row = await h.service.findLatest(NODE, 1);
    expect(row?.seq).toBe(9);
    expect(row?.kind).toBe("node_done");
  });

  it("recover 成功：ok:true 且不改状态", async () => {
    const h = makeHarness({ seedCheckpoint: checkpointRow() });
    const result = await h.service.recover({
      nodeRunId: NODE,
      attempt: 1,
      expectedFencingToken: TOKEN,
    });
    expect(result.ok).toBe(true);
    expect(h.nodeRun?.state).toBe("running");
  });

  it("recover 租约 token 不匹配：fail-closed（escalated + sla_at）", async () => {
    const h = makeHarness({ seedCheckpoint: checkpointRow() });
    const result = await h.service.recover({
      nodeRunId: NODE,
      attempt: 1,
      expectedFencingToken: "8",
    });
    expect(isFailure(result)).toBe(true);
    if (isFailure(result)) {
      expect(result.reason).toBe("LEASE_FENCED");
      expect(result.state).toBe("escalated");
      expect(new Date(result.slaAt).getTime()).toBeGreaterThan(0);
      expect(h.nodeRun?.state).toBe("escalated");
      expect(h.nodeRun?.sla_at).toBeInstanceOf(Date);
    }
  });

  it("recover 预算不足：BUDGET_INSUFFICIENT + fail-closed", async () => {
    const h = makeHarness({
      seedCheckpoint: checkpointRow(),
      budgetReserved: "0.0000",
    });
    const result = await h.service.recover({
      nodeRunId: NODE,
      attempt: 1,
      expectedFencingToken: TOKEN,
    });
    expect(isFailure(result)).toBe(true);
    if (isFailure(result)) expect(result.reason).toBe("BUDGET_INSUFFICIENT");
  });

  it("recover cursor 非法：CURSOR_INVALID + fail-closed", async () => {
    const h = makeHarness({
      seedCheckpoint: checkpointRow({ cursor: [] as never }),
    });
    const result = await h.service.recover({
      nodeRunId: NODE,
      attempt: 1,
      expectedFencingToken: TOKEN,
    });
    expect(isFailure(result)).toBe(true);
    if (isFailure(result)) expect(result.reason).toBe("CURSOR_INVALID");
  });

  it("recoverOrThrow：先 fail-closed，再抛 ORCH_RECOVERY_FAILED", async () => {
    const h = makeHarness({ seedCheckpoint: checkpointRow(), noLease: true });
    await expect(
      h.service.recoverOrThrow({
        nodeRunId: NODE,
        attempt: 1,
        expectedFencingToken: TOKEN,
      }),
    ).rejects.toMatchObject({ errorCode: "ORCH_RECOVERY_FAILED" });
    expect(h.nodeRun?.state).toBe("escalated");
    expect(h.nodeRun?.sla_at).toBeInstanceOf(Date);
  });
});
