/**
 * P4 · run 级批量 resume（真实 PG · 真 Nest HTTP）。
 *
 * 独立 schema `run_resume_<random8>`，只允许连 *_test 库；无 DB_HOST 时整组 skip。
 * 断言的是实际落库事实：node_run/run 状态、resource_lease 行与 token、干预行数
 * 与幂等键唯一性、trace span、budget reserved 数值、agent_run 行数。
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
import { EmployeeBudgetService } from "../../../employee/budget/employee-budget.service";
import { EmployeeLeaseService } from "../../../employee/lease/employee-lease.service";
import { OrchestrationInterventionController } from "../../orchestration-intervention.controller";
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
const SCHEMA = `run_resume_${RUN_TAG}`;
const USER = 991;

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
      username: `rr-u${req.headers["x-test-user"]}`,
      email: "rr@autoflow.local",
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
function post(route: string, body: unknown, user = USER, role = "admin") {
  return request(app.getHttpServer())
    .post(`/api/orchestration${route}`)
    .set("x-test-user", String(user))
    .set("x-test-role", role)
    .send(body as object);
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

interface SeedNode {
  state: string;
  leaseToken?: number;
  slice?: string;
  agentRun?: boolean;
}

async function seed(opts: {
  runState?: string;
  nodes: SeedNode[];
  reserved?: string;
  bulkBlocked?: number;
}) {
  const graphId = randomUUID();
  const runId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();
  const cloneId = randomUUID();
  const boId = randomUUID();
  const rootWorkItemId = randomUUID();
  const traceId = `trace-${RUN_TAG}-${runId.slice(0, 8)}`;

  await query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4,now(),now())`,
    [graphId, `rr-${RUN_TAG}-${runId.slice(0, 8)}`, employeeId, `g-${runId}`],
  );
  await query(
    `INSERT INTO "employee" ("id","manager_id","grade","name","status","created_at","updated_at")
     VALUES ($1::uuid,NULL,'L2','rr','published',now(),now())`,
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
    [boId, `bo-${runId}`, "rr"],
  );
  await query(
    `INSERT INTO "work_item"
       ("id","employee_id","clone_id","business_object_id","policy_version","source","state",
        "acceptance_criteria","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'p4b-pg','human','created',
             '{}'::jsonb,$5,now(),now())`,
    [rootWorkItemId, employeeId, cloneId, boId, `root-${runId}`],
  );
  await query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             $3::numeric,$4::numeric,0,now(),now())`,
    [allocationId, runId, "100.0000", opts.reserved ?? "1.0000"],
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
      opts.runState ?? "paused",
      `run-${runId}`,
    ],
  );

  const nodeRunIds: string[] = [];
  for (const [index, node] of opts.nodes.entries()) {
    const nodeId = randomUUID();
    const nodeRunId = randomUUID();
    nodeRunIds.push(nodeRunId);
    await query(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
       VALUES ($1::uuid,$2::uuid,$3,'employee_node','all','{"maxFanout":16}'::jsonb,1,now())`,
      [nodeId, graphId, `n-${index}-${nodeRunId.slice(0, 6)}`],
    );
    await query(
      `INSERT INTO "employee_node"
         ("id","node_id","employee_id","clone_id","owner_user_id","grant_snapshot",
          "policy_version","human_owner_user_id","created_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,
               '{"tools":["read","write"]}'::jsonb,'p4b-pg',$5,now())`,
      [randomUUID(), nodeId, employeeId, cloneId, USER],
    );
    const snapshot: Record<string, unknown> = { policyVersion: "p4b-pg" };
    if (node.slice) snapshot.forkBudgetRu = node.slice;
    const slaAt =
      node.state === "blocked" || node.state === "escalated"
        ? new Date(Date.now() + 30 * 60_000)
        : null;
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
          "owner_user_id","input_snapshot","budget_allocation_id","dedupe_key","sla_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,'all',$5::uuid,$6,
               $7::jsonb,$8::uuid,$9,$10::timestamptz)`,
      [
        nodeRunId,
        runId,
        nodeId,
        node.state,
        employeeId,
        USER,
        JSON.stringify(snapshot),
        allocationId,
        // 确定性 dedupe_key：保证 ORDER BY dedupe_key 与 seed 数组顺序一致。
        `nr-${String(index).padStart(3, "0")}-${nodeRunId.slice(0, 8)}`,
        slaAt,
      ],
    );
    if (node.leaseToken !== undefined) {
      await putLease(nodeRunId, node.leaseToken);
    }
    if (node.agentRun) {
      await query(
        `INSERT INTO "agent_run"
           ("id","node_run_id","work_item_id","employee_id","clone_id","attempt","state","idempotency_key")
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,1,'running',$6)`,
        [
          randomUUID(),
          nodeRunId,
          rootWorkItemId,
          employeeId,
          cloneId,
          `ar-${nodeRunId}`,
        ],
      );
    }
  }

  if (opts.bulkBlocked) {
    await query(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
       SELECT gen_random_uuid(), $1::uuid, 'bulk-'||g, 'employee_node', 'all', '{}'::jsonb, 1, now()
         FROM generate_series(1,$2::int) g`,
      [graphId, opts.bulkBlocked],
    );
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
          "owner_user_id","input_snapshot","budget_allocation_id","dedupe_key","sla_at")
       SELECT gen_random_uuid(), $1::uuid, n."id", 'blocked', 1, 'all', $2::uuid,
              $3, '{}'::jsonb, $4::uuid, 'bulk-'||n."node_key", now() + interval '30 minutes'
         FROM "orchestration_node" n WHERE n."graph_id" = $5::uuid`,
      [runId, employeeId, USER, allocationId, graphId],
    );
  }

  return {
    graphId,
    runId,
    allocationId,
    employeeId,
    cloneId,
    nodeRunIds,
  };
}

async function nodeStates(ids: string[]): Promise<string[]> {
  const rows = await query<{ id: string; state: string }>(
    `SELECT "id","state" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])`,
    [ids],
  );
  return ids.map((id) => rows.find((row) => row.id === id)?.state ?? "missing");
}

async function runState(runId: string): Promise<string> {
  const rows = await query<{ state: string }>(
    `SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid`,
    [runId],
  );
  return rows[0].state;
}

async function reservedOf(allocationId: string): Promise<string> {
  const rows = await query<{ reserved: string }>(
    `SELECT "reserved"::text AS "reserved" FROM "budget_allocation" WHERE "id" = $1::uuid`,
    [allocationId],
  );
  return rows[0].reserved;
}

async function interventionCount(runId: string): Promise<number> {
  return count("orchestration_intervention", `WHERE "run_id" = '${runId}'`);
}

async function leaseRowsFor(nodeRunIds: string[]) {
  return query<{
    resource_key: string;
    holder_run_id: string;
    fencing_token: string;
    active: boolean;
  }>(
    `SELECT "resource_key","holder_run_id","fencing_token"::text AS "fencing_token",
            ("expires_at" > now()) AS "active"
       FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])
      ORDER BY "resource_key"`,
    [nodeRunIds.map((id) => `node:${id}`)],
  );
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
        extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    controllers: [OrchestrationInterventionController],
    providers: [
      OrchestrationInterventionService,
      EmployeeBudgetService,
      EmployeeLeaseService,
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

describeWithPg("P4 run 级批量 resume（真实 PG · 243-246）", () => {
  it("3 个 blocked 节点一次恢复：全 queued + run running + 每节点 active lease + 双粒度审计", async () => {
    const s = await seed({
      runState: "paused",
      reserved: "3.0000",
      nodes: [{ state: "blocked" }, { state: "blocked" }, { state: "blocked" }],
    });
    const key = `rr-${s.runId}`;
    const res = await post(`/runs/${s.runId}/resume`, {
      reason: "批量恢复",
      idempotencyKey: key,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      action: "resume",
      nodeRunId: null,
      beforeState: "blocked",
      afterState: "queued",
      attempt: 1,
      idempotent: false,
      idempotencyKey: key,
      runBeforeState: "paused",
      runAfterState: "running",
    });
    expect([...(res.body.resumedNodeRunIds as string[])].sort()).toEqual(
      [...s.nodeRunIds].sort(),
    );
    expect(res.body.resumedNodes).toHaveLength(3);
    const perNode = new Map<string, any>(
      (res.body.resumedNodes as any[]).map((node) => [node.nodeRunId, node]),
    );
    for (const id of s.nodeRunIds) {
      expect(perNode.get(id)).toMatchObject({
        nodeRunId: id,
        beforeState: "blocked",
        afterState: "queued",
        attempt: 1,
        idempotencyKey: `${key}:${id}`,
        fencingRotated: true,
        branches: { resumed: [], skipped: [] },
      });
      expect(perNode.get(id).fencingToken).toEqual(expect.any(String));
    }

    expect(await nodeStates(s.nodeRunIds)).toEqual([
      "queued",
      "queued",
      "queued",
    ]);
    const slas = await query<{ sla_at: Date | null }>(
      `SELECT "sla_at" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid`,
      [s.runId],
    );
    expect(slas.every((row) => row.sla_at === null)).toBe(true);
    expect(await runState(s.runId)).toBe("running");

    const leases = await leaseRowsFor(s.nodeRunIds);
    expect(leases).toHaveLength(3);
    for (const lease of leases) {
      const id = lease.resource_key.replace(/^node:/, "");
      expect(lease.holder_run_id).toBe(id);
      expect(lease.active).toBe(true);
      expect(lease.fencing_token).toBe(perNode.get(id).fencingToken);
    }

    const rows = await query<{
      id: string;
      node_run_id: string | null;
      action: string;
      before_state: string;
      after_state: string;
      idempotency_key: string;
    }>(
      `SELECT "id","node_run_id","action","before_state","after_state","idempotency_key"
         FROM "orchestration_intervention" WHERE "run_id" = $1::uuid ORDER BY "id"`,
      [s.runId],
    );
    expect(rows).toHaveLength(4);
    const runRow = rows.find((row) => row.node_run_id === null);
    expect(runRow).toMatchObject({
      id: res.body.id,
      action: "resume",
      before_state: "paused",
      after_state: "running",
      idempotency_key: key,
    });
    for (const id of s.nodeRunIds) {
      expect(rows.find((row) => row.node_run_id === id)).toMatchObject({
        action: "resume",
        before_state: "blocked",
        after_state: "queued",
        idempotency_key: `${key}:${id}`,
      });
    }
    expect(new Set(rows.map((row) => row.idempotency_key)).size).toBe(4);

    const spans = await query<{ node_run_id: string | null; payload: any }>(
      `SELECT "node_run_id","payload" FROM "orchestration_trace_span"
        WHERE "run_id" = $1::uuid AND "kind" = 'intervention'`,
      [s.runId],
    );
    expect(spans).toHaveLength(4);
    const runSpan = spans.find((span) => span.node_run_id === null);
    expect(runSpan?.payload).toMatchObject({
      action: "resume",
      scope: "run",
      beforeState: "paused",
      afterState: "running",
      nodeCount: 3,
    });
    expect(
      [...(runSpan?.payload.resumedNodeRunIds as string[])].sort(),
    ).toEqual([...s.nodeRunIds].sort());
    expect(await reservedOf(s.allocationId)).toBe("3.0000");
    expect(
      await count(
        "agent_run",
        `WHERE "node_run_id" = ANY('{${s.nodeRunIds.join(",")}}'::uuid[])`,
      ),
    ).toBe(0);
  });

  it("缺预算：409 ORCH_BUDGET_REQUIRED，零改写且 run 仍 paused", async () => {
    const s = await seed({
      runState: "paused",
      reserved: "0.0000",
      nodes: [{ state: "blocked" }, { state: "blocked" }, { state: "blocked" }],
    });
    const res = await post(`/runs/${s.runId}/resume`, {
      reason: "缺预算",
      idempotencyKey: `nb-${s.runId}`,
    });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("ORCH_BUDGET_REQUIRED");
    expect(res.body.params).toMatchObject({
      budgetAllocationId: s.allocationId,
    });
    expect(await nodeStates(s.nodeRunIds)).toEqual([
      "blocked",
      "blocked",
      "blocked",
    ]);
    expect(await runState(s.runId)).toBe("paused");
    expect(await leaseRowsFor(s.nodeRunIds)).toHaveLength(0);
    expect(await interventionCount(s.runId)).toBe(0);
    expect(await reservedOf(s.allocationId)).toBe("0.0000");
  });

  it("相同幂等键重放：409 ALREADY_RESOLVED 回传原行，干预行/状态/租约不增加", async () => {
    const s = await seed({
      runState: "paused",
      reserved: "2.0000",
      nodes: [{ state: "blocked" }, { state: "blocked" }],
    });
    const key = `dup-${s.runId}`;
    const body = { reason: "批量恢复", idempotencyKey: key };
    const first = await post(`/runs/${s.runId}/resume`, body);
    expect(first.status).toBe(200);
    expect(await interventionCount(s.runId)).toBe(3);

    const again = await post(`/runs/${s.runId}/resume`, body);
    expect(again.status).toBe(409);
    expect(again.body.errorCode).toBe("ORCH_INTERVENTION_ALREADY_RESOLVED");
    expect(again.body.params.interventionId).toBe(first.body.id);
    expect(again.body.params.intervention).toMatchObject({
      id: first.body.id,
      action: "resume",
      idempotency_key: key,
    });
    expect(await nodeStates(s.nodeRunIds)).toEqual(["queued", "queued"]);
    expect(await interventionCount(s.runId)).toBe(3);
    expect(await leaseRowsFor(s.nodeRunIds)).toHaveLength(2);
  });

  it("并发两个不同幂等键：只一个成功，租约/状态/审计无多余", async () => {
    const s = await seed({
      runState: "paused",
      reserved: "3.0000",
      nodes: [{ state: "blocked" }, { state: "blocked" }, { state: "blocked" }],
    });
    const key1 = `cc1-${s.runId}`;
    const key2 = `cc2-${s.runId}`;
    const [r1, r2] = await Promise.all([
      post(`/runs/${s.runId}/resume`, {
        reason: "并发一",
        idempotencyKey: key1,
      }),
      post(`/runs/${s.runId}/resume`, {
        reason: "并发二",
        idempotencyKey: key2,
      }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
    const winner = r1.status === 200 ? r1 : r2;
    const loser = r1.status === 200 ? r2 : r1;
    const winnerKey = r1.status === 200 ? key1 : key2;
    const loserKey = r1.status === 200 ? key2 : key1;
    expect(loser.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
    expect([...(winner.body.resumedNodeRunIds as string[])].sort()).toEqual(
      [...s.nodeRunIds].sort(),
    );

    expect(await nodeStates(s.nodeRunIds)).toEqual([
      "queued",
      "queued",
      "queued",
    ]);
    expect(await runState(s.runId)).toBe("running");

    const leases = await leaseRowsFor(s.nodeRunIds);
    expect(leases).toHaveLength(3);
    const perNode = new Map<string, any>(
      (winner.body.resumedNodes as any[]).map((node) => [node.nodeRunId, node]),
    );
    for (const lease of leases) {
      const id = lease.resource_key.replace(/^node:/, "");
      expect(lease.holder_run_id).toBe(id);
      expect(lease.active).toBe(true);
      expect(lease.fencing_token).toBe(perNode.get(id).fencingToken);
    }

    const rows = await query<{
      node_run_id: string | null;
      idempotency_key: string;
    }>(
      `SELECT "node_run_id","idempotency_key" FROM "orchestration_intervention"
        WHERE "run_id" = $1::uuid`,
      [s.runId],
    );
    expect(rows).toHaveLength(4);
    expect(
      rows.some(
        (row) => row.node_run_id === null && row.idempotency_key === winnerKey,
      ),
    ).toBe(true);
    expect(
      rows.some((row) => row.idempotency_key.startsWith(`${loserKey}`)),
    ).toBe(false);
    expect(
      await count(
        "orchestration_intervention",
        `WHERE "idempotency_key" = '${loserKey}'`,
      ),
    ).toBe(0);
    expect(await reservedOf(s.allocationId)).toBe("3.0000");
  });

  it("节点级 resume 仍只恢复一个节点（其它 blocked 节点与 run 级行为分离）", async () => {
    const s = await seed({
      runState: "paused",
      reserved: "3.0000",
      nodes: [{ state: "blocked" }, { state: "blocked" }, { state: "blocked" }],
    });
    const [target, other1, other2] = s.nodeRunIds;
    const key = `nr-${target}`;
    const res = await post(`/nodes/${target}/resume`, {
      reason: "单节点恢复",
      idempotencyKey: key,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      action: "resume",
      nodeRunId: target,
      beforeState: "blocked",
      afterState: "queued",
      resumedNodeRunIds: [target],
    });
    expect(await nodeStates(s.nodeRunIds)).toEqual([
      "queued",
      "blocked",
      "blocked",
    ]);
    expect(await runState(s.runId)).toBe("running");
    expect(await leaseRowsFor([target])).toHaveLength(1);
    expect(await leaseRowsFor([other1, other2])).toHaveLength(0);
    const rows = await query<{
      node_run_id: string | null;
      action: string;
      idempotency_key: string;
    }>(
      `SELECT "node_run_id","action","idempotency_key"
         FROM "orchestration_intervention" WHERE "run_id" = $1::uuid`,
      [s.runId],
    );
    expect(rows).toEqual([
      { node_run_id: target, action: "resume", idempotency_key: key },
    ]);
  });

  it("仍有 active 租约时校验 token：失败方已轮转租约被补偿，匹配 token 可恢复", async () => {
    const s = await seed({
      runState: "paused",
      reserved: "2.0000",
      nodes: [{ state: "blocked" }, { state: "blocked", leaseToken: 7 }],
    });
    const [first, second] = s.nodeRunIds;
    const stale = await post(`/runs/${s.runId}/resume`, {
      reason: "缺 token",
      idempotencyKey: `fence-miss-${s.runId}`,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.errorCode).toBe("RESOURCE_LEASE_FENCED");
    expect(await nodeStates(s.nodeRunIds)).toEqual(["blocked", "blocked"]);
    expect(await runState(s.runId)).toBe("paused");
    // 第一个节点（无租约）在失败前已轮转出 lease，补偿后只剩 seed 的第二节点租约。
    const afterFail = await leaseRowsFor(s.nodeRunIds);
    expect(afterFail).toHaveLength(1);
    expect(afterFail[0]).toMatchObject({
      resource_key: `node:${second}`,
      holder_run_id: second,
      fencing_token: "7",
    });
    expect(await leaseRowsFor([first])).toHaveLength(0);
    expect(await interventionCount(s.runId)).toBe(0);

    const ok = await post(`/runs/${s.runId}/resume`, {
      reason: "带 token 恢复",
      idempotencyKey: `fence-hit-${s.runId}`,
      expectedFencingToken: "7",
    });
    expect(ok.status).toBe(200);
    expect(await nodeStates(s.nodeRunIds)).toEqual(["queued", "queued"]);
    expect(await runState(s.runId)).toBe("running");
    const leases = await leaseRowsFor(s.nodeRunIds);
    expect(leases).toHaveLength(2);
    const secondLease = leases.find(
      (row) => row.resource_key === `node:${second}`,
    );
    expect(Number(secondLease?.fencing_token)).toBeGreaterThan(7);
  });

  it("paused 但无 blocked 节点：409 resume_no_blocked_nodes，零改写", async () => {
    const s = await seed({
      runState: "paused",
      reserved: "1.0000",
      nodes: [{ state: "succeeded" }, { state: "queued" }],
    });
    const res = await post(`/runs/${s.runId}/resume`, {
      reason: "无 blocked",
      idempotencyKey: `empty-${s.runId}`,
    });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
    expect(res.body.params.reason).toBe("resume_no_blocked_nodes");
    expect(await nodeStates(s.nodeRunIds)).toEqual(["succeeded", "queued"]);
    expect(await runState(s.runId)).toBe("paused");
    expect(await leaseRowsFor(s.nodeRunIds)).toHaveLength(0);
    expect(await interventionCount(s.runId)).toBe(0);
  });

  it("501 个 blocked 节点超限：409 run_resume_too_large，零改写", async () => {
    const s = await seed({
      runState: "paused",
      reserved: "1.0000",
      nodes: [],
      bulkBlocked: 501,
    });
    const res = await post(`/runs/${s.runId}/resume`, {
      reason: "超限恢复",
      idempotencyKey: `big-${s.runId}`,
    });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
    expect(res.body.params).toMatchObject({
      reason: "run_resume_too_large",
      nodeCount: 501,
      maxNodes: 500,
    });
    expect(
      await count(
        "orchestration_node_run",
        `WHERE "run_id" = '${s.runId}' AND "state" = 'queued'`,
      ),
    ).toBe(0);
    expect(await runState(s.runId)).toBe("paused");
    expect(await interventionCount(s.runId)).toBe(0);
    expect(
      await count(
        "resource_lease",
        `WHERE "holder_run_id" IN (SELECT "id"::text FROM "orchestration_node_run" WHERE "run_id" = '${s.runId}')`,
      ),
    ).toBe(0);
  });

  it("无权主体：403 ORCH_INTERVENTION_UNAUTHORIZED，零改写；owner 可恢复", async () => {
    const denied = await seed({
      runState: "paused",
      reserved: "2.0000",
      nodes: [{ state: "blocked" }, { state: "blocked" }],
    });
    const res = await post(
      `/runs/${denied.runId}/resume`,
      { reason: "越权", idempotencyKey: `no-${denied.runId}` },
      999,
      "user",
    );
    expect(res.status).toBe(403);
    expect(res.body.errorCode).toBe("ORCH_INTERVENTION_UNAUTHORIZED");
    expect(await nodeStates(denied.nodeRunIds)).toEqual(["blocked", "blocked"]);
    expect(await runState(denied.runId)).toBe("paused");
    expect(await leaseRowsFor(denied.nodeRunIds)).toHaveLength(0);
    expect(await interventionCount(denied.runId)).toBe(0);

    const owner = await seed({
      runState: "paused",
      reserved: "2.0000",
      nodes: [{ state: "blocked" }, { state: "blocked" }],
    });
    const ok = await post(
      `/runs/${owner.runId}/resume`,
      { reason: "owner 恢复", idempotencyKey: `owner-${owner.runId}` },
      USER,
      "user",
    );
    expect(ok.status).toBe(200);
    expect(await nodeStates(owner.nodeRunIds)).toEqual(["queued", "queued"]);
    expect(await runState(owner.runId)).toBe("running");
  });
});
