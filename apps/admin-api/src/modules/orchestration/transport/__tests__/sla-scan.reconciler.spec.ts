/**
 * P4-D · 节点 SLA 超时收口的单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 只证明**分支逻辑**：候选筛选、条件写的赢家/让位、幂等、span 口径、失败隔离、
 * 以及「不释放租约、不动预算」。真实 PG 的 CHECK 约束（含
 * `chk_orch_node_run_sla` 与 `chk_trace_kind`）、真事务与并发赢家判据由
 * `test/orchestration-sla-timeout.e2e-spec.ts` 覆盖。
 */
import { OrchestrationNodeReconcilerService } from "../orchestration-node-reconciler.service";
import { TRACE_SPAN_KINDS } from "../../entities/orchestration-trace-span.entity";
import {
  ESCALATE_SLA_BREACH_SQL,
  INSERT_SLA_BREACH_SPAN_SQL,
  SELECT_SLA_BREACHED_NODES_SQL,
  SLA_BREACH_EVENT,
  SLA_BREACH_SPAN_KIND,
  slaBreachPayload,
  slaBreachSpanId,
} from "../sla-scan.util";

const NODE_RUN = "55555555-5555-5555-5555-555555555555";
const OTHER_NODE_RUN = "55555555-5555-5555-5555-666666666666";
const RUN = "66666666-6666-6666-6666-666666666666";

interface FakeNode {
  id: string;
  runId: string;
  traceId: string;
  state: string;
  attempt: number;
  slaAt: Date | null;
  result: Record<string, unknown> | null;
}

interface HarnessOptions {
  nodes?: FakeNode[];
  /** 让条件写命中 0 行（模拟并发另一轮已经升级）。 */
  loseConditionalWrite?: boolean;
  /** 让某个节点的 span 插入抛错（验证单节点失败隔离）。 */
  failSpanFor?: string;
}

function nodeOf(overrides: Partial<FakeNode> = {}): FakeNode {
  return {
    id: NODE_RUN,
    runId: RUN,
    traceId: "trace-sla-unit",
    state: "running",
    attempt: 1,
    slaAt: new Date("2026-12-15T00:00:00.000Z"),
    result: null,
    ...overrides,
  };
}

function makeHarness(options: HarnessOptions = {}) {
  const nodes: FakeNode[] = (options.nodes ?? [nodeOf()]).map((n) => ({
    ...n,
  }));
  const spans: Array<{
    traceId: string;
    spanId: string;
    kind: string;
    payload: Record<string, unknown>;
  }> = [];
  const writes: string[] = [];

  const query = jest.fn(
    async (sql: string, params: unknown[] = []): Promise<unknown> => {
      const w = sql.replace(/\s+/g, " ").trim();
      writes.push(w.slice(0, 50));

      // 既有 running 节点对账扫描（JOIN agent_run）：本 spec 不关心它们
      if (w.includes('JOIN "agent_run"')) return [];
      // 等待外部事实节点的租约心跳扫描（human_approval / wait_event / merge_decision）：
      // 本 spec 不关心续租，空集返回，避免落到「未覆盖 SQL」兜底抛错。
      if (w.includes('"holder_run_id" = n."id"')) return [];
      if (w.includes('JOIN "orchestration_node" node')) return [];
      if (w.includes("WITH active_run_page AS")) return [];
      // SLA 候选扫描（LEFT JOIN run 取 trace_id）
      if (w.includes('LEFT JOIN "orchestration_run"')) {
        const now =
          params[0] instanceof Date
            ? (params[0] as Date)
            : new Date(String(params[0]));
        const limit = Number(params[1]);
        return nodes
          .filter(
            (n) =>
              n.state === "running" &&
              n.slaAt !== null &&
              n.slaAt.getTime() < now.getTime(),
          )
          .slice(0, limit)
          .map((n) => ({
            nodeRunId: n.id,
            runId: n.runId,
            attempt: n.attempt,
            slaAt: n.slaAt,
            traceId: n.traceId,
          }));
      }
      // 违约条件写
      if (
        w.includes("'escalated'") &&
        w.includes('UPDATE "orchestration_node_run"')
      ) {
        const row = nodes.find((n) => n.id === String(params[0]));
        if (!row || options.loseConditionalWrite) return [];
        if (row.state !== "running" || row.slaAt === null) return [];
        row.state = "escalated";
        row.result = {
          ...(row.result ?? {}),
          slaBreachedAt: String(params[1]),
        };
        return [{ id: row.id, slaAt: row.slaAt, attempt: row.attempt }];
      }
      // 违约 span
      if (w.includes('INSERT INTO "orchestration_trace_span"')) {
        const nodeRunId = String(params[3]);
        if (options.failSpanFor === nodeRunId)
          throw new Error("span insert failed");
        const spanId = String(params[1]);
        if (
          spans.some(
            (s) => s.traceId === String(params[0]) && s.spanId === spanId,
          )
        ) {
          return [];
        }
        spans.push({
          traceId: String(params[0]),
          spanId,
          kind: String(params[4]),
          payload: JSON.parse(String(params[5])),
        });
        return [];
      }
      throw new Error(`fake db: 未覆盖的 SQL → ${w.slice(0, 140)}`);
    },
  );

  const manager = { query };
  const dataSource = {
    query,
    transaction: jest.fn(
      async (work: (m: typeof manager) => Promise<unknown>) => work(manager),
    ),
  };
  const completion = { reconcile: jest.fn(), failTransport: jest.fn() };
  const leases = { renew: jest.fn(), acquire: jest.fn(), release: jest.fn() };
  const service = new OrchestrationNodeReconcilerService(
    dataSource as never,
    completion as never,
    leases as never,
    null,
  );
  return { service, nodes, spans, writes, completion, leases, dataSource };
}

describe("SLA 违约 span 口径", () => {
  it("kind 落在闭集 chk_trace_kind 内（扩词表必须走迁移，本切片不改 DDL）", () => {
    expect(TRACE_SPAN_KINDS).toContain(SLA_BREACH_SPAN_KIND);
  });

  it("span_id 由节点主键确定性推导且不超过 varchar(64)", () => {
    expect(slaBreachSpanId(NODE_RUN)).toBe(`${SLA_BREACH_EVENT}:${NODE_RUN}`);
    expect(slaBreachSpanId(NODE_RUN)).toBe(slaBreachSpanId(NODE_RUN));
    expect(slaBreachSpanId(NODE_RUN).length).toBeLessThanOrEqual(64);
  });

  it("payload 只写脱敏事实（时刻 + 主键 + attempt）", () => {
    const breachedAt = new Date("2026-12-15T02:00:00.000Z");
    const payload = slaBreachPayload(
      {
        nodeRunId: NODE_RUN,
        runId: RUN,
        attempt: 1,
        slaAt: "2026-12-15T01:00:00.000Z",
        traceId: "t",
      },
      breachedAt,
    );
    expect(payload).toEqual({
      event: SLA_BREACH_EVENT,
      nodeRunId: NODE_RUN,
      attempt: 1,
      slaAt: "2026-12-15T01:00:00.000Z",
      breachedAt: "2026-12-15T02:00:00.000Z",
    });
  });
});

describe("OrchestrationNodeReconcilerService.sweepSlaBreaches（超时收口）", () => {
  const NOW = new Date("2026-12-15T01:00:00.000Z");

  it("未超时（sla_at 在未来）：零处置、零写入", async () => {
    const h = makeHarness({
      nodes: [nodeOf({ slaAt: new Date("2026-12-15T01:00:01.000Z") })],
    });
    const result = await h.service.sweepSlaBreaches(NOW);
    expect(result).toMatchObject({
      scanned: 0,
      escalated: [],
      skipped: 0,
      failed: [],
    });
    expect(h.nodes[0].state).toBe("running");
    expect(h.spans).toHaveLength(0);
  });

  it("超时：条件写 escalated + 1 条 span，sla_at 保留原值，result 记 slaBreachedAt", async () => {
    const slaAt = new Date("2026-12-15T00:30:00.000Z");
    const h = makeHarness({ nodes: [nodeOf({ slaAt })] });
    const result = await h.service.sweepSlaBreaches(NOW);

    expect(result.scanned).toBe(1);
    expect(result.escalated).toEqual([
      { nodeRunId: NODE_RUN, spanId: slaBreachSpanId(NODE_RUN) },
    ]);
    expect(h.nodes[0].state).toBe("escalated");
    // 违约事实：sla_at 不被清空（DDL 也要求 escalated 必须带 sla_at）
    expect(h.nodes[0].slaAt).toEqual(slaAt);
    expect(h.nodes[0].result).toEqual({ slaBreachedAt: NOW.toISOString() });
    expect(h.spans).toHaveLength(1);
    expect(h.spans[0]).toMatchObject({
      traceId: "trace-sla-unit",
      spanId: `node.sla_breached:${NODE_RUN}`,
      kind: "intervention",
      payload: {
        event: "node.sla_breached",
        nodeRunId: NODE_RUN,
        attempt: 1,
        breachedAt: NOW.toISOString(),
      },
    });
  });

  it("超时动作只有升级：不续租/不放租约、不碰预算", async () => {
    const h = makeHarness();
    await h.service.sweepSlaBreaches(NOW);
    expect(h.leases.renew).not.toHaveBeenCalled();
    expect(h.leases.acquire).not.toHaveBeenCalled();
    expect(h.leases.release).not.toHaveBeenCalled();
    expect(h.completion.reconcile).not.toHaveBeenCalled();
    expect(h.completion.failTransport).not.toHaveBeenCalled();
    expect(h.writes.some((w) => w.includes("resource_lease"))).toBe(false);
    expect(h.writes.some((w) => w.includes("budget_allocation"))).toBe(false);
  });

  it("幂等：escalated 之后再扫不再升、不重复写 span", async () => {
    const h = makeHarness();
    await h.service.sweepSlaBreaches(NOW);
    const again = await h.service.sweepSlaBreaches(
      new Date(NOW.getTime() + 60_000),
    );
    expect(again).toMatchObject({ scanned: 0, escalated: [], skipped: 0 });
    expect(h.nodes[0].state).toBe("escalated");
    expect(h.spans).toHaveLength(1);
    expect(h.nodes[0].result).toEqual({ slaBreachedAt: NOW.toISOString() });
  });

  it("并发输家（条件写 0 行）：计入 skipped，不写 span", async () => {
    const h = makeHarness({ loseConditionalWrite: true });
    const result = await h.service.sweepSlaBreaches(NOW);
    expect(result).toMatchObject({
      scanned: 1,
      escalated: [],
      skipped: 1,
      failed: [],
    });
    expect(h.nodes[0].state).toBe("running");
    expect(h.spans).toHaveLength(0);
  });

  it("单节点失败隔离：一个节点 span 写失败不影响另一个", async () => {
    const h = makeHarness({
      nodes: [
        nodeOf({ id: NODE_RUN }),
        nodeOf({ id: OTHER_NODE_RUN, attempt: 2 }),
      ],
      failSpanFor: NODE_RUN,
    });
    const result = await h.service.sweepSlaBreaches(NOW);
    expect(result.scanned).toBe(2);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].nodeRunId).toBe(NODE_RUN);
    expect(result.escalated).toEqual([
      { nodeRunId: OTHER_NODE_RUN, spanId: slaBreachSpanId(OTHER_NODE_RUN) },
    ]);
  });

  it("接到 reconcileOnce 的同一拍里（先 SLA、后 running 对账）", async () => {
    const h = makeHarness();
    await h.service.reconcileOnce(NOW);
    expect(
      h.writes.some((sql) => sql.startsWith("WITH active_run_page AS")),
    ).toBe(true);
    expect(h.nodes[0].state).toBe("escalated");
    expect(h.spans).toHaveLength(1);
    // 升级后节点不再是 running ⇒ 既有的 running 扫描看不到它，
    // 不会在同一拍里被「对账判死」再写一次。
    expect(h.completion.failTransport).not.toHaveBeenCalled();
  });

  it("扫描 SQL 只认 running + 非空 sla_at + 已过期（有界）", () => {
    expect(SELECT_SLA_BREACHED_NODES_SQL).toContain("n.\"state\" = 'running'");
    expect(SELECT_SLA_BREACHED_NODES_SQL).toContain('n."sla_at" IS NOT NULL');
    expect(SELECT_SLA_BREACHED_NODES_SQL).toContain(
      'n."sla_at" < $1::timestamptz',
    );
    expect(SELECT_SLA_BREACHED_NODES_SQL).toContain("LIMIT $2::int");
    expect(ESCALATE_SLA_BREACH_SQL).toContain("AND \"state\" = 'running'");
    expect(ESCALATE_SLA_BREACH_SQL).not.toContain('"sla_at" =');
    expect(INSERT_SLA_BREACH_SPAN_SQL).toContain(
      'ON CONFLICT ("trace_id","span_id") DO NOTHING',
    );
  });
});
