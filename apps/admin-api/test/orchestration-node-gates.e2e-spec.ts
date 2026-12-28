/**
 * P4-D · `human_approval` / `wait_event` 闸门——**真实进程内集成** e2e
 * （AGENTS §4.4 第 3 级）。
 *
 * ## 覆盖什么
 * 真 PG（独立数据库 + 全量迁移）+ 真 Nest（完整 `AppModule`）+ 真 Redis/BullMQ +
 * 真 `AgentNodeCompletionService` / `NodeRuntimeService` /
 * `OrchestrationNodeReconcilerService` / 员工预算与租约服务。**没有假传输层、
 * 没有内存仓储**：
 *   · dispatch 不再 `unsupported_node_type`：两类闸门建事实行后节点保持 running；
 *   · 审批 pending → approve ⇒ 节点 succeeded（run 交给下游继续收束）；
 *   · deny ⇒ 节点 failed 且留痕；
 *   · 重复 approve ⇒ 幂等（零新增检查点/span、不二次结算）；
 *   · 旧 fencing token / 旧 attempt ⇒ 409 `ORCH_CHECKPOINT_FENCED`；
 *   · 红档 + 非 ADMIN ⇒ 403 零写入；
 *   · 过期审批单 ⇒ 409 零写入；
 *   · wait_event 事件到达 ⇒ succeeded + 载荷落 `node_run.result`；
 *   · 同一事件重复到达 ⇒ 幂等；
 *   · SLA 超时 ⇒ `escalated`（真 `sweepSlaBreaches`，不释租约、不结算预算），
 *     迟到事件 409；
 *   · `merge_decision` 仍 fail-closed（本切片没有给它载体）。
 *
 * ## 装配说明（唯一的非生产路径）
 * 两个闸门适配器与端口适配器的 **provider 注册在集成步骤完成**，本 spec 因此
 * 优先从容器取（`app.get`），取不到时用真实依赖手工装配同一批实例：
 * 依赖全是容器里的真实单例（DataSource / 预算 / 租约 / 完成回写服务），
 * 区别只在「谁来 new」。注册落地后本 spec 会自动走容器路径，无需改断言。
 *
 * ## 跑法
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \\
 *     npx --node-options="--experimental-vm-modules" jest \\
 *     --config ./test/jest-e2e.json --runInBand orchestration-node-gates
 */
jest.setTimeout(600_000);

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import type { INestApplication } from "@nestjs/common";
import { Client } from "pg";
import type { DataSource } from "typeorm";
import { ErrorCode } from "../src/common/errors/error-codes";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { EmployeeBudgetService } from "../src/modules/employee/budget/employee-budget.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeLeaseService } from "../src/modules/employee/lease/employee-lease.service";
import { NodeRuntimeService } from "../src/modules/orchestration/dispatch/node-runtime.service";
import {
  ORCH_NODE_TRANSPORT,
  type OrchestrationDispatchAgentNodeInput,
} from "../src/modules/orchestration/dispatch/orchestration-dispatch.port";
import { AgentNodeCompletionService } from "../src/modules/orchestration/transport/agent-node-completion.service";
import { HumanApprovalTransportAdapter } from "../src/modules/orchestration/transport/human-approval-transport.adapter";
import { OrchestrationNodeTransportAdapter } from "../src/modules/orchestration/transport/orchestration-node-transport.adapter";
import { OrchestrationNodeReconcilerService } from "../src/modules/orchestration/transport/orchestration-node-reconciler.service";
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
const DATABASE = `acf_gate_${RUN}`;
const REDIS_DB = "11";

let app: INestApplication;
let db: DataSource;
let transport: OrchestrationNodeTransportAdapter;
let approvals: HumanApprovalTransportAdapter;
let events: WaitEventTransportAdapter;
let completion: AgentNodeCompletionService;
let runtime: NodeRuntimeService;
let reconciler: OrchestrationNodeReconcilerService;
let leases: EmployeeLeaseService;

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

/**
 * 从容器取；取不到（provider 还没注册）就用真实单例手工装配。
 * 两条路的依赖完全相同，只有「谁来 new」不同。
 */
function resolveOptional<T>(token: unknown): T | null {
  try {
    return app.get<T>(token as never, { strict: false }) ?? null;
  } catch {
    // 未注册：交给调用方决定回落路径。
    return null;
  }
}

function resolveOrBuild<T>(token: unknown, build: () => T, label: string): T {
  const found = resolveOptional<T>(token);
  if (found) return found;
  console.warn(`[gate e2e] ${label} 未在容器注册，使用真实依赖手工装配`);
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
  runtime = app.get(NodeRuntimeService);
  reconciler = app.get(OrchestrationNodeReconcilerService);
  leases = app.get(EmployeeLeaseService);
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
  // 端口适配器：**容器里的实例只有在两个闸门被注入时才是完整的**（provider 注册
  // 在集成步骤完成）。故这里探测一次：注入到位就用容器实例（真实 DI 路径），
  // 否则用同一批真实单例手工装配出等价实例。两条路的依赖完全相同，仅「谁来 new」
  // 不同；不适合用 app.get 直接取的原因见文件头「装配说明」。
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
    console.warn(`[gate e2e] GATE_KEEP_DB=1 → 保留数据库 ${DATABASE}`);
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
  nodeType?: "human_approval" | "wait_event" | "merge_decision";
  config?: Record<string, unknown>;
  /** 节点实例的 SLA 到期时刻；null = 不设（用来验「没有期限 ⇒ 判死」）。 */
  slaAt?: Date | null;
  attempt?: number;
  reserved?: string;
  inputSnapshot?: Record<string, unknown>;
}

/**
 * 一个 running 的闸门节点实例：图 + 节点 + run + node_run + agent_run +
 * 预算分配 + 节点租约 + 员工行（`employee_decision.employee_id` 有外键）。
 *
 * 刻意**不走** `NodeRuntimeService.start`（那是 P4-B 的门禁验收面）：本套件验的
 * 是「节点已经 running 之后」的闸门接线与终态。`sla_at` 按 `start` 的口径
 * 直接落库（`orchestration_node.sla_ms` 同锚点写法见 P4-B 的 e2e）。
 */
async function seed(options: SeedOptions = {}): Promise<Fixture> {
  const attempt = options.attempt ?? 1;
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
    [employeeId, `gate-emp-${RUN}-${employeeId.slice(0, 6)}`],
  );
  await q(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1,$2,1,$3,'{"nodes":1}'::jsonb,'active',$4)`,
    [graphId, `gate-graph-${RUN}`, employeeId, `gate-graph:${graphId}`],
  );
  await q(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts")
     VALUES ($1,$2,$3,$4,$5::jsonb,1)`,
    [
      nodeId,
      graphId,
      `gate-${RUN}-${graphId.slice(0, 4)}`,
      options.nodeType ?? "human_approval",
      JSON.stringify(options.config ?? {}),
    ],
  );
  await q(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1,$2,1,$3,$4,'running',$5)`,
    [runId, graphId, workItemId, traceId, `gate-run:${runId}`],
  );
  await q(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled")
     VALUES ($1,'employee',$2, tstzrange(now() - interval '1 hour', now() + interval '1 day'),
             10.0000, $3::numeric, 0.0000)`,
    [allocationId, employeeId, options.reserved ?? "4.0000"],
  );
  const slaAt =
    options.slaAt === undefined
      ? new Date(Date.now() + 600_000)
      : options.slaAt;
  await q(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "budget_allocation_id","owner_user_id","dedupe_key","started_at","sla_at")
     VALUES ($1,$2,$3,'running',$4,$5::jsonb,0,$6,NULL,$7, now(), $8)`,
    [
      nodeRunId,
      runId,
      nodeId,
      attempt,
      JSON.stringify(options.inputSnapshot ?? {}),
      allocationId,
      `${runId}:${nodeId}`,
      slaAt,
    ],
  );
  await q(
    `INSERT INTO "agent_run"
       ("id","node_run_id","work_item_id","employee_id","attempt","state","idempotency_key",
        "input_snapshot")
     VALUES ($1,$2,$3,$4,$5,'running',$6,$7::jsonb)`,
    [
      agentRunId,
      nodeRunId,
      workItemId,
      employeeId,
      attempt,
      `gate-agent-run:${agentRunId}`,
      JSON.stringify(options.inputSnapshot ?? {}),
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
    needsHuman: boolean;
    subjectId: string;
    options: Array<{ key: string }>;
    slaAt: Date | null;
  }>
> {
  return q(
    `SELECT "id","status","chosen","rationale","decided_by" AS "decidedBy",
            "needs_human" AS "needsHuman","subject_id" AS "subjectId",
            "options","sla_at" AS "slaAt"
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

/** 同一 run 下的第二个节点实例（`created`）：用来证明闸门成功后 run 仍在等下游。 */
async function seedFollower(f: Fixture): Promise<string> {
  const nodeId = randomUUID();
  const nodeRunId = randomUUID();
  await q(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts")
     VALUES ($1,$2,$3,'script','{}'::jsonb,1)`,
    [nodeId, f.graphId, `follower-${RUN}-${nodeId.slice(0, 4)}`],
  );
  await q(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "budget_allocation_id","owner_user_id","dedupe_key")
     VALUES ($1,$2,$3,'created',1,'{}'::jsonb,0,NULL,NULL,$4)`,
    [nodeRunId, f.runId, nodeId, `${f.runId}:${nodeId}`],
  );
  return nodeRunId;
}

async function graphEndCount(runId: string): Promise<number> {
  const [row] = await q<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM "orchestration_trace_span"
      WHERE "run_id" = $1 AND "kind" = 'graph.end'`,
    [runId],
  );
  return Number(row.n);
}

// ── A. dispatch 不再 unsupported ─────────────────────────────────────────

describe("A · human_approval dispatch", () => {
  it("建 1 张 allow/deny 审批单 + await_approval 检查点 + checkpoint.write span，节点保持 running", async () => {
    const f = await seed({ config: { question: "是否放行上线" } });

    await expect(
      transport.dispatchAgentNode(portInput(f)),
    ).resolves.toBeUndefined();

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("running");

    const tickets = await ticketsOf(f.nodeRunId);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      status: "proposed",
      chosen: null,
      decidedBy: null,
      needsHuman: false,
      subjectId: `${f.nodeRunId}:a1`,
    });
    expect(tickets[0].options.map((option) => option.key).sort()).toEqual([
      "allow",
      "deny",
    ]);
    expect(tickets[0].slaAt).not.toBeNull();

    const checkpoints = await checkpointsOf(f.nodeRunId);
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0].kind).toBe("await_approval");
    expect(String(checkpoints[0].cursor.approvalKey)).toContain(f.nodeRunId);
    expect(String(checkpoints[0].cursor.decisionId)).toBe(tickets[0].id);

    const spans = await spansOf(f.nodeRunId);
    expect(spans.map((span) => span.kind)).toEqual(["checkpoint.write"]);

    // 等待不消耗预算、也不释放租约（还是这条路的持有者）
    expect(await budgetOf(f.allocationId)).toMatchObject({
      reserved: 4,
      settled: 0,
    });
    expect(await leaseCount(f.leaseId)).toBe(1);
    expect((await agentRunOf(f.agentRunId)).state).toBe("running");
  }, 180_000);

  it("重复 dispatch 同一 (node_run, attempt) ⇒ 仍只有 1 张单、1 条等待检查点、1 条 span", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));
    await transport.dispatchAgentNode(portInput(f));

    expect(await ticketsOf(f.nodeRunId)).toHaveLength(1);
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(1);
    expect(await spansOf(f.nodeRunId)).toHaveLength(1);
  }, 180_000);

  it("reconciler 的会话超宽限判死不适用闸门节点（真 reconcileOnce 扫一轮后仍 running）", async () => {
    const f = await seed({ config: { question: "等人工处置" } });
    await transport.dispatchAgentNode(portInput(f));
    const before = {
      checkpoints: (await checkpointsOf(f.nodeRunId)).length,
      spans: (await spansOf(f.nodeRunId)).length,
    };

    // graceMs=0 = 「立刻算超宽限」：没有会话载体的 agent 节点在这一拍会被
    // failTransport 判死。闸门节点必须靠 SELECT_RUNNING_NODES_SQL 的谓词被排除在
    // 候选集之外（与 script/sop 同理），否则「保持 running 等审批」根本不成立。
    const sweep = await reconciler.reconcileOnce(new Date(), {
      limit: 200,
      graceMs: 0,
    });

    expect(sweep.failed.map((row) => row.nodeRunId)).not.toContain(f.nodeRunId);
    expect(sweep.reconciled.map((row) => row.nodeRunId)).not.toContain(
      f.nodeRunId,
    );
    expect((await nodeState(f.nodeRunId)).state).toBe("running");
    // 零写入：没有判死检查点、没有新 span，租约与预算一格未动。
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(before.checkpoints);
    expect(await spansOf(f.nodeRunId)).toHaveLength(before.spans);
    expect(await leaseCount(f.leaseId)).toBe(1);
    expect(await budgetOf(f.allocationId)).toMatchObject({
      reserved: 4,
      settled: 0,
    });
  }, 180_000);

  it("既无 sla_at 也无期限配置 ⇒ 节点 failed（宁可判死，不留永久挂起）", async () => {
    const f = await seed({ slaAt: null, config: {} });

    await transport.dispatchAgentNode(portInput(f));

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("failed");
    expect(String(node.result?.reason)).toBe("human_approval_sla_missing");
    expect(await ticketsOf(f.nodeRunId)).toHaveLength(0);
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(1);
  }, 180_000);

  it("merge_decision 已接线：dispatch 落 merge_decision 行、分支未齐备时节点保持 running", async () => {
    // 第 18 批把 merge_decision 接进端口（此前是 unsupported_node_type）。
    // 这里只断言「不再 fail-closed、确实落了等待事实」；三策略裁决细节在
    // test/orchestration-merge-node.e2e-spec.ts 覆盖，避免两处重复维护同一套判据。
    const f = await seed({ nodeType: "merge_decision" });

    await expect(
      transport.dispatchAgentNode(portInput(f)),
    ).resolves.toBeUndefined();

    expect((await nodeState(f.nodeRunId)).state).toBe("running");
    const [merge] = await q<{ status: string; joinPolicy: string }>(
      `SELECT "status","join_policy" AS "joinPolicy"
         FROM "merge_decision" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    expect(merge).toMatchObject({ status: "proposed" });
    expect(["all", "any", "brain"]).toContain(String(merge.joinPolicy));
  }, 180_000);
});

// ── B. 审批处置：approve / deny / 幂等 / 凭据 / 角色 / 过期 ───────────────

describe("B · human_approval 处置", () => {
  it("approve ⇒ succeeded + node_done + node.end + 预算结算 + 租约释放 + 单据 applied；run 继续等下游", async () => {
    const f = await seed({ config: { question: "上线？" } });
    await transport.dispatchAgentNode(portInput(f));
    const followerNodeRunId = await seedFollower(f);

    const result = await approvals.decide({
      nodeRunId: f.nodeRunId,
      decision: "allow",
      rationale: "风险可控，放行",
      actor: { principal: "admin", role: "admin" },
    });

    expect(result).toMatchObject({
      action: "succeeded",
      nodeState: "succeeded",
      // 等待型节点：无会话用量事实 ⇒ 0 用量结算、整笔预留归还（裁决 3 口径）。
      budgetOp: "release",
      leaseReleased: true,
    });
    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("succeeded");
    expect(String(node.result?.decision)).toBe("allow");

    const agentRun = await agentRunOf(f.agentRunId);
    expect(agentRun.state).toBe("succeeded");
    expect(agentRun.errorCode).toBeNull();

    const checkpoints = await checkpointsOf(f.nodeRunId);
    expect(checkpoints.map((cp) => cp.kind)).toEqual([
      "await_approval",
      "node_done",
    ]);
    const spans = await spansOf(f.nodeRunId);
    expect(spans.map((span) => span.kind)).toEqual([
      "checkpoint.write",
      "node.end",
    ]);

    const ticket = (await ticketsOf(f.nodeRunId))[0];
    expect(ticket).toMatchObject({
      status: "applied",
      chosen: "allow",
      decidedBy: "human",
    });
    expect(String(ticket.rationale)).toContain("风险可控");

    const budget = await budgetOf(f.allocationId);
    expect(budget.settled).toBeCloseTo(0, 4);
    expect(budget.reserved).toBeCloseTo(0, 4);
    expect(await leaseCount(f.leaseId)).toBe(0);

    // 下游还在跑 ⇒ run 不许收束；把下游用既有 complete 收口后 graph.end 才补上。
    expect(await graphEndCount(f.runId)).toBe(0);
    await runtime.complete(followerNodeRunId, {
      state: "succeeded",
      result: { ok: true },
    });
    expect(await graphEndCount(f.runId)).toBe(1);
  }, 180_000);

  it("deny ⇒ failed + node_failed + ORCH_HUMAN_APPROVAL_DENIED + 预算退回 + 租约释放", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));

    const result = await approvals.decide({
      nodeRunId: f.nodeRunId,
      decision: "deny",
      rationale: "口径不符，退回",
      actor: { principal: "admin", role: "admin" },
    });

    expect(result).toMatchObject({ action: "failed", nodeState: "failed" });
    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("failed");
    expect(String(node.result?.errorCode)).toBe("ORCH_HUMAN_APPROVAL_DENIED");
    expect((await agentRunOf(f.agentRunId)).state).toBe("failed");
    expect((await checkpointsOf(f.nodeRunId)).map((cp) => cp.kind)).toEqual([
      "await_approval",
      "node_failed",
    ]);
    const budget = await budgetOf(f.allocationId);
    expect(budget.reserved).toBeCloseTo(0, 4);
    expect(budget.settled).toBeCloseTo(0, 4);
    expect(await leaseCount(f.leaseId)).toBe(0);
    expect((await ticketsOf(f.nodeRunId))[0]).toMatchObject({
      status: "applied",
      chosen: "deny",
    });
  }, 180_000);

  it("重复 approve ⇒ idempotent_terminal（零新增检查点/span，不二次结算）", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));
    await approvals.decide({
      nodeRunId: f.nodeRunId,
      decision: "allow",
      rationale: "第一次",
      actor: { principal: "admin", role: "admin" },
    });

    const second = await approvals.decide({
      nodeRunId: f.nodeRunId,
      decision: "allow",
      rationale: "再点一次",
      actor: { principal: "admin", role: "admin" },
    });

    expect(second.action).toBe("idempotent_terminal");
    expect(second.budgetOp).toBeNull();
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(2);
    expect(await spansOf(f.nodeRunId)).toHaveLength(2);
    // 归还只发生一次；等待型节点结算为 0。
    expect((await budgetOf(f.allocationId)).settled).toBeCloseTo(0, 4);
  }, 180_000);

  it("反向处置（先 allow 后 deny）⇒ 409 ORCH_INTERVENTION_ALREADY_RESOLVED，节点终态不变", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));
    await approvals.decide({
      nodeRunId: f.nodeRunId,
      decision: "allow",
      rationale: "批准",
      actor: { principal: "admin", role: "admin" },
    });

    await expect(
      approvals.decide({
        nodeRunId: f.nodeRunId,
        decision: "deny",
        rationale: "反悔",
        actor: { principal: "admin", role: "admin" },
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
    });
    expect((await nodeState(f.nodeRunId)).state).toBe("succeeded");
    expect((await ticketsOf(f.nodeRunId))[0].chosen).toBe("allow");
  }, 180_000);

  it("旧 fencing token ⇒ 409 ORCH_CHECKPOINT_FENCED 且零写入", async () => {
    const f = await seed();
    await transport.dispatchAgentNode(portInput(f));

    await expect(
      approvals.decide({
        nodeRunId: f.nodeRunId,
        decision: "allow",
        rationale: "拿旧令牌处置",
        fencingToken: String(f.fencingToken + 1000),
        actor: { principal: "admin", role: "admin" },
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });

    expect((await nodeState(f.nodeRunId)).state).toBe("running");
    expect((await ticketsOf(f.nodeRunId))[0].status).toBe("proposed");
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(1);
  }, 180_000);

  it("旧 attempt ⇒ 409 ORCH_CHECKPOINT_FENCED", async () => {
    const f = await seed({ attempt: 2 });
    await transport.dispatchAgentNode(portInput(f, { attempt: 2 }));

    await expect(
      approvals.decide({
        nodeRunId: f.nodeRunId,
        attempt: 1,
        decision: "allow",
        rationale: "旧轮次",
        actor: { principal: "admin", role: "admin" },
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });
  }, 180_000);

  it("红档 + 非 ADMIN ⇒ 403 ORCH_INTERVENTION_UNAUTHORIZED 且零写入", async () => {
    const f = await seed({
      config: { needsHuman: true, question: "红档上线" },
    });
    await transport.dispatchAgentNode(portInput(f));
    expect((await ticketsOf(f.nodeRunId))[0].needsHuman).toBe(true);

    await expect(
      approvals.decide({
        nodeRunId: f.nodeRunId,
        decision: "allow",
        rationale: "普通用户想批",
        actor: { principal: "user-1", role: "user" },
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED,
    });

    expect((await nodeState(f.nodeRunId)).state).toBe("running");
    expect((await ticketsOf(f.nodeRunId))[0].status).toBe("proposed");
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(1);
    expect((await budgetOf(f.allocationId)).reserved).toBeCloseTo(4, 4);
  }, 180_000);

  it("过期审批单 ⇒ 409 且不写终态（超时收口属于 SLA 升级那条路）", async () => {
    const past = new Date(Date.now() - 120_000);
    const f = await seed({ slaAt: past, config: {} });
    await transport.dispatchAgentNode(portInput(f));

    await expect(
      approvals.decide({
        nodeRunId: f.nodeRunId,
        decision: "allow",
        rationale: "迟到的批准",
        actor: { principal: "admin", role: "admin" },
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });

    expect((await nodeState(f.nodeRunId)).state).toBe("running");
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(1);
  }, 180_000);
});

// ── C. wait_event ────────────────────────────────────────────────────────

describe("C · wait_event dispatch 与事件到达", () => {
  it("登记事件键 + 等待检查点，节点保持 running（不再 unsupported）", async () => {
    const f = await seed({
      nodeType: "wait_event",
      config: { eventKey: "pr.merged" },
    });

    await expect(
      transport.dispatchAgentNode(portInput(f)),
    ).resolves.toBeUndefined();

    expect((await nodeState(f.nodeRunId)).state).toBe("running");
    const checkpoints = await checkpointsOf(f.nodeRunId);
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0].kind).toBe("await_approval");
    expect(String(checkpoints[0].cursor.eventKey)).toBe("pr.merged");
    expect((await spansOf(f.nodeRunId)).map((span) => span.kind)).toEqual([
      "checkpoint.write",
    ]);
    expect(await budgetOf(f.allocationId)).toMatchObject({
      reserved: 4,
      settled: 0,
    });
  }, 180_000);

  it("事件键取自 input_snapshot.params.eventKey（节点配置缺省时）", async () => {
    const f = await seed({
      nodeType: "wait_event",
      config: {},
      inputSnapshot: { params: { eventKey: "deploy.done" } },
    });

    await transport.dispatchAgentNode(portInput(f));

    const checkpoints = await checkpointsOf(f.nodeRunId);
    expect(String(checkpoints[0].cursor.eventKey)).toBe("deploy.done");
  }, 180_000);

  it("没有事件键 ⇒ 节点 failed（不留永不唤醒的等待）", async () => {
    const f = await seed({ nodeType: "wait_event", config: {} });

    await transport.dispatchAgentNode(portInput(f));

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("failed");
    expect(String(node.result?.reason)).toBe("wait_event_key_missing");
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(1);
  }, 180_000);

  it("事件到达 ⇒ succeeded + 载荷落 node_run 输出 + node_done + node.end + 预算结算 + 租约释放", async () => {
    const f = await seed({
      nodeType: "wait_event",
      config: { eventKey: "pr.merged" },
    });
    await transport.dispatchAgentNode(portInput(f));

    const result = await events.deliverEvent({
      nodeRunId: f.nodeRunId,
      eventKey: "pr.merged",
      payload: { pullRequest: 42, commit: "abc123" },
    });

    expect(result).toMatchObject({
      action: "succeeded",
      nodeState: "succeeded",
      // 等待型节点：无会话用量事实 ⇒ 0 用量结算、整笔预留归还（裁决 3 口径）。
      budgetOp: "release",
      leaseReleased: true,
    });

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("succeeded");
    expect(node.result?.eventPayload).toMatchObject({
      pullRequest: 42,
      commit: "abc123",
    });
    expect(String(node.result?.eventKey)).toBe("pr.merged");

    expect((await checkpointsOf(f.nodeRunId)).map((cp) => cp.kind)).toEqual([
      "await_approval",
      "node_done",
    ]);
    // graph.end 的 `node_run_id` 为 NULL（run 级 span），故按 run 单独断。
    expect((await spansOf(f.nodeRunId)).map((span) => span.kind)).toEqual([
      "checkpoint.write",
      "node.end",
    ]);
    expect(await graphEndCount(f.runId)).toBe(1);
    const budget = await budgetOf(f.allocationId);
    expect(budget.settled).toBeCloseTo(0, 4);
    expect(budget.reserved).toBeCloseTo(0, 4);
    expect(await leaseCount(f.leaseId)).toBe(0);
  }, 180_000);

  it("同一事件重复到达 ⇒ idempotent_terminal（零新增检查点/span，不二次结算）", async () => {
    const f = await seed({
      nodeType: "wait_event",
      config: { eventKey: "pr.merged" },
    });
    await transport.dispatchAgentNode(portInput(f));
    await events.deliverEvent({
      nodeRunId: f.nodeRunId,
      eventKey: "pr.merged",
      payload: { pullRequest: 42 },
    });

    const second = await events.deliverEvent({
      nodeRunId: f.nodeRunId,
      eventKey: "pr.merged",
      payload: { pullRequest: 42 },
    });

    expect(second.action).toBe("idempotent_terminal");
    expect(second.budgetOp).toBeNull();
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(2);
    expect(await spansOf(f.nodeRunId)).toHaveLength(2);
    expect((await budgetOf(f.allocationId)).settled).toBeCloseTo(0, 4);
  }, 180_000);

  it("事件键与登记不一致 ⇒ 409 ORCH_NODE_NOT_RUNNABLE 零写入", async () => {
    const f = await seed({
      nodeType: "wait_event",
      config: { eventKey: "pr.merged" },
    });
    await transport.dispatchAgentNode(portInput(f));

    await expect(
      events.deliverEvent({ nodeRunId: f.nodeRunId, eventKey: "other.event" }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });

    expect((await nodeState(f.nodeRunId)).state).toBe("running");
    expect(await checkpointsOf(f.nodeRunId)).toHaveLength(1);
    expect(await leaseCount(f.leaseId)).toBe(1);
  }, 180_000);
});

// ── D. SLA 超时：沿用上一批口径（escalated，不释租约/不结算） ──────────────

describe("D · wait_event SLA 超时", () => {
  it("超时 ⇒ escalated（真 sweepSlaBreaches）；不释租约、不结算预算；迟到事件 409", async () => {
    const f = await seed({
      nodeType: "wait_event",
      config: { eventKey: "pr.merged" },
      slaAt: new Date(Date.now() - 60_000),
    });
    await transport.dispatchAgentNode(portInput(f));
    expect((await nodeState(f.nodeRunId)).state).toBe("running");

    const sweep = await reconciler.sweepSlaBreaches(new Date(), { limit: 200 });
    expect(sweep.escalated.map((row) => row.nodeRunId)).toContain(f.nodeRunId);

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("escalated");
    expect(node.result?.slaBreachedAt).toBeTruthy();
    // 上一批口径：升级只做一件事——不释放租约、不动预算、不自动重试。
    expect(await leaseCount(f.leaseId)).toBe(1);
    expect(await budgetOf(f.allocationId)).toMatchObject({
      reserved: 4,
      settled: 0,
    });

    await expect(
      events.deliverEvent({
        nodeRunId: f.nodeRunId,
        eventKey: "pr.merged",
        payload: { pullRequest: 42 },
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
    });
    // 迟到事件零写入：仍是 escalated，没有 node_done、没有结算。
    expect((await nodeState(f.nodeRunId)).state).toBe("escalated");
    expect((await checkpointsOf(f.nodeRunId)).map((cp) => cp.kind)).toEqual([
      "await_approval",
    ]);
    expect((await budgetOf(f.allocationId)).settled).toBeCloseTo(0, 4);
  }, 180_000);
});
