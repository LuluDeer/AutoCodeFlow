/**
 * 闸门节点（`human_approval` / `wait_event`）× 通用人工干预 —— **真实进程内集成**
 * e2e（AGENTS §4.4 第 3 级：真 PG + 真 Nest + 真预算/租约服务）。
 *
 * ## 覆盖的三条语义（对应 `intervention/gate-intervention.util.ts` 文件头的表）
 *
 * 1. **cancel 闸门**：节点 `running → cancelled`，待处置审批单 `proposed →
 *    superseded`（`chosen`/`decided_by` 留空、`rationale` 带原因、`decided_at`
 *    落库），等待检查点**行数与 seq 不变**，节点租约被释放；迟到的 approve 409 且
 *    不产生任何新事实（这就是「事件/审批登记失效」的可观测形态）；
 * 2. **pause 闸门**：节点 `running → blocked`（`sla_at` 必填）、审批单仍是
 *    `proposed`、检查点不变、租约释放；暂停期间的 approve 409（节点不是 running）；
 * 3. **resume 闸门**：节点回 `queued` 且 `sla_at` **换成新期限**，
 *    `employee_decision.sla_at` 与它**同值**（否则单据永远判不掉），检查点仍是原来
 *    那一条（行数/seq 不变），新租约换发了新 token；重新派发后可正常裁决，而**旧
 *    token 仍然 409 FENCED**；
 * 4. **cancel wait_event**：迟到的事件 409，节点终态与检查点都不再被改动。
 *
 * ## 断言口径
 *
 * 全部断言落在**持久化列**上（`orchestration_node_run.state/sla_at`、
 * `employee_decision.status/chosen/decided_by/rationale/decided_at/sla_at`、
 * `agent_checkpoint` 的 seq 与 cursor、`resource_lease` 的行数/token），不看
 * 返回值自述。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *     npx --node-options="--experimental-vm-modules" jest \
 *     --config ./test/jest-e2e.json --runInBand orchestration-gate-intervention
 */
jest.setTimeout(900_000);

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import type { INestApplication } from "@nestjs/common";
import { Client } from "pg";
import type { DataSource } from "typeorm";
import { ErrorCode } from "../src/common/errors/error-codes";
import { EmployeeLeaseService } from "../src/modules/employee/lease/employee-lease.service";
import { NodeRuntimeService } from "../src/modules/orchestration/dispatch/node-runtime.service";
import type { OrchestrationDispatchAgentNodeInput } from "../src/modules/orchestration/dispatch/orchestration-dispatch.port";
import { OrchestrationInterventionService } from "../src/modules/orchestration/intervention/orchestration-intervention.service";
import { HumanApprovalTransportAdapter } from "../src/modules/orchestration/transport/human-approval-transport.adapter";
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
const DATABASE = `acf_gate_int_${RUN}`;
const REDIS_DB = "12";

let app: INestApplication;
let db: DataSource;
let transport: OrchestrationNodeTransportAdapter;
let approvals: HumanApprovalTransportAdapter;
let events: WaitEventTransportAdapter;
let intervention: OrchestrationInterventionService;
let leases: EmployeeLeaseService;
let runtime: NodeRuntimeService;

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
      timeout: 600_000,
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
  transport = app.get(OrchestrationNodeTransportAdapter);
  approvals = app.get(HumanApprovalTransportAdapter);
  events = app.get(WaitEventTransportAdapter);
  intervention = app.get(OrchestrationInterventionService);
  leases = app.get(EmployeeLeaseService);
  runtime = app.get(NodeRuntimeService);
}, 900_000);

afterAll(async () => {
  try {
    await app?.close();
  } catch {
    // 关停失败不该掩盖断言结果。
  }
  if (!process.env.GATE_INTERVENTION_KEEP_DB) {
    await withAdminClient(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    }).catch(() => undefined);
  } else {
    console.warn(
      `[gate intervention e2e] GATE_INTERVENTION_KEEP_DB=1 → 保留数据库 ${DATABASE}`,
    );
  }
});

// ── 夹具 ──────────────────────────────────────────────────────────────────

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const rows = (await db.query(sql, params)) as unknown;
  if (Array.isArray(rows) && Array.isArray(rows[0]))
    return ((rows[0] as T[]) ?? []) as T[];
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
  slaAt?: Date | null;
  inputSnapshot?: Record<string, unknown>;
}

/**
 * 一个 running 的闸门节点实例（图 + 节点 + run + node_run + agent_run + 预算分配 +
 * 节点租约 + 员工行）。刻意不走 `NodeRuntimeService.start`：本套件验的是「节点已经
 * running、等待事实已经登记之后」的干预语义，`start` 的接线由闸门那套 e2e 覆盖。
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
    `INSERT INTO "employee" ("id","name","status") VALUES ($1,$2,'published')`,
    [employeeId, `gate-int-emp-${RUN}-${employeeId.slice(0, 6)}`],
  );
  await q(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1,$2,1,$3,'{"nodes":1}'::jsonb,'active',$4)`,
    [
      graphId,
      `gate-int-graph-${RUN}-${graphId.slice(0, 4)}`,
      employeeId,
      `gate-int-graph:${graphId}`,
    ],
  );
  await q(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts")
     VALUES ($1,$2,$3,$4,$5::jsonb,1)`,
    [
      nodeId,
      graphId,
      `gate-int-${RUN}-${graphId.slice(0, 4)}`,
      options.nodeType ?? "human_approval",
      JSON.stringify(options.config ?? {}),
    ],
  );
  await q(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1,$2,1,$3,$4,'running',$5)`,
    [runId, graphId, workItemId, traceId, `gate-int-run:${runId}`],
  );
  await q(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled")
     VALUES ($1,'employee',$2, tstzrange(now() - interval '1 hour', now() + interval '1 day'),
             10.0000, 4.0000, 0.0000)`,
    [allocationId, employeeId],
  );
  const slaAt =
    options.slaAt === undefined
      ? new Date(Date.now() + 600_000)
      : options.slaAt;
  await q(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq",
        "budget_allocation_id","owner_user_id","dedupe_key","started_at","sla_at")
     VALUES ($1,$2,$3,'running',1,$4::jsonb,0,$5,NULL,$6, now(), $7)`,
    [
      nodeRunId,
      runId,
      nodeId,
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
     VALUES ($1,$2,$3,$4,1,'running',$5,$6::jsonb)`,
    [
      agentRunId,
      nodeRunId,
      workItemId,
      employeeId,
      `gate-int-agent-run:${agentRunId}`,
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

async function nodeRow(nodeRunId: string): Promise<{
  state: string;
  slaAt: Date | null;
  checkpointSeq: number;
}> {
  const [row] = await q<{
    state: string;
    slaAt: Date | null;
    checkpointSeq: number;
  }>(
    `SELECT "state","sla_at" AS "slaAt","checkpoint_seq" AS "checkpointSeq"
       FROM "orchestration_node_run" WHERE "id" = $1`,
    [nodeRunId],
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
    decidedBy: string | null;
    rationale: string | null;
    decidedAt: Date | null;
    slaAt: Date | null;
  }>
> {
  return q(
    `SELECT "id","status","chosen","decided_by" AS "decidedBy","rationale",
            "decided_at" AS "decidedAt","sla_at" AS "slaAt"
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

async function leaseRowsOf(
  nodeRunId: string,
): Promise<Array<{ id: string; token: string }>> {
  return q(
    `SELECT "id","fencing_token" AS "token" FROM "resource_lease"
      WHERE "holder_run_id" = $1 AND "expires_at" > now() ORDER BY "created_at"`,
    [nodeRunId],
  );
}

const adminActor = { userId: 1, role: "admin", employeeId: null };

// ── A. cancel 闸门：审批单收口 + 登记失效 ────────────────────────────────

describe("A · cancel human_approval", () => {
  it("节点 cancelled + 审批单 superseded + 检查点不变 + 租约释放 + 迟到 approve 409", async () => {
    const f = await seed({ config: { question: "是否放行上线" } });
    await transport.dispatchAgentNode(portInput(f));

    const beforeCheckpoints = await checkpointsOf(f.nodeRunId);
    const beforeTickets = await ticketsOf(f.nodeRunId);
    expect(beforeCheckpoints).toHaveLength(1);
    expect(beforeTickets).toHaveLength(1);
    expect(beforeTickets[0].status).toBe("proposed");
    expect(await leaseRowsOf(f.nodeRunId)).toHaveLength(1);

    const handle = await intervention.cancel({
      nodeRunId: f.nodeRunId,
      reason: "上线窗口关闭，取消本次审批",
      idempotencyKey: `gate-int-cancel-${f.nodeRunId}`,
      actor: adminActor,
      expectedFencingToken: f.fencingToken,
    });
    expect(handle.afterState).toBe("cancelled");

    // ① 节点终态落在持久化列
    const node = await nodeRow(f.nodeRunId);
    expect(node.state).toBe("cancelled");

    // ② 审批单收口成既有闭集里的非 pending 终态，且没有伪造裁决
    const tickets = await ticketsOf(f.nodeRunId);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      status: "superseded",
      chosen: null,
      decidedBy: null,
    });
    expect(tickets[0].rationale).toContain("人工取消该节点");
    expect(tickets[0].rationale).toContain("上线窗口关闭");
    expect(tickets[0].decidedAt).not.toBeNull();

    // ③ 等待检查点原样保留（历史事实不删不改，行数与 seq 都不变）
    const afterCheckpoints = await checkpointsOf(f.nodeRunId);
    expect(afterCheckpoints).toHaveLength(beforeCheckpoints.length);
    expect(afterCheckpoints.map((row) => row.seq)).toEqual(
      beforeCheckpoints.map((row) => row.seq),
    );
    expect(afterCheckpoints[0].cursor).toEqual(beforeCheckpoints[0].cursor);

    // ④ 租约释放：旧 holder 的下一次写入会被 409
    expect(await leaseRowsOf(f.nodeRunId)).toHaveLength(0);

    // ⑤ 迟到的 approve 改不动终态（登记已失效），且零新增事实
    await expect(
      approvals.decide({
        nodeRunId: f.nodeRunId,
        decision: "allow",
        rationale: "迟到的放行",
        actor: { principal: "admin", role: "admin" },
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
    });
    expect((await nodeRow(f.nodeRunId)).state).toBe("cancelled");
    const afterLate = await checkpointsOf(f.nodeRunId);
    expect(afterLate.map((row) => row.seq)).toEqual(
      beforeCheckpoints.map((row) => row.seq),
    );
    expect((await ticketsOf(f.nodeRunId))[0].status).toBe("superseded");
    expect((await ticketsOf(f.nodeRunId))[0].chosen).toBeNull();
  }, 300_000);
});

// ── B. pause 闸门：等待事实不丢失 ────────────────────────────────────────

describe("B · pause human_approval", () => {
  it("节点 blocked（sla_at 必填）+ 审批单仍 proposed + 检查点不变 + 租约释放", async () => {
    const f = await seed({ config: { question: "是否放行" } });
    await transport.dispatchAgentNode(portInput(f));
    const beforeCheckpoints = await checkpointsOf(f.nodeRunId);

    await intervention.pause({
      nodeRunId: f.nodeRunId,
      reason: "先按住，等上游确认",
      idempotencyKey: `gate-int-pause-${f.nodeRunId}`,
      actor: adminActor,
    });

    const node = await nodeRow(f.nodeRunId);
    expect(node.state).toBe("blocked");
    expect(node.slaAt).not.toBeNull();

    // 等待事实一个都没丢
    const tickets = await ticketsOf(f.nodeRunId);
    expect(tickets).toHaveLength(1);
    expect(tickets[0].status).toBe("proposed");
    expect(tickets[0].rationale).toBeNull();
    const afterCheckpoints = await checkpointsOf(f.nodeRunId);
    expect(afterCheckpoints.map((row) => row.seq)).toEqual(
      beforeCheckpoints.map((row) => row.seq),
    );
    expect(afterCheckpoints[0].cursor).toEqual(beforeCheckpoints[0].cursor);

    // pause 即 fencing 旧 holder
    expect(await leaseRowsOf(f.nodeRunId)).toHaveLength(0);

    // 暂停期间的处置一律 409（节点不是 running），且不改任何东西
    await expect(
      approvals.decide({
        nodeRunId: f.nodeRunId,
        decision: "allow",
        rationale: "暂停期间强行放行",
        actor: { principal: "admin", role: "admin" },
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
    });
    expect((await nodeRow(f.nodeRunId)).state).toBe("blocked");
    expect((await ticketsOf(f.nodeRunId))[0].status).toBe("proposed");
  }, 300_000);
});

// ── C. resume 闸门：重新可派发 + 续期 + 旧 token 仍 409 ──────────────────

describe("C · resume human_approval", () => {
  it("回 queued 且节点/审批单期限同值续期，检查点不变，新 token 生效、旧 token 409", async () => {
    const f = await seed({ config: { question: "是否放行" } });
    await transport.dispatchAgentNode(portInput(f));
    const beforeCheckpoints = await checkpointsOf(f.nodeRunId);
    const beforeTicket = (await ticketsOf(f.nodeRunId))[0];

    await intervention.pause({
      nodeRunId: f.nodeRunId,
      reason: "先暂停",
      idempotencyKey: `gate-int-pause2-${f.nodeRunId}`,
      actor: adminActor,
    });

    const resumed = await intervention.resume({
      nodeRunId: f.nodeRunId,
      reason: "上游已确认，继续审批",
      idempotencyKey: `gate-int-resume-${f.nodeRunId}`,
      actor: adminActor,
    });
    expect(resumed.afterState).toBe("queued");
    expect(resumed.fencingToken).not.toBeNull();
    const newToken = Number(resumed.fencingToken);

    // ① 节点回 queued，期限换成新的一档（不是 NULL，也不是 pause 时那个）
    const node = await nodeRow(f.nodeRunId);
    expect(node.state).toBe("queued");
    expect(node.slaAt).not.toBeNull();
    const renewedAt = new Date(node.slaAt as unknown as string).getTime();
    expect(Number.isFinite(renewedAt)).toBe(true);
    expect(renewedAt).toBeGreaterThan(Date.now() + 60_000);

    // ② 审批单被续期到同一时刻（否则 decide 会因为旧期限过期永远 409）
    const tickets = await ticketsOf(f.nodeRunId);
    expect(tickets).toHaveLength(1);
    expect(tickets[0].status).toBe("proposed");
    expect(new Date(tickets[0].slaAt as unknown as string).getTime()).toBe(
      renewedAt,
    );
    expect(
      new Date(beforeTicket.slaAt as unknown as string).getTime(),
    ).not.toBe(renewedAt);

    // ③ 检查点仍是原来那一条：行数与 seq 都不变（等待登记没被重建也没被删）
    const afterCheckpoints = await checkpointsOf(f.nodeRunId);
    expect(afterCheckpoints.map((row) => row.seq)).toEqual(
      beforeCheckpoints.map((row) => row.seq),
    );

    // ④ 租约已换发新 token（旧 token 立刻失效）
    const activeLeases = await leaseRowsOf(f.nodeRunId);
    expect(activeLeases).toHaveLength(1);
    expect(Number(activeLeases[0].token)).not.toBe(f.fencingToken);
    expect(Number(activeLeases[0].token)).toBe(newToken);

    // ⑤ 重新派发：queued → running 后回到「在等」，且仍是同一张单/同一检查点
    await runtime.start(f.nodeRunId, {
      workItemId: f.workItemId,
      employeeId: f.employeeId,
      fencingToken: newToken,
    });
    await transport.dispatchAgentNode(
      portInput(f, {
        lease: { leaseId: activeLeases[0].id, fencingToken: newToken },
      }),
    );
    expect((await nodeRow(f.nodeRunId)).state).toBe("running");
    expect(await ticketsOf(f.nodeRunId)).toHaveLength(1);
    const redispatchedCheckpoints = await checkpointsOf(f.nodeRunId);
    expect(redispatchedCheckpoints.map((row) => row.seq)).toEqual(
      beforeCheckpoints.map((row) => row.seq),
    );

    // ⑥ 旧 token 仍然 409 FENCED（零写入），新 token 才能裁决
    await expect(
      approvals.decide({
        nodeRunId: f.nodeRunId,
        decision: "allow",
        rationale: "旧持有者的迟到放行",
        actor: { principal: "admin", role: "admin" },
        fencingToken: f.fencingToken,
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });
    expect((await ticketsOf(f.nodeRunId))[0].status).toBe("proposed");

    const decided = await approvals.decide({
      nodeRunId: f.nodeRunId,
      decision: "allow",
      rationale: "续期后放行",
      actor: { principal: "admin", role: "admin" },
      fencingToken: newToken,
    });
    expect(decided).toMatchObject({
      action: "succeeded",
      nodeState: "succeeded",
    });
    expect((await nodeRow(f.nodeRunId)).state).toBe("succeeded");
    expect((await ticketsOf(f.nodeRunId))[0].status).toBe("applied");
  }, 300_000);
});

// ── D. cancel wait_event：迟到事件不再改终态 ─────────────────────────────

describe("D · cancel wait_event", () => {
  it("节点 cancelled + 检查点不变 + 迟到事件 409 且零写入", async () => {
    const f = await seed({
      nodeType: "wait_event",
      config: { eventKey: "build.done" },
    });
    await transport.dispatchAgentNode(portInput(f));
    const beforeCheckpoints = await checkpointsOf(f.nodeRunId);
    expect(beforeCheckpoints).toHaveLength(1);
    expect(String(beforeCheckpoints[0].cursor.eventKey)).toBe("build.done");

    await intervention.cancel({
      nodeRunId: f.nodeRunId,
      reason: "构建已作废，不再等这个事件",
      idempotencyKey: `gate-int-cancel-we-${f.nodeRunId}`,
      actor: adminActor,
      expectedFencingToken: f.fencingToken,
    });
    expect((await nodeRow(f.nodeRunId)).state).toBe("cancelled");
    expect(await leaseRowsOf(f.nodeRunId)).toHaveLength(0);

    await expect(
      events.deliverEvent({
        nodeRunId: f.nodeRunId,
        eventKey: "build.done",
        payload: { artifact: "late" },
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
    });

    const node = await nodeRow(f.nodeRunId);
    expect(node.state).toBe("cancelled");
    const afterCheckpoints = await checkpointsOf(f.nodeRunId);
    expect(afterCheckpoints.map((row) => row.seq)).toEqual(
      beforeCheckpoints.map((row) => row.seq),
    );
    expect(afterCheckpoints[0].cursor).toEqual(beforeCheckpoints[0].cursor);
  }, 300_000);
});
