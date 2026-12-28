/**
 * P4-E · 闸门自愈对账的真 PG e2e（AGENTS §4.4 第 3 级：真 Nest + 真 PG + 真服务）。
 *
 * 验的是一条**谁都没来收口**的缺口：收口的决定已经提交到库里，而节点还停在
 * running。两条真实来源：
 *
 *   · `human_approval`：通用裁决面 `EmployeeDecisionService.resolve()` 直接把闸门的
 *     审批单判成 decided（它不知道编排节点的存在，这正是问题所在）；
 *   · `wait_event`：事件投递回执先落库（`node_run.result.gateDeliveryReceipt`）、
 *     终态写随后；两段之间崩溃就只剩回执。本套件用一条 SQL 直接把回执写进
 *     `result` 来复现那个崩溃窗口（回执的写入方是投递路径，不是本切片）。
 *
 * 断言的都是**副作用**：node_run 终态与 result、agent_run 终态与 error_code、
 * 检查点种类序列、span 种类序列、预算 settled/reserved、租约行、审批单 applied、
 * graph.end 收束。只断「接口返回成功」不算验收。
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import type { INestApplication } from "@nestjs/common";
import { Client } from "pg";
import type { DataSource } from "typeorm";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { EmployeeBudgetService } from "../src/modules/employee/budget/employee-budget.service";
import { EmployeeDecisionService } from "../src/modules/employee/decision/employee-decision.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeLeaseService } from "../src/modules/employee/lease/employee-lease.service";
import { getRuntimeCountersSnapshot } from "../src/modules/metrics/runtime-metrics-entry";
import {
  ORCH_NODE_TRANSPORT,
  type OrchestrationDispatchAgentNodeInput,
} from "../src/modules/orchestration/dispatch/orchestration-dispatch.port";
import { AgentNodeCompletionService } from "../src/modules/orchestration/transport/agent-node-completion.service";
import { recordWaitEventDeliveryReceipt } from "../src/modules/orchestration/transport/gate-reconcile-support.util";
import { HumanApprovalTransportAdapter } from "../src/modules/orchestration/transport/human-approval-transport.adapter";
import { OrchestrationNodeReconcilerService } from "../src/modules/orchestration/transport/orchestration-node-reconciler.service";
import { OrchestrationNodeTransportAdapter } from "../src/modules/orchestration/transport/orchestration-node-transport.adapter";
import { ScriptSopTransportAdapter } from "../src/modules/orchestration/transport/script-sop-transport.adapter";
import { WaitEventTransportAdapter } from "../src/modules/orchestration/transport/wait-event-transport.adapter";

function envFileValue(key: string): string | undefined {
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

const PG = {
  host:
    process.env.DB_HOST && process.env.DB_HOST !== "postgres"
      ? process.env.DB_HOST
      : "127.0.0.1",
  port: Number(process.env.DB_PORT ?? 5432),
  user: process.env.DB_USERNAME ?? "autoflow",
  password: process.env.DB_PASSWORD ?? envFileValue("DB_PASSWORD") ?? "",
  adminDatabase: process.env.DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().replace(/-/g, "").slice(0, 8);
const DATABASE = `acf_gateheal_${RUN}`;
const REDIS_DB = "12";

let app: INestApplication;
let db: DataSource;
let transport: OrchestrationNodeTransportAdapter;
let approvals: HumanApprovalTransportAdapter;
let events: WaitEventTransportAdapter;
let completion: AgentNodeCompletionService;
let reconciler: OrchestrationNodeReconcilerService;
let leases: EmployeeLeaseService;
let decisions: EmployeeDecisionService;

function runMigrations(): void {
  execFileSync(
    "npx",
    [
      "ts-node",
      "-r",
      "tsconfig-paths/register",
      "src/migration-lock-cli.ts",
      "up",
    ],
    {
      cwd: path.resolve(__dirname, ".."),
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        DB_HOST: PG.host,
        DB_PORT: String(PG.port),
        DB_USERNAME: PG.user,
        DB_PASSWORD: PG.password,
        DB_DATABASE: DATABASE,
      },
      stdio: "pipe",
      timeout: 480_000,
    },
  );
}

async function withAdminClient<T>(
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const attempt = async (database: string): Promise<T> => {
    const client = new Client({
      host: PG.host,
      port: PG.port,
      user: PG.user,
      password: PG.password,
      database,
    });
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  };
  try {
    return await attempt(PG.adminDatabase);
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code !== "3D000" && code !== "42P04") throw err;
    return attempt("postgres");
  }
}

function resolveOptional<T>(token: unknown): T | null {
  try {
    return app.get<T>(token as never, { strict: false }) ?? null;
  } catch {
    return null;
  }
}

function resolveOrBuild<T>(token: unknown, build: () => T, label: string): T {
  const found = resolveOptional<T>(token);
  if (found) return found;
  console.warn(
    `[gate self-heal e2e] ${label} 未在容器注册，使用真实依赖手工装配`,
  );
  return build();
}

beforeAll(async () => {
  await withAdminClient(async (client) => {
    await client.query(`DROP DATABASE IF EXISTS "${DATABASE}"`);
    await client.query(`CREATE DATABASE "${DATABASE}"`);
  });
  runMigrations();

  process.env.DB_HOST = PG.host;
  process.env.DB_PORT = String(PG.port);
  process.env.DB_USERNAME = PG.user;
  process.env.DB_PASSWORD = PG.password;
  process.env.DB_DATABASE = DATABASE;
  process.env.REDIS_DB = REDIS_DB;

  /* eslint-disable @typescript-eslint/no-require-imports */
  const helper =
    require("./helpers/app.helper") as typeof import("./helpers/app.helper");
  app = await helper.createTestApp();
  const { DataSource: DataSourceToken } =
    require("typeorm") as typeof import("typeorm");
  /* eslint-enable @typescript-eslint/no-require-imports */

  db = app.get<DataSource>(DataSourceToken);
  completion = app.get(AgentNodeCompletionService);
  reconciler = app.get(OrchestrationNodeReconcilerService);
  leases = app.get(EmployeeLeaseService);
  decisions = app.get(EmployeeDecisionService);
  const budget = app.get(EmployeeBudgetService);

  approvals = resolveOrBuild(
    HumanApprovalTransportAdapter,
    () => new HumanApprovalTransportAdapter(db, budget, leases, completion),
    "HumanApprovalTransportAdapter",
  );
  events = resolveOrBuild(
    WaitEventTransportAdapter,
    () => new WaitEventTransportAdapter(db, budget, leases, completion),
    "WaitEventTransportAdapter",
  );
  const fromContainer =
    resolveOptional<OrchestrationNodeTransportAdapter>(ORCH_NODE_TRANSPORT);
  const containerHasGates =
    Boolean(fromContainer) &&
    Boolean(
      (fromContainer as unknown as { waitEvent?: unknown } | null)?.waitEvent,
    );
  transport = containerHasGates
    ? (fromContainer as OrchestrationNodeTransportAdapter)
    : new OrchestrationNodeTransportAdapter(
        db,
        app.get(AgentSessionService),
        app.get(EmployeeThreadService),
        app.get(AgentEventStreamService),
        completion,
        app.get(ScriptSopTransportAdapter),
        approvals,
        events,
      );
}, 600_000);

afterAll(async () => {
  try {
    await app?.close();
  } catch {
    // 关停失败不该掩盖断言结果。
  }
  if (!process.env.GATE_KEEP_DB) {
    await withAdminClient(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    }).catch(() => undefined);
  } else {
    console.warn(
      `[gate self-heal e2e] GATE_KEEP_DB=1 → 保留数据库 ${DATABASE}`,
    );
  }
});

// ── 夹具 ──────────────────────────────────────────────────────────────────

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const rows = (await db.query(sql, params)) as unknown;
  if (Array.isArray(rows) && Array.isArray(rows[0])) {
    return ((rows[0] as T[]) ?? []) as T[];
  }
  return ((rows as T[]) ?? []) as T[];
}

interface Fixture {
  graphId: string;
  nodeId: string;
  runId: string;
  nodeRunId: string;
  agentRunId: string;
  workItemId: string;
  traceId: string;
  allocationId: string;
  employeeId: string;
  leaseId: string;
  fencingToken: number;
}

interface SeedOptions {
  nodeType?: "human_approval" | "wait_event";
  config?: Record<string, unknown>;
  reserved?: string;
}

/**
 * 一个 running 的闸门节点实例（图 + 节点 + run + node_run + agent_run + 预算 +
 * 节点租约 + 员工行）。与 `orchestration-node-gates.e2e-spec.ts` 的夹具同形：
 * 刻意不走 `NodeRuntimeService.start`，因为本套件验的是「节点已经 running
 * 之后」的自愈收口。
 */
async function seed(options: SeedOptions = {}): Promise<Fixture> {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const agentRunId = randomUUID();
  const workItemId = randomUUID();
  const traceId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();

  await q(
    `INSERT INTO "employee" ("id","name","status")
     VALUES ($1,$2,'published')`,
    [employeeId, `heal-emp-${RUN}-${employeeId.slice(0, 6)}`],
  );
  await q(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1,$2,1,$3,'{"nodes":1}'::jsonb,'active',$4)`,
    [graphId, `heal-graph-${RUN}`, employeeId, `heal-graph:${graphId}`],
  );
  await q(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts")
     VALUES ($1,$2,$3,$4,$5::jsonb,1)`,
    [
      nodeId,
      graphId,
      `heal-${RUN}-${graphId.slice(0, 4)}`,
      options.nodeType ?? "human_approval",
      JSON.stringify(options.config ?? {}),
    ],
  );
  await q(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1,$2,1,$3,$4,'running',$5)`,
    [runId, graphId, workItemId, traceId, `heal-run:${runId}`],
  );
  await q(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled")
     VALUES ($1,'employee',$2, tstzrange(now() - interval '1 hour', now() + interval '1 day'),
             10.0000, $3::numeric, 0.0000)`,
    [allocationId, employeeId, options.reserved ?? "4.0000"],
  );
  await q(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "budget_allocation_id","owner_user_id","dedupe_key","started_at","sla_at")
     VALUES ($1,$2,$3,'running',1,$4::jsonb,0,$5,NULL,$6, now(), $7)`,
    [
      nodeRunId,
      runId,
      nodeId,
      JSON.stringify({}),
      allocationId,
      `${runId}:${nodeId}`,
      // 期限留足：本套件不许 SLA 扫描参与判定（那是另一条收口路径）。
      new Date(Date.now() + 900_000),
    ],
  );
  await q(
    `INSERT INTO "agent_run"
       ("id","node_run_id","work_item_id","employee_id","attempt","state","idempotency_key",
        "input_snapshot")
     VALUES ($1,$2,$3,$4,1,'running',$5,'{}'::jsonb)`,
    [
      agentRunId,
      nodeRunId,
      workItemId,
      employeeId,
      `heal-agent-run:${agentRunId}`,
    ],
  );

  const lease = await leases.acquire(
    `node:${nodeRunId}`,
    nodeRunId,
    300,
    "exclusive",
  );
  return {
    graphId,
    nodeId,
    runId,
    nodeRunId,
    agentRunId,
    workItemId,
    traceId,
    allocationId,
    employeeId,
    leaseId: lease.id,
    fencingToken: Number(lease.fencingToken),
  };
}

function portInput(
  f: Fixture,
  overrides: Partial<OrchestrationDispatchAgentNodeInput> = {},
): OrchestrationDispatchAgentNodeInput {
  return {
    nodeRunId: f.nodeRunId,
    runId: f.runId,
    nodeId: f.nodeId,
    attempt: 1,
    agentRunId: f.agentRunId,
    workItemId: f.workItemId,
    employeeId: f.employeeId,
    cloneId: null,
    ownerUserId: null,
    budgetAllocationId: f.allocationId,
    traceId: f.traceId,
    inputSnapshot: {},
    lease: { leaseId: f.leaseId, fencingToken: f.fencingToken },
    correlationId: null,
    ...overrides,
  };
}

async function nodeState(nodeRunId: string): Promise<{
  state: string;
  result: Record<string, unknown> | null;
  checkpointSeq: number;
}> {
  const [row] = await q<{
    state: string;
    result: Record<string, unknown> | null;
    checkpointSeq: number;
  }>(
    `SELECT "state","result","checkpoint_seq" AS "checkpointSeq"
       FROM "orchestration_node_run" WHERE "id" = $1`,
    [nodeRunId],
  );
  return row;
}

async function agentRunOf(
  agentRunId: string,
): Promise<{ state: string; errorCode: string | null }> {
  const [row] = await q<{ state: string; errorCode: string | null }>(
    `SELECT "state","error_code" AS "errorCode" FROM "agent_run" WHERE "id" = $1`,
    [agentRunId],
  );
  return row;
}

async function ticketsOf(
  nodeRunId: string,
  attempt = 1,
): Promise<
  Array<{
    id: string;
    status: string;
    chosen: string | null;
    rationale: string | null;
    decidedBy: string | null;
  }>
> {
  return q(
    `SELECT "id","status","chosen","rationale","decided_by" AS "decidedBy"
       FROM "employee_decision"
      WHERE "subject_type" = 'orchestration_node_run' AND "subject_id" = $1
      ORDER BY "created_at", "id"`,
    [`${nodeRunId}:a${attempt}`],
  );
}

async function checkpointsOf(
  nodeRunId: string,
): Promise<
  Array<{ seq: number; kind: string; cursor: Record<string, unknown> }>
> {
  return q(
    `SELECT "seq","kind","cursor" FROM "agent_checkpoint"
      WHERE "node_run_id" = $1 ORDER BY "seq"`,
    [nodeRunId],
  );
}

async function spansOf(
  nodeRunId: string,
): Promise<Array<{ spanId: string; kind: string }>> {
  return q(
    `SELECT "span_id" AS "spanId","kind" FROM "orchestration_trace_span"
      WHERE "node_run_id" = $1 ORDER BY "started_at", "id"`,
    [nodeRunId],
  );
}

async function budgetOf(
  allocationId: string,
): Promise<{ reserved: number; settled: number }> {
  const [row] = await q<{ reserved: string; settled: string }>(
    `SELECT "reserved"::text AS "reserved","settled"::text AS "settled"
       FROM "budget_allocation" WHERE "id" = $1`,
    [allocationId],
  );
  return { reserved: Number(row.reserved), settled: Number(row.settled) };
}

async function leaseCount(leaseId: string): Promise<number> {
  const [row] = await q<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "id" = $1`,
    [leaseId],
  );
  return Number(row.n);
}

async function graphEndCount(runId: string): Promise<number> {
  const [row] = await q<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM "orchestration_trace_span"
      WHERE "run_id" = $1 AND "kind" = 'graph.end'`,
    [runId],
  );
  return Number(row.n);
}

/**
 * 复现「回执已落库、终态没写上」的崩溃窗口。
 *
 * 回执由 `recordWaitEventDeliveryReceipt()` 写（**生产投递路径 `deliverEvent()`
 * 用的是同一个函数**，第 18 批已接线），这里写完就停 = 模拟「进程在终态写之前被杀」。
 * 这样这条产物既是崩溃窗口的模拟，也是对回执写本身在真 PG 上的校验
 * （jsonb 合并 + `state='running'` 条件写）。
 */
async function writeDeliveryReceipt(
  nodeRunId: string,
  eventKey: string,
  eventPayload: Record<string, unknown>,
): Promise<boolean> {
  const { recorded } = await recordWaitEventDeliveryReceipt(db, {
    nodeRunId,
    attempt: 1,
    eventKey,
    eventPayload,
    receivedAt: new Date("2030-01-01T00:00:00.000Z"),
  });
  return recorded;
}

// ── A. human_approval：审批单已 decided、节点仍 running ───────────────────

describe("A · human_approval 自愈（通用裁决面判掉单据后节点仍 running）", () => {
  it("allow ⇒ 自愈成 succeeded（node_done + node.end + 结算 + 释租 + 单据 applied + graph.end）", async () => {
    const f = await seed({ config: { question: "上线？" } });
    await transport.dispatchAgentNode(portInput(f));

    const [ticket] = await ticketsOf(f.nodeRunId);
    expect(ticket.status).toBe("proposed");

    // 通用裁决面：它不知道编排节点的存在，这正是僵尸节点的真实来源。
    await decisions.resolve(ticket.id, {
      chosen: "allow",
      rationale: "通用裁决面放行",
    });

    expect((await ticketsOf(f.nodeRunId))[0].status).toBe("decided");
    expect((await nodeState(f.nodeRunId)).state).toBe("running");

    const sweep = await reconciler.reconcileOnce(new Date(), { limit: 200 });
    expect(
      sweep.reconciled.filter((row) => row.nodeRunId === f.nodeRunId),
    ).toEqual([{ nodeRunId: f.nodeRunId, action: "succeeded" }]);

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("succeeded");
    expect(String(node.result?.decision)).toBe("allow");
    expect(node.result?.errorCode).toBeNull();
    expect(node.checkpointSeq).toBe(2);

    const agentRun = await agentRunOf(f.agentRunId);
    expect(agentRun.state).toBe("succeeded");
    expect(agentRun.errorCode).toBeNull();

    expect((await checkpointsOf(f.nodeRunId)).map((cp) => cp.kind)).toEqual([
      "await_approval",
      "node_done",
    ]);
    expect((await spansOf(f.nodeRunId)).map((span) => span.kind)).toEqual([
      "checkpoint.write",
      "node.end",
    ]);

    const after = (await ticketsOf(f.nodeRunId))[0];
    expect(after).toMatchObject({ status: "applied", chosen: "allow" });

    const budget = await budgetOf(f.allocationId);
    // 闸门无模型用量，预留全额归还。
    expect(budget.settled).toBeCloseTo(0, 4);
    expect(budget.reserved).toBeCloseTo(0, 4);
    expect(await leaseCount(f.leaseId)).toBe(0);
    // 唯一节点已终态 ⇒ graph.end 收束（与人工路径同一收束口径）。
    expect(await graphEndCount(f.runId)).toBe(1);
  }, 180_000);

  it("deny ⇒ 自愈成 failed + ORCH_HUMAN_APPROVAL_DENIED（预算退回、释租）", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));

    const [ticket] = await ticketsOf(f.nodeRunId);
    await decisions.resolve(ticket.id, {
      chosen: "deny",
      rationale: "通用裁决面拒绝",
    });

    const sweep = await reconciler.reconcileOnce(new Date(), { limit: 200 });
    expect(sweep.failed.map((row) => row.nodeRunId)).not.toContain(f.nodeRunId);

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("failed");
    expect(String(node.result?.errorCode)).toBe("ORCH_HUMAN_APPROVAL_DENIED");

    const agentRun = await agentRunOf(f.agentRunId);
    expect(agentRun.state).toBe("failed");
    expect(agentRun.errorCode).toBe("ORCH_HUMAN_APPROVAL_DENIED");

    expect((await checkpointsOf(f.nodeRunId)).map((cp) => cp.kind)).toEqual([
      "await_approval",
      "node_failed",
    ]);
    expect((await spansOf(f.nodeRunId)).map((span) => span.kind)).toEqual([
      "checkpoint.write",
      "node.end",
    ]);
    expect((await ticketsOf(f.nodeRunId))[0]).toMatchObject({
      status: "applied",
      chosen: "deny",
    });

    const budget = await budgetOf(f.allocationId);
    expect(budget.reserved).toBeCloseTo(0, 4);
    expect(budget.settled).toBeCloseTo(0, 4);
    expect(await leaseCount(f.leaseId)).toBe(0);
  }, 180_000);
});

// ── B. wait_event：投递回执已落库、节点仍 running ──────────────────────────

describe("B · wait_event 自愈（回执已 delivered、终态没写上）", () => {
  it("自愈成 succeeded，事件键与载荷原样保留（node_done + 结算 + 释租）", async () => {
    const f = await seed({
      nodeType: "wait_event",
      config: { eventKey: "deploy.done" },
    });
    await transport.dispatchAgentNode(portInput(f));
    // 回执真的写进去了（这一步本身就是真 PG 上的 jsonb 合并校验）；随后「崩溃」。
    expect(
      await writeDeliveryReceipt(f.nodeRunId, "deploy.done", { sha: "abc123" }),
    ).toBe(true);

    expect((await nodeState(f.nodeRunId)).state).toBe("running");

    const sweep = await reconciler.reconcileOnce(new Date(), { limit: 200 });
    expect(
      sweep.reconciled.filter((row) => row.nodeRunId === f.nodeRunId),
    ).toEqual([{ nodeRunId: f.nodeRunId, action: "succeeded" }]);

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("succeeded");
    expect(String(node.result?.eventKey)).toBe("deploy.done");
    expect(node.result?.eventPayload).toEqual({ sha: "abc123" });
    expect(String(node.result?.receivedAt)).toBe("2030-01-01T00:00:00.000Z");

    expect((await checkpointsOf(f.nodeRunId)).map((cp) => cp.kind)).toEqual([
      "await_approval",
      "node_done",
    ]);
    expect((await spansOf(f.nodeRunId)).map((span) => span.kind)).toEqual([
      "checkpoint.write",
      "node.end",
    ]);
    expect((await agentRunOf(f.agentRunId)).state).toBe("succeeded");

    const budget = await budgetOf(f.allocationId);
    expect(budget.settled).toBeCloseTo(0, 4);
    expect(budget.reserved).toBeCloseTo(0, 4);
    expect(await leaseCount(f.leaseId)).toBe(0);
    expect(await graphEndCount(f.runId)).toBe(1);

    // 已终态后再写回执 ⇒ 条件写 0 行（不会把终态节点重新拉回候选集）。
    expect(
      await writeDeliveryReceipt(f.nodeRunId, "deploy.done", { sha: "abc123" }),
    ).toBe(false);
  }, 180_000);
});

// ── C. 不该动的两种情形 + 幂等 ────────────────────────────────────────────

describe("C · 不误动与幂等", () => {
  it("审批单仍 proposed ⇒ 零动作；收口一次后重复扫描零新增", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));
    const before = {
      checkpoints: (await checkpointsOf(f.nodeRunId)).length,
      spans: (await spansOf(f.nodeRunId)).length,
    };

    // ① 单据仍是 proposed：自愈没有「决定」可依，一格不动。
    const first = await reconciler.reconcileOnce(new Date(), { limit: 200 });
    expect(first.reconciled.map((row) => row.nodeRunId)).not.toContain(
      f.nodeRunId,
    );
    expect(first.failed.map((row) => row.nodeRunId)).not.toContain(f.nodeRunId);
    expect((await nodeState(f.nodeRunId)).state).toBe("running");
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(before.checkpoints);
    expect(await spansOf(f.nodeRunId)).toHaveLength(before.spans);
    expect(await leaseCount(f.leaseId)).toBe(1);

    // ② 真的有了决定 ⇒ 收口一次。
    const [ticket] = await ticketsOf(f.nodeRunId);
    await decisions.resolve(ticket.id, {
      chosen: "allow",
      rationale: "第二次扫描前放行",
    });
    const second = await reconciler.reconcileOnce(new Date(), { limit: 200 });
    expect(
      second.reconciled.filter((row) => row.nodeRunId === f.nodeRunId),
    ).toHaveLength(1);
    expect((await nodeState(f.nodeRunId)).state).toBe("succeeded");

    // ③ 已终态 ⇒ 再扫两拍都是零新增（不二次结算、不二次写检查点/span）。
    const settleAfter = await budgetOf(f.allocationId);
    for (const _ of [1, 2]) {
      const again = await reconciler.reconcileOnce(new Date(), { limit: 200 });
      expect(again.reconciled.map((row) => row.nodeRunId)).not.toContain(
        f.nodeRunId,
      );
      expect(again.failed.map((row) => row.nodeRunId)).not.toContain(
        f.nodeRunId,
      );
    }
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(2);
    expect(await spansOf(f.nodeRunId)).toHaveLength(2);
    expect(await budgetOf(f.allocationId)).toEqual(settleAfter);
  }, 180_000);
});

describe("历史 graph.end 恢复", () => {
  const oldEnd = "2026-09-07 10:01:00.123456+00";
  const lastNodeEnd = "2026-09-07 10:02:00.123456+00";

  async function historical(
    runState: string,
    nodeState: string,
    nodeEnd = oldEnd,
  ) {
    const f = await seed();
    await q(
      `UPDATE "orchestration_run" SET "state" = $2,
          "created_at" = '2026-09-07 10:00:00.654321+00' WHERE "id" = $1`,
      [f.runId, runState],
    );
    await q(
      `UPDATE "orchestration_node_run" SET "state" = $2, "finished_at" = $3
        WHERE "id" = $1`,
      [f.nodeRunId, nodeState, nodeEnd],
    );
    await q(
      `INSERT INTO "orchestration_trace_span"
          ("run_id","trace_id","span_id","kind","started_at","ended_at")
       VALUES ($1,$2,'old-end','graph.end',$3,$3)`,
      [f.runId, f.traceId, oldEnd],
    );
    return f;
  }

  async function runState(f: Fixture, finishedAt: string | null = null) {
    const [row] = await q(
      `SELECT "state", "finished_at" IS NOT DISTINCT FROM $2::timestamptz AS "sameTime"
         FROM "orchestration_run" WHERE "id" = $1`,
      [f.runId, finishedAt],
    );
    return row;
  }

  it("沿用实际结束时刻，重复扫描保留原 span 且不增加当期计数", async () => {
    const a = await historical(
      "created",
      "succeeded",
      "2026-09-07 10:00:10.123456+00",
    );
    const b = await historical("running", "failed", lastNodeEnd);
    const terminals = () =>
      Array.from(
        getRuntimeCountersSnapshot().get(
          "autoflow_orchestration_run_terminal_total",
        ) ?? [],
      );
    const before = terminals();
    await reconciler.reconcileOnce();
    await reconciler.reconcileOnce();
    expect(await runState(a, oldEnd)).toEqual({
      state: "succeeded",
      sameTime: true,
    });
    expect(await runState(b, lastNodeEnd)).toEqual({
      state: "failed",
      sameTime: true,
    });
    for (const f of [a, b]) {
      expect(
        await q(
          `SELECT "span_id" FROM "orchestration_trace_span" WHERE "run_id" = $1`,
          [f.runId],
        ),
      ).toEqual([{ span_id: "old-end" }]);
      expect(await budgetOf(f.allocationId)).toEqual({
        reserved: 4,
        settled: 0,
      });
    }
    expect(terminals()).toEqual(before);
  }, 180_000);

  it("限一条翻页：有未建行后继的图不能抢占后续整批修复", async () => {
    const waiting = await historical("created", "succeeded");
    const later = await historical("running", "succeeded");
    await q(
      `WITH next_node AS (
         INSERT INTO "orchestration_node" ("graph_id","node_key","node_type")
         VALUES ($1,'pending-child','wait_event') RETURNING "id"
       ) INSERT INTO "orchestration_edge" ("graph_id","from_node_id","to_node_id")
         SELECT $1,$2,"id" FROM next_node`,
      [waiting.graphId, waiting.nodeId],
    );
    await reconciler.reconcileOnce(new Date(), { limit: 1 });
    expect(await runState(later)).toEqual({ state: "running", sameTime: true });
    await reconciler.reconcileOnce(new Date(), { limit: 1 });
    expect(await runState(later, oldEnd)).toEqual({
      state: "succeeded",
      sameTime: true,
    });
    expect(await runState(waiting)).toEqual({
      state: "created",
      sameTime: true,
    });
    await reconciler.reconcileOnce();
  }, 180_000);

  it("跳过正被干预的运行，释放行锁后再恢复", async () => {
    const busy = await historical("running", "succeeded");
    const free = await historical("running", "succeeded");
    await db.transaction(async (manager) => {
      await manager.query(
        `SELECT "id" FROM "orchestration_run" WHERE "id" = $1 FOR NO KEY UPDATE`,
        [busy.runId],
      );
      await reconciler.reconcileOnce();
      expect(await runState(busy)).toEqual({
        state: "running",
        sameTime: true,
      });
      expect(await runState(free, oldEnd)).toEqual({
        state: "succeeded",
        sameTime: true,
      });
    });
    await reconciler.reconcileOnce();
    expect(await runState(busy, oldEnd)).toEqual({
      state: "succeeded",
      sameTime: true,
    });
  }, 180_000);

  it("跳过人工态、在途、暂停、无节点或缺少同一 trace 的 graph.end 的运行", async () => {
    const pending = [
      await historical("running", "blocked"),
      await historical("running", "escalated"),
      await historical("running", "queued"),
    ];
    const paused = await historical("paused", "cancelled");
    const empty = await historical("running", "succeeded");
    await q(`DELETE FROM "agent_run" WHERE "id" = $1`, [empty.agentRunId]);
    await q(`DELETE FROM "orchestration_node_run" WHERE "id" = $1`, [
      empty.nodeRunId,
    ]);
    const unrelated = await historical("running", "succeeded");
    await q(
      `UPDATE "orchestration_trace_span" SET "trace_id" = $2 WHERE "run_id" = $1`,
      [unrelated.runId, randomUUID()],
    );
    const missing = await historical("running", "succeeded");
    await q(`DELETE FROM "orchestration_trace_span" WHERE "run_id" = $1`, [
      missing.runId,
    ]);
    await reconciler.reconcileOnce();
    for (const f of [...pending, empty, unrelated, missing]) {
      expect(await runState(f)).toEqual({ state: "running", sameTime: true });
    }
    expect(await graphEndCount(missing.runId)).toBe(0);
    expect(await runState(paused)).toEqual({ state: "paused", sameTime: true });
  }, 180_000);
});
