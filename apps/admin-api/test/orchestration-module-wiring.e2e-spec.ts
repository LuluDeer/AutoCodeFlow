/**
 * S1-1 / S1-2 · 闸门装配 + 等待期租约心跳 —— **真实进程内集成** e2e
 * （AGENTS §4.4 第 3 级：真 PG + 真 Nest `AppModule`，不退化成手工 new / 内存替身）。
 *
 * ## 覆盖什么
 *
 * 对应审计台账 ORCH-01（裁决 1：降 P1「已接线待验证」）与 ORCH-03（300s 租约
 * 死窗）：
 *
 * ### A. 容器装配断言（真实 `AppModule`，不是手工 `new` 塞 provider）
 *   - 容器能解析 `OrchestrationNodeGateController`、`HumanApprovalTransportAdapter`、
 *     `WaitEventTransportAdapter`、`MergeDecisionTransportAdapter`；
 *   - 端口适配器 `ORCH_NODE_TRANSPORT` 已注入三个闸门（非 `@Optional` 回落的 null）；
 *   - 路由栈存在 `POST /orchestration-node-gates/:nodeRunId/approval` 与
 *     `POST /orchestration-node-gates/:nodeRunId/event`；HTTP 无 token 打到该路径
 *     不是 404（路由已注册，由 JWT 守卫挡在 401）。
 *
 * ### B. 三类节点真实派发（不 fail-closed）
 *   - `human_approval` / `wait_event` / `merge_decision` 各跑一条真实派发；
 *   - 断言节点保持 `running`，且未落 `gate_transport_not_registered` /
 *     `unsupported_node_type`（`agent_run.error_code` 与 `node_run.result` 复查）。
 *
 * ### C. ORCH-03 等待期租约心跳
 *   - 节点等待 10 分钟（`started_at` 回拨、租约进入续租窗口）后，reconciler 续租
 *     心跳把 active 租约续上；随后 `allow` 处置成功，断言节点终态 + `budgetOp` +
 *     租约释放。
 *
 * ## 隔离
 * 每次运行建独立数据库 `acf_wire_<run8>`（`CREATE DATABASE` + 迁移 CLI 全量 up），
 * 结束 `DROP DATABASE`；Redis 用独立逻辑库 `REDIS_DB=12`。
 *
 * ## 跑法
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *     npx --node-options="--experimental-vm-modules" jest \
 *     --config ./test/jest-e2e.json --runInBand orchestration-module-wiring
 */
jest.setTimeout(600_000);

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { Client } from "pg";
import type { DataSource } from "typeorm";

import { EmployeeLeaseService } from "../src/modules/employee/lease/employee-lease.service";
import {
  ORCH_NODE_TRANSPORT,
  type OrchestrationDispatchAgentNodeInput,
} from "../src/modules/orchestration/dispatch/orchestration-dispatch.port";
import { OrchestrationNodeGateController } from "../src/modules/orchestration/orchestration-node-gate.controller";
import { HumanApprovalTransportAdapter } from "../src/modules/orchestration/transport/human-approval-transport.adapter";
import { MergeDecisionTransportAdapter } from "../src/modules/orchestration/transport/merge-decision-transport.adapter";
import { OrchestrationNodeReconcilerService } from "../src/modules/orchestration/transport/orchestration-node-reconciler.service";
import { OrchestrationNodeTransportAdapter } from "../src/modules/orchestration/transport/orchestration-node-transport.adapter";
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
const DATABASE = `acf_wire_${RUN}`;
const REDIS_DB = "12";

let app: INestApplication;
let db: DataSource;
let transport: OrchestrationNodeTransportAdapter;
let approvals: HumanApprovalTransportAdapter;
let events: WaitEventTransportAdapter;
let merge: MergeDecisionTransportAdapter;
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
  reconciler = app.get(OrchestrationNodeReconcilerService);
  leases = app.get(EmployeeLeaseService);

  // 装配断言的对象全部从真实容器取；取不到说明 provider 没注册（ORCH-01 关账口径）。
  const controller = app.get(OrchestrationNodeGateController);
  expect(controller).toBeInstanceOf(OrchestrationNodeGateController);
  approvals = app.get(HumanApprovalTransportAdapter);
  events = app.get(WaitEventTransportAdapter);
  merge = app.get(MergeDecisionTransportAdapter);
  expect(approvals).toBeInstanceOf(HumanApprovalTransportAdapter);
  expect(events).toBeInstanceOf(WaitEventTransportAdapter);
  expect(merge).toBeInstanceOf(MergeDecisionTransportAdapter);
  transport = app.get(ORCH_NODE_TRANSPORT);
  expect(transport).toBeInstanceOf(OrchestrationNodeTransportAdapter);
}, 600_000);

afterAll(async () => {
  try {
    await app?.close();
  } catch {
    // 关停失败不该掩盖断言结果。
  }
  if (!process.env.WIRE_KEEP_DB) {
    await withAdminClient(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    }).catch(() => undefined);
  } else {
    console.warn(`[wiring e2e] WIRE_KEEP_DB=1 → 保留数据库 ${DATABASE}`);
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
  slaAt?: Date | null;
  attempt?: number;
  inputSnapshot?: Record<string, unknown>;
  /** 回拨 `started_at` 到多久之前（毫秒）；默认 now()。 */
  backdateMs?: number;
}

/**
 * 一个 running 的闸门 / merge 节点实例：图 + 节点 + run + node_run + agent_run +
 * 预算分配 + 节点租约。刻意不走 `NodeRuntimeService.start`（那是 P4-B 门禁验收面），
 * 本套件验的是「节点已经 running 之后」的装配、派发与租约心跳。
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
    [employeeId, `wire-emp-${RUN}-${employeeId.slice(0, 6)}`],
  );
  await q(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1,$2,1,$3,'{"nodes":1}'::jsonb,'active',$4)`,
    [graphId, `wire-graph-${RUN}`, employeeId, `wire-graph:${graphId}`],
  );
  await q(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts")
     VALUES ($1,$2,$3,$4,$5::jsonb,1)`,
    [
      nodeId,
      graphId,
      `wire-${RUN}-${graphId.slice(0, 4)}`,
      options.nodeType ?? "human_approval",
      JSON.stringify(options.config ?? {}),
    ],
  );
  await q(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1,$2,1,$3,$4,'running',$5)`,
    [runId, graphId, workItemId, traceId, `wire-run:${runId}`],
  );
  await q(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled")
     VALUES ($1,'employee',$2, tstzrange(now() - interval '1 hour', now() + interval '1 day'),
             10.0000, $3::numeric, 0.0000)`,
    [allocationId, employeeId, "4.0000"],
  );
  const slaAt =
    options.slaAt === undefined
      ? new Date(Date.now() + 600_000)
      : options.slaAt;
  const startedAt = options.backdateMs
    ? new Date(Date.now() - options.backdateMs)
    : new Date();
  await q(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "budget_allocation_id","owner_user_id","dedupe_key","started_at","sla_at")
     VALUES ($1,$2,$3,'running',$4,$5::jsonb,0,$6,NULL,$7, $8, $9)`,
    [
      nodeRunId,
      runId,
      nodeId,
      attempt,
      JSON.stringify(options.inputSnapshot ?? {}),
      allocationId,
      `${runId}:${nodeId}`,
      startedAt,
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
      `wire-agent-run:${agentRunId}`,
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
    needsHuman: boolean;
    subjectId: string;
  }>
> {
  return q(
    `SELECT "id","status","chosen","needs_human" AS "needsHuman","subject_id" AS "subjectId"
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

async function budgetOf(allocationId: string): Promise<{
  reserved: number;
  settled: number;
}> {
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

/** 路由栈上已注册的 `{ method, path }`（Express 5 适配器实例的 `router.stack`）。 */
function registeredRoutes(): Array<{ method: string; path: string }> {
  const server = app.getHttpAdapter().getInstance() as {
    router?: {
      stack?: Array<{
        route?: { path?: string; methods?: Record<string, boolean> };
      }>;
    };
  };
  const routes: Array<{ method: string; path: string }> = [];
  for (const layer of server?.router?.stack ?? []) {
    const route = layer.route;
    if (!route?.path) continue;
    for (const method of Object.keys(route.methods ?? {})) {
      if (route.methods[method]) {
        routes.push({ method: method.toUpperCase(), path: route.path });
      }
    }
  }
  return routes;
}

// ── A. 装配 + 路由 ────────────────────────────────────────────────────────

describe("A · 真实 AppModule 装配与路由注册（ORCH-01 关账口径）", () => {
  it("容器解析 GateController / 三适配器 / 端口适配器，闸门注入非空", () => {
    // beforeAll 已从容器取实例并做了 instanceof 断言；这里再钉一次端口适配器
    // 的可选闸门字段不为 null（@Optional 回落的 null 正是 ORCH-01 的失败形态）。
    const transportPrivate = transport as unknown as {
      humanApproval?: unknown;
      waitEvent?: unknown;
      merge?: unknown;
    };
    expect(transportPrivate.humanApproval).not.toBeNull();
    expect(transportPrivate.waitEvent).not.toBeNull();
    expect(transportPrivate.merge).not.toBeNull();
  });

  it("路由栈存在闸门两条 POST 路径，HTTP 可达（不再 404）", () => {
    const routes = registeredRoutes();
    expect(
      routes.some(
        (r) =>
          r.method === "POST" &&
          r.path === "/orchestration-node-gates/:nodeRunId/approval",
      ),
    ).toBe(true);
    expect(
      routes.some(
        (r) =>
          r.method === "POST" &&
          r.path === "/orchestration-node-gates/:nodeRunId/event",
      ),
    ).toBe(true);
  });

  it("无 token 打到闸门路径不是 404（路由已注册，由 JWT 守卫拦截）", async () => {
    const res = await request(app.getHttpServer())
      .post(`/orchestration-node-gates/${randomUUID()}/approval`)
      .send({ decision: "allow", rationale: "装配 smoke" });
    // 404 = 控制器没注册；401 = 路由在、缺 token。这里只排除 404 这一失败形态。
    expect(res.status).not.toBe(404);
  });
});

// ── B. 三类节点真实派发 ───────────────────────────────────────────────────

describe("B · 三类节点真实派发（不落 gate_transport_not_registered / unsupported_node_type）", () => {
  it("human_approval：建审批单 + await_approval 检查点，节点保持 running", async () => {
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
      subjectId: `${f.nodeRunId}:a1`,
    });

    const checkpoints = await checkpointsOf(f.nodeRunId);
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0].kind).toBe("await_approval");

    // 复查没有 fail-closed 错误码落到 agent_run / node_run.result。
    const agentRun = await agentRunOf(f.agentRunId);
    expect(agentRun.errorCode).toBeNull();
    expect(String(node.result?.reason ?? "")).not.toContain(
      "gate_transport_not_registered",
    );
    expect(String(node.result?.reason ?? "")).not.toContain(
      "unsupported_node_type",
    );
  });

  it("wait_event：登记事件键 + 等待检查点，节点保持 running", async () => {
    const f = await seed({
      nodeType: "wait_event",
      config: { eventKey: "pr.merged" },
    });

    await expect(
      transport.dispatchAgentNode(portInput(f)),
    ).resolves.toBeUndefined();

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("running");

    const checkpoints = await checkpointsOf(f.nodeRunId);
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0].kind).toBe("await_approval");
    expect(String(checkpoints[0].cursor.eventKey)).toBe("pr.merged");

    const agentRun = await agentRunOf(f.agentRunId);
    expect(agentRun.errorCode).toBeNull();
    expect(String(node.result?.reason ?? "")).not.toContain(
      "gate_transport_not_registered",
    );
    expect(String(node.result?.reason ?? "")).not.toContain(
      "unsupported_node_type",
    );
  });

  it("merge_decision：落 merge_decision 等待行，节点保持 running", async () => {
    const f = await seed({ nodeType: "merge_decision" });

    await expect(
      transport.dispatchAgentNode(portInput(f)),
    ).resolves.toBeUndefined();

    expect((await nodeState(f.nodeRunId)).state).toBe("running");

    const [mergeRow] = await q<{ status: string }>(
      `SELECT "status" FROM "merge_decision" WHERE "node_run_id" = $1`,
      [f.nodeRunId],
    );
    expect(mergeRow).toMatchObject({ status: "proposed" });

    const agentRun = await agentRunOf(f.agentRunId);
    expect(agentRun.errorCode).toBeNull();
  });
});

// ── C. ORCH-03 等待期租约心跳 ─────────────────────────────────────────────

describe("C · ORCH-03：等待 10 分钟后 reconciler 续租，allow 处置成功", () => {
  it("租约进入续租窗口被心跳续上；随后 allow ⇒ succeeded + budgetOp release（QUEUE-02 无用量事实 0 结算 + 整笔归还）+ 租约释放", async () => {
    // 等待 10 分钟：started_at 回拨，租约压到续租窗口内（剩余 < 150s，仍 active）。
    const f = await seed({
      config: { question: "长等待审批" },
      backdateMs: 10 * 60_000,
    });
    await transport.dispatchAgentNode(portInput(f));
    await q(
      `UPDATE "resource_lease" SET "expires_at" = now() + interval '100 seconds'
        WHERE "id" = $1`,
      [f.leaseId],
    );

    const before = await q<{ expiresAt: Date | string }>(
      `SELECT "expires_at" AS "expiresAt" FROM "resource_lease" WHERE "id" = $1`,
      [f.leaseId],
    );

    // reconciler 续租心跳：闸门 / merge 节点此前不在续租扫描内（ORCH-03）。
    const sweep = await reconciler.reconcileOnce(new Date(), {
      limit: 200,
      graceMs: 0,
    });
    expect(sweep.renewed).toContain(f.leaseId);

    const after = await q<{ expiresAt: Date | string }>(
      `SELECT "expires_at" AS "expiresAt" FROM "resource_lease" WHERE "id" = $1`,
      [f.leaseId],
    );
    expect(after[0].expiresAt).not.toBe(before[0].expiresAt);

    // 续租之后人工处置：不再被 `lease_missing` fencing 拒绝。
    const result = await approvals.decide({
      nodeRunId: f.nodeRunId,
      decision: "allow",
      rationale: "长等待后放行",
      actor: { principal: "admin", role: "admin" },
    });

    expect(result).toMatchObject({
      action: "succeeded",
      nodeState: "succeeded",
      // 圆次 2 S2-3（QUEUE-02）口径：闸门无用量事实 ⇒ settle 0 + 整笔 release，
      // 三条路径统一走 decideNodeBudgetSettlement；此处不再断言满额 settle。
      budgetOp: "release",
      leaseReleased: true,
    });

    const node = await nodeState(f.nodeRunId);
    expect(node.state).toBe("succeeded");
    expect(String(node.result?.decision)).toBe("allow");

    const agentRun = await agentRunOf(f.agentRunId);
    expect(agentRun.state).toBe("succeeded");
    expect(agentRun.errorCode).toBeNull();

    const ticket = (await ticketsOf(f.nodeRunId))[0];
    expect(ticket).toMatchObject({ status: "applied", chosen: "allow" });

    expect(await budgetOf(f.allocationId)).toMatchObject({
      reserved: 0,
    });
    expect(await leaseCount(f.leaseId)).toBe(0);
  });
});
