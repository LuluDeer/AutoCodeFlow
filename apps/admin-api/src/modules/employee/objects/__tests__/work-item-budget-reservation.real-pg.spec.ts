/**
 * Phase 2 收尾 · 工作项预算预留绑定 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 覆盖契约（`docs/plan/employee-quota-followup-budget-link-v1.md` §2.2）：
 * `POST /api/employee-work-items/:id/budget-reservation` 的绑定 / 清空 /
 * 错 scope・scope_id / allocation 不存在 / 工作项 404 / 非 ADMIN 403。
 * 断言一律落到 `work_item.budget_reservation_id` 真值。
 *
 * 隔离：独立 schema `wibudget_<runId>`；无 DB_HOST 时整组 skip。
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

import { Employee } from "../../entities/employee.entity";
import { EmployeeVersion } from "../../entities/employee-version.entity";
import { EmployeeClone } from "../../entities/employee-clone.entity";
import { BusinessObject } from "../entities/business-object.entity";
import { WorkItem } from "../entities/work-item.entity";
import { BusinessObjectService } from "../business-object.service";
import { WorkItemService } from "../work-item.service";
import { DomainEventBus } from "../../../../common/services/domain-event-bus.service";
import { WorkItemController } from "../work-item.controller";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
import { CreateCapabilityVersions1790000000253 } from "../../../../migrations/1790000000253-CreateCapabilityVersions";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../../../../migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../../../../migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../../../../migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../../../../migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../../../../migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../../../../migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../../../../migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../../../../migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../../../../migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../../../../migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../../../../migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../../../../migrations/1790000000347-AddAgentSessionTitleMeta";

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
const SCHEMA = `wibudget_${RUN}`;
const USER_ID = 401;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let workItems: WorkItemService;
let app: INestApplication;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: `wibudget-u${rawId}`,
      email: `wibudget-u${rawId}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "user"),
      isActive: true,
    };
    return true;
  },
};

const fixtures = {
  employeeId: "",
  businessObjectId: "",
  workItemId: "",
  allocationId: "",
};

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

async function columnOf(workItemId: string): Promise<string | null> {
  const rows = (await exec(
    `SELECT "budget_reservation_id" AS "budgetReservationId"
       FROM "work_item" WHERE "id" = $1`,
    [workItemId],
  )) as { budgetReservationId: string | null }[];
  return rows[0]?.budgetReservationId ?? null;
}

function postReservation(
  workItemId: string,
  allocationId: string | null,
  role = "admin",
): request.Test {
  return request(app.getHttpServer())
    .post(`/api/employee-work-items/${workItemId}/budget-reservation`)
    .set("x-test-user", String(USER_ID))
    .set("x-test-role", role)
    .send({ allocationId });
}

async function insertAllocation(
  scope: string,
  scopeId: string,
): Promise<string> {
  const id = randomUUID();
  await exec(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled")
     VALUES ($1,$2,$3::uuid,tstzrange(now(), now() + interval '1 day'),100,0,0)`,
    [id, scope, scopeId],
  );
  return id;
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
    entities: [
      Employee,
      EmployeeVersion,
      EmployeeClone,
      BusinessObject,
      WorkItem,
    ],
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
    new AddCapabilityContentHash1790000000248(),
    new CreateCapabilityVersions1790000000253(),
    new AddUserDepartmentAndCostSnapshots1790000000378(),
    new AddEmployeeAppointmentsAndLifecycle1790000000382(),
    new AddMemoryEpisodeKind1790000000260(),
    new AddMemoryImportanceAndStatus1790000000288(),
    new AddMemoryPendingReviewStatus1790000000291(),
    new AddMemoryVitality1790000000341(),
    new AddAgentSessionAssignedToUser1790000000376(),
    new AddAgentSessionAutoResumeCount1790000000074(),
    new AddAgentContextFoldLedger1790000000086(),
    new AddBacklogReenqueueCount1790000000099(),
    new AddSubagentTimeoutAt1790000000337(),
    new AddAgentSessionTitleMeta1790000000347(),
  ]) {
    await migration.up(qr);
  }
  // 368 的 work_item 列（executed_by_session_id / executed_by_run_id）：
  // 整条 368 还会改 agent_turn_deliverables/agent_sessions（本 schema 不建），
  // 这里只补 WorkItem 实体读面需要的两列 + 索引，口径与 368 逐字一致。
  await qr.query(
    `ALTER TABLE "work_item" ADD COLUMN IF NOT EXISTS "executed_by_session_id" uuid NULL`,
  );
  await qr.query(
    `ALTER TABLE "work_item" ADD COLUMN IF NOT EXISTS "executed_by_run_id" uuid NULL`,
  );
  await qr.query(
    `CREATE INDEX IF NOT EXISTS "idx_work_item_executed_by_session_id" ON "work_item" ("executed_by_session_id")`,
  );
  await qr.query(
    `CREATE INDEX IF NOT EXISTS "idx_work_item_executed_by_run_id" ON "work_item" ("executed_by_run_id")`,
  );
  await new AddWorkItemBudgetReservation1790000000240().up(qr);
  await new AddWorkItemBudgetReservation1790000000240().up(qr);

  await exec(`INSERT INTO "users" ("id","username") VALUES ($1,'wibudget')`, [
    USER_ID,
  ]);
  fixtures.employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id","project_id","name","title","avatar","current_version_id","status","created_by","published_at")
     VALUES ($1,NULL,'预算小美','运营',NULL,$2,'published','e2e',now())`,
    [fixtures.employeeId, versionId],
  );
  await exec(
    `INSERT INTO "employee_version"
       ("id","employee_id","version","persona_prompt","capability_set","memory_policy",
        "trigger_config","approval_policy","changelog","status","published_at")
     VALUES ($1,$2,1,'谨慎的运营助手','[]'::jsonb,'{}'::jsonb,'[]'::jsonb,'{}'::jsonb,NULL,'published',now())`,
    [versionId, fixtures.employeeId],
  );

  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [
          Employee,
          EmployeeVersion,
          EmployeeClone,
          BusinessObject,
          WorkItem,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature([Employee, BusinessObject, WorkItem]),
    ],
    controllers: [WorkItemController],
    providers: [
      BusinessObjectService,
      WorkItemService,
      DomainEventBus,
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();

  workItems = moduleRef.get(WorkItemService);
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

  const object = await exec(
    `INSERT INTO "business_object" ("object_type","external_ref","name")
     VALUES ('internal',$1,'预算夹具') RETURNING "id"`,
    [`employee:${fixtures.employeeId}`],
  );
  fixtures.businessObjectId = object[0].id;
  const created = await workItems.create({
    employeeId: fixtures.employeeId,
    businessObjectId: fixtures.businessObjectId,
    dedupeKey: "budget:reservation",
  });
  fixtures.workItemId = created.row.id;
  fixtures.allocationId = await insertAllocation(
    "work_item",
    fixtures.workItemId,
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

describeWithPg("工作项预算预留（真实 PG · 真 Nest HTTP）", () => {
  it("刚绑定：200 + 回读列一致；DTO 透传 budgetReservationId", async () => {
    const res = await postReservation(
      fixtures.workItemId,
      fixtures.allocationId,
    ).expect(200);
    expect(res.body.budgetReservationId).toBe(fixtures.allocationId);
    expect(await columnOf(fixtures.workItemId)).toBe(fixtures.allocationId);
  });

  it("清空：allocationId=null → 200 + 列置空", async () => {
    const res = await postReservation(fixtures.workItemId, null).expect(200);
    expect(res.body.budgetReservationId).toBeNull();
    expect(await columnOf(fixtures.workItemId)).toBeNull();
  });

  it("错 scope / 错 scope_id / allocation 不存在 → 400，不改列", async () => {
    const wrongScope = await insertAllocation("employee", randomUUID());
    const wrongScopeId = await insertAllocation("work_item", randomUUID());
    const missing = randomUUID();
    for (const allocationId of [wrongScope, wrongScopeId, missing]) {
      const res = await postReservation(fixtures.workItemId, allocationId);
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe("WORK_ITEM_BUDGET_RESERVATION_INVALID");
      expect(await columnOf(fixtures.workItemId)).toBeNull();
    }
  });

  it("工作项不存在 → 404 WORK_ITEM_NOT_FOUND", async () => {
    const res = await postReservation(randomUUID(), fixtures.allocationId);
    expect(res.status).toBe(404);
    expect(res.body.errorCode).toBe("WORK_ITEM_NOT_FOUND");
  });

  it("非 ADMIN → 403（类级 RolesGuard，不改列）", async () => {
    const res = await postReservation(
      fixtures.workItemId,
      fixtures.allocationId,
      "user",
    );
    expect(res.status).toBe(403);
    expect(await columnOf(fixtures.workItemId)).toBeNull();
  });

  it("迁移 240：列/索引存在；down×2 / up×2 可重复执行", async () => {
    const columns = (await exec(
      `SELECT a."attname" AS "column_name"
         FROM pg_catalog.pg_attribute a
         JOIN pg_catalog.pg_class c ON c."oid" = a."attrelid"
         JOIN pg_catalog.pg_namespace n ON n."oid" = c."relnamespace"
        WHERE n."nspname" = $1 AND c."relname" = 'work_item'
          AND a."attname" = 'budget_reservation_id'
          AND a."attnum" > 0 AND NOT a."attisdropped"`,
      [SCHEMA],
    )) as any[];
    expect(columns).toHaveLength(1);
    const indexes = (await exec(
      `SELECT "indexname" FROM "pg_indexes"
        WHERE "schemaname" = $1 AND "tablename" = 'work_item'
          AND "indexname" = 'idx_work_item_budget_reservation'`,
      [SCHEMA],
    )) as any[];
    expect(indexes).toHaveLength(1);

    const migration = new AddWorkItemBudgetReservation1790000000240();
    await migration.down(qr);
    await migration.down(qr);
    await migration.up(qr);
    await migration.up(qr);
    expect(
      (
        await exec(
          `SELECT a."attname"
             FROM pg_catalog.pg_attribute a
             JOIN pg_catalog.pg_class c ON c."oid" = a."attrelid"
             JOIN pg_catalog.pg_namespace n ON n."oid" = c."relnamespace"
            WHERE n."nspname" = $1 AND c."relname" = 'work_item'
              AND a."attname" = 'budget_reservation_id'
              AND a."attnum" > 0 AND NOT a."attisdropped"`,
          [SCHEMA],
        )
      ).length,
    ).toBe(1);
  });
});
