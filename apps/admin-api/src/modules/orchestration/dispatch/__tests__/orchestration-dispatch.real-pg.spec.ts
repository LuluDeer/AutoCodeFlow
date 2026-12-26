/**
 * P4 · dispatch worker 消费 queued 节点（真实 PG · 真 Nest HTTP · 假传输层）。
 *
 * 独立 schema `orchdispatch_<random8>`，只允许 *_test 库；无 DB_HOST 时整组 skip。
 * 断言的是**实际副作用**：node_run 转 running、agent_run / node.start span 各 1 行、
 * 二次 dispatch 零新增、paused run 零改写、缺预算/缺租约/缺 workItem/缺员工跳过、
 * 并发两次 dispatch 只产生 1 条 agent_run / 1 个 node.start span，以及手动 HTTP
 * 端点的 ADMIN 200 / 非 ADMIN 403 与不可覆盖 limit。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource, QueryRunner } from "typeorm";
import request from "supertest";

import { CreateOrchestrationGraph1790000000243 } from "../../../../migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../../../migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../../../migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../../../migrations/1790000000246-CreateOrchestrationTraceSpan";

import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
import { ORCH_LEASE_PROVIDERS } from "../../__tests__/employee-port.providers";
import { AgentCheckpointService } from "../../checkpoint/agent-checkpoint.service";
import { UPDATE_RETRY_SQL } from "../../intervention/intervention-sql.util";
import { OrchestrationDispatchController } from "../../sweep/orchestration-dispatch.controller";
import { OrchestrationGraph } from "../../entities/orchestration-graph.entity";
import { OrchestrationNode } from "../../entities/orchestration-node.entity";
import { OrchestrationEdge } from "../../entities/orchestration-edge.entity";
import { OrchestrationRun } from "../../entities/orchestration-run.entity";
import { OrchestrationNodeRun } from "../../entities/orchestration-node-run.entity";
import { EmployeeNode } from "../../entities/employee-node.entity";
import { AgentRun } from "../../entities/agent-run.entity";
import { AgentCheckpoint } from "../../entities/agent-checkpoint.entity";
import { MergeDecision } from "../../entities/merge-decision.entity";
import { OrchestrationIntervention } from "../../entities/orchestration-intervention.entity";
import { OrchestrationTraceSpan } from "../../entities/orchestration-trace-span.entity";
import { NodeRuntimeService } from "../node-runtime.service";
import { OrchestrationDispatchService } from "../orchestration-dispatch.service";
import { ORCH_NODE_TRANSPORT } from "../orchestration-dispatch.port";

jest.setTimeout(180_000);

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}
const FILE_ENV = readRootEnv();
function dbPassword(): string {
  const fromProcess = process.env.DB_PASSWORD;
  if (fromProcess && fromProcess !== "test-db-password") return fromProcess;
  return FILE_ENV.DB_PASSWORD ?? fromProcess ?? "";
}
function dbHost(): string {
  const candidate = process.env.DB_HOST ?? FILE_ENV.DB_HOST;
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}
const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: dbPassword(),
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow",
};
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;

const ENTITIES = [
  OrchestrationGraph,
  OrchestrationNode,
  OrchestrationEdge,
  OrchestrationRun,
  OrchestrationNodeRun,
  EmployeeNode,
  AgentRun,
  AgentCheckpoint,
  MergeDecision,
  OrchestrationIntervention,
  OrchestrationTraceSpan,
];

const RUN_TAG = randomUUID().slice(0, 8);
const SCHEMA = `orchdispatch_${RUN_TAG}`;
const USER_ID = 991;

const TRUNCATE_TABLES = [
  "orchestration_trace_span",
  "orchestration_intervention",
  "merge_decision",
  "agent_checkpoint",
  "agent_run",
  "employee_node",
  "orchestration_node_run",
  "orchestration_run",
  "orchestration_edge",
  "orchestration_node",
  "orchestration_graph",
  "resource_lease",
  "resource_lease_counter",
  "budget_allocation",
  "employee_decision",
];

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let app: INestApplication;
let service: OrchestrationDispatchService;
let runtime: NodeRuntimeService;
let transport: { dispatchAgentNode: jest.Mock };

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: `dispatch-u${rawId}`,
      email: `dispatch-u${rawId}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

async function countRows(
  table: string,
  where = "",
  params: unknown[] = [],
): Promise<number> {
  const rows = (await exec(
    `SELECT count(*)::int AS n FROM "${table}" ${where}`,
    params,
  )) as { n: number }[];
  return Number(rows[0].n);
}

async function countForNode(table: string, nodeRunId: string): Promise<number> {
  return countRows(table, `WHERE "node_run_id" = $1::uuid`, [nodeRunId]);
}

function auth<T extends request.Test>(test: T, role = "admin"): T {
  return test.set("x-test-user", String(USER_ID)).set("x-test-role", role) as T;
}

interface SeedOptions {
  runState?: string;
  reserved?: string;
  withLease?: boolean;
  snapshot?: Record<string, unknown>;
  rootWorkItemId?: string;
  assignedEmployeeId?: string | null;
  configEmployeeId?: string | null;
  incomingEdge?: boolean;
  nodeConfig?: Record<string, unknown>;
  dedupeKey?: string;
}

async function seedNodeRun(opts: SeedOptions = {}) {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();
  const rootWorkItemId = opts.rootWorkItemId ?? randomUUID();
  const traceId = `trace-${RUN_TAG}-${nodeRunId.slice(0, 8)}`;
  const config: Record<string, unknown> = {
    policyVersion: "p4-dispatch-pg",
    ...(opts.configEmployeeId === null
      ? {}
      : { employeeId: opts.configEmployeeId ?? employeeId }),
    ...(opts.nodeConfig ?? {}),
  };

  await exec(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4,now(),now())`,
    [graphId, `dispatch-${RUN_TAG}`, employeeId, `graph-${graphId}`],
  );
  await exec(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts","created_at")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node',$4::jsonb,1,now())`,
    [nodeId, graphId, `n-${nodeId.slice(0, 8)}`, JSON.stringify(config)],
  );
  if (opts.incomingEdge) {
    const fromNodeId = randomUUID();
    await exec(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","config","max_attempts","created_at")
       VALUES ($1::uuid,$2::uuid,$3,'employee_node','{}'::jsonb,1,now())`,
      [fromNodeId, graphId, `from-${fromNodeId.slice(0, 8)}`],
    );
    await exec(
      `INSERT INTO "orchestration_edge"
         ("id","graph_id","from_node_id","to_node_id","branch_key","condition","created_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,NULL,'{}'::jsonb,now())`,
      [randomUUID(), graphId, fromNodeId, nodeId],
    );
  }
  await exec(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             100.0000,$3::numeric,0.0000,now(),now())`,
    [allocationId, runId, opts.reserved ?? "5.0000"],
  );
  await exec(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot","created_at")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,$5,$6,'{}'::jsonb,now())`,
    [
      runId,
      graphId,
      rootWorkItemId,
      traceId,
      opts.runState ?? "running",
      `run-${runId}`,
    ],
  );
  await exec(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","assigned_employee_id",
        "owner_user_id","input_snapshot","result","checkpoint_seq",
        "budget_allocation_id","dedupe_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,'queued',1,$4::uuid,$5,
             $6::jsonb,NULL,0,$7::uuid,$8)`,
    [
      nodeRunId,
      runId,
      nodeId,
      opts.assignedEmployeeId ?? null,
      USER_ID,
      JSON.stringify(opts.snapshot ?? {}),
      allocationId,
      opts.dedupeKey ?? `${runId}:${nodeId}`,
    ],
  );
  if (opts.withLease !== false) {
    await exec(
      `INSERT INTO "resource_lease"
         ("id","resource_key","holder_run_id","mode","fencing_token","expires_at","created_at","updated_at")
       VALUES ($1::uuid,$2,$3,'exclusive',1,now() + interval '5 minutes',now(),now())`,
      [randomUUID(), `node:${nodeRunId}`, nodeRunId],
    );
  }
  return {
    graphId,
    nodeId,
    runId,
    nodeRunId,
    allocationId,
    employeeId,
    rootWorkItemId,
    traceId,
  };
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
  }
  admin = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
  }).initialize();
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);

  ds = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
    extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  await qr.query(`CREATE TABLE "employee_decision" ("id" uuid PRIMARY KEY)`);
  await qr.query(`
    CREATE TABLE "resource_lease" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "resource_key" varchar(255) NOT NULL UNIQUE,
      "holder_run_id" varchar(128) NOT NULL,
      "mode" varchar(16) NOT NULL DEFAULT 'exclusive',
      "fencing_token" bigint NOT NULL,
      "expires_at" timestamptz NOT NULL,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    )
  `);
  await qr.query(`
    CREATE TABLE "resource_lease_counter" (
      "resource_key" varchar(255) PRIMARY KEY,
      "last_token" bigint NOT NULL
    )
  `);
  await qr.query(`
    CREATE TABLE "budget_allocation" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "scope" varchar(16) NOT NULL,
      "scope_id" uuid NOT NULL,
      "parent_id" uuid NULL,
      "period" tstzrange NOT NULL,
      "amount_ru" numeric(18,4) NOT NULL,
      "reserved" numeric(18,4) NOT NULL DEFAULT 0,
      "settled" numeric(18,4) NOT NULL DEFAULT 0,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    )
  `);
  for (const migration of [
    new CreateOrchestrationGraph1790000000243(),
    new CreateOrchestrationRun1790000000244(),
    new CreateAgentCheckpoint1790000000245(),
    new CreateOrchestrationTraceSpan1790000000246(),
  ]) {
    await migration.up(qr);
  }

  transport = { dispatchAgentNode: jest.fn(async () => undefined) };
  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: ENTITIES,
        synchronize: false,
        installExtensions: false,
        extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    controllers: [OrchestrationDispatchController],
    providers: [
      OrchestrationDispatchService,
      NodeRuntimeService,
      ...ORCH_LEASE_PROVIDERS,
      { provide: AgentCheckpointService, useValue: { recover: jest.fn() } },
      { provide: ORCH_NODE_TRANSPORT, useValue: transport },
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();

  app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();
  service = moduleRef.get(OrchestrationDispatchService);
  runtime = moduleRef.get(NodeRuntimeService);
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    await app?.close();
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describeWithPg("P4 dispatch worker（真实 PG · queued 消费 + 手动触发）", () => {
  beforeEach(async () => {
    await exec(
      `TRUNCATE TABLE ${TRUNCATE_TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`,
    );
    transport.dispatchAgentNode.mockClear();
  });

  it("成功：node_run→running、1 条 agent_run、1 个 node.start span；二次 dispatch 零新增", async () => {
    const workItemId = randomUUID();
    const snapshot = { workItemId, messageIds: ["m1"] };
    const s = await seedNodeRun({
      snapshot,
      assignedEmployeeId: null,
      configEmployeeId: randomUUID(),
    });
    const configEmployeeId = (await exec(
      `SELECT "config"->>'employeeId' AS "employeeId" FROM "orchestration_node" WHERE "id" = $1::uuid`,
      [s.nodeId],
    )) as Array<{ employeeId: string }>;
    expect(configEmployeeId[0].employeeId).toBeTruthy();

    const result = await service.dispatchQueued();
    expect(result.scanned).toBe(1);
    expect(result.skipped).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(result.started).toHaveLength(1);
    expect(result.started[0]).toMatchObject({
      nodeRunId: s.nodeRunId,
      runId: s.runId,
      state: "running",
      workItemId,
      employeeId: configEmployeeId[0].employeeId,
      inputSnapshot: snapshot,
    });
    expect(transport.dispatchAgentNode).toHaveBeenCalledTimes(1);
    expect(transport.dispatchAgentNode).toHaveBeenCalledWith({
      nodeRunId: s.nodeRunId,
      runId: s.runId,
      nodeId: s.nodeId,
      attempt: 1,
      agentRunId: result.started[0].agentRunId,
      workItemId,
      employeeId: configEmployeeId[0].employeeId,
      cloneId: null,
      ownerUserId: USER_ID,
      budgetAllocationId: s.allocationId,
      traceId: s.traceId,
      inputSnapshot: snapshot,
      lease: {
        leaseId: result.started[0].leaseId,
        fencingToken: result.started[0].fencingToken,
      },
      correlationId: null,
    });

    const nodeRuns = (await exec(
      `SELECT "state","started_at" AS "startedAt","assigned_employee_id" AS "employeeId"
         FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ state: string; startedAt: Date; employeeId: string }>;
    expect(nodeRuns[0].state).toBe("running");
    expect(nodeRuns[0].startedAt).toBeTruthy();
    expect(nodeRuns[0].employeeId).toBe(configEmployeeId[0].employeeId);

    const agentRuns = (await exec(
      `SELECT "work_item_id" AS "workItemId","employee_id" AS "employeeId",
              "attempt","state","idempotency_key" AS "idempotencyKey",
              "input_snapshot" AS "inputSnapshot"
         FROM "agent_run" WHERE "node_run_id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{
      workItemId: string;
      employeeId: string;
      attempt: number;
      state: string;
      idempotencyKey: string;
      inputSnapshot: Record<string, unknown>;
    }>;
    expect(agentRuns).toHaveLength(1);
    expect(agentRuns[0]).toMatchObject({
      workItemId,
      employeeId: configEmployeeId[0].employeeId,
      attempt: 1,
      state: "running",
      idempotencyKey: `${s.nodeRunId}:1`,
      inputSnapshot: snapshot,
    });
    expect(
      await countRows("employee_node", `WHERE "node_id" = $1::uuid`, [
        s.nodeId,
      ]),
    ).toBe(1);

    const spans = (await exec(
      `SELECT "kind","span_id" AS "spanId","trace_id" AS "traceId",
              "work_item_id" AS "workItemId"
         FROM "orchestration_trace_span" WHERE "node_run_id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{
      kind: string;
      spanId: string;
      traceId: string;
      workItemId: string;
    }>;
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      kind: "node.start",
      spanId: `node.start:${s.nodeRunId}:1`,
      traceId: s.traceId,
      workItemId,
    });

    const second = await service.dispatchQueued();
    expect(second).toMatchObject({
      scanned: 0,
      started: [],
      skipped: [],
      failed: [],
    });
    expect(await countForNode("agent_run", s.nodeRunId)).toBe(1);
    expect(await countForNode("orchestration_trace_span", s.nodeRunId)).toBe(1);
    expect(transport.dispatchAgentNode).toHaveBeenCalledTimes(1);
  });

  it("根节点回退 run.root_work_item_id（created run 也可消费）", async () => {
    const rootWorkItemId = randomUUID();
    const s = await seedNodeRun({
      runState: "created",
      snapshot: {},
      incomingEdge: false,
      rootWorkItemId,
    });
    const result = await service.dispatchQueued();
    expect(result.started).toHaveLength(1);
    expect(result.started[0].workItemId).toBe(rootWorkItemId);
    const agentRuns = (await exec(
      `SELECT "work_item_id" AS "workItemId" FROM "agent_run" WHERE "node_run_id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ workItemId: string }>;
    expect(agentRuns).toEqual([{ workItemId: rootWorkItemId }]);
    const spans = (await exec(
      `SELECT "work_item_id" AS "workItemId" FROM "orchestration_trace_span"
        WHERE "node_run_id" = $1::uuid AND "kind" = 'node.start'`,
      [s.nodeRunId],
    )) as Array<{ workItemId: string }>;
    expect(spans).toEqual([{ workItemId: rootWorkItemId }]);
  });

  it("非根缺 workItemId 与缺 employee：skipped 且零状态改写", async () => {
    const rootWorkItemId = randomUUID();
    const missingWorkItem = await seedNodeRun({
      snapshot: {},
      incomingEdge: true,
      rootWorkItemId,
    });
    const missingEmployee = await seedNodeRun({
      snapshot: { workItemId: randomUUID() },
      assignedEmployeeId: null,
      configEmployeeId: null,
    });
    const result = await service.dispatchQueued();
    expect(result.scanned).toBe(2);
    expect(result.started).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        { nodeRunId: missingWorkItem.nodeRunId, reason: "work_item_missing" },
        { nodeRunId: missingEmployee.nodeRunId, reason: "employee_missing" },
      ]),
    );
    for (const nodeRunId of [
      missingWorkItem.nodeRunId,
      missingEmployee.nodeRunId,
    ]) {
      const rows = (await exec(
        `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
        [nodeRunId],
      )) as Array<{ state: string }>;
      expect(rows[0].state).toBe("queued");
      expect(await countForNode("agent_run", nodeRunId)).toBe(0);
      expect(await countForNode("orchestration_trace_span", nodeRunId)).toBe(0);
    }
    expect(transport.dispatchAgentNode).not.toHaveBeenCalled();
  });

  it("paused run 不消费：零改写、零 agent_run / span", async () => {
    const s = await seedNodeRun({
      runState: "paused",
      snapshot: { workItemId: randomUUID() },
    });
    const result = await service.dispatchQueued();
    expect(result).toMatchObject({
      scanned: 0,
      started: [],
      skipped: [],
      failed: [],
    });
    const rows = (await exec(
      `SELECT "state","started_at" AS "startedAt" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ state: string; startedAt: Date | null }>;
    expect(rows[0]).toMatchObject({ state: "queued", startedAt: null });
    expect(await countForNode("agent_run", s.nodeRunId)).toBe(0);
    expect(await countForNode("orchestration_trace_span", s.nodeRunId)).toBe(0);
    expect(transport.dispatchAgentNode).not.toHaveBeenCalled();
  });

  it("缺预算（reserved=0）：终态 blocked + sla_at + 一条 decision span，零 agent_run", async () => {
    const s = await seedNodeRun({
      reserved: "0.0000",
      snapshot: { workItemId: randomUUID() },
    });
    const result = await service.dispatchQueued();
    expect(result.scanned).toBe(1);
    expect(result.started).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(result.skipped).toEqual([
      { nodeRunId: s.nodeRunId, reason: "budget_exhausted" },
    ]);
    const rows = (await exec(
      `SELECT "state","started_at" AS "startedAt","sla_at" AS "slaAt" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ state: string; startedAt: Date | null; slaAt: Date | null }>;
    // P0-2：预算耗尽不再是「静默滞留 queued」——收敛到 blocked（必带 sla_at），并留一条 trace。
    expect(rows[0].state).toBe("blocked");
    expect(rows[0].startedAt).toBeNull();
    expect(rows[0].slaAt).not.toBeNull();
    expect(await countForNode("agent_run", s.nodeRunId)).toBe(0);
    expect(await countForNode("orchestration_trace_span", s.nodeRunId)).toBe(1);
    expect(transport.dispatchAgentNode).not.toHaveBeenCalled();
  });

  it("缺 active 租约：skipped lease_required，node_run 仍 queued，零 agent_run / span", async () => {
    const s = await seedNodeRun({
      withLease: false,
      snapshot: { workItemId: randomUUID() },
    });
    const result = await service.dispatchQueued();
    expect(result.skipped).toEqual([
      { nodeRunId: s.nodeRunId, reason: "lease_required" },
    ]);
    expect(result.started).toEqual([]);
    expect(result.failed).toEqual([]);
    const rows = (await exec(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ state: string }>;
    expect(rows[0].state).toBe("queued");
    expect(await countForNode("agent_run", s.nodeRunId)).toBe(0);
    expect(await countForNode("orchestration_trace_span", s.nodeRunId)).toBe(0);
  });

  it("并发两次 dispatch：只产生 1 条 agent_run / 1 个 node.start span，另一侧 skipped", async () => {
    const s = await seedNodeRun({ snapshot: { workItemId: randomUUID() } });
    const [a, b] = await Promise.all([
      service.dispatchQueued(),
      service.dispatchQueued(),
    ]);
    // 两侧的 SELECT 与另一侧的 start 更新存在自然竞态：后到者可能扫描到
    // 已变成 running 的节点（scanned=0），这是合法结果，不是重复派发。
    // 判据锚定「总扫描至少一次、赢家恰好一个」。
    expect(a.scanned).toBeLessThanOrEqual(1);
    expect(b.scanned).toBeLessThanOrEqual(1);
    expect(a.scanned + b.scanned).toBeGreaterThanOrEqual(1);
    expect(a.started.length + b.started.length).toBe(1);
    const skipped = [...a.skipped, ...b.skipped];
    expect(skipped.length).toBeLessThanOrEqual(1);
    if (skipped.length === 1) {
      expect(["node_not_runnable", "idempotent_running"]).toContain(
        skipped[0].reason,
      );
    }
    expect([...a.failed, ...b.failed]).toEqual([]);

    const nodeRuns = (await exec(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ state: string }>;
    expect(nodeRuns[0].state).toBe("running");
    expect(await countForNode("agent_run", s.nodeRunId)).toBe(1);
    expect(
      await countRows(
        "orchestration_trace_span",
        `WHERE "node_run_id" = $1::uuid AND "kind" = 'node.start'`,
        [s.nodeRunId],
      ),
    ).toBe(1);
    expect(transport.dispatchAgentNode).toHaveBeenCalledTimes(1);
  });

  it("resume 闭环：start→pause→resume→dispatch 复用既有 agent_run/employee_node/span 且仍调 transport", async () => {
    const workItemId = randomUUID();
    const s = await seedNodeRun({ snapshot: { workItemId } });
    const first = await service.dispatchQueued();
    expect(first.failed).toEqual([]);
    expect(first.started).toHaveLength(1);
    expect(first.started[0].idempotent).toBe(false);
    const firstAgentRunId = first.started[0].agentRunId;
    const employeeRows = (await exec(
      `SELECT "id" FROM "employee_node" WHERE "node_id" = $1::uuid`,
      [s.nodeId],
    )) as Array<{ id: string }>;
    expect(employeeRows).toHaveLength(1);
    const employeeNodeId = employeeRows[0].id;

    // 模拟 pause：node_run→blocked、run→paused、释放租约；agent_run 模拟暂停态。
    await exec(
      `UPDATE "orchestration_node_run"
          SET "state" = 'blocked', "sla_at" = now()
        WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    );
    await exec(
      `UPDATE "orchestration_run" SET "state" = 'paused' WHERE "id" = $1::uuid`,
      [s.runId],
    );
    await exec(`DELETE FROM "resource_lease" WHERE "holder_run_id" = $1`, [
      s.nodeRunId,
    ]);
    await exec(
      `UPDATE "agent_run"
          SET "state" = 'paused', "finished_at" = now(), "error_code" = 'PAUSED'
        WHERE "id" = $1::uuid`,
      [firstAgentRunId],
    );

    // 模拟 resume：node_run 回 queued、run 回 running、轮转出新租约。
    await exec(
      `UPDATE "orchestration_node_run"
          SET "state" = 'queued', "sla_at" = NULL, "finished_at" = NULL
        WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    );
    await exec(
      `UPDATE "orchestration_run" SET "state" = 'running' WHERE "id" = $1::uuid`,
      [s.runId],
    );
    await exec(
      `INSERT INTO "resource_lease"
         ("id","resource_key","holder_run_id","mode","fencing_token","expires_at","created_at","updated_at")
       VALUES ($1::uuid,$2,$3,'exclusive',2,now() + interval '5 minutes',now(),now())`,
      [randomUUID(), `node:${s.nodeRunId}`, s.nodeRunId],
    );

    transport.dispatchAgentNode.mockClear();
    const resumed = await service.dispatchQueued();
    expect(resumed.scanned).toBe(1);
    expect(resumed.failed).toEqual([]);
    expect(resumed.skipped).toEqual([]);
    expect(resumed.started).toHaveLength(1);
    expect(resumed.started[0].idempotent).not.toBe(true);
    expect(resumed.started[0].nodeRunId).toBe(s.nodeRunId);
    expect(resumed.started[0].agentRunId).toBe(firstAgentRunId);
    expect(resumed.started[0].spanId).toBe(`node.start:${s.nodeRunId}:1`);
    expect(transport.dispatchAgentNode).toHaveBeenCalledTimes(1);
    expect(transport.dispatchAgentNode.mock.calls[0][0]).toMatchObject({
      nodeRunId: s.nodeRunId,
      agentRunId: firstAgentRunId,
      lease: { fencingToken: 2 },
    });

    const nodeRuns = (await exec(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ state: string }>;
    expect(nodeRuns[0].state).toBe("running");
    const agentRuns = (await exec(
      `SELECT "id","state","finished_at" AS "finishedAt","error_code" AS "errorCode"
         FROM "agent_run" WHERE "node_run_id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{
      id: string;
      state: string;
      finishedAt: Date | null;
      errorCode: string | null;
    }>;
    expect(agentRuns).toHaveLength(1);
    expect(agentRuns[0]).toMatchObject({
      id: firstAgentRunId,
      state: "running",
      finishedAt: null,
      errorCode: null,
    });
    const employeeAfter = (await exec(
      `SELECT "id" FROM "employee_node" WHERE "node_id" = $1::uuid`,
      [s.nodeId],
    )) as Array<{ id: string }>;
    expect(employeeAfter).toEqual([{ id: employeeNodeId }]);
    const startSpans = (await exec(
      `SELECT "span_id" AS "spanId" FROM "orchestration_trace_span"
        WHERE "node_run_id" = $1::uuid AND "kind" = 'node.start'`,
      [s.nodeRunId],
    )) as Array<{ spanId: string }>;
    expect(startSpans).toEqual([{ spanId: `node.start:${s.nodeRunId}:1` }]);
  });

  it("retry 闭环：attempt 1 failed → UPDATE_RETRY_SQL(created,attempt=2) → claim → start，agent_run/span 按新 attempt、employee_node 复用更新", async () => {
    const workItemId = randomUUID();
    const s = await seedNodeRun({ snapshot: { workItemId } });
    const first = await service.dispatchQueued();
    expect(first.started).toHaveLength(1);
    const firstAgentRunId = first.started[0].agentRunId;
    const employeeRows = (await exec(
      `SELECT "id" FROM "employee_node" WHERE "node_id" = $1::uuid`,
      [s.nodeId],
    )) as Array<{ id: string }>;
    expect(employeeRows).toHaveLength(1);
    const employeeNodeId = employeeRows[0].id;

    await exec(
      `UPDATE "orchestration_node_run"
          SET "state" = 'failed', "finished_at" = now()
        WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    );
    await exec(
      `UPDATE "agent_run"
          SET "state" = 'failed', "finished_at" = now(), "error_code" = 'BOOM'
        WHERE "id" = $1::uuid`,
      [firstAgentRunId],
    );
    await exec(UPDATE_RETRY_SQL, [s.nodeRunId, 1]);
    const retried = (await exec(
      `SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ state: string; attempt: number }>;
    expect(retried[0]).toMatchObject({ state: "created", attempt: 2 });

    const claimed = await runtime.claim(s.nodeRunId, {});
    expect(claimed).toMatchObject({ state: "queued", attempt: 2 });
    const handle = await runtime.start(s.nodeRunId, {
      workItemId,
      employeeId: s.employeeId,
      policyVersion: "p4b-v2",
      grantSnapshot: { tools: ["read"] },
    });
    expect(handle).toMatchObject({
      state: "running",
      attempt: 2,
      idempotent: false,
      workItemId,
      spanId: `node.start:${s.nodeRunId}:2`,
    });
    expect(handle.agentRunId).not.toBe(firstAgentRunId);

    const attemptRows = (await exec(
      `SELECT "id","attempt","state","idempotency_key" AS "idempotencyKey"
         FROM "agent_run" WHERE "node_run_id" = $1::uuid ORDER BY "attempt"`,
      [s.nodeRunId],
    )) as Array<{
      id: string;
      attempt: number;
      state: string;
      idempotencyKey: string;
    }>;
    expect(attemptRows).toHaveLength(2);
    expect(attemptRows[0]).toMatchObject({
      id: firstAgentRunId,
      attempt: 1,
      state: "failed",
    });
    expect(attemptRows[1]).toMatchObject({
      id: handle.agentRunId,
      attempt: 2,
      state: "running",
      idempotencyKey: `${s.nodeRunId}:2`,
    });

    const employeeAfter = (await exec(
      `SELECT "id","policy_version" AS "policyVersion","grant_snapshot" AS "grantSnapshot"
         FROM "employee_node" WHERE "node_id" = $1::uuid`,
      [s.nodeId],
    )) as Array<{
      id: string;
      policyVersion: string;
      grantSnapshot: Record<string, unknown>;
    }>;
    expect(employeeAfter).toHaveLength(1);
    expect(employeeAfter[0]).toMatchObject({
      id: employeeNodeId,
      policyVersion: "p4b-v2",
      grantSnapshot: { tools: ["read"] },
    });

    const startSpans = (await exec(
      `SELECT "span_id" AS "spanId","payload"->>'attempt' AS "attempt"
         FROM "orchestration_trace_span"
        WHERE "node_run_id" = $1::uuid AND "kind" = 'node.start'
        ORDER BY "span_id"`,
      [s.nodeRunId],
    )) as Array<{ spanId: string; attempt: string }>;
    expect(startSpans).toEqual([
      { spanId: `node.start:${s.nodeRunId}:1`, attempt: "1" },
      { spanId: `node.start:${s.nodeRunId}:2`, attempt: "2" },
    ]);
    const nodeRuns = (await exec(
      `SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ state: string; attempt: number }>;
    expect(nodeRuns[0]).toMatchObject({ state: "running", attempt: 2 });
  });

  it("并发两次 start：只产生 1 条 agent_run / 1 个 node.start span", async () => {
    const workItemId = randomUUID();
    const s = await seedNodeRun({ snapshot: { workItemId } });
    const dto = { workItemId, employeeId: s.employeeId };
    const results = await Promise.allSettled([
      runtime.start(s.nodeRunId, dto),
      runtime.start(s.nodeRunId, dto),
    ]);
    const fulfilled = results.flatMap((r) =>
      r.status === "fulfilled" ? [r.value] : [],
    );
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(fulfilled.filter((r) => r.idempotent !== true)).toHaveLength(1);
    expect(await countForNode("agent_run", s.nodeRunId)).toBe(1);
    expect(
      await countRows(
        "orchestration_trace_span",
        `WHERE "node_run_id" = $1::uuid AND "kind" = 'node.start'`,
        [s.nodeRunId],
      ),
    ).toBe(1);
    const rows = (await exec(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.nodeRunId],
    )) as Array<{ state: string }>;
    expect(rows[0].state).toBe("running");
  });

  it("手动端点：ADMIN 200 并实际派发；非 ADMIN 403 且零副作用；无 JWT 401", async () => {
    const s = await seedNodeRun({ snapshot: { workItemId: randomUUID() } });
    const res = await auth(
      request(app.getHttpServer()).post("/api/orchestration-sweeps/dispatch"),
    ).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ scanned: 1, skipped: [], failed: [] });
    expect(res.body.started).toHaveLength(1);
    expect(await countForNode("agent_run", s.nodeRunId)).toBe(1);
    expect(await countForNode("orchestration_trace_span", s.nodeRunId)).toBe(1);

    const blocked = await seedNodeRun({
      snapshot: { workItemId: randomUUID() },
    });
    transport.dispatchAgentNode.mockClear();
    await auth(
      request(app.getHttpServer()).post("/api/orchestration-sweeps/dispatch"),
      "user",
    )
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .post("/api/orchestration-sweeps/dispatch")
      .send({})
      .expect(401);
    const rows = (await exec(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [blocked.nodeRunId],
    )) as Array<{ state: string }>;
    expect(rows[0].state).toBe("queued");
    expect(await countForNode("agent_run", blocked.nodeRunId)).toBe(0);
    expect(
      await countForNode("orchestration_trace_span", blocked.nodeRunId),
    ).toBe(0);
    expect(transport.dispatchAgentNode).not.toHaveBeenCalled();
  });

  it("手动端点不接受 limit 覆盖：body.limit 被忽略", async () => {
    const first = await seedNodeRun({
      snapshot: { workItemId: randomUUID() },
      dedupeKey: "a",
    });
    const second = await seedNodeRun({
      snapshot: { workItemId: randomUUID() },
      dedupeKey: "b",
    });
    const res = await auth(
      request(app.getHttpServer()).post("/api/orchestration-sweeps/dispatch"),
    )
      .send({ limit: 1 })
      .expect(200);
    expect(res.body.started).toHaveLength(2);
    expect(await countForNode("agent_run", first.nodeRunId)).toBe(1);
    expect(await countForNode("agent_run", second.nodeRunId)).toBe(1);
  });
});
