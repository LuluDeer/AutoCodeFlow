/**
 * P4 · 预算回收清扫的**手动触发端点**（真实 PG · 真 Nest HTTP · 假传输层）。
 *
 * 断言的是「端点确实跑到了与 cron 同一个 \`sweep()\`」：到期孤儿被回收（reserved
 * 归零、租约行被删），宽限期内的行一字未动。独立 schema \`runreclaim_sweep_<8>\`。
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
import { OrchestrationBudgetReclaimSweepService } from "../orchestration-budget-reclaim-sweep.service";
import { OrchestrationSweepController } from "../orchestration-sweep.controller";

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
const SCHEMA = `runreclaim_sweep_${RUN_TAG}`;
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
      username: "sweep",
      email: "sweep@autoflow.local",
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
      employeeId: null,
    };
    return true;
  },
};

async function query<T = any>(sql: string, params?: unknown[]): Promise<T[]> {
  return (await ds.query(sql, params)) as T[];
}

/**
 * 造一个已取消的 run：run-scope 分配 reserved>0 + 一个 cancelled 节点实例
 * （带 forkBudgetRu 切片与未过期租约）。`agedMinutes` 决定它是否已过 grace：
 * 清扫候选 SQL 的硬条件是 `COALESCE(finished_at, created_at) <= now - grace`。
 */
async function seedCancelledRun(opts: { agedMinutes: number }) {
  const graphId = randomUUID();
  const runId = randomUUID();
  const nodeId = randomUUID();
  const nodeRunId = randomUUID();
  const allocationId = randomUUID();
  const workItemId = randomUUID();
  const employeeId = randomUUID();
  const age = `${opts.agedMinutes} minutes`;

  await query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4,
             now() - $5::interval, now() - $5::interval)`,
    [
      graphId,
      `sw-${RUN_TAG}-${runId.slice(0, 8)}`,
      employeeId,
      `g-${runId}`,
      age,
    ],
  );
  await query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node','all','{}'::jsonb,1,now())`,
    [nodeId, graphId, `n-${nodeRunId.slice(0, 6)}`],
  );
  await query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             100.0000,5.0000,0,now(),now())`,
    [allocationId, runId],
  );
  await query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot","finished_at","created_at")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'cancelled',$5,'{}'::jsonb,
             now() - $6::interval, now() - $6::interval)`,
    [
      runId,
      graphId,
      workItemId,
      `trace-${runId.slice(0, 8)}`,
      `run-${runId}`,
      age,
    ],
  );
  await query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
        "owner_user_id","input_snapshot","budget_allocation_id","dedupe_key",
        "started_at","finished_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,'cancelled',1,'all',$4::uuid,$5,
             '{"forkBudgetRu":"1.0000"}'::jsonb,$6::uuid,$7,
             now() - $8::interval, now() - $8::interval)`,
    [
      nodeRunId,
      runId,
      nodeId,
      employeeId,
      USER,
      allocationId,
      `nr-${nodeRunId}`,
      age,
    ],
  );
  await query(
    `INSERT INTO "resource_lease"
       ("id","resource_key","holder_run_id","fencing_token","expires_at")
     VALUES ($1::uuid,$2,$3,$4,now() + interval '5 minutes')`,
    [randomUUID(), `node:${nodeRunId}`, nodeRunId, 5],
  );
  return { runId, allocationId, nodeRunId, leaseKey: `node:${nodeRunId}` };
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
    `CREATE TABLE "budget_allocation" ("id" uuid PRIMARY KEY,"scope" varchar(16),"scope_id" uuid,"parent_id" uuid,"period" tstzrange,"amount_ru" numeric(18,4),"reserved" numeric(18,4) DEFAULT 0,"settled" numeric(18,4) DEFAULT 0,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "resource_lease" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),"resource_key" varchar(255) UNIQUE,"holder_run_id" varchar(128),"mode" varchar(16) DEFAULT 'exclusive',"fencing_token" bigint,"expires_at" timestamptz,"created_at" timestamptz DEFAULT now(),"updated_at" timestamptz DEFAULT now())`,
    `CREATE TABLE "resource_lease_counter" ("resource_key" varchar(255) PRIMARY KEY,"last_token" bigint)`,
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
    controllers: [OrchestrationSweepController],
    providers: [
      OrchestrationBudgetReclaimSweepService,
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
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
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

describeWithPg("P4 预算回收清扫手动触发（真实 PG · 243-246）", () => {
  it("手动触发：到期孤儿被回收，宽限内的行一字未动", async () => {
    const expired = await seedCancelledRun({ agedMinutes: 10 });
    const within = await seedCancelledRun({ agedMinutes: 1 });

    const res = await request(app.getHttpServer())
      .post("/api/orchestration-sweeps/budget-reclaim")
      .set("x-test-user", String(USER))
      .set("x-test-role", "admin")
      .send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ failed: 0 });
    expect(res.body.reclaimedAllocations).toContain(expired.allocationId);
    expect(res.body.reclaimedAllocations).not.toContain(within.allocationId);
    expect(Number(res.body.scannedAllocations)).toBeGreaterThanOrEqual(1);
    expect(Number(res.body.scannedLeases)).toBeGreaterThanOrEqual(1);

    // 到期：整笔预留回收 + 租约行被删。
    const expiredBudget = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [expired.allocationId],
    );
    expect(expiredBudget[0].reserved).toBe("0.0000");
    expect(
      await query(`SELECT 1 FROM "resource_lease" WHERE "resource_key" = $1`, [
        expired.leaseKey,
      ]),
    ).toHaveLength(0);

    // 宽限内：reserved 与租约都原样保留（grace 是硬条件，不是「尽量」）。
    const withinBudget = await query<{ reserved: string }>(
      `SELECT "reserved"::text FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [within.allocationId],
    );
    expect(withinBudget[0].reserved).toBe("5.0000");
    expect(
      await query(`SELECT 1 FROM "resource_lease" WHERE "resource_key" = $1`, [
        within.leaseKey,
      ]),
    ).toHaveLength(1);
  });

  it("非 ADMIN：403（端点只对 ADMIN 开放，cron 不受影响）", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/orchestration-sweeps/budget-reclaim")
      .set("x-test-user", "999")
      .set("x-test-role", "user")
      .send({});
    expect(res.status).toBe(403);
  });
});
