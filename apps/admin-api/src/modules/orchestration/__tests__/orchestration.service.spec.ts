import { AppError } from "../../../common/errors/app-error";
import { OrchestrationService } from "../orchestration.service";

/**
 * P4-A 服务分支单测（验收第 2 级：内存替身）。
 *
 * 假 DataSource/Repository 覆盖：图 dedupe 幂等、节点校验与唯一、边的
 * advisory lock + 环检测、run 幂等与"只落 run + 1 node_run 无副作用"、
 * trace 只读。真 PG 约束/并发由 orchestration.real-pg.spec.ts 覆盖。
 */

interface FakeRow {
  id: string;
  [key: string]: unknown;
}

interface RepoCall {
  op: "findOne" | "find" | "findAndCount" | "insert";
  where?: Record<string, unknown>;
  payload?: Record<string, unknown>;
}

function matches(row: FakeRow, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  return String(a).localeCompare(String(b));
}

function makeRepo(
  name: string,
  seed: FakeRow[] = [],
  onCall?: (label: string) => void,
) {
  const rows: FakeRow[] = seed.map((row) => ({ ...row }));
  const calls: RepoCall[] = [];
  const repo = {
    name,
    rows,
    calls,
    async findOne({ where }: { where: Record<string, unknown> }) {
      onCall?.(`findOne:${name}`);
      calls.push({ op: "findOne", where });
      return rows.find((row) => matches(row, where)) ?? null;
    },
    async find(options?: {
      where?: Record<string, unknown>;
      order?: Record<string, "ASC" | "DESC">;
    }) {
      onCall?.(`find:${name}`);
      calls.push({ op: "find", where: options?.where });
      let result = rows.filter((row) => matches(row, options?.where ?? {}));
      if (options?.order) {
        const order = Object.entries(options.order);
        result = [...result].sort((a, b) => {
          for (const [key, direction] of order) {
            const cmp = compareValues(a[key], b[key]);
            if (cmp !== 0) return direction === "DESC" ? -cmp : cmp;
          }
          return 0;
        });
      }
      return result;
    },
    async findAndCount(options?: {
      where?: Record<string, unknown>;
      order?: Record<string, "ASC" | "DESC">;
      skip?: number;
      take?: number;
    }) {
      onCall?.(`findAndCount:${name}`);
      calls.push({ op: "findAndCount", where: options?.where });
      let result = rows.filter((row) => matches(row, options?.where ?? {}));
      if (options?.order) {
        const order = Object.entries(options.order);
        result = [...result].sort((a, b) => {
          for (const [key, direction] of order) {
            const cmp = compareValues(a[key], b[key]);
            if (cmp !== 0) return direction === "DESC" ? -cmp : cmp;
          }
          return 0;
        });
      }
      const total = result.length;
      const skip = options?.skip ?? 0;
      const take = options?.take ?? total;
      return [result.slice(skip, skip + take), total] as const;
    },
    async insert(payload: Record<string, unknown>) {
      onCall?.(`insert:${name}`);
      calls.push({ op: "insert", payload });
      const row = {
        id: String(payload.id),
        createdAt: new Date("2026-12-14T00:00:00.000Z"),
        ...payload,
      };
      rows.push(row);
      return { identifiers: [{ id: row.id }], generatedMaps: [], raw: [] };
    },
  };
  return repo;
}

type AnyRepo = ReturnType<typeof makeRepo>;

function makeHarness(
  seed: {
    graph?: FakeRow[];
    node?: FakeRow[];
    edge?: FakeRow[];
    run?: FakeRow[];
    nodeRun?: FakeRow[];
    trace?: FakeRow[];
  } = {},
) {
  const order: string[] = [];
  const repos: Record<string, AnyRepo> = {
    OrchestrationGraph: makeRepo("OrchestrationGraph", seed.graph ?? [], (l) =>
      order.push(l),
    ),
    OrchestrationNode: makeRepo("OrchestrationNode", seed.node ?? [], (l) =>
      order.push(l),
    ),
    OrchestrationEdge: makeRepo("OrchestrationEdge", seed.edge ?? [], (l) =>
      order.push(l),
    ),
    OrchestrationRun: makeRepo("OrchestrationRun", seed.run ?? [], (l) =>
      order.push(l),
    ),
    OrchestrationNodeRun: makeRepo(
      "OrchestrationNodeRun",
      seed.nodeRun ?? [],
      (l) => order.push(l),
    ),
    OrchestrationTraceSpan: makeRepo(
      "OrchestrationTraceSpan",
      seed.trace ?? [],
      (l) => order.push(l),
    ),
  };
  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    order.push("lock");
    if (sql.includes('FROM "orchestration_run"')) {
      return repos.OrchestrationRun.find({ where: { id: params?.[0] } });
    }
    return [];
  });
  const repoOf = (entity: { name: string }): AnyRepo => {
    const repo = repos[entity.name];
    if (!repo) throw new Error(`unexpected repository ${entity.name}`);
    return repo;
  };
  const manager = {
    query,
    getRepository: jest.fn(repoOf),
    insert: jest.fn(
      async (entity: { name: string }, payload: Record<string, unknown>) =>
        repoOf(entity).insert(payload),
    ),
  };
  const dataSource = {
    getRepository: jest.fn(repoOf),
    transaction: jest.fn(async (fn: (m: typeof manager) => Promise<unknown>) =>
      fn(manager),
    ),
  };
  const service = new OrchestrationService(dataSource as never);
  return { service, repos, query, manager, dataSource, order };
}

async function captureAppError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err: unknown) {
    expect(err).toBeInstanceOf(Error);
    expect(typeof (err as AppError).errorCode).toBe("string");
    return err as AppError;
  }
  throw new Error("expected AppError, but call resolved");
}

const G = "11111111-1111-1111-1111-111111111111";
const E1 = "22222222-2222-2222-2222-222222222221";
const E2 = "22222222-2222-2222-2222-222222222222";
const E3 = "22222222-2222-2222-2222-222222222223";
const APPROVAL = "22222222-2222-2222-2222-222222222224";
const OWNER = "33333333-3333-3333-3333-333333333333";
const ROOT_WORK_ITEM = "44444444-4444-4444-4444-444444444444";
const RUN = "55555555-5555-5555-5555-555555555555";
const CREATED_AT = new Date("2026-12-14T00:00:00.000Z");

function graphRow(overrides: Record<string, unknown> = {}): FakeRow {
  return {
    id: G,
    name: "three-employees-one-approval",
    version: 1,
    ownerEmployeeId: OWNER,
    spec: {},
    status: "active",
    dedupeKey: "graph-key-1",
    createdBy: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function nodeRow(
  id: string,
  nodeKey: string,
  overrides: Record<string, unknown> = {},
): FakeRow {
  return {
    id,
    graphId: G,
    nodeKey,
    nodeType: "employee_node",
    joinPolicy: null,
    config: {},
    slaMs: null,
    maxAttempts: 1,
    createdAt: CREATED_AT,
    ...overrides,
  };
}

function edgeRow(
  fromNodeId: string,
  toNodeId: string,
  overrides: Record<string, unknown> = {},
): FakeRow {
  return {
    id: `${fromNodeId}-${toNodeId}`,
    graphId: G,
    fromNodeId,
    toNodeId,
    branchKey: null,
    condition: {},
    createdAt: CREATED_AT,
    ...overrides,
  };
}

const CREATE_GRAPH = {
  name: "g",
  version: 1,
  ownerEmployeeId: OWNER,
  dedupeKey: "graph-key-1",
};

const START_RUN = {
  graphVersion: 1,
  rootWorkItemId: ROOT_WORK_ITEM,
  idempotencyKey: "idem-1",
};

describe("OrchestrationService.createGraph / getGraph（P4-A §2）", () => {
  it("dedupeKey 命中：原样返回既有图详情（含 nodes/edges），零新增行", async () => {
    const { service, repos } = makeHarness({
      graph: [graphRow()],
      node: [nodeRow(E1, "e1")],
      edge: [edgeRow(E1, APPROVAL)],
    });
    const result = await service.createGraph(CREATE_GRAPH);
    expect(result).toMatchObject({
      id: G,
      dedupeKey: "graph-key-1",
      nodes: [{ id: E1, nodeKey: "e1" }],
      edges: [{ id: `${E1}-${APPROVAL}` }],
    });
    expect(
      repos.OrchestrationGraph.calls.filter((c) => c.op === "insert"),
    ).toHaveLength(0);
  });

  it("新图：插入 status=active、spec={}，返回空 nodes/edges", async () => {
    const { service, repos } = makeHarness();
    const result = await service.createGraph(CREATE_GRAPH);
    const inserted = repos.OrchestrationGraph.calls.find(
      (c) => c.op === "insert",
    );
    expect(inserted?.payload).toMatchObject({
      name: "g",
      version: 1,
      dedupeKey: "graph-key-1",
      status: "active",
      spec: {},
    });
    expect(result).toMatchObject({ nodes: [], edges: [] });
    expect(result.id).toBe(String(inserted?.payload?.id));
  });

  it("getGraph 不存在 → 404 ORCH_GRAPH_NOT_FOUND", async () => {
    const { service } = makeHarness();
    const err = await captureAppError(() => service.getGraph(G));
    expect(err.errorCode).toBe("ORCH_GRAPH_NOT_FOUND");
    expect(err.getStatus()).toBe(404);
  });
});

describe("OrchestrationService.addNode（P4-A §3）", () => {
  it("图不存在 → 404 ORCH_GRAPH_NOT_FOUND", async () => {
    const { service } = makeHarness();
    const err = await captureAppError(() =>
      service.addNode(G, { nodeKey: "e1", nodeType: "employee_node" }),
    );
    expect(err.errorCode).toBe("ORCH_GRAPH_NOT_FOUND");
  });

  it("非法 nodeType → 400 VALIDATION_FAILED（服务侧二次校验）", async () => {
    const { service } = makeHarness({ graph: [graphRow()] });
    const err = await captureAppError(() =>
      service.addNode(G, {
        nodeKey: "e1",
        nodeType: "not_a_type" as "employee_node",
      }),
    );
    expect(err.errorCode).toBe("VALIDATION_FAILED");
    expect(err.getStatus()).toBe(400);
  });

  it("joinPolicy 仅 employee_node / merge_decision 可用：agent_run 带 all → 400", async () => {
    const { service } = makeHarness({ graph: [graphRow()] });
    const err = await captureAppError(() =>
      service.addNode(G, {
        nodeKey: "a1",
        nodeType: "agent_run",
        joinPolicy: "all",
      }),
    );
    expect(err.errorCode).toBe("VALIDATION_FAILED");
    expect(String(err.message)).toContain("joinPolicy");
  });

  it("node_key 单图重复 → 409 ORCH_GRAPH_NODE_KEY_EXISTS", async () => {
    const { service, repos } = makeHarness({
      graph: [graphRow()],
      node: [nodeRow(E1, "e1")],
    });
    const err = await captureAppError(() =>
      service.addNode(G, { nodeKey: "e1", nodeType: "employee_node" }),
    );
    expect(err.errorCode).toBe("ORCH_GRAPH_NODE_KEY_EXISTS");
    expect(err.getStatus()).toBe(409);
    expect(
      repos.OrchestrationNode.calls.filter((c) => c.op === "insert"),
    ).toHaveLength(0);
  });

  it("合法 employee_node + joinPolicy=all：只插一行并回读 createdAt", async () => {
    const { service, repos } = makeHarness({ graph: [graphRow()] });
    const dto = await service.addNode(G, {
      nodeKey: "e1",
      nodeType: "employee_node",
      joinPolicy: "all",
    });
    const inserted = repos.OrchestrationNode.calls.filter(
      (c) => c.op === "insert",
    );
    expect(inserted).toHaveLength(1);
    expect(inserted[0].payload).toMatchObject({
      graphId: G,
      nodeKey: "e1",
      nodeType: "employee_node",
      joinPolicy: "all",
    });
    expect(dto).toMatchObject({ nodeKey: "e1", createdAt: CREATED_AT });
  });
});

describe("OrchestrationService.addEdge（P4-A §4）", () => {
  it("自环 → 400 VALIDATION_FAILED", async () => {
    const { service } = makeHarness({ graph: [graphRow()] });
    const err = await captureAppError(() =>
      service.addEdge(G, { fromNodeId: E1, toNodeId: E1 }),
    );
    expect(err.errorCode).toBe("VALIDATION_FAILED");
    expect(err.getStatus()).toBe(400);
  });

  it("端点不属于本图 → 404 ORCH_NODE_NOT_FOUND", async () => {
    const { service } = makeHarness({
      graph: [graphRow()],
      node: [nodeRow(E1, "e1")],
    });
    const err = await captureAppError(() =>
      service.addEdge(G, { fromNodeId: E1, toNodeId: E2 }),
    );
    expect(err.errorCode).toBe("ORCH_NODE_NOT_FOUND");
    expect(err.getStatus()).toBe(404);
  });

  it("成环 → 409 ORCH_GRAPH_CYCLE；advisory lock 先于边加载，且零 insert", async () => {
    const { service, repos, query, order } = makeHarness({
      graph: [graphRow()],
      node: [nodeRow(E1, "e1"), nodeRow(E2, "e2")],
      edge: [edgeRow(E2, E1)],
    });
    const err = await captureAppError(() =>
      service.addEdge(G, { fromNodeId: E1, toNodeId: E2 }),
    );
    expect(err.errorCode).toBe("ORCH_GRAPH_CYCLE");
    expect(err.getStatus()).toBe(409);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("pg_advisory_xact_lock"),
      [`orchgraph:${G}`],
    );
    expect(order.indexOf("lock")).toBeLessThan(
      order.indexOf("find:OrchestrationEdge"),
    );
    expect(
      repos.OrchestrationEdge.calls.filter((c) => c.op === "insert"),
    ).toHaveLength(0);
  });

  it("重复边（含 branchKey 归一）→ 409 ORCH_GRAPH_EDGE_EXISTS", async () => {
    const { service, repos } = makeHarness({
      graph: [graphRow()],
      node: [nodeRow(E1, "e1"), nodeRow(E2, "e2")],
      edge: [edgeRow(E1, E2, { branchKey: null })],
    });
    const err = await captureAppError(() =>
      service.addEdge(G, { fromNodeId: E1, toNodeId: E2, branchKey: "" }),
    );
    expect(err.errorCode).toBe("ORCH_GRAPH_EDGE_EXISTS");
    expect(
      repos.OrchestrationEdge.calls.filter((c) => c.op === "insert"),
    ).toHaveLength(0);
  });

  it("合法边：事务内 advisory lock 后插一行", async () => {
    const { service, repos, manager } = makeHarness({
      graph: [graphRow()],
      node: [nodeRow(E1, "e1"), nodeRow(E2, "e2")],
    });
    const dto = await service.addEdge(G, {
      fromNodeId: E1,
      toNodeId: E2,
      condition: { when: "approved" },
    });
    const inserted = repos.OrchestrationEdge.calls.filter(
      (c) => c.op === "insert",
    );
    expect(inserted).toHaveLength(1);
    expect(inserted[0].payload).toMatchObject({
      graphId: G,
      fromNodeId: E1,
      toNodeId: E2,
      branchKey: null,
      condition: { when: "approved" },
    });
    expect(dto).toMatchObject({ id: String(inserted[0].payload?.id) });
    expect(manager.insert).toHaveBeenCalled();
  });
});

describe("OrchestrationService.startRun（P4-A §6）", () => {
  const fullGraph = {
    graph: [graphRow()],
    node: [
      nodeRow(E1, "e1"),
      nodeRow(E2, "e2"),
      nodeRow(E3, "e3"),
      nodeRow(APPROVAL, "approval", { nodeType: "human_approval" }),
    ],
    edge: [edgeRow(E1, APPROVAL), edgeRow(E2, APPROVAL), edgeRow(E3, APPROVAL)],
  };

  it("幂等键命中：原样返回既有 run + nodeRuns，零新增", async () => {
    const { service, repos } = makeHarness({
      graph: [graphRow({ version: 1 })],
      run: [
        {
          id: RUN,
          graphId: G,
          graphVersion: 1,
          rootWorkItemId: ROOT_WORK_ITEM,
          traceId: "existing-trace",
          state: "running",
          idempotencyKey: "idem-1",
          contextSnapshot: {},
          startedAt: null,
          finishedAt: null,
          createdAt: CREATED_AT,
        },
      ],
      nodeRun: [
        {
          id: "node-run-1",
          runId: RUN,
          nodeId: E1,
          state: "running",
          attempt: 1,
          joinPolicy: null,
          assignedEmployeeId: null,
          assignedCloneId: null,
          ownerUserId: null,
          inputSnapshot: {},
          result: null,
          checkpointSeq: 0,
          budgetAllocationId: null,
          dedupeKey: `${RUN}:${E1}`,
          slaAt: null,
          startedAt: null,
          finishedAt: null,
        },
      ],
    });
    const result = await service.startRun(G, {
      ...START_RUN,
      graphVersion: 999,
    });
    expect(result).toMatchObject({
      id: RUN,
      traceId: "existing-trace",
      nodeRuns: [{ id: "node-run-1" }],
    });
    expect(
      repos.OrchestrationRun.calls.filter((c) => c.op === "insert"),
    ).toHaveLength(0);
    expect(
      repos.OrchestrationNodeRun.calls.filter((c) => c.op === "insert"),
    ).toHaveLength(0);
  });

  it("图版本不匹配 → 409 ORCH_GRAPH_VERSION_MISMATCH", async () => {
    const { service } = makeHarness(fullGraph);
    const err = await captureAppError(() =>
      service.startRun(G, { ...START_RUN, graphVersion: 2 }),
    );
    expect(err.errorCode).toBe("ORCH_GRAPH_VERSION_MISMATCH");
    expect(err.getStatus()).toBe(409);
  });

  it("空图 → 422 ORCH_GRAPH_NO_ROOT", async () => {
    const { service } = makeHarness({ graph: [graphRow()] });
    const err = await captureAppError(() => service.startRun(G, START_RUN));
    expect(err.errorCode).toBe("ORCH_GRAPH_NO_ROOT");
    expect(err.getStatus()).toBe(422);
  });

  it("只落 run + 1 node_run：created/attempt=1/dedupeKey；多根取 e1；无其它副作用", async () => {
    const { service, repos, manager } = makeHarness(fullGraph);
    const result = await service.startRun(G, START_RUN);
    const runInsert = repos.OrchestrationRun.calls.find(
      (c) => c.op === "insert",
    );
    const nodeRunInserts = repos.OrchestrationNodeRun.calls.filter(
      (c) => c.op === "insert",
    );
    const runId = String(runInsert?.payload?.id);
    expect(runInsert?.payload).toMatchObject({
      graphId: G,
      graphVersion: 1,
      rootWorkItemId: ROOT_WORK_ITEM,
      state: "created",
      idempotencyKey: "idem-1",
      contextSnapshot: {},
    });
    expect(String(runInsert?.payload?.traceId)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(nodeRunInserts).toHaveLength(1);
    expect(nodeRunInserts[0].payload).toMatchObject({
      runId,
      nodeId: E1,
      state: "created",
      attempt: 1,
      dedupeKey: `${runId}:${E1}`,
      checkpointSeq: 0,
    });
    expect(result).toMatchObject({
      id: runId,
      state: "created",
      nodeRuns: [{ nodeId: E1, state: "created", attempt: 1 }],
    });
    expect(result.nodeRuns).toHaveLength(1);
    // 只写这两张表：agent_run / checkpoint / trace span 全部零 insert。
    const insertEntities = (manager.insert as jest.Mock).mock.calls.map(
      (call) => (call[0] as { name: string }).name,
    );
    expect(insertEntities).toEqual([
      "OrchestrationRun",
      "OrchestrationNodeRun",
    ]);
    expect(
      repos.OrchestrationTraceSpan.calls.filter((c) => c.op === "insert"),
    ).toHaveLength(0);
  });

  it("显式 traceId 原样落库", async () => {
    const { service, repos } = makeHarness(fullGraph);
    await service.startRun(G, { ...START_RUN, traceId: "trace-from-entry" });
    const runInsert = repos.OrchestrationRun.calls.find(
      (c) => c.op === "insert",
    );
    expect(runInsert?.payload?.traceId).toBe("trace-from-entry");
  });
});

describe("OrchestrationService.getRun / getTrace（P4-A §7）", () => {
  const runRow: FakeRow = {
    id: RUN,
    graphId: G,
    graphVersion: 1,
    rootWorkItemId: ROOT_WORK_ITEM,
    traceId: "trace-1",
    state: "running",
    idempotencyKey: "idem-1",
    contextSnapshot: {},
    startedAt: null,
    finishedAt: null,
    createdAt: CREATED_AT,
  };

  it("getRun 不存在 → 404 ORCH_RUN_NOT_FOUND", async () => {
    const { service } = makeHarness();
    const err = await captureAppError(() => service.getRun(RUN));
    expect(err.errorCode).toBe("ORCH_RUN_NOT_FOUND");
    expect(err.getStatus()).toBe(404);
  });

  it("getTrace：run 存在但 span 为空 → 空数组（P4-A 不写 span，如实返回）", async () => {
    const { service } = makeHarness({ run: [runRow] });
    await expect(service.getTrace(RUN)).resolves.toEqual([]);
  });

  it("getTrace：先确认 run 存在，再按 traceId 查并按 startedAt,id 排序", async () => {
    const { service, repos } = makeHarness({
      run: [runRow],
      trace: [
        {
          id: "span-2",
          traceId: "trace-1",
          spanId: "s2",
          startedAt: new Date("2026-12-14T00:00:02.000Z"),
        },
        {
          id: "span-1",
          traceId: "trace-1",
          spanId: "s1",
          startedAt: new Date("2026-12-14T00:00:01.000Z"),
        },
        {
          id: "span-other",
          traceId: "another",
          spanId: "s3",
          startedAt: new Date("2026-12-14T00:00:00.000Z"),
        },
      ],
    });
    const spans = await service.getTrace(RUN);
    expect(spans.map((s) => s.id)).toEqual(["span-1", "span-2"]);
    expect(repos.OrchestrationTraceSpan.calls[0].where).toEqual({
      traceId: "trace-1",
    });
  });

  it("getTrace：run 不存在 → 404 ORCH_RUN_NOT_FOUND", async () => {
    const { service } = makeHarness();
    const err = await captureAppError(() => service.getTrace(RUN));
    expect(err.errorCode).toBe("ORCH_RUN_NOT_FOUND");
  });
});

describe("OrchestrationService 列表端点（P4-A 缺口修复）", () => {
  const D1 = new Date("2026-12-14T00:00:01.000Z");
  const D2 = new Date("2026-12-14T00:00:02.000Z");
  const D3 = new Date("2026-12-14T00:00:03.000Z");
  const G2 = "61111111-1111-1111-1111-111111111112";
  const G3 = "61111111-1111-1111-1111-111111111113";
  const R2 = "71111111-1111-1111-1111-111111111112";
  const R3 = "71111111-1111-1111-1111-111111111113";

  function runRow(
    id: string,
    graphId: string,
    state: string,
    createdAt: Date,
  ): FakeRow {
    return {
      id,
      graphId,
      graphVersion: 1,
      rootWorkItemId: ROOT_WORK_ITEM,
      traceId: `trace-${id}`,
      state,
      idempotencyKey: `idem-${id}`,
      contextSnapshot: {},
      startedAt: null,
      finishedAt: null,
      createdAt,
    };
  }

  it("listGraphs：created_at DESC,id DESC 稳定分页，只投影列表六列", async () => {
    const { service, repos } = makeHarness({
      graph: [
        graphRow({ id: G, dedupeKey: "g1", createdAt: D1, updatedAt: D1 }),
        graphRow({ id: G2, dedupeKey: "g2", createdAt: D2, updatedAt: D2 }),
        graphRow({ id: G3, dedupeKey: "g3", createdAt: D3, updatedAt: D3 }),
      ],
    });
    const page = await service.listGraphs({ page: 2, pageSize: 1 });
    expect(page).toMatchObject({ total: 3, page: 2, pageSize: 1 });
    expect(page.data).toHaveLength(1);
    expect(page.data[0]).toMatchObject({
      id: G2,
      dedupeKey: "g2",
      createdAt: D2,
      updatedAt: D2,
    });
    expect(page.data[0]).not.toHaveProperty("nodes");
    expect(page.data[0]).not.toHaveProperty("spec");
    expect(page.data[0]).not.toHaveProperty("ownerEmployeeId");
    expect(repos.OrchestrationGraph.calls).toEqual([
      expect.objectContaining({ op: "findAndCount" }),
    ]);
  });

  it("listRuns：graphId 过滤 + created_at DESC,id DESC，state 投影为 status", async () => {
    const { service } = makeHarness({
      run: [
        runRow(RUN, G, "created", D1),
        runRow(R2, G, "running", D3),
        runRow(R3, G2, "succeeded", D2),
      ],
    });
    const page = await service.listRuns({
      graphId: G,
      page: 1,
      pageSize: 2,
    });
    expect(page).toMatchObject({ total: 2, page: 1, pageSize: 2 });
    expect(page.data.map((row) => row.id)).toEqual([R2, RUN]);
    expect(page.data.map((row) => row.status)).toEqual(["running", "created"]);
    expect(page.data[0]).not.toHaveProperty("state");
    expect(page.data[0]).not.toHaveProperty("nodeRuns");
  });

  it("listRuns：无 graphId 时不过滤，total 覆盖全部 run", async () => {
    const { service } = makeHarness({
      run: [
        runRow(RUN, G, "created", D1),
        runRow(R2, G, "running", D3),
        runRow(R3, G2, "succeeded", D2),
      ],
    });
    const page = await service.listRuns({ page: 1, pageSize: 10 });
    expect(page.total).toBe(3);
    expect(page.data.map((row) => row.id)).toEqual([R2, R3, RUN]);
  });
});

describe("OrchestrationService.createNodeRun（非根节点建行面）", () => {
  const EMPLOYEE = "88888888-8888-8888-8888-888888888888";
  const CLONE = "99999999-9999-9999-9999-999999999999";
  const ALLOCATION = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const G2 = "61111111-1111-1111-1111-111111111199";

  function runRow(overrides: Record<string, unknown> = {}): FakeRow {
    return {
      id: RUN,
      graphId: G,
      graphVersion: 1,
      rootWorkItemId: ROOT_WORK_ITEM,
      traceId: "trace-1",
      state: "running",
      idempotencyKey: "idem-1",
      contextSnapshot: {},
      startedAt: null,
      finishedAt: null,
      createdAt: CREATED_AT,
      ...overrides,
    };
  }

  function nodeRunRow(overrides: Record<string, unknown> = {}): FakeRow {
    return {
      id: "node-run-existing",
      runId: RUN,
      nodeId: E1,
      state: "created",
      attempt: 1,
      joinPolicy: "all",
      assignedEmployeeId: null,
      assignedCloneId: null,
      ownerUserId: null,
      inputSnapshot: {},
      result: null,
      checkpointSeq: 0,
      budgetAllocationId: null,
      dedupeKey: `${RUN}:${E1}:1`,
      slaAt: null,
      startedAt: null,
      finishedAt: null,
      ...overrides,
    };
  }

  const seed = {
    graph: [graphRow()],
    run: [runRow()],
    node: [nodeRow(E1, "e1", { maxAttempts: 2, joinPolicy: "all" })],
  };

  function inserts(repo: AnyRepo) {
    return repo.calls.filter((c) => c.op === "insert");
  }

  it("run 不存在 → 404 ORCH_RUN_NOT_FOUND，零 insert", async () => {
    const { service, repos } = makeHarness();
    const err = await captureAppError(() =>
      service.createNodeRun(RUN, { nodeKey: "e1" }),
    );
    expect(err.errorCode).toBe("ORCH_RUN_NOT_FOUND");
    expect(err.getStatus()).toBe(404);
    expect(inserts(repos.OrchestrationNodeRun)).toHaveLength(0);
  });

  it("终态 run（succeeded / failed / cancelled）→ 409 ORCH_NODE_NOT_RUNNABLE", async () => {
    for (const state of ["succeeded", "failed", "cancelled"]) {
      const { service, repos } = makeHarness({
        ...seed,
        run: [runRow({ state })],
      });
      const err = await captureAppError(() =>
        service.createNodeRun(RUN, { nodeKey: "e1" }),
      );
      expect(err.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
      expect(err.getStatus()).toBe(409);
      expect(inserts(repos.OrchestrationNodeRun)).toHaveLength(0);
    }
  });

  it("nodeKey 不属于该 run 锁定的图 → 404 ORCH_NODE_NOT_FOUND", async () => {
    const { service, repos } = makeHarness({
      ...seed,
      // 同名 nodeKey 挂在另一张图上：按 graphId+nodeKey 查不到。
      node: [nodeRow(E1, "e1", { graphId: G2 })],
    });
    const err = await captureAppError(() =>
      service.createNodeRun(RUN, { nodeKey: "e1" }),
    );
    expect(err.errorCode).toBe("ORCH_NODE_NOT_FOUND");
    expect(err.getStatus()).toBe(404);
    expect(inserts(repos.OrchestrationNodeRun)).toHaveLength(0);
  });

  it("attempt 超过节点 maxAttempts → 409 ORCH_NODE_NOT_RUNNABLE", async () => {
    const { service, repos } = makeHarness(seed);
    const err = await captureAppError(() =>
      service.createNodeRun(RUN, { nodeKey: "e1", attempt: 3 }),
    );
    expect(err.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
    expect(err.getStatus()).toBe(409);
    expect(inserts(repos.OrchestrationNodeRun)).toHaveLength(0);
  });

  it("成功建行：created + 继承 run/节点字段，只写 node_run 一张表", async () => {
    const { service, repos, manager } = makeHarness(seed);
    const dto = await service.createNodeRun(RUN, {
      nodeKey: "e1",
      assignedEmployeeId: EMPLOYEE,
      assignedCloneId: CLONE,
      budgetAllocationId: ALLOCATION,
      inputSnapshot: { goal: "ship" },
    });
    const inserted = inserts(repos.OrchestrationNodeRun);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].payload).toMatchObject({
      runId: RUN,
      nodeId: E1,
      state: "created",
      attempt: 1,
      joinPolicy: "all",
      assignedEmployeeId: EMPLOYEE,
      assignedCloneId: CLONE,
      budgetAllocationId: ALLOCATION,
      inputSnapshot: { goal: "ship" },
      checkpointSeq: 0,
      dedupeKey: `${RUN}:${E1}:1`,
    });
    expect(dto).toMatchObject({ runId: RUN, nodeId: E1, state: "created" });
    // 建行不派生 agent_run / span：事务 manager.insert 一次都没被调用。
    expect((manager.insert as jest.Mock).mock.calls).toHaveLength(0);
    expect(
      repos.OrchestrationTraceSpan.calls.filter((c) => c.op === "insert"),
    ).toHaveLength(0);
  });

  it("attempt 2 同样可建，且 dedupeKey 带 attempt（不与 attempt 1 撞 dedupe 唯一索引）", async () => {
    const { service, repos } = makeHarness(seed);
    await service.createNodeRun(RUN, { nodeKey: "e1", attempt: 2 });
    const inserted = inserts(repos.OrchestrationNodeRun);
    expect(inserted[0].payload).toMatchObject({
      attempt: 2,
      dedupeKey: `${RUN}:${E1}:2`,
    });
  });

  it("同一 run+node+attempt 重放 → 返回既有行，零新增", async () => {
    const { service, repos } = makeHarness({
      ...seed,
      nodeRun: [nodeRunRow()],
    });
    const dto = await service.createNodeRun(RUN, {
      nodeKey: "e1",
      inputSnapshot: { ignored: true },
    });
    expect(dto.id).toBe("node-run-existing");
    expect(dto.inputSnapshot).toEqual({});
    expect(inserts(repos.OrchestrationNodeRun)).toHaveLength(0);
  });

  it("显式 idempotencyKey 命中同一节点 → 原样返回既有行", async () => {
    const { service, repos } = makeHarness({
      ...seed,
      nodeRun: [nodeRunRow({ dedupeKey: "idem-node-1" })],
    });
    const dto = await service.createNodeRun(RUN, {
      nodeKey: "e1",
      idempotencyKey: "idem-node-1",
    });
    expect(dto.id).toBe("node-run-existing");
    expect(inserts(repos.OrchestrationNodeRun)).toHaveLength(0);
  });

  it("显式 idempotencyKey 被用在另一个节点 → 409 ORCH_RUN_IDEMPOTENCY_CONFLICT", async () => {
    const { service, repos } = makeHarness({
      ...seed,
      node: [
        nodeRow(E1, "e1", { maxAttempts: 2 }),
        nodeRow(E2, "e2", { maxAttempts: 2 }),
      ],
      nodeRun: [nodeRunRow({ dedupeKey: "idem-node-1" })],
    });
    const err = await captureAppError(() =>
      service.createNodeRun(RUN, {
        nodeKey: "e2",
        idempotencyKey: "idem-node-1",
      }),
    );
    expect(err.errorCode).toBe("ORCH_RUN_IDEMPOTENCY_CONFLICT");
    expect(err.getStatus()).toBe(409);
    expect(inserts(repos.OrchestrationNodeRun)).toHaveLength(0);
  });

  it("并发唯一冲突（23505）→ 转成幂等读，不抛错也不重复插入", async () => {
    const { service, repos } = makeHarness(seed);
    const repo = repos.OrchestrationNodeRun;
    const raced = nodeRunRow({ id: "node-run-raced" });
    let attempts = 0;
    // 模拟「另一请求先落库」：本请求插入时行已在库里，唯一索引抛 23505。
    repo.insert = async () => {
      attempts += 1;
      repo.rows.push({ ...raced });
      throw Object.assign(new Error("duplicate key"), { code: "23505" });
    };
    const dto = await service.createNodeRun(RUN, { nodeKey: "e1" });
    expect(attempts).toBe(1);
    expect(dto.id).toBe("node-run-raced");
  });
});
