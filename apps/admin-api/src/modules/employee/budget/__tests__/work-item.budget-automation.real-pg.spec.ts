/**
 * 预算自动化 · 工作项 reserve/settle + 成本事件 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 覆盖：
 *  · 242 迁移建表/索引/约束与 up/down 幂等；
 *  · POST /api/employee-work-items/:id/budget-reserve 真扣 reserved + event 落库；
 *  · budget-settle 后 reserved 减 / settled 增 + event 落库；
 *  · 未绑定 reservation → 409 WORK_ITEM_BUDGET_NOT_RESERVED 且不写 event；
 *  · 超额 reserve / 超 reserved settle → 失败且不写 event。
 *
 * 隔离：独立 schema `wibudgetauto_<runId>`；无 DB_HOST 时整组 skip。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

import { CreateCapabilities1790000000103 } from "../../../../migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../../../../migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../../../../migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../../../../migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../../../../migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../../../../migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../../../../migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../../../../migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../../../../migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../../../../migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../../../../migrations/1790000000231-AddEmployeeClone";
import { CreateBusinessObjectWorkItem1790000000233 } from "../../../../migrations/1790000000233-CreateBusinessObjectWorkItem";
import { CreateBudgetAllocation1790000000238 } from "../../../../migrations/1790000000238-CreateBudgetAllocation";
import { AddWorkItemBudgetReservation1790000000240 } from "../../../../migrations/1790000000240-AddWorkItemBudgetReservation";
import { CreateEmployeeCostEvent1790000000242 } from "../../../../migrations/1790000000242-CreateEmployeeCostEvent";

import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
import { EmployeeBudgetService } from "../employee-budget.service";
import { WorkItemBudgetAutomationService } from "../work-item-budget-automation.service";
import { WorkItemBudgetAutomationController } from "../work-item-budget-automation.controller";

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

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `wibudgetauto_${RUN}`;
const USER_ID = 402;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let budget: EmployeeBudgetService;
let app: INestApplication;
let seq = 0;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: `wibudgetauto-u${rawId}`,
      email: `wibudgetauto-u${rawId}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

interface Fixture {
  workItemId: string;
  allocationId: string;
}

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

function post(
  workItemId: string,
  action: "budget-reserve" | "budget-settle",
  amountRu: number,
  role = "admin",
): request.Test {
  return request(app.getHttpServer())
    .post(`/api/employee-work-items/${workItemId}/${action}`)
    .set("x-test-user", String(USER_ID))
    .set("x-test-role", role)
    .send({ amountRu });
}

async function allocationRow(allocationId: string): Promise<{
  reserved: number;
  settled: number;
  amountRu: number;
}> {
  const rows = (await exec(
    `SELECT "reserved", "settled", "amount_ru" AS "amountRu"
       FROM "budget_allocation" WHERE "id" = $1::uuid`,
    [allocationId],
  )) as { reserved: string; settled: string; amountRu: string }[];
  return {
    reserved: Number(rows[0].reserved),
    settled: Number(rows[0].settled),
    amountRu: Number(rows[0].amountRu),
  };
}

async function eventRows(workItemId: string): Promise<
  {
    scope: string;
    scopeId: string;
    workItemId: string | null;
    amountRu: number;
  }[]
> {
  const rows = (await exec(
    `SELECT "scope", "scope_id" AS "scopeId", "work_item_id" AS "workItemId",
            "amount_ru" AS "amountRu"
       FROM "employee_cost_event" WHERE "work_item_id" = $1::uuid
      ORDER BY "created_at", "id"`,
    [workItemId],
  )) as {
    scope: string;
    scopeId: string;
    workItemId: string | null;
    amountRu: string;
  }[];
  return rows.map((row) => ({
    scope: row.scope,
    scopeId: row.scopeId,
    workItemId: row.workItemId,
    amountRu: Number(row.amountRu),
  }));
}

/** 每个用例独立造 employee → clone → work_item 三层分配树（绑定可关）。 */
async function makeFixture(bind = true): Promise<Fixture> {
  seq += 1;
  const employeeId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id","project_id","name","title","avatar","current_version_id","status","created_by","published_at")
     VALUES ($1,NULL,'预算自动化','运营',NULL,NULL,'published','e2e',now())`,
    [employeeId],
  );
  const objectId = randomUUID();
  await exec(
    `INSERT INTO "business_object" ("id","object_type","external_ref","name")
     VALUES ($1,'internal',$2,'预算自动化夹具')`,
    [objectId, `wibudgetauto:${seq}:${RUN}`],
  );
  const workItemId = randomUUID();
  await exec(
    `INSERT INTO "work_item"
       ("id","employee_id","business_object_id","state","dedupe_key")
     VALUES ($1,$2,$3,'created',$4)`,
    [workItemId, employeeId, objectId, `wibudgetauto:${seq}:${RUN}`],
  );

  // 每层不同 period，避免 (scope, scope_id, period) 唯一预检互相碰撞。
  const periodStart = new Date(Date.now() + seq * 60_000).toISOString();
  const periodEnd = new Date(Date.now() + (seq + 1) * 60_000).toISOString();
  const employeeAllocation = await budget.createAllocation({
    scope: "employee",
    scopeId: employeeId,
    amountRu: 1000,
    periodStart,
    periodEnd,
  });
  const cloneAllocation = await budget.createAllocation({
    scope: "clone",
    scopeId: randomUUID(),
    parentId: employeeAllocation.id,
    amountRu: 500,
    periodStart,
    periodEnd,
  });
  const workItemAllocation = await budget.createAllocation({
    scope: "work_item",
    scopeId: workItemId,
    parentId: cloneAllocation.id,
    amountRu: 100,
    periodStart,
    periodEnd,
  });
  if (bind) {
    await exec(
      `UPDATE "work_item" SET "budget_reservation_id" = $2, "updated_at" = now()
        WHERE "id" = $1::uuid`,
      [workItemId, workItemAllocation.id],
    );
  }
  return { workItemId, allocationId: workItemAllocation.id };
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
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL, "email" varchar(128) NULL)`,
  );
  for (const migration of [
    new CreateCapabilities1790000000103(),
    new AddCapabilityAttestation1790000000107(),
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddThreadSessionCapabilities1790000000213(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new AddThreadSystemPrincipal1790000000217(),
    new AddEmployeeClone1790000000231(),
    new CreateBusinessObjectWorkItem1790000000233(),
    new CreateBudgetAllocation1790000000238(),
    new AddWorkItemBudgetReservation1790000000240(),
    new CreateEmployeeCostEvent1790000000242(),
    new AddCapabilityContentHash1790000000248(),
  ]) {
    await migration.up(qr);
  }

  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
    ],
    controllers: [WorkItemBudgetAutomationController],
    providers: [
      EmployeeBudgetService,
      WorkItemBudgetAutomationService,
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();

  budget = moduleRef.get(EmployeeBudgetService);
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
  await exec(
    `INSERT INTO "users" ("id","username") VALUES ($1,'wibudgetauto')`,
    [USER_ID],
  );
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

describeWithPg("工作项预算自动化（真实 PG · 真 Nest HTTP）", () => {
  it("242 迁移：表/CHECK/索引存在，up×2 / down×2 / up 幂等", async () => {
    const tables = await exec(
      `SELECT "tablename" FROM "pg_tables" WHERE "schemaname" = $1 AND "tablename" = 'employee_cost_event'`,
      [SCHEMA],
    );
    expect(tables).toHaveLength(1);
    const constraints = (await exec(
      `SELECT "conname" FROM "pg_constraint"
        WHERE "connamespace" = $1::regnamespace AND "conrelid" = 'employee_cost_event'::regclass
          AND "conname" IN ('chk_employee_cost_event_scope','chk_employee_cost_event_amount')`,
      [SCHEMA],
    )) as any[];
    expect(constraints.map((row) => row.conname).sort()).toEqual([
      "chk_employee_cost_event_amount",
      "chk_employee_cost_event_scope",
    ]);
    const indexes = (await exec(
      `SELECT "indexname" FROM "pg_indexes"
        WHERE "schemaname" = $1 AND "tablename" = 'employee_cost_event'
          AND "indexname" IN ('idx_employee_cost_event_scope','idx_employee_cost_event_work_item')`,
      [SCHEMA],
    )) as any[];
    expect(indexes.map((row) => row.indexname).sort()).toEqual([
      "idx_employee_cost_event_scope",
      "idx_employee_cost_event_work_item",
    ]);

    const migration = new CreateEmployeeCostEvent1790000000242();
    await migration.up(qr);
    await migration.up(qr);
    await migration.down(qr);
    await migration.down(qr);
    expect(
      await exec(
        `SELECT "tablename" FROM "pg_tables" WHERE "schemaname" = $1 AND "tablename" = 'employee_cost_event'`,
        [SCHEMA],
      ),
    ).toHaveLength(0);
    await migration.up(qr);
    expect(
      await exec(
        `SELECT "tablename" FROM "pg_tables" WHERE "schemaname" = $1 AND "tablename" = 'employee_cost_event'`,
        [SCHEMA],
      ),
    ).toHaveLength(1);
  });

  it("budget-reserve：真扣 reserved（含父层）+ event 落库", async () => {
    const fx = await makeFixture();
    const before = await allocationRow(fx.allocationId);
    expect(before.reserved).toBe(0);

    const res = await post(fx.workItemId, "budget-reserve", 12.5).expect(200);
    expect(res.body).toMatchObject({
      scope: "work_item",
      scopeId: fx.workItemId,
      workItemId: fx.workItemId,
      amountRu: 12.5,
    });
    expect(res.body.id).toEqual(expect.any(String));
    expect(res.body.createdAt).toEqual(expect.any(String));

    const after = await allocationRow(fx.allocationId);
    expect(after.reserved).toBe(12.5);
    expect(after.settled).toBe(0);
    expect(await eventRows(fx.workItemId)).toEqual([
      {
        scope: "work_item",
        scopeId: fx.workItemId,
        workItemId: fx.workItemId,
        amountRu: 12.5,
      },
    ]);
  });

  it("budget-settle：reserved 减 / settled 增 + event 落库", async () => {
    const fx = await makeFixture();
    await post(fx.workItemId, "budget-reserve", 20).expect(200);
    const res = await post(fx.workItemId, "budget-settle", 7.5).expect(200);
    expect(res.body).toMatchObject({
      scope: "work_item",
      scopeId: fx.workItemId,
      workItemId: fx.workItemId,
      amountRu: 7.5,
    });

    const after = await allocationRow(fx.allocationId);
    expect(after.reserved).toBe(12.5);
    expect(after.settled).toBe(7.5);
    expect((await eventRows(fx.workItemId)).map((row) => row.amountRu)).toEqual(
      [20, 7.5],
    );
  });

  it("未绑定 reservation → 409 WORK_ITEM_BUDGET_NOT_RESERVED，不改账本、不写 event", async () => {
    const fx = await makeFixture(false);
    for (const action of ["budget-reserve", "budget-settle"] as const) {
      const res = await post(fx.workItemId, action, 5);
      expect(res.status).toBe(409);
      expect(res.body.errorCode).toBe("WORK_ITEM_BUDGET_NOT_RESERVED");
    }
    expect((await allocationRow(fx.allocationId)).reserved).toBe(0);
    expect(await eventRows(fx.workItemId)).toHaveLength(0);
  });

  it("超额 reserve / 超 reserved settle → 失败且不写 event", async () => {
    const reserveFx = await makeFixture();
    const overReserve = await post(reserveFx.workItemId, "budget-reserve", 200);
    expect(overReserve.status).toBe(409);
    expect(overReserve.body.errorCode).toBe("EMPLOYEE_BUDGET_EXHAUSTED");
    expect((await allocationRow(reserveFx.allocationId)).reserved).toBe(0);
    expect(await eventRows(reserveFx.workItemId)).toHaveLength(0);

    const settleFx = await makeFixture();
    await post(settleFx.workItemId, "budget-reserve", 10).expect(200);
    const overSettle = await post(settleFx.workItemId, "budget-settle", 20);
    expect(overSettle.status).toBe(400);
    expect(overSettle.body.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");
    expect(await eventRows(settleFx.workItemId)).toHaveLength(1);
    expect((await allocationRow(settleFx.allocationId)).settled).toBe(0);
  });

  it("非 ADMIN → 403，且无预算/事件副作用", async () => {
    const fx = await makeFixture();
    const res = await post(fx.workItemId, "budget-reserve", 5, "user");
    expect(res.status).toBe(403);
    expect((await allocationRow(fx.allocationId)).reserved).toBe(0);
    expect(await eventRows(fx.workItemId)).toHaveLength(0);
  });

  it("event 写入失败 → 同一事务回滚预算改动（不留单边账）", async () => {
    const fx = await makeFixture();
    await exec(`
      CREATE FUNCTION force_event_failure() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'forced event failure'; END;
      $$ LANGUAGE plpgsql
    `);
    await exec(`
      CREATE TRIGGER trg_force_event_failure
        BEFORE INSERT ON "employee_cost_event"
        FOR EACH ROW EXECUTE FUNCTION force_event_failure()
    `);
    try {
      const res = await post(fx.workItemId, "budget-reserve", 8);
      expect(res.status).toBe(500);
      expect((await allocationRow(fx.allocationId)).reserved).toBe(0);
      expect(await eventRows(fx.workItemId)).toHaveLength(0);
    } finally {
      await exec(
        `DROP TRIGGER IF EXISTS trg_force_event_failure ON "employee_cost_event"`,
      );
      await exec(`DROP FUNCTION IF EXISTS force_event_failure()`);
    }
  });
});
