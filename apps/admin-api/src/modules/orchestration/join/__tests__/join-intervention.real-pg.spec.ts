/**
 * P4-B fork/join + 人工干预（真实 PG · 真 Nest HTTP · 假 brain/假传输层）。
 *
 * 独立 schema `join_int_<random8>`，只允许 *_test 库；无 DB_HOST 时整组 skip。
 * 断言实际副作用：预留/释放、子行、策略判定、fencing 换发、干预行与 span。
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
import { ORCH_EMPLOYEE_PROVIDERS } from "../../__tests__/employee-port.providers";
import { RUN_BUDGET_REASONS } from "../../budget/run-budget-gate.util";
import { EmployeeLeaseService } from "../../../employee/lease/employee-lease.service";
import { OrchestrationInterventionController } from "../../orchestration-intervention.controller";
import { ORCH_BRAIN_DECISION_PORT } from "../dto/join.dto";
import { OrchestrationJoinController } from "../orchestration-join.controller";
import { OrchestrationJoinService } from "../orchestration-join.service";
import { OrchestrationInterventionService } from "../../intervention/orchestration-intervention.service";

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
const SCHEMA = `join_int_${RUN_TAG}`;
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
const brainDecide = jest.fn();

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    if (!req.headers["x-test-user"]) throw new UnauthorizedException();
    req.user = {
      id: Number(req.headers["x-test-user"]),
      username: `ji-u${req.headers["x-test-user"]}`,
      email: "ji@autoflow.local",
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

async function seed(
  opts: {
    policy?: string | null;
    nodeType?: string;
    amount?: string;
    state?: string;
    result?: Record<string, unknown>;
    childStates?: string[];
    leaseChild?: boolean;
  } = {},
) {
  const [
    graphId,
    parentNodeId,
    runId,
    parentId,
    allocationId,
    employeeId,
    cloneId,
    boId,
    rootWorkItemId,
  ] = Array.from({ length: 9 }, () => randomUUID());
  const childNodeIds = [randomUUID(), randomUUID()];
  const traceId = `trace-${RUN_TAG}-${parentId.slice(0, 8)}`;
  const nodePolicy =
    opts.nodeType &&
    !["employee_node", "merge_decision"].includes(opts.nodeType)
      ? null
      : (opts.policy ?? "all");
  await query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4,now(),now())`,
    [graphId, `ji-${RUN_TAG}`, employeeId, `g-${parentId}`],
  );
  await query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
     VALUES ($1::uuid,$2::uuid,$3,$4,$5,'{"maxFanout":16}'::jsonb,1,now())`,
    [
      parentNodeId,
      graphId,
      `p-${parentId.slice(0, 6)}`,
      opts.nodeType ?? "employee_node",
      nodePolicy,
    ],
  );
  for (const [i, childNodeId] of childNodeIds.entries()) {
    await query(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
       VALUES ($1::uuid,$2::uuid,$3,'employee_node','all','{}'::jsonb,1,now())`,
      [childNodeId, graphId, `c-${i}-${parentId.slice(0, 6)}`],
    );
  }
  await query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             $3::numeric,0,0,now(),now())`,
    [allocationId, runId, opts.amount ?? "100.0000"],
  );
  await query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot","created_at")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'running',$5,'{}'::jsonb,now())`,
    [runId, graphId, rootWorkItemId, traceId, `run-${parentId}`],
  );
  await query(
    `INSERT INTO "employee" ("id","manager_id","grade","name","status","created_at","updated_at")
     VALUES ($1::uuid,NULL,'L2','ji','published',now(),now())`,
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
    [boId, `bo-${parentId}`, "ji"],
  );
  await query(
    `INSERT INTO "work_item"
       ("id","employee_id","clone_id","business_object_id","policy_version","source","state",
        "acceptance_criteria","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'p4b-pg','human','created',
             '{}'::jsonb,$5,now(),now())`,
    [rootWorkItemId, employeeId, cloneId, boId, `root-${parentId}`],
  );
  await query(
    `INSERT INTO "employee_node"
       ("id","node_id","employee_id","clone_id","owner_user_id","grant_snapshot",
        "policy_version","human_owner_user_id","created_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,
             '{"tools":["read","write"]}'::jsonb,'p4b-pg',$5,now())`,
    [randomUUID(), parentNodeId, employeeId, cloneId, USER],
  );
  for (const nodeId of childNodeIds) {
    await query(
      `INSERT INTO "employee_node"
         ("id","node_id","employee_id","clone_id","owner_user_id","grant_snapshot",
          "policy_version","human_owner_user_id","created_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,
               '{"tools":["read"]}'::jsonb,'p4b-pg',$5,now())`,
      [randomUUID(), nodeId, employeeId, cloneId, USER],
    );
  }
  await query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
        "owner_user_id","input_snapshot","result","budget_allocation_id","dedupe_key")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,$5,$6::uuid,$7,
             '{"policyVersion":"p4b-pg"}'::jsonb,$8::jsonb,$9::uuid,$10)`,
    [
      parentId,
      runId,
      parentNodeId,
      opts.state ?? "running",
      opts.policy ?? "all",
      employeeId,
      USER,
      opts.result ? JSON.stringify(opts.result) : null,
      allocationId,
      `p-${parentId}`,
    ],
  );
  const childIds: string[] = [];
  for (const [i, childNodeId] of childNodeIds.entries()) {
    if (!opts.childStates?.[i]) continue;
    const childRunId = randomUUID();
    childIds.push(childRunId);
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
          "input_snapshot","budget_allocation_id","dedupe_key")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,'all',$5::uuid,
               '{"forkParentNodeRunId":"${parentId}","forkBudgetRu":"1.0000"}'::jsonb,
               $6::uuid,$7)`,
      [
        childRunId,
        runId,
        childNodeId,
        opts.childStates[i],
        employeeId,
        allocationId,
        `c-${childRunId}`,
      ],
    );
    if (opts.leaseChild && i === 1) {
      await query(
        `INSERT INTO "resource_lease"
           ("id","resource_key","holder_run_id","fencing_token","expires_at")
         VALUES ($1::uuid,$2,$3,7,now() + interval '5 minutes')`,
        [randomUUID(), `node:${childRunId}`, childRunId],
      );
      await query(
        `INSERT INTO "resource_lease_counter" ("resource_key","last_token")
         VALUES ($1,7) ON CONFLICT ("resource_key") DO UPDATE SET "last_token" = 7`,
        [`node:${childRunId}`],
      );
      await query(
        `UPDATE "budget_allocation" SET "reserved" = '1.0000' WHERE "id" = $1::uuid`,
        [allocationId],
      );
    }
  }
  return {
    runId,
    parentId,
    allocationId,
    employeeId,
    cloneId,
    boId,
    childNodeIds,
    childIds,
    traceId,
  };
}

function forkBody(s: Awaited<ReturnType<typeof seed>>, budgetRu = "1.0000") {
  return {
    runId: s.runId,
    children: s.childNodeIds.map((nodeId, i) => ({
      nodeId,
      employeeId: s.employeeId,
      cloneId: s.cloneId,
      businessObjectId: s.boId,
      messageIds: [`m-${i}`],
      memoryVersion: "mem-1",
      policyVersion: "p4b-pg",
      grantSnapshot: { tools: ["read"] },
      budgetRu,
      dedupeKey: `f-${nodeId.slice(0, 8)}`,
    })),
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
        extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    controllers: [
      OrchestrationJoinController,
      OrchestrationInterventionController,
    ],
    providers: [
      OrchestrationJoinService,
      OrchestrationInterventionService,
      ...ORCH_EMPLOYEE_PROVIDERS,
      { provide: ORCH_BRAIN_DECISION_PORT, useValue: { decide: brainDecide } },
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
    if (admin?.isInitialized)
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describeWithPg("P4-B fork/join + 干预（真实 PG · 243-246）", () => {
  it("243–246：11 张编排表齐备，重复 up 幂等", async () => {
    const rows = await query<{ tablename: string }>(
      `SELECT "tablename" FROM "pg_tables" WHERE "schemaname" = $1 AND "tablename" = ANY($2::text[])`,
      [SCHEMA, ORCH_TABLES],
    );
    expect(rows.map((r) => r.tablename).sort()).toEqual(
      [...ORCH_TABLES].sort(),
    );
    for (const migration of [
      new CreateOrchestrationGraph1790000000243(),
      new CreateOrchestrationRun1790000000244(),
      new CreateAgentCheckpoint1790000000245(),
      new CreateOrchestrationTraceSpan1790000000246(),
    ]) {
      await migration.up(qr);
      await migration.up(qr);
    }
  });

  it("fork 四层快照齐备：逐子预留 + 子 node_run/work_item + fork span", async () => {
    const s = await seed();
    const res = await post(`/nodes/${s.parentId}/fork`, forkBody(s));
    expect(res.status).toBe(200);
    expect(res.body.children).toHaveLength(2);
    expect(
      await count(
        "orchestration_node_run",
        `WHERE "input_snapshot"->>'forkParentNodeRunId' = '${s.parentId}'`,
      ),
    ).toBe(2);
    expect(
      await count("work_item", `WHERE "business_object_id" = '${s.boId}'`),
    ).toBe(3);
    const budgets = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [s.allocationId],
    );
    expect(budgets[0].reserved).toBe("2.0000");
    const spans = await query<{ payload: Record<string, unknown> }>(
      `SELECT "payload" FROM "orchestration_trace_span" WHERE "kind" = 'fork' AND "node_run_id" = $1::uuid`,
      [s.parentId],
    );
    expect(spans).toHaveLength(1);
    expect((spans[0].payload.layers as unknown[]).sort()).toEqual([
      "budget",
      "context",
      "grant",
      "policy",
    ]);
  });

  it("已收束的 run 拒绝 fork，零子行、零工作项增量、零预留", async () => {
    const s = await seed({ state: "succeeded" });
    await query(
      `UPDATE "orchestration_run" SET "state" = 'succeeded', "finished_at" = now() WHERE "id" = $1`,
      [s.runId],
    );
    const res = await post(`/nodes/${s.parentId}/fork`, forkBody(s));
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
    expect(
      await count("orchestration_node_run", `WHERE "run_id" = '${s.runId}'`),
    ).toBe(1);
    expect(
      await count("work_item", `WHERE "business_object_id" = '${s.boId}'`),
    ).toBe(1);
    const [budget] = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1`,
      [s.allocationId],
    );
    expect(budget.reserved).toBe("0.0000");
  });

  it("fork 预算不足：整批回滚零子行、预留归零，失败 fork span 留痕", async () => {
    const s = await seed({ amount: "5.0000" });
    const res = await post(`/nodes/${s.parentId}/fork`, forkBody(s, "3.0000"));
    // P0：额度不够不再是「快照非法」（422）——预留前的判定直接拒绝（409 既有
    // 预算码 + 稳定 reason）；事实面与旧行为一致：整批回滚、零残留。
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("EMPLOYEE_BUDGET_EXHAUSTED");
    // budget-rejection 归一：layer 恒为闸层 employee_budget；scope/scopeId 才是
    // 判出 deny 的那一层（run 级上限 ⇒ run + runId）。
    expect(res.body.params.layer).toBe("employee_budget");
    expect(res.body.params.scope).toBe("run");
    expect(res.body.params.scopeId).toBe(
      res.body.params.runId ?? res.body.params.scopeId,
    );
    expect(res.body.params.reason).toBe(RUN_BUDGET_REASONS.exceeded);
    expect(res.body.params.requestedRu).toBe("3.0000");
    expect(
      await count(
        "orchestration_node_run",
        `WHERE "input_snapshot"->>'forkParentNodeRunId' = '${s.parentId}'`,
      ),
    ).toBe(0);
    expect(
      await count("work_item", `WHERE "business_object_id" = '${s.boId}'`),
    ).toBe(1);
    const budgets = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [s.allocationId],
    );
    expect(budgets[0].reserved).toBe("0.0000");
    expect(
      await count(
        "orchestration_trace_span",
        `WHERE "kind" = 'fork' AND "payload"->>'ok' = 'false'`,
      ),
    ).toBe(1);
  });

  it("fork grant 非子集：422 且零子行", async () => {
    const s = await seed();
    const body = forkBody(s);
    body.children[0].grantSnapshot = { tools: ["read", "admin"] };
    const res = await post(`/nodes/${s.parentId}/fork`, body);
    expect(res.status).toBe(422);
    expect(res.body.params.layer).toBe("grant");
    expect(
      await count(
        "orchestration_node_run",
        `WHERE "input_snapshot"->>'forkParentNodeRunId' = '${s.parentId}'`,
      ),
    ).toBe(0);
  });

  it("all：全成功写 decided merge_decision + join span，重复键零新增", async () => {
    const s = await seed({
      policy: "all",
      childStates: ["succeeded", "succeeded"],
    });
    const body = { result: { ok: true }, idempotencyKey: `all-${s.parentId}` };
    const res = await post(`/nodes/${s.parentId}/report-result`, body);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      outcome: "success",
      chosen: "all",
      idempotent: false,
    });
    const merges = await query<{
      status: string;
      chosen: string;
      branch_results: unknown[];
    }>(
      `SELECT "status","chosen","branch_results" FROM "merge_decision" WHERE "node_run_id" = $1::uuid`,
      [s.parentId],
    );
    expect(merges).toHaveLength(1);
    expect(merges[0]).toMatchObject({ status: "decided", chosen: "all" });
    expect(merges[0].branch_results).toHaveLength(2);
    expect(
      await count(
        "orchestration_trace_span",
        `WHERE "kind" = 'join' AND "node_run_id" = '${s.parentId}'`,
      ),
    ).toBe(1);
    const again = await post(`/nodes/${s.parentId}/report-result`, body);
    expect(again.body.idempotent).toBe(true);
    expect(again.body.mergeDecisionId).toBe(res.body.mergeDecisionId);
    expect(
      await count("merge_decision", `WHERE "node_run_id" = '${s.parentId}'`),
    ).toBe(1);
    expect(
      await count(
        "orchestration_trace_span",
        `WHERE "kind" = 'join' AND "node_run_id" = '${s.parentId}'`,
      ),
    ).toBe(1);
  });

  it("any：首个成功后取消其余分支并释放租约/预算", async () => {
    const s = await seed({
      policy: "any",
      childStates: ["succeeded", "running"],
      leaseChild: true,
    });
    const res = await post(`/nodes/${s.parentId}/report-result`, {
      result: { ok: 1 },
      idempotencyKey: `any-${s.parentId}`,
    });
    expect(res.status).toBe(200);
    expect(res.body.chosen).toBe(s.childIds[0]);
    const loser = await query<{ state: string }>(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.childIds[1]],
    );
    expect(loser[0].state).toBe("cancelled");
    expect(
      await count(
        "resource_lease",
        `WHERE "holder_run_id" = '${s.childIds[1]}'`,
      ),
    ).toBe(0);
    const budgets = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [s.allocationId],
    );
    expect(budgets[0].reserved).toBe("0.0000");
  });

  it("any：父节点已完成时短路取消最后的分支，run 成功且只收束一次", async () => {
    const s = await seed({
      policy: "any",
      state: "succeeded",
      childStates: ["succeeded", "running"],
    });
    const body = { result: {}, idempotencyKey: `any-last-${s.parentId}` };
    const route = `/nodes/${s.parentId}/report-result`;
    const res = await post(route, body).expect(200);
    expect(res.body.cancelledNodeRunIds).toEqual([s.childIds[1]]);
    expect((await post(route, body).expect(200)).body.idempotent).toBe(true);
    const [run] = await query(
      `SELECT "state", "finished_at" FROM "orchestration_run" WHERE "id" = $1`,
      [s.runId],
    );
    expect(run).toEqual({ state: "succeeded", finished_at: expect.any(Date) });
    expect(
      await count(
        "orchestration_trace_span",
        `WHERE "run_id" = '${s.runId}' AND "kind" = 'graph.end'`,
      ),
    ).toBe(1);
  });

  it("brain：缺裁决 409；needs_human 不自动 applied，只写 decision 引用", async () => {
    const s = await seed({
      policy: "brain",
      childStates: ["succeeded", "succeeded"],
    });
    brainDecide.mockResolvedValueOnce(null);
    const missing = await post(`/nodes/${s.parentId}/report-result`, {
      result: {},
      idempotencyKey: `brain-miss-${s.parentId}`,
    });
    expect(missing.status).toBe(409);
    expect(missing.body.errorCode).toBe("ORCH_BRAIN_DECISION_REQUIRED");

    const decisionId = randomUUID();
    await query(`INSERT INTO "employee_decision" ("id") VALUES ($1::uuid)`, [
      decisionId,
    ]);
    brainDecide.mockResolvedValueOnce({
      decisionId,
      needsHuman: true,
      rationale: "红档需人工裁决",
      policyVersion: "p4b-pg",
    });
    const res = await post(`/nodes/${s.parentId}/report-result`, {
      result: {},
      idempotencyKey: `brain-${s.parentId}`,
    });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("needs_human");
    const merges = await query<{
      status: string;
      decision_id: string;
      chosen: string | null;
    }>(
      `SELECT "status","decision_id","chosen" FROM "merge_decision" WHERE "node_run_id" = $1::uuid`,
      [s.parentId],
    );
    expect(merges[0]).toMatchObject({
      status: "proposed",
      decision_id: decisionId,
      chosen: null,
    });
  });

  it("非法 join 策略：400 ORCH_JOIN_STRATEGY_INVALID", async () => {
    const s = await seed({ policy: "all", nodeType: "script" });
    const res = await post(`/nodes/${s.parentId}/report-result`, {
      result: {},
      idempotencyKey: `bad-${s.parentId}`,
    });
    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe("ORCH_JOIN_STRATEGY_INVALID");
  });

  it("干预授权：无权主体 403 且零 intervention 行", async () => {
    const s = await seed();
    const res = await post(
      `/nodes/${s.parentId}/takeover`,
      { reason: "无权", idempotencyKey: `no-${s.parentId}` },
      999,
      "user",
    );
    expect(res.status).toBe(403);
    expect(res.body.errorCode).toBe("ORCH_INTERVENTION_UNAUTHORIZED");
    expect(await count("orchestration_intervention")).toBe(0);
  });

  it("fencing：错 token 拒绝；换发后旧 token 失效、新 token 可续租", async () => {
    const s = await seed({ state: "running" });
    const leaseId = randomUUID();
    await query(
      `INSERT INTO "resource_lease" ("id","resource_key","holder_run_id","fencing_token","expires_at")
       VALUES ($1::uuid,$2,$3,7,now() + interval '5 minutes')`,
      [leaseId, `node:${s.parentId}`, s.parentId],
    );
    await query(
      `INSERT INTO "resource_lease_counter" ("resource_key","last_token")
       VALUES ($1,7) ON CONFLICT ("resource_key") DO UPDATE SET "last_token" = 7`,
      [`node:${s.parentId}`],
    );
    const base = {
      reason: "接管卡住的节点",
      idempotencyKey: `tk-${s.parentId}`,
    };
    const wrong = await post(`/nodes/${s.parentId}/takeover`, {
      ...base,
      expectedFencingToken: "8",
      idempotencyKey: `wrong-${s.parentId}`,
    });
    expect(wrong.status).toBe(409);
    expect(wrong.body.errorCode).toBe("RESOURCE_LEASE_FENCED");
    expect(await count("orchestration_intervention")).toBe(0);

    const ok = await post(`/nodes/${s.parentId}/takeover`, {
      ...base,
      expectedFencingToken: "7",
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      action: "takeover",
      beforeState: "running",
      afterState: "taken_over",
    });
    const states = await query<{ state: string }>(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.parentId],
    );
    expect(states[0].state).toBe("taken_over");
    expect(
      await count(
        "orchestration_intervention",
        `WHERE "node_run_id" = '${s.parentId}'`,
      ),
    ).toBe(1);
    const current = await query<{ id: string; fencing_token: string }>(
      `SELECT "id","fencing_token"::text FROM "resource_lease" WHERE "resource_key" = $1`,
      [`node:${s.parentId}`],
    );
    const leases = app.get(EmployeeLeaseService);
    await expect(leases.release(current[0].id, 7)).rejects.toMatchObject({
      errorCode: "RESOURCE_LEASE_FENCED",
    });
    expect(Number(current[0].fencing_token)).toBeGreaterThan(7);
    await expect(
      leases.renew(current[0].id, current[0].fencing_token),
    ).resolves.toMatchObject({
      fencingToken: Number(current[0].fencing_token),
    });
  });

  it("pause 保留已提交结果与检查点；同幂等键第二次 409 原行", async () => {
    const s = await seed({ result: { keep: 1 }, childStates: ["succeeded"] });
    const body = {
      nodeRunId: s.parentId,
      reason: "人工暂停",
      idempotencyKey: `pause-${s.parentId}`,
    };
    const first = await post(`/runs/${s.runId}/pause`, body);
    expect(first.status).toBe(200);
    // R14：run 级 pause 的 before/after 是**run** 的状态（paused），不再是
    // 「第一个节点的 blocked」——旧实现按 dedupe_key 猜一个节点，多分支 run
    // 会「显示已暂停、其余分支照旧派发」。目标节点仍应落 blocked。
    expect(first.body).toMatchObject({
      action: "pause",
      afterState: "paused",
    });
    expect(first.body.pausedNodeRunIds).toContain(s.parentId);
    const pausedNode = await query<{ state: string }>(
      `SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.parentId],
    );
    expect(pausedNode[0].state).toBe("blocked");
    const row = await query<{
      result: Record<string, unknown>;
      sla_at: Date | null;
    }>(
      `SELECT "result","sla_at" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [s.parentId],
    );
    expect(row[0].result).toEqual({ keep: 1 });
    expect(row[0].sla_at).not.toBeNull();
    expect(await count("agent_checkpoint")).toBe(0);

    const again = await post(`/runs/${s.runId}/pause`, body);
    expect(again.status).toBe(409);
    expect(again.body.errorCode).toBe("ORCH_INTERVENTION_ALREADY_RESOLVED");
    expect(again.body.params.intervention.id).toBe(first.body.id);
    // run 级干预行的 node_run_id 为 NULL（scope=run），按 run_id 计数。
    expect(
      await count(
        "orchestration_intervention",
        `WHERE "run_id" = '${s.runId}'`,
      ),
    ).toBe(1);
  });

  it("retry 只重跑失败节点：attempt 递增，成功兄弟节点不动", async () => {
    const s = await seed({ state: "failed" });
    const siblingId = randomUUID();
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","input_snapshot","dedupe_key")
       VALUES ($1::uuid,$2::uuid,$3::uuid,'succeeded',1,'{}'::jsonb,$4)`,
      [siblingId, s.runId, s.childNodeIds[0], `sib-${siblingId}`],
    );
    const res = await post(`/nodes/${s.parentId}/retry`, {
      reason: "失败后重试",
      idempotencyKey: `retry-${s.parentId}`,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      action: "retry",
      afterState: "created",
      attempt: 2,
    });
    const rows = await query<{ id: string; state: string; attempt: number }>(
      `SELECT "id","state","attempt" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])`,
      [[s.parentId, siblingId]],
    );
    expect(rows.find((r) => r.id === s.parentId)).toMatchObject({
      state: "created",
      attempt: 2,
    });
    expect(rows.find((r) => r.id === siblingId)).toMatchObject({
      state: "succeeded",
      attempt: 1,
    });
  });
});
