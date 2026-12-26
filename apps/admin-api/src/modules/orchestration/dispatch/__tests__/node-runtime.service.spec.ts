import { randomUUID } from "node:crypto";

import { AppError } from "../../../../common/errors/app-error";
import { NodeRuntimeService } from "../node-runtime.service";

/**
 * P4-B 派发状态机单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 假 Repository/DataSource 覆盖 claim 竞争、租约/预算门禁与零副作用、
 * start 事实行+span、recover 成功/失败、complete 幂等。真实 PG 约束与
 * 条件写由 dispatch.real-pg.spec.ts 覆盖。
 */
type Row = Record<string, unknown> & { id: string };

function matches(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

function makeRepo(name: string, seed: Row[] = []) {
  const rows: Row[] = seed.map((row) => ({ ...row }));
  const inserts: Row[] = [];
  const updates: Array<{ where: Record<string, unknown>; patch: Row }> = [];
  return {
    name,
    rows,
    inserts,
    updates,
    async findOne({ where }: { where: Record<string, unknown> }) {
      return rows.find((row) => matches(row, where)) ?? null;
    },
    async update(
      where: Record<string, unknown>,
      patch: Record<string, unknown>,
    ) {
      let affected = 0;
      for (const row of rows) {
        if (matches(row, where)) {
          Object.assign(row, patch);
          affected += 1;
        }
      }
      updates.push({ where, patch: patch as Row });
      return { affected, raw: [] };
    },
    async insert(payload: Record<string, unknown>) {
      const row = { id: String(payload.id ?? randomUUID()), ...payload };
      rows.push(row);
      inserts.push(row);
      return { identifiers: [{ id: row.id }], generatedMaps: [], raw: [] };
    },
  };
}

type AnyRepo = ReturnType<typeof makeRepo>;

const NODE_RUN = "55555555-5555-5555-5555-555555555555";
const RUN = "66666666-6666-6666-6666-666666666666";
const NODE = "77777777-7777-7777-7777-777777777777";
const EMPLOYEE = "88888888-8888-8888-8888-888888888888";
const WORK_ITEM = "99999999-9999-9999-9999-999999999999";
const ALLOCATION = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

function nodeRunRow(overrides: Record<string, unknown> = {}): Row {
  return {
    id: NODE_RUN,
    runId: RUN,
    nodeId: NODE,
    state: "created",
    attempt: 1,
    joinPolicy: null,
    assignedEmployeeId: null,
    assignedCloneId: null,
    ownerUserId: 991,
    inputSnapshot: {},
    result: null,
    checkpointSeq: 0,
    budgetAllocationId: ALLOCATION,
    dedupeKey: `${RUN}:${NODE}`,
    slaAt: null,
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

interface HarnessOptions {
  state?: string;
  withLease?: boolean;
  withBudget?: boolean;
  checkpointSeq?: number;
  fencingToken?: number;
  leaseToken?: number;
  completeAffected?: number;
  resumeAffected?: number;
  checkpointResult?: Record<string, unknown>;
  /** 节点定义上的 `sla_ms`（NULL/0 ⇒ start 不写 `sla_at`）。 */
  slaMs?: number | null;
}

function makeHarness(options: HarnessOptions = {}) {
  const leases = {
    acquire: jest.fn(async () => ({
      id: "lease-1",
      resourceKey: `node:${NODE_RUN}`,
      holderRunId: NODE_RUN,
      mode: "exclusive",
      fencingToken: options.fencingToken ?? 7,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    })),
  };
  const checkpoints = {
    recover: jest.fn(
      async () =>
        options.checkpointResult ?? {
          ok: true,
          checkpoint: { seq: 3, cursor: { eventSeq: 12 } },
        },
    ),
  };

  const repos: Record<string, AnyRepo> = {
    OrchestrationNodeRun: makeRepo("OrchestrationNodeRun", [
      nodeRunRow({
        state: options.state ?? "created",
        checkpointSeq: options.checkpointSeq ?? 0,
      }),
    ]),
    OrchestrationNode: makeRepo("OrchestrationNode", [
      {
        id: NODE,
        graphId: "graph-1",
        nodeKey: "e1",
        nodeType: "employee_node",
        joinPolicy: null,
        config: { employeeId: EMPLOYEE, policyVersion: "p4b-test" },
        slaMs: options.slaMs ?? null,
        maxAttempts: 1,
        createdAt: new Date("2026-12-14T00:00:00.000Z"),
      },
    ]),
    OrchestrationRun: makeRepo("OrchestrationRun", [
      { id: RUN, traceId: "trace-1", state: "running" },
    ]),
    EmployeeNode: makeRepo("EmployeeNode"),
    AgentRun: makeRepo("AgentRun"),
    OrchestrationTraceSpan: makeRepo("OrchestrationTraceSpan"),
  };
  const repoOf = (entity: { name: string }): AnyRepo => {
    const repo = repos[entity.name];
    if (!repo) throw new Error(`unexpected repository ${entity.name}`);
    return repo;
  };

  /** employee_node upsert 的命中分支（insert / update），供断言"恰好一次 upsert"。 */
  const upserts: Array<"insert" | "update"> = [];
  const query = jest.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.includes('"resource_lease"')) {
      return options.withLease === false
        ? []
        : [
            {
              id: "lease-active",
              fencingToken: String(options.leaseToken ?? 7),
            },
          ];
    }
    if (sql.includes('"budget_allocation"')) {
      return options.withBudget === false
        ? []
        : [{ id: ALLOCATION, reserved: "5.0000" }];
    }
    if (sql.includes('INSERT INTO "employee_node"')) {
      // 单条原子 upsert：冲突时只覆盖快照列（id / 身份列不动）。
      expect(sql).toContain("ON CONFLICT");
      expect(sql).toContain("COALESCE(\"clone_id\"::text, '')");
      const [
        nodeId,
        employeeId,
        cloneId,
        ownerUserId,
        grantSnapshot,
        policyVersion,
        managerEmployeeId,
        humanOwnerUserId,
      ] = (_params ?? []) as [
        string,
        string,
        string | null,
        number | null,
        string,
        string,
        string | null,
        number | null,
      ];
      const patch = {
        ownerUserId,
        grantSnapshot: JSON.parse(String(grantSnapshot)),
        policyVersion,
        managerEmployeeId,
        humanOwnerUserId,
      };
      const row = repos.EmployeeNode.rows.find(
        (r) =>
          r.nodeId === nodeId &&
          r.employeeId === employeeId &&
          (r.cloneId ?? null) === (cloneId ?? null),
      );
      if (row) {
        Object.assign(row, patch);
        upserts.push("update");
        return [{ id: row.id }];
      }
      const created = {
        id: `employee-node-${repos.EmployeeNode.rows.length + 1}`,
        nodeId,
        employeeId,
        cloneId,
        ...patch,
      };
      repos.EmployeeNode.rows.push(created);
      upserts.push("insert");
      return [{ id: created.id }];
    }
    if (
      sql.includes('UPDATE "orchestration_node_run"') &&
      sql.includes("'queued'")
    ) {
      if (options.resumeAffected === 0) return [];
      const row = repos.OrchestrationNodeRun.rows[0];
      row.state = "queued";
      row.checkpointSeq = Math.max(Number(row.checkpointSeq ?? 0), 3);
      return [{ id: row.id }];
    }
    if (
      sql.includes('UPDATE "orchestration_node_run"') &&
      sql.includes("RETURNING")
    ) {
      if (options.completeAffected === 0) return [];
      const row = repos.OrchestrationNodeRun.rows[0];
      row.state = "succeeded";
      row.result = {};
      return [{ id: row.id, state: "succeeded", result: {}, attempt: 1 }];
    }
    return [];
  });

  const manager = {
    query,
    getRepository: jest.fn(repoOf),
    insert: jest.fn(
      async (entity: { name: string }, payload: Record<string, unknown>) =>
        repoOf(entity).insert(payload),
    ),
  };
  const dataSource = {
    manager,
    getRepository: jest.fn(repoOf),
    query,
    transaction: jest.fn(async (fn: (m: typeof manager) => Promise<unknown>) =>
      fn(manager),
    ),
  };
  const service = new NodeRuntimeService(
    dataSource as never,
    leases as never,
    checkpoints as never,
  );
  return {
    service,
    repos,
    query,
    manager,
    dataSource,
    leases,
    checkpoints,
    upserts,
  };
}

async function captureError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    expect(err).toBeInstanceOf(Error);
    const appErr = err as AppError;
    expect(typeof appErr.errorCode).toBe("string");
    return appErr;
  }
  throw new Error("expected AppError, but call resolved");
}

const ACTOR = { userId: 991, username: "admin" };

describe("NodeRuntimeService.claim（条件写 + fencing 句柄）", () => {
  it("created→queued 且返回租约 fencing 句柄", async () => {
    const h = makeHarness();
    const handle = await h.service.claim(NODE_RUN, ACTOR);
    expect(handle).toMatchObject({
      nodeRunId: NODE_RUN,
      runId: RUN,
      state: "queued",
      attempt: 1,
      resourceKey: `node:${NODE_RUN}`,
      leaseId: "lease-1",
      fencingToken: 7,
      traceId: "trace-1",
      actor: ACTOR,
    });
    expect(h.repos.OrchestrationNodeRun.rows[0].state).toBe("queued");
    expect(h.leases.acquire).toHaveBeenCalledWith(
      `node:${NODE_RUN}`,
      NODE_RUN,
      300,
      "exclusive",
    );
  });

  it("并发抢占：第二次 claim 409 ORCH_NODE_NOT_RUNNABLE，租约只换发一次", async () => {
    const h = makeHarness();
    await h.service.claim(NODE_RUN, ACTOR);
    const err = await captureError(() => h.service.claim(NODE_RUN, ACTOR));
    expect(err.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
    expect(h.leases.acquire).toHaveBeenCalledTimes(1);
    expect(h.repos.OrchestrationNodeRun.rows[0].state).toBe("queued");
  });

  it("非 created 状态直接 409", async () => {
    const h = makeHarness({ state: "running" });
    const err = await captureError(() => h.service.claim(NODE_RUN, ACTOR));
    expect(err.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
    expect(h.leases.acquire).not.toHaveBeenCalled();
  });
});

describe("NodeRuntimeService.start（门禁 + 事实行 + span）", () => {
  const input = { workItemId: WORK_ITEM };

  it("无有效租约：409 ORCH_LEASE_REQUIRED，零 agent_run / 零 span / 状态仍 queued", async () => {
    const h = makeHarness({ state: "queued", withLease: false });
    const err = await captureError(() => h.service.start(NODE_RUN, input));
    expect(err.errorCode).toBe("ORCH_LEASE_REQUIRED");
    expect(h.repos.AgentRun.inserts).toHaveLength(0);
    expect(h.repos.EmployeeNode.inserts).toHaveLength(0);
    expect(h.repos.OrchestrationTraceSpan.inserts).toHaveLength(0);
    expect(h.repos.OrchestrationNodeRun.rows[0].state).toBe("queued");
  });

  it("无预算预留：409 ORCH_BUDGET_REQUIRED，零 agent_run", async () => {
    const h = makeHarness({ state: "queued", withBudget: false });
    const err = await captureError(() => h.service.start(NODE_RUN, input));
    expect(err.errorCode).toBe("ORCH_BUDGET_REQUIRED");
    expect(h.repos.AgentRun.inserts).toHaveLength(0);
    expect(h.repos.OrchestrationNodeRun.rows[0].state).toBe("queued");
  });

  it("fencing token 过期：拒绝旧句柄，零 agent_run", async () => {
    const h = makeHarness({ state: "queued", leaseToken: 9 });
    const err = await captureError(() =>
      h.service.start(NODE_RUN, { ...input, fencingToken: 7 }),
    );
    expect(err.errorCode).toBe("ORCH_LEASE_REQUIRED");
    expect(h.repos.AgentRun.inserts).toHaveLength(0);
  });

  it("校验通过：employee_node + agent_run + node.start span 同事务落库", async () => {
    const h = makeHarness({ state: "queued" });
    const handle = await h.service.start(NODE_RUN, {
      ...input,
      grantSnapshot: { tools: ["read"] },
      inputSnapshot: { messageIds: ["m1"], secret: "do-not-log" },
      correlationId: "corr-1",
    });
    expect(handle.state).toBe("running");
    expect(handle.agentRunId).toBeTruthy();
    expect(handle.fencingToken).toBe(7);
    expect(handle.spanId).toBe(`node.start:${NODE_RUN}:1`);
    expect(h.repos.OrchestrationNodeRun.rows[0]).toMatchObject({
      state: "running",
      assignedEmployeeId: EMPLOYEE,
    });
    expect(h.upserts).toEqual(["insert"]);
    expect(h.repos.EmployeeNode.rows).toHaveLength(1);
    expect(h.repos.EmployeeNode.rows[0]).toMatchObject({
      nodeId: NODE,
      employeeId: EMPLOYEE,
      policyVersion: "p4b-test",
      grantSnapshot: { tools: ["read"] },
    });
    expect(h.repos.AgentRun.inserts[0]).toMatchObject({
      nodeRunId: NODE_RUN,
      workItemId: WORK_ITEM,
      employeeId: EMPLOYEE,
      attempt: 1,
      state: "running",
      idempotencyKey: `${NODE_RUN}:1`,
    });
    const span = h.repos.OrchestrationTraceSpan.inserts[0];
    expect(span).toMatchObject({
      traceId: "trace-1",
      spanId: `node.start:${NODE_RUN}:1`,
      kind: "node.start",
      runId: RUN,
      nodeRunId: NODE_RUN,
      correlationId: "corr-1",
    });
    // ADR-052：span payload 只写脱敏键名，禁止快照正文入表。
    expect(JSON.stringify(span.payload)).not.toContain("do-not-log");
  });

  it("节点声明 sla_ms：queued→running 的同一条件写里落 sla_at = started_at + sla_ms", async () => {
    const h = makeHarness({ state: "queued", slaMs: 60_000 });
    await h.service.start(NODE_RUN, input);
    const row = h.repos.OrchestrationNodeRun.rows[0];
    expect(row.slaAt).toBeInstanceOf(Date);
    expect(row.startedAt).toBeInstanceOf(Date);
    expect(
      (row.slaAt as Date).getTime() - (row.startedAt as Date).getTime(),
    ).toBe(60_000);
    // 与状态写是同一次 update（不是第二次写）：否则 409 分支会留下半写。
    expect(h.repos.OrchestrationNodeRun.updates).toHaveLength(1);
    expect(h.repos.OrchestrationNodeRun.updates[0].patch).toMatchObject({
      state: "running",
    });
  });

  it.each<[string, number | null]>([
    ["NULL", null],
    ["0", 0],
  ])(
    "节点 sla_ms 为 %s：不设 SLA（不写 sla_at），既有到期事实不被静默抹掉",
    async (_label, slaMs) => {
      const h = makeHarness({ state: "queued", slaMs });
      const existing = new Date("2026-12-14T01:00:00.000Z");
      h.repos.OrchestrationNodeRun.rows[0].slaAt = existing;
      await h.service.start(NODE_RUN, input);
      const patch = h.repos.OrchestrationNodeRun.updates[0].patch;
      expect("slaAt" in patch).toBe(false);
      expect(h.repos.OrchestrationNodeRun.rows[0].slaAt).toEqual(existing);
    },
  );

  it("重复 start 幂等：agent_run / span 数量不增加，第二次句柄标记 idempotent", async () => {
    const h = makeHarness({ state: "queued" });
    const first = await h.service.start(NODE_RUN, input);
    const second = await h.service.start(NODE_RUN, input);
    expect(first.idempotent).toBe(false);
    expect(second.idempotent).toBe(true);
    expect(second.agentRunId).toBe(first.agentRunId);
    expect(h.repos.AgentRun.inserts).toHaveLength(1);
    expect(h.repos.OrchestrationTraceSpan.inserts).toHaveLength(1);
  });

  it("queued 同 attempt 重入（resume/recover）：复用既有 agent_run/span、更新 employee_node，idempotent=false", async () => {
    const h = makeHarness({ state: "queued" });
    h.repos.EmployeeNode.rows.push({
      id: "employee-node-existing",
      nodeId: NODE,
      employeeId: EMPLOYEE,
      cloneId: null,
      ownerUserId: 991,
      grantSnapshot: { old: true },
      policyVersion: "old",
      managerEmployeeId: null,
      humanOwnerUserId: 991,
    });
    h.repos.AgentRun.rows.push({
      id: "agent-run-existing",
      nodeRunId: NODE_RUN,
      attempt: 1,
      workItemId: WORK_ITEM,
      employeeId: EMPLOYEE,
      cloneId: null,
      state: "paused",
      inputSnapshot: {},
      finishedAt: new Date("2026-12-15T00:00:00.000Z"),
      errorCode: "PAUSED",
    });
    h.repos.OrchestrationTraceSpan.rows.push({
      id: "span-existing",
      traceId: "trace-1",
      spanId: `node.start:${NODE_RUN}:1`,
      kind: "node.start",
    });

    const handle = await h.service.start(NODE_RUN, {
      ...input,
      grantSnapshot: { tools: ["read"] },
      policyVersion: "p4b-v2",
    });
    expect(handle).toMatchObject({
      state: "running",
      agentRunId: "agent-run-existing",
      spanId: `node.start:${NODE_RUN}:1`,
      idempotent: false,
    });
    // 走 upsert 的 update 分支：id 不变、只覆盖快照列。
    expect(h.upserts).toEqual(["update"]);
    expect(h.repos.EmployeeNode.rows).toHaveLength(1);
    expect(h.repos.EmployeeNode.rows[0]).toMatchObject({
      id: "employee-node-existing",
      grantSnapshot: { tools: ["read"] },
      policyVersion: "p4b-v2",
      ownerUserId: 991,
      managerEmployeeId: null,
      humanOwnerUserId: 991,
    });
    expect(h.repos.AgentRun.inserts).toHaveLength(0);
    expect(h.repos.AgentRun.updates).toHaveLength(1);
    expect(h.repos.AgentRun.updates[0]).toMatchObject({
      where: { id: "agent-run-existing", state: "paused" },
      patch: { state: "running", finishedAt: null, errorCode: null },
    });
    expect(h.repos.AgentRun.rows[0]).toMatchObject({
      id: "agent-run-existing",
      state: "running",
      finishedAt: null,
      errorCode: null,
    });
    expect(h.repos.OrchestrationTraceSpan.inserts).toHaveLength(0);
    expect(h.repos.OrchestrationTraceSpan.rows).toHaveLength(1);
    expect(h.repos.OrchestrationNodeRun.rows[0].state).toBe("running");
  });

  it("queued 重入且既有 agent_run 已 running：保持原行不更新，仍不重复 insert", async () => {
    const h = makeHarness({ state: "queued" });
    h.repos.EmployeeNode.rows.push({
      id: "employee-node-existing",
      nodeId: NODE,
      employeeId: EMPLOYEE,
      cloneId: null,
    });
    h.repos.AgentRun.rows.push({
      id: "agent-run-running",
      nodeRunId: NODE_RUN,
      attempt: 1,
      state: "running",
      inputSnapshot: {},
    });
    h.repos.OrchestrationTraceSpan.rows.push({
      id: "span-existing",
      traceId: "trace-1",
      spanId: `node.start:${NODE_RUN}:1`,
      kind: "node.start",
    });
    const handle = await h.service.start(NODE_RUN, input);
    expect(handle).toMatchObject({
      agentRunId: "agent-run-running",
      idempotent: false,
    });
    expect(h.repos.AgentRun.inserts).toHaveLength(0);
    expect(h.repos.AgentRun.updates).toHaveLength(0);
    expect(h.repos.OrchestrationTraceSpan.inserts).toHaveLength(0);
    expect(h.upserts).toEqual(["update"]);
    expect(h.repos.EmployeeNode.rows).toHaveLength(1);
    expect(h.repos.EmployeeNode.rows[0].id).toBe("employee-node-existing");
  });
});

describe("NodeRuntimeService.recover（检查点恢复 / fail-closed）", () => {
  it("成功：读 ok 分支并置回 queued，不自动重试、不新建 agent_run", async () => {
    const h = makeHarness({ state: "running", checkpointSeq: 2 });
    const handle = await h.service.recover(NODE_RUN, ACTOR);
    expect(handle).toMatchObject({
      nodeRunId: NODE_RUN,
      attempt: 1,
      state: "queued",
      checkpointSeq: 3,
      cursor: { eventSeq: 12 },
      actor: ACTOR,
    });
    expect(h.checkpoints.recover).toHaveBeenCalledWith({
      nodeRunId: NODE_RUN,
      attempt: 1,
      expectedFencingToken: 7,
    });
    expect(h.repos.AgentRun.inserts).toHaveLength(0);
    expect(h.repos.OrchestrationTraceSpan.inserts).toHaveLength(0);
  });

  it("失败：409 ORCH_RECOVERY_FAILED，保留检查点侧 fail-closed 状态，不自动重试", async () => {
    const h = makeHarness({
      state: "running",
      checkpointResult: {
        ok: false,
        reason: "lease fenced",
        state: "blocked",
        slaAt: "2026-12-14T01:00:00.000Z",
      },
    });
    const err = await captureError(() => h.service.recover(NODE_RUN, ACTOR));
    expect(err.errorCode).toBe("ORCH_RECOVERY_FAILED");
    expect(err.params).toMatchObject({
      reason: "lease fenced",
      state: "blocked",
    });
    expect(h.repos.AgentRun.inserts).toHaveLength(0);
    expect(h.repos.OrchestrationNodeRun.rows[0].state).toBe("running");
  });
});

describe("NodeRuntimeService.complete（条件终态 + 幂等）", () => {
  it("首次完成写 succeeded + node.end span", async () => {
    const h = makeHarness({ state: "running" });
    const handle = await h.service.complete(NODE_RUN, {
      result: { answer: "ok", secret: "hidden" },
    });
    expect(handle).toMatchObject({
      nodeRunId: NODE_RUN,
      state: "succeeded",
      idempotent: false,
      spanId: `node.end:${NODE_RUN}:1`,
    });
    expect(h.repos.OrchestrationNodeRun.rows[0].state).toBe("succeeded");
    const span = h.repos.OrchestrationTraceSpan.inserts[0];
    expect(span).toMatchObject({ kind: "node.end", spanId: handle.spanId });
    expect(JSON.stringify(span.payload)).not.toContain("hidden");
    expect(span.payload).toMatchObject({ resultKeys: ["answer", "secret"] });
  });

  it("重复完成幂等：不再写终态与 span", async () => {
    const h = makeHarness({ state: "succeeded" });
    const handle = await h.service.complete(NODE_RUN, { result: {} });
    expect(handle.idempotent).toBe(true);
    expect(handle.spanId).toBeNull();
    expect(h.repos.OrchestrationTraceSpan.inserts).toHaveLength(0);
  });

  it("并发完成（条件写 0 行）：读回现有终态，零新增 span", async () => {
    const h = makeHarness({ state: "running", completeAffected: 0 });
    const handle = await h.service.complete(NODE_RUN, { state: "failed" });
    expect(handle.idempotent).toBe(true);
    expect(h.repos.OrchestrationTraceSpan.inserts).toHaveLength(0);
  });
});

describe("NodeRuntimeService.start · P1-5 因果父（lead 接线）", () => {
  const input = { workItemId: WORK_ITEM };

  /** 在既有默认 query 实现上叠加两条 P1-5 只读 SQL 的桩，其余照原样透传。 */
  function withCausalStubs(
    h: ReturnType<typeof makeHarness>,
    stub: { upstream?: unknown[]; graphStart?: unknown[] },
  ) {
    // 既有 mock 的返回类型是几条具体 SQL 结果的联合，桩要返回别的形状 ⇒ 断言成 never
    // 只在这一处越过类型，不把整份 spec 的 query 放宽成 any。
    const base = h.query.getMockImplementation() as
      ((sql: string, params?: unknown[]) => Promise<unknown[]>) | undefined;
    h.query.mockImplementation((async (
      sql: string,
      params?: unknown[],
    ): Promise<unknown[]> => {
      if (sql.includes('"orchestration_edge"')) return stub.upstream ?? [];
      if (sql.includes("graph.start")) return stub.graphStart ?? [];
      return base ? base(sql, params) : [];
    }) as never);
  }

  it("有入边上游：父 span 是上游 node.end，extras 进 payload.causal", async () => {
    const h = makeHarness({ state: "queued" });
    withCausalStubs(h, {
      upstream: [{ nodeRunId: "up-node-run", nodeId: "up-node", attempt: 2 }],
      graphStart: [{ spanId: "graph.start:trace-1:root" }],
    });
    await h.service.start(NODE_RUN, input);
    const span = h.repos.OrchestrationTraceSpan.inserts[0];
    // 上游 attempt=2 ⇒ node.end 的 id 口径带 attempt，不是恒 1。
    expect(span.parentSpanId).toBe("node.end:up-node-run:2");
    expect(span.payload).toMatchObject({
      causal: {
        causalSource: "upstream_node_end",
        primaryUpstreamNodeRunId: "up-node-run",
        upstreamCount: 1,
      },
    });
  });

  it("无入边的根节点：回落 graph.start", async () => {
    const h = makeHarness({ state: "queued" });
    withCausalStubs(h, {
      upstream: [],
      graphStart: [{ spanId: "graph.start:trace-1:root" }],
    });
    await h.service.start(NODE_RUN, input);
    const span = h.repos.OrchestrationTraceSpan.inserts[0];
    expect(span.parentSpanId).toBe("graph.start:trace-1:root");
    expect(span.payload).toMatchObject({
      causal: { causalSource: "graph_start" },
    });
  });

  it("上游与 graph.start 都没有：null + causalSource=none（不编造父节点）", async () => {
    const h = makeHarness({ state: "queued" });
    withCausalStubs(h, { upstream: [], graphStart: [] });
    await h.service.start(NODE_RUN, input);
    const span = h.repos.OrchestrationTraceSpan.inserts[0];
    expect(span.parentSpanId).toBeNull();
    expect(span.payload).toMatchObject({ causal: { causalSource: "none" } });
  });
});
