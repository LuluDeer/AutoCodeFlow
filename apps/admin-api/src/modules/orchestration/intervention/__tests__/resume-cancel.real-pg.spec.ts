/**
 * ADR-053 · resume / cancel（真实 PG · 真 Nest HTTP · 假传输层）。
 *
 * 独立 schema `resume_cancel_<random8>`，只允许 *_test 库；无 DB_HOST 时整组 skip。
 * 断言的是**实际副作用**：node_run / run 的真实状态、干预行、trace span、
 * 预算 reserved 的数值变化、lease 行是否被释放、agent_run 是否被误建。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource, QueryRunner } from "typeorm";
import request from "supertest";

import { CreateOrchestrationGraph1790000000243 } from "../../../../migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../../../migrations/1790000000244-CreateOrchestrationRun";
import { CreateAgentCheckpoint1790000000245 } from "../../../../migrations/1790000000245-CreateAgentCheckpoint";
import { CreateOrchestrationTraceSpan1790000000246 } from "../../../../migrations/1790000000246-CreateOrchestrationTraceSpan";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { getRuntimeCountersSnapshot } from "../../../metrics/runtime-metrics-entry";
import { ORCH_EMPLOYEE_PROVIDERS } from "../../__tests__/employee-port.providers";
import { AgentCheckpointService } from "../../checkpoint/agent-checkpoint.service";
import { NodeRuntimeService } from "../../dispatch/node-runtime.service";
import { AgentRun } from "../../entities/agent-run.entity";
import { OrchestrationNode } from "../../entities/orchestration-node.entity";
import { OrchestrationNodeRun } from "../../entities/orchestration-node-run.entity";
import { OrchestrationRun } from "../../entities/orchestration-run.entity";
import { OrchestrationTraceSpan } from "../../entities/orchestration-trace-span.entity";
import { OrchestrationInterventionController } from "../../orchestration-intervention.controller";
import { OrchestrationNodeRunController } from "../../orchestration-node-run.controller";
import { OrchestrationInterventionService } from "../orchestration-intervention.service";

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
function dbHost(): string {
  const candidate = process.env.DB_HOST ?? FILE_ENV.DB_HOST;
  return !candidate || candidate === "postgres" || candidate === "localhost"
    ? "127.0.0.1"
    : candidate;
}
const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: process.env.DB_PASSWORD ?? FILE_ENV.DB_PASSWORD ?? "",
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow",
};
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;
const RUN_TAG = randomUUID().slice(0, 8);
const SCHEMA = `resume_cancel_${RUN_TAG}`;
const USER = 991;
const ORCH_TABLES = [
  "orchestration_graph",
  "orchestration_node",
  "orchestration_edge",
  "orchestration_run",
  "orchestration_node_run",
  "employee_node",
  "agent_run",
  "agent_checkpoint",
  "merge_decision",
  "orchestration_intervention",
  "orchestration_trace_span",
];

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let app: INestApplication;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    if (!req.headers["x-test-user"]) throw new UnauthorizedException();
    req.user = {
      id: Number(req.headers["x-test-user"]),
      username: `rc-u${req.headers["x-test-user"]}`,
      email: "rc@autoflow.local",
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
      employeeId: req.headers["x-test-employee"] ?? null,
    };
    return true;
  },
};

async function query<T = any>(sql: string, params?: unknown[]): Promise<T[]> {
  return (await ds.query(sql, params)) as T[];
}
async function count(table: string, where = ""): Promise<number> {
  const rows = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM "${table}" ${where}`,
  );
  return Number(rows[0].n);
}

/** 计数一律按本次 seed 的 run / 节点收敛：同 schema 内其它用例的行不能混进来。 */
async function countAgentRuns(runId: string): Promise<number> {
  const rows = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM "agent_run" WHERE "node_run_id" IN (
       SELECT "id" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid)`,
    [runId],
  );
  return Number(rows[0].n);
}
async function countInterventions(runId: string): Promise<number> {
  const rows = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM "orchestration_intervention" WHERE "run_id" = $1::uuid`,
    [runId],
  );
  return Number(rows[0].n);
}
async function readRun(runId: string) {
  const [row] = await query<{
    state: string;
    finishedAt: Date | null;
    graphEnds: number;
  }>(
    `SELECT "state", "finished_at" AS "finishedAt",
            (SELECT count(*)::int FROM "orchestration_trace_span"
              WHERE "run_id" = $1::uuid AND "kind" = 'graph.end') AS "graphEnds"
       FROM "orchestration_run" WHERE "id" = $1::uuid`,
    [runId],
  );
  return row;
}
async function countLeasesFor(ids: string[]): Promise<number> {
  const rows = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM "resource_lease"
      WHERE "resource_key" = ANY($1::text[])`,
    [ids.map((id) => `node:${id}`)],
  );
  return Number(rows[0].n);
}
function post(route: string, body: unknown, user = USER, role = "admin") {
  return request(app.getHttpServer())
    .post(`/api/orchestration${route}`)
    .set("x-test-user", String(user))
    .set("x-test-role", role)
    .send(body as object);
}

function complete(nodeRunId: string, state: "failed" | "succeeded") {
  return request(app.getHttpServer())
    .post(`/api/orchestration-node-runs/${nodeRunId}/complete`)
    .set("x-test-user", String(USER))
    .send({ state });
}

async function putLease(nodeRunId: string, token: number): Promise<void> {
  const key = `node:${nodeRunId}`;
  await query(
    `INSERT INTO "resource_lease"
       ("id","resource_key","holder_run_id","fencing_token","expires_at")
     VALUES ($1::uuid,$2,$3,$4,now() + interval '5 minutes')`,
    [randomUUID(), key, nodeRunId, token],
  );
  await query(
    `INSERT INTO "resource_lease_counter" ("resource_key","last_token")
     VALUES ($1,$2) ON CONFLICT ("resource_key") DO UPDATE SET "last_token" = EXCLUDED."last_token"`,
    [key, token],
  );
}

async function addNode(graphId: string, key: string): Promise<string> {
  const nodeId = randomUUID();
  await query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node','all','{}'::jsonb,1,now())`,
    [nodeId, graphId, key],
  );
  return nodeId;
}

async function seed(
  opts: {
    runState?: string;
    nodeState?: string;
    amount?: string;
    reserved?: string;
    result?: Record<string, unknown> | null;
    rootForkBudgetRu?: string;
    rootLeaseToken?: number | null;
    children?: Array<{ state: string; budgetRu: string; leaseToken?: number }>;
    successors?: Array<{ state: string; condition: Record<string, unknown> }>;
  } = {},
) {
  const graphId = randomUUID();
  const rootNodeId = randomUUID();
  const runId = randomUUID();
  const rootId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();
  const cloneId = randomUUID();
  const boId = randomUUID();
  const rootWorkItemId = randomUUID();
  const traceId = `trace-${RUN_TAG}-${rootId.slice(0, 8)}`;

  await query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4,now(),now())`,
    [graphId, `rc-${RUN_TAG}`, employeeId, `g-${rootId}`],
  );
  await query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node','all','{"maxFanout":16}'::jsonb,1,now())`,
    [rootNodeId, graphId, `root-${rootId.slice(0, 6)}`],
  );
  await query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             $3::numeric,$4::numeric,0,now(),now())`,
    [allocationId, runId, opts.amount ?? "100.0000", opts.reserved ?? "1.0000"],
  );
  await query(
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
      `run-${rootId}`,
    ],
  );
  await query(
    `INSERT INTO "employee" ("id","manager_id","grade","name","status","created_at","updated_at")
     VALUES ($1::uuid,NULL,'L2','rc','published',now(),now())`,
    [employeeId],
  );
  await query(`INSERT INTO "employee_clone" ("id") VALUES ($1::uuid)`, [
    cloneId,
  ]);
  await query(`INSERT INTO "employee_version" ("id") VALUES ($1::uuid)`, [
    randomUUID(),
  ]);
  await query(
    `INSERT INTO "business_object"
       ("id","object_type","external_ref","name","version","created_at","updated_at")
     VALUES ($1::uuid,'internal',$2,$3,1,now(),now())`,
    [boId, `bo-${rootId}`, "rc"],
  );
  await query(
    `INSERT INTO "work_item"
       ("id","employee_id","clone_id","business_object_id","policy_version","source","state",
        "acceptance_criteria","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'p4b-pg','human','created',
             '{}'::jsonb,$5,now(),now())`,
    [rootWorkItemId, employeeId, cloneId, boId, `root-${rootId}`],
  );
  await query(
    `INSERT INTO "employee_node"
       ("id","node_id","employee_id","clone_id","owner_user_id","grant_snapshot",
        "policy_version","human_owner_user_id","created_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,
             '{"tools":["read","write"]}'::jsonb,'p4b-pg',$5,now())`,
    [randomUUID(), rootNodeId, employeeId, cloneId, USER],
  );
  const rootSnapshot: Record<string, unknown> = { policyVersion: "p4b-pg" };
  if (opts.rootForkBudgetRu) rootSnapshot.forkBudgetRu = opts.rootForkBudgetRu;
  await query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
        "owner_user_id","input_snapshot","result","budget_allocation_id",
        "dedupe_key","sla_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,'all',$5::uuid,$6,
             $7::jsonb,$8::jsonb,$9::uuid,$10,now() + interval '30 minutes')`,
    [
      rootId,
      runId,
      rootNodeId,
      opts.nodeState ?? "running",
      employeeId,
      USER,
      JSON.stringify(rootSnapshot),
      opts.result === undefined ? null : JSON.stringify(opts.result),
      allocationId,
      `root-${rootId}`,
    ],
  );

  const successorIds: string[] = [];
  for (const [index, successor] of (opts.successors ?? []).entries()) {
    const nodeId = await addNode(
      graphId,
      `succ-${index}-${rootId.slice(0, 6)}`,
    );
    await query(
      `INSERT INTO "orchestration_edge"
         ("id","graph_id","from_node_id","to_node_id","branch_key","condition","created_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6::jsonb,now())`,
      [
        randomUUID(),
        graphId,
        rootNodeId,
        nodeId,
        index === 0 ? "approved" : null,
        JSON.stringify(successor.condition),
      ],
    );
    const nodeRunId = randomUUID();
    successorIds.push(nodeRunId);
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
          "input_snapshot","budget_allocation_id","dedupe_key")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,'all',$5::uuid,'{}'::jsonb,$6::uuid,$7)`,
      [
        nodeRunId,
        runId,
        nodeId,
        successor.state,
        employeeId,
        allocationId,
        `succ-${nodeRunId}`,
      ],
    );
  }

  const childIds: string[] = [];
  for (const [index, child] of (opts.children ?? []).entries()) {
    const nodeId = await addNode(
      graphId,
      `child-${index}-${rootId.slice(0, 6)}`,
    );
    const nodeRunId = randomUUID();
    childIds.push(nodeRunId);
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
          "input_snapshot","budget_allocation_id","dedupe_key")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,'all',$5::uuid,
               $6::jsonb,$7::uuid,$8)`,
      [
        nodeRunId,
        runId,
        nodeId,
        child.state,
        employeeId,
        JSON.stringify({
          forkParentNodeRunId: rootId,
          forkBudgetRu: child.budgetRu,
        }),
        allocationId,
        `child-${nodeRunId}`,
      ],
    );
    if (child.leaseToken !== undefined) {
      await putLease(nodeRunId, child.leaseToken);
    }
  }
  if (opts.rootLeaseToken !== undefined && opts.rootLeaseToken !== null) {
    await putLease(rootId, opts.rootLeaseToken);
  }

  return {
    graphId,
    rootNodeId,
    rootWorkItemId,
    runId,
    rootId,
    allocationId,
    employeeId,
    cloneId,
    traceId,
    successorIds,
    childIds,
  };
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
  }
  const base = {
    type: "postgres" as const,
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
  };
  admin = await new DataSource(base).initialize();
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
  ds = await new DataSource({
    ...base,
    extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  for (const sql of [
    `CREATE TABLE "employee" ("id" uuid PRIMARY KEY,"manager_id" uuid NULL,"grade" varchar(8) DEFAULT 'L1',"name" varchar(64) NOT NULL,"status" varchar(16) DEFAULT 'published',"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "employee_clone" ("id" uuid PRIMARY KEY)`,
    `CREATE TABLE "employee_version" ("id" uuid PRIMARY KEY)`,
    `CREATE TABLE "business_object" ("id" uuid PRIMARY KEY,"object_type" varchar(32),"external_ref" varchar(128),"name" varchar(256),"version" int DEFAULT 1,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "work_item" ("id" uuid PRIMARY KEY,"employee_id" uuid,"clone_id" uuid,"business_object_id" uuid,"parent_work_item_id" uuid,"employee_version_id" uuid,"policy_version" varchar(64),"source" varchar(16),"state" varchar(16),"acceptance_criteria" jsonb DEFAULT '{}'::jsonb,"priority" int DEFAULT 0,"dedupe_key" varchar(255),"due_at" timestamptz,"sla_at" timestamptz,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "employee_decision" ("id" uuid PRIMARY KEY)`,
    `CREATE TABLE "resource_lease" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),"resource_key" varchar(255) UNIQUE,"holder_run_id" varchar(128),"mode" varchar(16) DEFAULT 'exclusive',"fencing_token" bigint,"expires_at" timestamptz,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "resource_lease_counter" ("resource_key" varchar(255) PRIMARY KEY,"last_token" bigint)`,
    `CREATE TABLE "budget_allocation" ("id" uuid PRIMARY KEY,"scope" varchar(16),"scope_id" uuid,"parent_id" uuid,"period" tstzrange,"amount_ru" numeric(18,4),"reserved" numeric(18,4) DEFAULT 0,"settled" numeric(18,4) DEFAULT 0,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
  ]) {
    await qr.query(sql);
  }
  for (const migration of [
    new CreateOrchestrationGraph1790000000243(),
    new CreateOrchestrationRun1790000000244(),
    new CreateAgentCheckpoint1790000000245(),
    new CreateOrchestrationTraceSpan1790000000246(),
  ]) {
    await migration.up(qr);
  }

  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        ...base,
        entities: [
          OrchestrationNode,
          OrchestrationRun,
          OrchestrationNodeRun,
          OrchestrationTraceSpan,
          AgentRun,
        ],
        extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    controllers: [
      OrchestrationInterventionController,
      OrchestrationNodeRunController,
    ],
    providers: [
      AgentCheckpointService,
      NodeRuntimeService,
      OrchestrationInterventionService,
      ...ORCH_EMPLOYEE_PROVIDERS,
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

describeWithPg("ADR-053 resume/cancel（真实 PG · 243-246）", () => {
  it("243–246：11 张编排表齐备", async () => {
    const rows = await query<{ tablename: string }>(
      `SELECT "tablename" FROM "pg_tables" WHERE "schemaname" = $1 AND "tablename" = ANY($2::text[])`,
      [SCHEMA, ORCH_TABLES],
    );
    expect(rows.map((r) => r.tablename).sort()).toEqual(
      [...ORCH_TABLES].sort(),
    );
  });

  it("pause → resume：blocked/paused 回 queued/running，重取租约，零 agent_run", async () => {
    const s = await seed({ runState: "running", nodeState: "running" });
    const paused = await post(`/nodes/${s.rootId}/pause`, {
      reason: "人工暂停",
      idempotencyKey: `pause-${s.rootId}`,
    });
    expect(paused.status).toBe(200);

    const resumed = await post(`/runs/${s.runId}/resume`, {
      reason: "恢复派发",
      idempotencyKey: `resume-${s.rootId}`,
    });
    expect(resumed.status).toBe(200);
    expect(resumed.body).toMatchObject({
      action: "resume",
      beforeState: "blocked",
      afterState: "queued",
      attempt: 1,
      idempotent: false,
    });

    const node = await query<{ state: string; sla_at: Date | null }>(
      `SELECT "state","sla_at" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.rootId],
    );
    expect(node[0].state).toBe("queued");
    expect(node[0].sla_at).toBeNull();
    const run = await query<{ state: string }>(
      `SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid`,
      [s.runId],
    );
    expect(run[0].state).toBe("running");
    expect(
      await count(
        "resource_lease",
        `WHERE "resource_key" = 'node:${s.rootId}'`,
      ),
    ).toBe(1);
    expect(await countAgentRuns(s.runId)).toBe(0);
    const interventions = await query<{ action: string }>(
      `SELECT "action" FROM "orchestration_intervention"
        WHERE "node_run_id" = $1::uuid ORDER BY "created_at","id"`,
      [s.rootId],
    );
    expect(interventions.map((row) => row.action)).toEqual(["pause", "resume"]);
    const spans = await query<{ kind: string; payload: any }>(
      `SELECT "kind","payload" FROM "orchestration_trace_span"
        WHERE "node_run_id" = $1::uuid ORDER BY "started_at","id"`,
      [s.rootId],
    );
    expect(spans.map((span) => span.kind)).toEqual([
      "intervention",
      "intervention",
    ]);
    expect(spans[1].payload).toMatchObject({
      action: "resume",
      beforeState: "blocked",
      afterState: "queued",
      fencingRotated: true,
    });
  });

  it("resume 重算出边条件：未收敛分支 resumed，已终态分支 skipped 且状态不变", async () => {
    const s = await seed({
      runState: "running",
      nodeState: "running",
      result: { verdict: "allow" },
      successors: [
        { state: "created", condition: { verdict: "allow" } },
        { state: "succeeded", condition: {} },
      ],
    });
    expect(
      (
        await post(`/nodes/${s.rootId}/pause`, {
          reason: "暂停",
          idempotencyKey: `p2-${s.rootId}`,
        })
      ).status,
    ).toBe(200);

    const resumed = await post(`/runs/${s.runId}/resume`, {
      reason: "恢复",
      idempotencyKey: `r2-${s.rootId}`,
    });
    expect(resumed.status).toBe(200);
    expect(resumed.body.branches).toEqual({
      resumed: [s.successorIds[0]],
      skipped: [s.successorIds[1]],
    });
    const successors = await query<{ id: string; state: string }>(
      `SELECT "id","state" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[]) ORDER BY "id"`,
      [s.successorIds],
    );
    expect(successors).toEqual(
      [
        { id: s.successorIds[0], state: "created" },
        { id: s.successorIds[1], state: "succeeded" },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
    // 只判定不造行：恢复不得凭空新建 node_run。
    expect(
      await count("orchestration_node_run", `WHERE "run_id" = '${s.runId}'`),
    ).toBe(3);
  });

  it("非 paused：409 ORCH_NODE_NOT_RUNNABLE（reason=resume_not_paused），零干预行", async () => {
    const s = await seed({ runState: "running", nodeState: "running" });
    const res = await post(`/runs/${s.runId}/resume`, {
      reason: "误点恢复",
      idempotencyKey: `bad-${s.rootId}`,
    });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
    expect(res.body.params.reason).toBe("resume_not_paused");
    expect(await countInterventions(s.runId)).toBe(0);
  });

  it("旧 fencing token：409 RESOURCE_LEASE_FENCED，节点仍 blocked、零干预行", async () => {
    const s = await seed({
      runState: "paused",
      nodeState: "blocked",
      rootLeaseToken: 7,
    });
    const res = await post(`/runs/${s.runId}/resume`, {
      reason: "旧句柄恢复",
      idempotencyKey: `stale-${s.rootId}`,
      expectedFencingToken: "8",
    });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("RESOURCE_LEASE_FENCED");
    const node = await query<{ state: string }>(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.rootId],
    );
    expect(node[0].state).toBe("blocked");
    expect(await countInterventions(s.runId)).toBe(0);
  });

  it("cancel：沿 children 链逐层取消并释放预算/租约，零 agent_run", async () => {
    const s = await seed({
      runState: "running",
      nodeState: "running",
      reserved: "2.0000",
      rootForkBudgetRu: "1.0000",
      rootLeaseToken: 3,
      children: [
        { state: "created", budgetRu: "0.5000", leaseToken: 5 },
        { state: "created", budgetRu: "0.5000" },
      ],
    });
    const res = await post(`/nodes/${s.rootId}/cancel`, {
      reason: "取消分支",
      idempotencyKey: `cancel-${s.rootId}`,
      expectedFencingToken: "3",
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      action: "cancel",
      beforeState: "running",
      afterState: "cancelled",
    });
    expect(res.body.cancelledBranches.sort()).toEqual([...s.childIds].sort());
    expect(await readRun(s.runId)).toEqual({
      state: "cancelled",
      finishedAt: expect.any(Date),
      graphEnds: 1,
    });

    const states = await query<{ id: string; state: string }>(
      `SELECT "id","state" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])`,
      [[s.rootId, ...s.childIds]],
    );
    for (const row of states) expect(row.state).toBe("cancelled");

    const budgets = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [s.allocationId],
    );
    expect(budgets[0].reserved).toBe("0.0000");
    expect(await countAgentRuns(s.runId)).toBe(0);
    expect(await countLeasesFor([s.rootId, ...s.childIds])).toBe(0);

    const spans = await query<{ payload: any }>(
      `SELECT "payload" FROM "orchestration_trace_span"
        WHERE "node_run_id" = $1::uuid AND "kind" = 'intervention'`,
      [s.rootId],
    );
    expect(spans).toHaveLength(1);
    expect(spans[0].payload).toMatchObject({
      action: "cancel",
      beforeState: "running",
      afterState: "cancelled",
      subtreeSize: 2,
      cancelledBranches: expect.arrayContaining(s.childIds),
    });
  });

  it("暂停后取消最后节点，run 收束且不再悬停", async () => {
    const s = await seed({ runState: "paused", nodeState: "blocked" });
    const res = await post(`/nodes/${s.rootId}/cancel`, {
      reason: "已确认停工",
      idempotencyKey: `stop-${s.rootId}`,
    });
    expect(res.status).toBe(200);
    expect(await readRun(s.runId)).toEqual({
      state: "cancelled",
      finishedAt: expect.any(Date),
      graphEnds: 1,
    });
  });

  it("末节点失败 → 缺预留拒绝重开 → 回补后原请求成功，保留两次尝试与唯一新汇总", async () => {
    const s = await seed({ rootLeaseToken: 7, reserved: "0.0000" });
    const terminals = (status: string) =>
      getRuntimeCountersSnapshot()
        .get("autoflow_orchestration_run_terminal_total")
        ?.get(JSON.stringify({ status })) ?? 0;
    const failures = terminals("failed");
    const successes = terminals("succeeded");
    await complete(s.rootId, "failed").expect(200);
    const failed = await readRun(s.runId);
    expect(failed).toEqual({
      state: "failed",
      finishedAt: expect.any(Date),
      graphEnds: 1,
    });
    expect(terminals("failed")).toBe(failures + 1);
    const retryUrl = `/nodes/${s.rootId}/retry`;
    const body = {
      reason: "重试已修复的节点",
      idempotencyKey: `retry-${s.rootId}`,
      expectedFencingToken: "7",
    };
    const denied = await post(retryUrl, body).expect(409);
    expect(denied.body).toMatchObject({
      errorCode: "ORCH_BUDGET_REQUIRED",
      params: { nodeRunId: s.rootId, budgetAllocationId: s.allocationId },
    });
    expect(await readRun(s.runId)).toEqual(failed);
    expect(await countInterventions(s.runId)).toBe(0);
    expect(
      await query(
        `SELECT n."state", n."attempt", l."fencing_token", b."reserved"
           FROM "orchestration_node_run" n
           JOIN "resource_lease" l ON l."holder_run_id" = n."id"::text
           JOIN "budget_allocation" b ON b."id" = n."budget_allocation_id"
          WHERE n."id" = $1`,
        [s.rootId],
      ),
    ).toEqual([
      { state: "failed", attempt: 1, fencing_token: "7", reserved: "0.0000" },
    ]);
    await query(
      'UPDATE "budget_allocation" SET "reserved" = 1 WHERE "id" = $1',
      [s.allocationId],
    );
    const retry = await post(retryUrl, body);
    expect(retry.status).toBe(200);
    expect(Number(retry.body.fencingToken)).toBeGreaterThan(7);
    expect(await readRun(s.runId)).toEqual({
      state: "running",
      finishedAt: null,
      graphEnds: 0,
    });
    expect(
      await query(
        `SELECT "state", "attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
        [s.rootId],
      ),
    ).toEqual([{ state: "created", attempt: 2 }]);
    const nodeUrl = `/api/orchestration-node-runs/${s.rootId}`;
    const claim = await request(app.getHttpServer())
      .post(`${nodeUrl}/claim`)
      .set("x-test-user", String(USER))
      .expect(200);
    expect(claim.body.fencingToken).toBe(Number(retry.body.fencingToken));
    await request(app.getHttpServer())
      .post(`${nodeUrl}/start`)
      .set("x-test-user", String(USER))
      .send({
        workItemId: s.rootWorkItemId,
        cloneId: s.cloneId,
        fencingToken: claim.body.fencingToken,
      })
      .expect(200);
    expect(
      await query(
        `SELECT "attempt","state" FROM "agent_run" WHERE "node_run_id" = $1::uuid`,
        [s.rootId],
      ),
    ).toEqual([{ attempt: 2, state: "running" }]);
    await complete(s.rootId, "succeeded").expect(200);
    const succeeded = await readRun(s.runId);
    expect(succeeded).toEqual({
      state: "succeeded",
      finishedAt: expect.any(Date),
      graphEnds: 1,
    });
    expect(succeeded.finishedAt?.getTime()).toBeGreaterThan(
      failed.finishedAt!.getTime(),
    );
    await complete(s.rootId, "succeeded").expect(200);
    expect(await readRun(s.runId)).toEqual(succeeded);
    expect(terminals("failed")).toBe(failures + 1);
    expect(terminals("succeeded")).toBe(successes + 1);
    const events = await query(
      `SELECT "kind", "payload" FROM "orchestration_trace_span" WHERE "run_id" = $1::uuid ORDER BY "started_at"`,
      [s.runId],
    );
    expect(events).toMatchObject([
      { kind: "node.end", payload: { state: "failed", attempt: 1 } },
      { kind: "intervention", payload: { action: "retry" } },
      { kind: "node.start", payload: { state: "running", attempt: 2 } },
      { kind: "node.end", payload: { state: "succeeded", attempt: 2 } },
      { kind: "graph.end", payload: { terminalStates: ["succeeded"] } },
    ]);
  });

  it("旧版运行重试：过期租约换新，移除遗留的 graph.end", async () => {
    const s = await seed({
      nodeState: "failed",
      rootLeaseToken: 7,
      reserved: "0.0000",
    });
    await query(
      `UPDATE "resource_lease" SET "expires_at" = now() - interval '1 minute'
        WHERE "holder_run_id" = $1`,
      [s.rootId],
    );
    await query(
      `INSERT INTO "orchestration_trace_span" ("run_id","trace_id","span_id","kind")
       VALUES ($1::uuid,$2,'old-summary','graph.end')`,
      [s.runId, s.traceId],
    );
    const retry = await post(`/nodes/${s.rootId}/retry`, {
      reason: "重试旧版运行",
      idempotencyKey: `legacy-${s.rootId}`,
    });
    expect(retry.status).toBe(200);
    expect(await readRun(s.runId)).toEqual({
      state: "running",
      finishedAt: null,
      graphEnds: 0,
    });
    expect(Number(retry.body.fencingToken)).toBeGreaterThan(7);
    expect(
      await query(
        `SELECT "fencing_token"::text AS "token" FROM "resource_lease"
          WHERE "holder_run_id" = $1 AND "expires_at" > now()`,
        [s.rootId],
      ),
    ).toEqual([{ token: retry.body.fencingToken }]);
  });

  it("两个重试同时到达，失败者不清理成功者的租约", async () => {
    const s = await seed({ runState: "failed", nodeState: "failed" });
    const replies = await Promise.all(
      [1, 2].map((i) =>
        post(`/nodes/${s.rootId}/retry`, {
          reason: "并发重试",
          idempotencyKey: `concurrent-${s.rootId}-${i}`,
        }),
      ),
    );
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await countInterventions(s.runId)).toBe(1);
    const winner = replies.find((reply) => reply.status === 200)!;
    expect(
      await query(
        `SELECT "fencing_token"::text AS "token" FROM "resource_lease" WHERE "holder_run_id" = $1`,
        [s.rootId],
      ),
    ).toEqual([{ token: winner.body.fencingToken }]);
    expect((await readRun(s.runId)).state).toBe("running");
  });

  it.each(["cancelled", "succeeded"])(
    "run 已 %s 时拒绝重试，失败节点与租约不变",
    async (runState) => {
      const s = await seed({ runState, nodeState: "failed" });
      const res = await post(`/nodes/${s.rootId}/retry`, {
        reason: "尝试重试终态 run",
        idempotencyKey: `invalid-retry-${s.rootId}`,
      });
      expect(res.status).toBe(409);
      expect(res.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
      expect((await readRun(s.runId)).state).toBe(runState);
      expect(await countInterventions(s.runId)).toBe(0);
      expect(await countLeasesFor([s.rootId])).toBe(0);
      expect(
        await query(
          `SELECT "state", "attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
          [s.rootId],
        ),
      ).toEqual([{ state: "failed", attempt: 1 }]);
    },
  );

  it("重复幂等键：409 原行回传，干预行不增加", async () => {
    const s = await seed({ runState: "running", nodeState: "running" });
    const body = {
      reason: "取消",
      idempotencyKey: `dup-${s.rootId}`,
    };
    const first = await post(`/nodes/${s.rootId}/cancel`, body);
    expect(first.status).toBe(200);
    const again = await post(`/nodes/${s.rootId}/cancel`, body);
    expect(again.status).toBe(409);
    expect(again.body.errorCode).toBe("ORCH_INTERVENTION_ALREADY_RESOLVED");
    expect(again.body.params.intervention.id).toBe(first.body.id);
    expect(
      await count(
        "orchestration_intervention",
        `WHERE "node_run_id" = '${s.rootId}'`,
      ),
    ).toBe(1);
  });

  it("终态 cancelled 幂等：不重复释放预算，只补一条 before=after 审计行", async () => {
    const s = await seed({
      runState: "running",
      nodeState: "cancelled",
      reserved: "1.0000",
      rootForkBudgetRu: "1.0000",
    });
    const res = await post(`/nodes/${s.rootId}/cancel`, {
      reason: "重复取消",
      idempotencyKey: `idem-${s.rootId}`,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      beforeState: "cancelled",
      afterState: "cancelled",
      idempotent: true,
      releasedRu: [],
    });
    const budgets = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [s.allocationId],
    );
    expect(budgets[0].reserved).toBe("1.0000");
  });

  it("无权主体：403 ORCH_INTERVENTION_UNAUTHORIZED，零干预行、状态不变", async () => {
    const s = await seed({ runState: "running", nodeState: "running" });
    const res = await post(
      `/nodes/${s.rootId}/cancel`,
      { reason: "越权", idempotencyKey: `no-${s.rootId}` },
      999,
      "user",
    );
    expect(res.status).toBe(403);
    expect(res.body.errorCode).toBe("ORCH_INTERVENTION_UNAUTHORIZED");
    expect(await countInterventions(s.runId)).toBe(0);
    const node = await query<{ state: string }>(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.rootId],
    );
    expect(node[0].state).toBe("running");
  });
});
