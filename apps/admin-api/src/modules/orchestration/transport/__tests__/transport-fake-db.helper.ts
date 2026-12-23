/**
 * P4-D 传输层单测的内存替身（AGENTS §4.4 第 2 级：只证明分支逻辑成立）。
 *
 * 只实现被测代码真正用到的那几条 SQL 的**语义**（按语句特征分派），不模拟
 * PG 的事务/隔离级别——真实约束与并发赢家判据由 `test/orchestration-transport`
 * 的真 PG e2e 覆盖。
 */
export interface FakeNodeRun {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number;
  checkpointSeq: number;
  budgetAllocationId: string | null;
  ownerUserId: number | null;
  inputSnapshot: Record<string, unknown> | null;
}

export interface FakeAgentRun {
  id: string;
  nodeRunId: string;
  runId: string;
  workItemId: string;
  employeeId: string;
  cloneId: string | null;
  sessionId: string | null;
  threadId: string | null;
  attempt: number;
  state: string;
  inputSnapshot: Record<string, unknown> | null;
}

export interface FakeSession {
  id: string;
  status: string;
  waitingFor: string | null;
  resultJson: Record<string, unknown> | null;
  summary: string | null;
  errorMessage: string | null;
}

export interface FakeLease {
  id: string;
  fencingToken: string;
  expiresAt: Date;
}

/** script/sop：节点本次 attempt 的最新执行行（T2 终态映射的事实源）。 */
export interface FakeExecution {
  executionId: string;
  status: string;
  errorMessage: string | null;
  result: Record<string, unknown> | null;
}

export interface FakeDbInit {
  nodeRun?: Partial<FakeNodeRun>;
  agentRun?: Partial<FakeAgentRun> | null;
  session?: Partial<FakeSession> | null;
  lease?: Partial<FakeLease> | null;
  traceId?: string;
  reserved?: string | null;
  lastEventSeq?: number;
  nodeRunStates?: string[];
  /** `input_snapshot.taskId` 锚点（T2 用；缺省 null = 还没有载体）。 */
  anchorTaskId?: string | null;
  /** 该节点本次 attempt 的最新执行行；null = 一条都没有。 */
  latestExecution?: Partial<FakeExecution> | null;
}

export interface FakeDb {
  dataSource: { query: jest.Mock; transaction: jest.Mock };
  nodeRun: FakeNodeRun;
  agentRun: FakeAgentRun | null;
  session: FakeSession | null;
  lease: FakeLease | null;
  checkpoints: Array<{
    seq: number;
    kind: string;
    cursor: Record<string, unknown>;
    token: unknown;
    budget: unknown;
  }>;
  spans: Array<{ spanId: string; kind: string }>;
  /** 每次 SQL 调用的第一段关键字（断言「零写入」用）。 */
  writes: string[];
  /** `input_snapshot.taskId` 锚点（T2）。 */
  anchorTaskId: string | null;
  /** 最新执行行（T2）；null = 该节点本次 attempt 还没有执行行。 */
  latestExecution: FakeExecution | null;
}

function normalizeNodeRun(init: Partial<FakeNodeRun>): FakeNodeRun {
  return {
    id: "55555555-5555-5555-5555-555555555555",
    runId: "66666666-6666-6666-6666-666666666666",
    nodeId: "77777777-7777-7777-7777-777777777777",
    state: "running",
    attempt: 1,
    checkpointSeq: 0,
    budgetAllocationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    ownerUserId: null,
    inputSnapshot: {},
    ...init,
  };
}

export function createFakeDb(init: FakeDbInit = {}): FakeDb {
  const db: FakeDb = {
    nodeRun: normalizeNodeRun(init.nodeRun ?? {}),
    agentRun: null,
    session: null,
    lease: null,
    checkpoints: [],
    spans: [],
    writes: [],
    anchorTaskId: init.anchorTaskId ?? null,
    latestExecution:
      init.latestExecution === null || init.latestExecution === undefined
        ? null
        : {
            executionId: "abababab-abab-abab-abab-abababababab",
            status: "running",
            errorMessage: null,
            result: null,
            ...init.latestExecution,
          },
    dataSource: { query: jest.fn(), transaction: jest.fn() },
  };
  const baseAgentRun: FakeAgentRun = {
    id: "11111111-1111-1111-1111-111111111111",
    nodeRunId: db.nodeRun.id,
    runId: db.nodeRun.runId,
    workItemId: "99999999-9999-9999-9999-999999999999",
    employeeId: "88888888-8888-8888-8888-888888888888",
    cloneId: null,
    sessionId: "22222222-2222-2222-2222-222222222222",
    threadId: "33333333-3333-3333-3333-333333333333",
    attempt: db.nodeRun.attempt,
    state: "running",
    inputSnapshot: {},
  };
  if (init.agentRun !== null) {
    db.agentRun = { ...baseAgentRun, ...(init.agentRun ?? {}) };
  }
  if (init.session !== null) {
    db.session = {
      id: db.agentRun?.sessionId ?? "22222222-2222-2222-2222-222222222222",
      status: "running",
      waitingFor: null,
      resultJson: null,
      summary: null,
      errorMessage: null,
      ...(init.session ?? {}),
    };
  }
  if (init.lease !== null) {
    db.lease = {
      id: "44444444-4444-4444-4444-444444444444",
      fencingToken: "7",
      expiresAt: new Date(Date.now() + 300_000),
      ...(init.lease ?? {}),
    };
  }
  const reserved = init.reserved === undefined ? "5.0000" : init.reserved;
  const traceId = init.traceId ?? "trace-p4d-unit";
  const lastEventSeq = init.lastEventSeq ?? 0;
  let nodeRunStates = init.nodeRunStates ?? ["running"];

  const query = jest.fn(
    async (sql: string, params: unknown[] = []): Promise<unknown> => {
      const w = sql.replace(/\s+/g, " ").trim();
      db.writes.push(w.slice(0, 60));

      // fork 切片同源认领：helper 与 sweep 共用 input_snapshot.forkBudgetReleased。
      if (w.includes("'forkBudgetReleased'") && w.includes("jsonb_set")) {
        if (
          params[0] !== db.nodeRun.id ||
          db.nodeRun.inputSnapshot?.forkBudgetReleased !== undefined
        ) {
          return [];
        }
        db.nodeRun.inputSnapshot = {
          ...(db.nodeRun.inputSnapshot ?? {}),
          forkBudgetReleased: true,
        };
        return [{ id: db.nodeRun.id }];
      }
      // 租约（active）
      if (w.includes("resource_lease") && w.includes("holder_run_id")) {
        return db.lease ? [{ ...db.lease }] : [];
      }
      // LOCK node_run（FOR UPDATE）
      if (
        w.includes('FROM "orchestration_node_run"') &&
        w.includes("FOR UPDATE")
      ) {
        return [{ ...db.nodeRun }];
      }
      // 推进 checkpoint_seq（await_approval）
      if (w.includes('"checkpoint_seq" = $2::int')) {
        const seq = Number(params[1]);
        if (db.nodeRun.state !== "running" || db.nodeRun.checkpointSeq >= seq) {
          return [];
        }
        db.nodeRun.checkpointSeq = seq;
        return [{ checkpointSeq: seq }];
      }
      // T2：锚点读取（node_run 快照优先，agent_run 快照兜底）
      if (w.includes("COALESCE(") && w.includes("->>'taskId'")) {
        return [{ taskId: db.anchorTaskId }];
      }
      // T2：该节点本次 attempt 的最新执行行
      if (w.includes('FROM "task_executions"')) {
        return db.latestExecution ? [{ ...db.latestExecution }] : [];
      }
      // 终态条件写
      if (
        w.includes('UPDATE "orchestration_node_run"') &&
        w.includes('SET "state" = $2')
      ) {
        if (db.nodeRun.state !== "running") {
          return [];
        }
        db.nodeRun.state = String(params[1]);
        db.nodeRun.checkpointSeq = Math.max(
          db.nodeRun.checkpointSeq,
          Number(params[3]),
        );
        nodeRunStates = [db.nodeRun.state];
        return [{ checkpointSeq: db.nodeRun.checkpointSeq }];
      }
      // graph 收束判定
      if (w.includes('FROM "orchestration_edge"')) return [];
      if (w.includes('UPDATE "orchestration_run"')) return [{ id: params[0] }];
      if (w.includes('SELECT "state" FROM "orchestration_node_run"')) {
        return nodeRunStates.map((state) => ({ state }));
      }
      // run trace
      if (w.includes('FROM "orchestration_run"')) {
        return [{ traceId, state: "running" }];
      }
      // agent_run 终态
      if (w.includes('UPDATE "agent_run"')) {
        if (db.agentRun) db.agentRun.state = String(params[1]);
        return db.agentRun ? [{ id: db.agentRun.id }] : [];
      }
      // 检查点插入
      if (w.includes('INSERT INTO "agent_checkpoint"')) {
        const seq = Number(params[3]);
        const kind = String(params[5]);
        if (db.checkpoints.some((cp) => cp.seq === seq && cp.kind === kind)) {
          return [];
        }
        db.checkpoints.push({
          seq,
          kind,
          cursor: JSON.parse(String(params[6] ?? "{}")),
          token: params[9],
          budget: params[10],
        });
        return [{ seq }];
      }
      // 最新检查点
      if (w.includes('FROM "agent_checkpoint"')) {
        const latest = [...db.checkpoints].sort((a, b) => b.seq - a.seq)[0];
        return latest
          ? [{ kind: latest.kind, seq: latest.seq, cursor: latest.cursor }]
          : [];
      }
      if (w.includes("agent_events")) return [{ seq: lastEventSeq }];
      // span 插入（node.end / graph.end 共用同一条语句）
      if (w.includes('INSERT INTO "orchestration_trace_span"')) {
        db.spans.push({
          spanId: String(params[2]),
          kind: String(params[15]),
        });
        return [];
      }
      // 预算预留
      if (w.includes("budget_allocation")) {
        return params[0] && reserved ? [{ id: params[0], reserved }] : [];
      }
      // 会话行
      if (w.includes('FROM "agent_sessions"')) {
        return db.session ? [{ ...db.session }] : [];
      }
      // agent_run 读取（整行 / 只取 id 两种投影共用同一份替身）
      if (w.includes('FROM "agent_run"')) {
        if (!db.agentRun) return [];
        return w.includes('SELECT "id" FROM "agent_run"')
          ? [{ id: db.agentRun.id }]
          : [{ ...db.agentRun }];
      }
      throw new Error(`fake db: 未覆盖的 SQL → ${w.slice(0, 120)}`);
    },
  );

  db.dataSource.query = query;
  db.dataSource.transaction = jest.fn(
    async (work: (manager: { query: typeof query }) => Promise<unknown>) =>
      work({ query }),
  ) as unknown as jest.Mock;
  return db;
}
