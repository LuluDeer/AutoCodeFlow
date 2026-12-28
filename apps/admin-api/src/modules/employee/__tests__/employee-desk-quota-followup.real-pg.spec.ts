/**
 * Phase 2 收尾 · `remainingDailyRuns` 四层口径 —— **真实 PG 进程内集成**
 * （AGENTS §4.4 第 3 级：真 PG + 真 Nest + 真 HTTP；只替换会话/事件流/审计）。
 *
 * 判据（`docs/plan/employee-quota-followup-budget-link-v1.md` §1.1）：
 *  - 无 quota layer：与旧 grant 公式逐字一致；
 *  - 有 user/employee 层：grant / user / employee 日余量取最小并 clamp ≥0。
 *
 * 隔离：独立 schema `edeskq_<runId>`；只允许连 *_test 库。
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

import { AddAgentRuntimeTables1790000000040 } from "../../../migrations/1790000000040-AddAgentRuntimeTables";
import { AddAgentSessionCreatedBy1790000000078 } from "../../../migrations/1790000000078-AddAgentSessionCreatedBy";
import { CreateCapabilities1790000000103 } from "../../../migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../../../migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../../../migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../../../migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../../../migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../../../migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../../../migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../../../migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../../../migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../../../migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../../../migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../../../migrations/1790000000231-AddEmployeeClone";
import { CreateEmployeeQuotaLayer1790000000239 } from "../../../migrations/1790000000239-CreateEmployeeQuotaLayer";

import { Employee } from "../entities/employee.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { AgentThread } from "../entities/agent-thread.entity";
import { Capability } from "../../capability/entities/capability.entity";
import { EmployeeQuotaLayer } from "../quota-layers/entities/employee-quota-layer.entity";
import { EmployeeDeskController } from "../employee-desk.controller";
import { EmployeeDeskService } from "../employee-desk.service";
import { EmployeeThreadService } from "../employee-thread.service";
import { EmployeeGrantService } from "../employee-grant.service";
import { EmployeeQuotaLayerService } from "../quota-layers/quota-layers.service";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../../agent/runtime/agent-event-stream.service";
import { AuditService } from "../../audit/audit.service";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";
import { CreateCapabilityVersions1790000000253 } from "../../../migrations/1790000000253-CreateCapabilityVersions";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../../../migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../../../migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../../../migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../../../migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../../../migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../../../migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../../../migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddTaskExecutionsClaimAck1790000000367 } from "../../../migrations/1790000000367-AddTaskExecutionsClaimAck";
import { AddExecutionDispatchOverride1790000000374 } from "../../../migrations/1790000000374-AddExecutionDispatchOverride";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../../../migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../../../migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../../../migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../../../migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../../../migrations/1790000000347-AddAgentSessionTitleMeta";

jest.setTimeout(180_000);

function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  // 根 jest 的 setupFiles 会塞入夹具 DB_PASSWORD（"test-db-password"），不能拿它连真实库；
  // CI 显式给的 DB_* 与本地 shell 覆盖值优先，缺失时再从仓库根 .env 取。
  if (
    fromProcess &&
    !(key === "DB_PASSWORD" && fromProcess === "test-db-password")
  ) {
    return fromProcess;
  }
  const file = path.resolve(__dirname, "../../../../../../.env");
  if (!fs.existsSync(file)) return fromProcess;
  return dotenv.parse(fs.readFileSync(file))[key] ?? fromProcess;
}

const DB = {
  host: (() => {
    const candidate = process.env.DB_HOST;
    return !candidate || candidate === "postgres" || candidate === "localhost"
      ? "127.0.0.1"
      : candidate;
  })(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `edeskq_${RUN}`;
const USERS = [301, 302];

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

const fakeSessions = { create: jest.fn(), finish: jest.fn() };
const fakeStream = { sendMessageAndResume: jest.fn() };
const auditLog = { log: jest.fn(async () => undefined) };

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: `edeskq-u${rawId}`,
      email: `edeskq-u${rawId}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "user"),
      isActive: true,
    };
    return true;
  },
};

const migrations = [
  new AddAgentRuntimeTables1790000000040(),
  new AddAgentSessionCreatedBy1790000000078(),
  new CreateCapabilities1790000000103(),
  new AddCapabilityAttestation1790000000107(),
  new AddEmployeeTables1790000000209(),
  new AddEmployeeManagerGrade1790000000235(),
  new AddEmployeeTriggers1790000000210(),
  new AddDigitalEmployeePhase1Tables1790000000211(),
  new CreateAuditAction1790000000212(),
  new AddThreadSessionCapabilities1790000000213(),
  new AddEmployeeGrantSystemPrincipal1790000000215(),
  new AddThreadSystemPrincipal1790000000217(),
  new AddEmployeeClone1790000000231(),
  new CreateEmployeeQuotaLayer1790000000239(),
  new AddCapabilityContentHash1790000000248(),
  new CreateCapabilityVersions1790000000253(),
  new AddUserDepartmentAndCostSnapshots1790000000378(),
  new AddEmployeeAppointmentsAndLifecycle1790000000382(),
  new AddMemoryEpisodeKind1790000000260(),
  new AddMemoryImportanceAndStatus1790000000288(),
  new AddMemoryPendingReviewStatus1790000000291(),
  new AddMemoryVitality1790000000341(),
  new AddAgentSessionAssignedToUser1790000000376(),
  new AddTaskExecutionsClaimAck1790000000367(),
  new AddExecutionDispatchOverride1790000000374(),
  new AddAgentSessionAutoResumeCount1790000000074(),
  new AddAgentContextFoldLedger1790000000086(),
  new AddBacklogReenqueueCount1790000000099(),
  new AddSubagentTimeoutAt1790000000337(),
  new AddAgentSessionTitleMeta1790000000347(),
];

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

async function seedEmployee(
  name: string,
  userId: number,
  quota: Record<string, unknown>,
): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id","project_id","name","title","avatar","current_version_id","status","created_by","published_at")
     VALUES ($1,NULL,$2,$3,NULL,$4,'published','e2e',now())`,
    [employeeId, name, `${name} 岗位`, versionId],
  );
  await exec(
    `INSERT INTO "employee_version"
       ("id","employee_id","version","persona_prompt","capability_set","memory_policy",
        "trigger_config","approval_policy","changelog","status","published_at")
     VALUES ($1,$2,1,'',$3::jsonb,'{}'::jsonb,'[]'::jsonb,'{}'::jsonb,NULL,'published',now())`,
    [versionId, employeeId, JSON.stringify(["report.daily"])],
  );
  await exec(
    `INSERT INTO "employee_grant"
       ("id","employee_id","user_id","principal_kind","principal_ref","capability_subset",
        "scope_json","quota","device_binding","expiry_at","status","granted_by","granted_at",
        "revoked_at","created_at","updated_at")
     VALUES ($1,$2,$3,'user',NULL,'["report.daily"]'::jsonb,'{}'::jsonb,$4::jsonb,
             '[]'::jsonb,NULL,'active','e2e',now(),NULL,now(),now())`,
    [randomUUID(), employeeId, userId, JSON.stringify(quota)],
  );
  return { employeeId, versionId };
}

async function seedThread(
  employeeId: string,
  userId: number,
  versionId: string,
): Promise<void> {
  await exec(
    `INSERT INTO "agent_thread"
       ("employee_id","user_id","employee_version_id","principal_kind","status")
     VALUES ($1,$2,$3,'user','active')`,
    [employeeId, userId, versionId],
  );
}

async function seedLayer(
  scope: "user" | "employee",
  scopeId: string,
  rules: Record<string, unknown>,
): Promise<void> {
  await exec(
    `INSERT INTO "employee_quota_layer" ("scope","scope_id","rules") VALUES ($1,$2,$3::jsonb)`,
    [scope, scopeId, JSON.stringify(rules)],
  );
}

function getDesk(userId: number): request.Test {
  return request(app.getHttpServer())
    .get("/api/employee-desk")
    .set("x-test-user", String(userId));
}

async function remainingOf(
  userId: number,
  employeeId: string,
): Promise<number | null> {
  const res = await getDesk(userId).expect(200);
  return (
    (
      res.body.data as Array<{
        employeeId: string;
        remainingDailyRuns: number | null;
      }>
    ).find((row) => row.employeeId === employeeId)?.remainingDailyRuns ?? null
  );
}

beforeAll(async () => {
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
  await qr.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "task_executions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  for (const migration of migrations) {
    await migration.up(qr);
  }
  for (const id of USERS) {
    await qr.query(`INSERT INTO "users" ("id","username") VALUES ($1,$2)`, [
      id,
      `edeskq-u${id}`,
    ]);
  }
  await exec(
    `INSERT INTO "capabilities" ("id","key","kind","label","manifest","enabled","createdBy")
     VALUES ($1,'report.daily','skill','日报生成','{}'::jsonb,true,'e2e')`,
    [randomUUID()],
  );

  moduleRef = await Test.createTestingModule({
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
          EmployeeGrant,
          AgentThread,
          Capability,
          EmployeeQuotaLayer,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature([
        Employee,
        EmployeeVersion,
        EmployeeGrant,
        AgentThread,
        Capability,
        EmployeeQuotaLayer,
      ]),
    ],
    controllers: [EmployeeDeskController],
    providers: [
      EmployeeThreadService,
      EmployeeGrantService,
      EmployeeDeskService,
      EmployeeQuotaLayerService,
      { provide: AgentSessionService, useValue: fakeSessions },
      { provide: AgentEventStreamService, useValue: fakeStream },
      { provide: AuditService, useValue: auditLog },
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

describe("remainingDailyRuns 四层口径（真实 PG · 真 Nest HTTP）", () => {
  it("无 quota layer：旧 grant 公式（5 - 今日已用 2 = 3）", async () => {
    const employee = await seedEmployee("q-no-layer", USERS[0], {
      dailyRuns: 5,
    });
    await seedThread(employee.employeeId, USERS[0], employee.versionId);
    await seedThread(employee.employeeId, USERS[0], employee.versionId);
    expect(await remainingOf(USERS[0], employee.employeeId)).toBe(3);
  });

  it("有 user/employee 层：grant 5/已用1、user 3/已用1、employee 2/已用1 ⇒ 1", async () => {
    const employee = await seedEmployee("q-layered", USERS[1], {
      dailyRuns: 5,
    });
    await seedLayer("user", String(USERS[1]), { dailyRuns: 3 });
    await seedLayer("employee", employee.employeeId, { dailyRuns: 2 });
    await seedThread(employee.employeeId, USERS[1], employee.versionId);
    expect(await remainingOf(USERS[1], employee.employeeId)).toBe(1);
  });

  it("有层但 dailyRuns 全 null：remainingDailyRuns = null（不限）", async () => {
    const employee = await seedEmployee("q-null-layer", USERS[0], {});
    await seedLayer("employee", employee.employeeId, { monthlyRuns: 30 });
    expect(await remainingOf(USERS[0], employee.employeeId)).toBeNull();
  });
});
