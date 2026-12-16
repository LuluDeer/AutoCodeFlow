/**
 * P4 · 整 run 暂停（节点级 / run 级）与整 run 回收（真实 PG · 真 Nest HTTP）。
 *
 * 独立 schema \`runreclaim_<random8>\`，只允许连 *_test 库；无 DB_HOST 时整组 skip
 * （跑法见文件末尾注释）。断言的是**实际副作用**：node_run/run 的真实状态、
 * 干预行与 trace span 的内容、resource_lease 行是否被删、budget reserved 的数值、
 * 旧 holder 的 fencing 是否真的生效（不是只看接口 200）。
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
import { EmployeeLeaseService } from "../../../employee/lease/employee-lease.service";
import { getRuntimeCountersSnapshot } from "../../../metrics/runtime-metrics-entry";
import { ORCH_EMPLOYEE_PROVIDERS } from "../../__tests__/employee-port.providers";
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
const SCHEMA = `runreclaim_${RUN_TAG}`;
const USER = 991;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let app: INestApplication;
let leases: EmployeeLeaseService;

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

/** 一节点实例的 seed 形状：state 必填，租约/预算切片/agent_run 按需。 */
interface SeedNode {
  state: string;
  leaseToken?: number;
  slice?: string;
  agentRun?: boolean;
}

/**
 * 造一个 run：graph + N 个节点实例 + run-scope 预算分配。
 * `bulkNodes` 用 generate_series 一次灌入（超限判定用），不参与逐节点断言。
 */
async function seed(opts: {
  runState?: string;
  nodes: SeedNode[];
  reserved?: string;
  runFinishedAt?: string | null;
  bulkNodes?: number;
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
    [allocationId, runId, "100.0000", opts.reserved ?? "0.0000"],
  );
  await query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot","finished_at","created_at")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,$5,$6,'{}'::jsonb,$7::timestamptz,now())`,
    [
      runId,
      graphId,
      rootWorkItemId,
      traceId,
      opts.runState ?? "running",
      `run-${runId}`,
      opts.runFinishedAt ?? null,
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
        `nr-${nodeRunId}`,
        slaAt,
      ],
    );
    if (node.leaseToken !== undefined)
      await putLease(nodeRunId, node.leaseToken);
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

  let bulkCount = 0;
  if (opts.bulkNodes) {
    bulkCount = opts.bulkNodes;
    await query(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
       SELECT gen_random_uuid(), $1::uuid, 'bulk-'||g, 'employee_node', 'all', '{}'::jsonb, 1, now()
         FROM generate_series(1,$2::int) g`,
      [graphId, bulkCount],
    );
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
          "owner_user_id","input_snapshot","budget_allocation_id","dedupe_key")
       SELECT gen_random_uuid(), $1::uuid, n."id", 'running', 1, 'all', $2::uuid,
              $3, '{}'::jsonb, $4::uuid, 'bulk-'||n."node_key"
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
    rootWorkItemId,
    traceId,
    nodeRunIds,
    bulkCount,
  };
}

async function nodeStates(ids: string[]): Promise<string[]> {
  const rows = await query<{ id: string; state: string }>(
    `SELECT "id","state" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])`,
    [ids],
  );
  return ids.map((id) => rows.find((row) => row.id === id)?.state ?? "missing");
}

/** 按 holderRunId 计租约行数（holder_run_id 是 varchar，不是 uuid）。 */
async function countLeasesByHolders(ids: string[]): Promise<number> {
  const rows = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM "resource_lease"
      WHERE "holder_run_id" = ANY($1::text[])`,
    [ids],
  );
  return Number(rows[0].n);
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
  leases = new EmployeeLeaseService(ds);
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

describeWithPg("P4 整 run 暂停/回收（真实 PG · 243-246）", () => {
  it("节点级 pause 只停目标节点，并释放该节点租约（span 记录 releasedLeaseIds）", async () => {
    const s = await seed({
      nodes: [
        { state: "running", leaseToken: 5 },
        { state: "running" },
        { state: "queued" },
      ],
    });
    const [target, other] = s.nodeRunIds;
    const res = await post(`/nodes/${target}/pause`, {
      reason: "只停这个节点",
      idempotencyKey: `np-${target}`,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      action: "pause",
      nodeRunId: target,
      beforeState: "running",
      afterState: "blocked",
      pausedNodeRunIds: [target],
    });
    expect(res.body.releasedLeaseIds).toHaveLength(1);

    // 目标节点 blocked 且有 SLA；其它节点状态一字未改。
    expect(await nodeStates(s.nodeRunIds)).toEqual([
      "blocked",
      "running",
      "queued",
    ]);
    const sla = await query<{ sla_at: Date | null }>(
      `SELECT "sla_at" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [target],
    );
    expect(sla[0].sla_at).not.toBeNull();

    // run 置 paused（节点级暂停也要停派发）。
    const run = await query<{ state: string }>(
      `SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid`,
      [s.runId],
    );
    expect(run[0].state).toBe("paused");

    // 租约：目标节点的行被删，其它节点没有租约。
    const leaseIds = res.body.releasedLeaseIds as string[];
    expect(leaseIds).toHaveLength(1);
    expect(await countLeasesByHolders([target])).toBe(0);
    expect(
      await count("resource_lease", `WHERE "holder_run_id" = '${target}'`),
    ).toBe(0);
    expect(
      await count("resource_lease", `WHERE "holder_run_id" = '${other}'`),
    ).toBe(0);

    // 干预行 + span：span payload 里能读到真正被释放的 lease id。
    const row = await query<{ action: string; node_run_id: string }>(
      `SELECT "action","node_run_id" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid`,
      [s.runId],
    );
    expect(row).toEqual([{ action: "pause", node_run_id: target }]);
    const spans = await query<{ kind: string; payload: any }>(
      `SELECT "kind","payload" FROM "orchestration_trace_span" WHERE "run_id" = $1::uuid`,
      [s.runId],
    );
    expect(spans).toHaveLength(1);
    expect(spans[0].kind).toBe("intervention");
    expect(spans[0].payload).toMatchObject({
      action: "pause",
      beforeState: "running",
      afterState: "blocked",
      releasedLeaseIds: leaseIds,
      fencingRotated: false,
    });
  });

  it("pause 后旧 holder 的写入被 fencing（assertFencingToken 抛 RESOURCE_LEASE_FENCED）", async () => {
    const s = await seed({ nodes: [{ state: "running", leaseToken: 5 }] });
    const [target] = s.nodeRunIds;
    // pause 之前：旧 holder 用 token 5 还能过写面校验。
    await expect(
      leases.assertFencingToken(`node:${target}`, "5"),
    ).resolves.toBeUndefined();

    const res = await post(`/nodes/${target}/pause`, {
      reason: "暂停并收租约",
      idempotencyKey: `fence-${target}`,
    });
    expect(res.status).toBe(200);

    // pause 之后：同一 token 的条件写 0 行 ⇒ 409 FENCED（ADR-053）。
    await expect(
      leases.assertFencingToken(`node:${target}`, "5"),
    ).rejects.toMatchObject({ errorCode: "RESOURCE_LEASE_FENCED" });
    await expect(
      leases.runFencedWrite(`node:${target}`, "5", async () => "written"),
    ).rejects.toMatchObject({ errorCode: "RESOURCE_LEASE_FENCED" });
  });

  it("pause → resume 不带 expectedFencingToken 成功，且换发更高的 token", async () => {
    // resume 前须仍有预算预留（与 dispatch 的 start 同判据），否则先撞 409 BUDGET。
    const s = await seed({
      reserved: "1.0000",
      nodes: [{ state: "running", leaseToken: 5 }],
    });
    const [target] = s.nodeRunIds;
    expect(
      (
        await post(`/nodes/${target}/pause`, {
          reason: "暂停",
          idempotencyKey: `pr-${target}`,
        })
      ).status,
    ).toBe(200);

    // 租约已被 pause 释放 ⇒ 普通 ADMIN 的 pause→resume 不再因为缺 token 被 409 拦。
    const resumed = await post(`/nodes/${target}/resume`, {
      reason: "恢复",
      idempotencyKey: `pr-r-${target}`,
    });
    expect(resumed.status).toBe(200);
    expect(resumed.body).toMatchObject({
      action: "resume",
      beforeState: "blocked",
      afterState: "queued",
    });
    expect(await nodeStates([target])).toEqual(["queued"]);

    const lease = await query<{ fencing_token: string }>(
      `SELECT "fencing_token"::text FROM "resource_lease" WHERE "holder_run_id" = '${target}'`,
    );
    expect(lease).toHaveLength(1);
    expect(Number(lease[0].fencing_token)).toBeGreaterThan(5);
  });

  it("仍有 active 租约时 resume 缺 token ⇒ 409 RESOURCE_LEASE_FENCED", async () => {
    const s = await seed({
      runState: "paused",
      reserved: "1.0000",
      nodes: [{ state: "blocked", leaseToken: 7 }],
    });
    const [target] = s.nodeRunIds;
    const res = await post(`/nodes/${target}/resume`, {
      reason: "缺 token 恢复",
      idempotencyKey: `rt-${target}`,
    });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("RESOURCE_LEASE_FENCED");
    expect(await nodeStates([target])).toEqual(["blocked"]);
    expect(
      await count(
        "orchestration_intervention",
        `WHERE "run_id" = '${s.runId}'`,
      ),
    ).toBe(0);
  });

  it("run 级 pause 暂停全部在途节点（终态节点不动），重复调用空数组幂等", async () => {
    const s = await seed({
      nodes: [
        { state: "running", leaseToken: 11 },
        { state: "queued" },
        { state: "created" },
        { state: "succeeded" },
      ],
    });
    const res = await post(`/runs/${s.runId}/pause`, {
      reason: "整 run 暂停",
      idempotencyKey: `rp-${s.runId}`,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      action: "pause",
      nodeRunId: null,
      beforeState: "running",
      afterState: "paused",
      idempotent: false,
    });
    const paused = (res.body.pausedNodeRunIds as string[]).sort();
    expect(paused).toEqual([...s.nodeRunIds.slice(0, 3)].sort());
    expect(await nodeStates(s.nodeRunIds)).toEqual([
      "blocked",
      "blocked",
      "blocked",
      "succeeded",
    ]);
    const run = await query<{ state: string }>(
      `SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid`,
      [s.runId],
    );
    expect(run[0].state).toBe("paused");
    // 租约一并释放：整 run 暂停必须停掉花钱的分支。
    expect(
      await count(
        "resource_lease",
        `WHERE "holder_run_id" = '${s.nodeRunIds[0]}'`,
      ),
    ).toBe(0);

    // run 维度干预行（node_run_id 为 NULL）+ span 落在 run 上。
    const span = await query<{ node_run_id: string | null; payload: any }>(
      `SELECT "node_run_id","payload" FROM "orchestration_trace_span" WHERE "run_id" = $1::uuid AND "kind" = 'intervention'`,
      [s.runId],
    );
    expect(span).toHaveLength(1);
    expect(span[0].node_run_id).toBeNull();
    expect(span[0].payload).toMatchObject({ action: "pause", scope: "run" });
    expect((span[0].payload.pausedNodeRunIds as string[]).sort()).toEqual(
      paused,
    );

    // 幂等：再来一次只多一条审计行，空数组表示「已经是暂停态」。
    const again = await post(`/runs/${s.runId}/pause`, {
      reason: "重复暂停",
      idempotencyKey: `rp2-${s.runId}`,
    });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      pausedNodeRunIds: [],
      idempotent: true,
      afterState: "paused",
    });
    expect(await nodeStates(s.nodeRunIds)).toEqual([
      "blocked",
      "blocked",
      "blocked",
      "succeeded",
    ]);
  });

  it("run 级 pause：非 ADMIN 的 owner 可暂停自己的 run（OWNER_ACTIONS 含 pause）", async () => {
    const s = await seed({
      nodes: [{ state: "running" }, { state: "queued" }],
    });
    const res = await post(
      `/runs/${s.runId}/pause`,
      { reason: "owner 暂停", idempotencyKey: `owner-${s.runId}` },
      USER,
      "user",
    );
    expect(res.status).toBe(200);
    expect((res.body.pausedNodeRunIds as string[]).sort()).toEqual(
      [...s.nodeRunIds].sort(),
    );
  });

  it("cancelRun：3 节点全量回收（节点/agent_run cancelled、租约清零、reserved 归零、run 终态）", async () => {
    const s = await seed({
      reserved: "1.5000",
      nodes: [
        { state: "running", leaseToken: 21, slice: "0.5000", agentRun: true },
        { state: "queued", slice: "0.5000", agentRun: true },
        { state: "created", leaseToken: 22, slice: "0.5000" },
        { state: "succeeded", slice: "0.5000" },
      ],
    });
    const res = await post(`/runs/${s.runId}/cancel`, {
      reason: "整 run 回收",
      idempotencyKey: `rc-${s.runId}`,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      action: "cancel",
      nodeRunId: null,
      beforeState: "running",
      afterState: "cancelled",
      idempotent: false,
    });
    const cancelled = (res.body.cancelledNodeRunIds as string[]).sort();
    expect(cancelled).toEqual([...s.nodeRunIds.slice(0, 3)].sort());
    expect((res.body.cancelledAgentRuns as string[]).length).toBe(2);
    expect((res.body.releasedRu as string[]).sort()).toEqual([
      "0.5000",
      "0.5000",
      "0.5000",
    ]);
    expect((res.body.releasedLeaseIds as string[]).length).toBe(2);

    expect(await nodeStates(s.nodeRunIds)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
      "succeeded",
    ]);
    const agentRuns = await query<{ state: string }>(
      `SELECT "state" FROM "agent_run" WHERE "node_run_id" = ANY($1::uuid[])`,
      [s.nodeRunIds.slice(0, 3)],
    );
    expect(agentRuns.map((row) => row.state)).toEqual([
      "cancelled",
      "cancelled",
    ]);
    expect(await countLeasesByHolders(s.nodeRunIds.slice(0, 3))).toBe(0);
    const budget = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [s.allocationId],
    );
    expect(budget[0].reserved).toBe("0.0000");
    const run = await query<{ state: string; finished_at: Date | null }>(
      `SELECT "state","finished_at" FROM "orchestration_run" WHERE "id" = $1::uuid`,
      [s.runId],
    );
    expect(run[0].state).toBe("cancelled");
    expect(run[0].finished_at).not.toBeNull();

    const span = await query<{ payload: any }>(
      `SELECT "payload" FROM "orchestration_trace_span" WHERE "run_id" = $1::uuid AND "kind" = 'intervention'`,
      [s.runId],
    );
    expect(span).toHaveLength(1);
    expect(span[0].payload).toMatchObject({ action: "cancel", scope: "run" });
    expect((span[0].payload.cancelledNodeRunIds as string[]).sort()).toEqual(
      cancelled,
    );
  });

  it("cancelRun 重复：run 已 cancelled 只补干预行，不重复释放（reserved 不再变）", async () => {
    const cancellations = () =>
      getRuntimeCountersSnapshot()
        .get("autoflow_orchestration_run_terminal_total")
        ?.get(JSON.stringify({ status: "cancelled" })) ?? 0;
    const before = cancellations();
    const s = await seed({
      reserved: "0.5000",
      nodes: [{ state: "running", slice: "0.5000" }],
    });
    const first = await post(`/runs/${s.runId}/cancel`, {
      reason: "取消",
      idempotencyKey: `idem1-${s.runId}`,
    });
    expect(first.status).toBe(200);
    const reservedAfterFirst = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [s.allocationId],
    );
    expect(reservedAfterFirst[0].reserved).toBe("0.0000");

    const again = await post(`/runs/${s.runId}/cancel`, {
      reason: "重复取消",
      idempotencyKey: `idem2-${s.runId}`,
    });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      action: "cancel",
      beforeState: "cancelled",
      afterState: "cancelled",
      idempotent: true,
      idempotentRunCancel: true,
      cancelledNodeRunIds: [],
      releasedRu: [],
      releasedLeaseIds: [],
    });
    const reservedAfterSecond = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [s.allocationId],
    );
    expect(reservedAfterSecond[0].reserved).toBe("0.0000");
    // 两条审计行（首取消 + 幂等补行），节点不再被改写。
    expect(
      await count(
        "orchestration_intervention",
        `WHERE "run_id" = '${s.runId}'`,
      ),
    ).toBe(2);
    expect(await nodeStates(s.nodeRunIds)).toEqual(["cancelled"]);
    expect(
      await count(
        "orchestration_trace_span",
        `WHERE "run_id" = '${s.runId}' AND "kind" = 'graph.end'`,
      ),
    ).toBe(1);
    expect(cancellations()).toBe(before + 1);
  });

  it("cancelRun 节点数超上限：409 run_cancel_too_large 且零改写", async () => {
    const s = await seed({ nodes: [], bulkNodes: 501 });
    const before = await count(
      "orchestration_node_run",
      `WHERE "run_id" = '${s.runId}'`,
    );
    expect(before).toBe(501);
    const res = await post(`/runs/${s.runId}/cancel`, {
      reason: "超限回收",
      idempotencyKey: `big-${s.runId}`,
    });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("ORCH_NODE_NOT_RUNNABLE");
    expect(res.body.params).toMatchObject({
      reason: "run_cancel_too_large",
      nodeCount: 501,
      maxNodes: 500,
    });
    expect(
      await count(
        "orchestration_node_run",
        `WHERE "run_id" = '${s.runId}' AND "state" = 'cancelled'`,
      ),
    ).toBe(0);
    const run = await query<{ state: string; finished_at: Date | null }>(
      `SELECT "state","finished_at" FROM "orchestration_run" WHERE "id" = $1::uuid`,
      [s.runId],
    );
    expect(run[0]).toEqual({ state: "running", finished_at: null });
    expect(
      await count(
        "orchestration_intervention",
        `WHERE "run_id" = '${s.runId}'`,
      ),
    ).toBe(0);
  });

  it("无权主体：run 级 pause / cancel 均 403，零改写", async () => {
    const s = await seed({
      nodes: [{ state: "running" }, { state: "queued" }],
    });
    const pause = await post(
      `/runs/${s.runId}/pause`,
      { reason: "越权", idempotencyKey: `no-p-${s.runId}` },
      999,
      "user",
    );
    expect(pause.status).toBe(403);
    expect(pause.body.errorCode).toBe("ORCH_INTERVENTION_UNAUTHORIZED");

    const cancel = await post(
      `/runs/${s.runId}/cancel`,
      { reason: "越权", idempotencyKey: `no-c-${s.runId}` },
      999,
      "user",
    );
    expect(cancel.status).toBe(403);
    expect(cancel.body.errorCode).toBe("ORCH_INTERVENTION_UNAUTHORIZED");

    expect(await nodeStates(s.nodeRunIds)).toEqual(["running", "queued"]);
    expect(
      await count(
        "orchestration_intervention",
        `WHERE "run_id" = '${s.runId}'`,
      ),
    ).toBe(0);
  });
});
