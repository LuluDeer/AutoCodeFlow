/**
 * 员工配额治理 v1 · 切片 C-1 —— 真 PG 进程内集成验收（AGENTS §4.4 第 3 级：
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP；仅传输层下游
 * （session 仓储替身 / 事件流替身 / 审计桩）为内存替身）。
 *
 * 被测对象：`employee_grant.quota` 闸门在 `EmployeeDeskService.startSession`
 * 的 ④（active grant）与 ⑦（建 session）之间的强制效果，断言一律落到
 * `agent_sessions` / `agent_thread` 真实行数与审计桩 detail，不只看 HTTP 码。
 *
 * 隔离：独立 schema `quota_<runId>`，所有连接 `search_path=<schema>`；
 * 结束 `DROP SCHEMA … CASCADE`。只允许连 `*_test` 库。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-quota-real-pg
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

import { AddAgentRuntimeTables1790000000040 } from "../src/migrations/1790000000040-AddAgentRuntimeTables";
import { AddAgentSessionCreatedBy1790000000078 } from "../src/migrations/1790000000078-AddAgentSessionCreatedBy";
import { CreateCapabilities1790000000103 } from "../src/migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../src/migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../src/migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { EmployeeDeskController } from "../src/modules/employee/employee-desk.controller";
import { EmployeeDeskService } from "../src/modules/employee/employee-desk.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
import { nextUtcMidnight } from "../src/modules/employee/employee-quota.util";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import { CreateCapabilityVersions1790000000253 } from "../src/migrations/1790000000253-CreateCapabilityVersions";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../src/migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../src/migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../src/migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../src/migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../src/migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../src/migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddTaskExecutionsClaimAck1790000000367 } from "../src/migrations/1790000000367-AddTaskExecutionsClaimAck";
import { AddExecutionDispatchOverride1790000000374 } from "../src/migrations/1790000000374-AddExecutionDispatchOverride";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../src/migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../src/migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../src/migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";

jest.setTimeout(180_000);

// 连接参数口径与 employee-desk-real-pg 相同：只取 4 个键，不把整份 .env 灌进 process.env。
function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  if (process.env.DB_PASSWORD) return undefined;
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

function pickHost(): string {
  const candidate =
    process.env.DB_HOST ??
    (() => {
      const file = path.resolve(__dirname, "../.env");
      if (!fs.existsSync(file)) return undefined;
      return dotenv.parse(fs.readFileSync(file)).DB_HOST;
    })();
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}

const DB = {
  host: pickHost(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `quota_${RUN}`;
const USER = 101;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

/** 写真 agent_sessions 行；拒绝分支若误建 session，行数断言会红。 */
const fakeSessions = {
  create: jest.fn(async (input: any) => {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO "agent_sessions"
         ("id", "kind", "status", "title", "triggerSource", "createdBy",
          "contextJson", "scopeJson", "budgetJson")
       VALUES ($1, $2, 'pending', $3, $4, $5, $6::jsonb, $7::jsonb, '{}'::jsonb)`,
      [
        id,
        input.kind,
        input.title ?? null,
        input.triggerSource,
        input.createdBy ?? null,
        JSON.stringify(input.context ?? {}),
        JSON.stringify(input.scope ?? {}),
      ],
    );
    return { id, status: "pending" };
  }),
  finish: jest.fn(async (id: string, status: string, options?: any) => {
    await ds.query(
      `UPDATE "agent_sessions" SET "status" = $2, "errorMessage" = $3 WHERE "id" = $1`,
      [id, status, options?.errorMessage ?? null],
    );
  }),
};

const fakeStream = {
  sendMessageAndResume: jest.fn(async (sessionId: string, _opts: any) => ({
    sessionId,
    status: "pending",
    stepSeq: 1,
    action: "queued",
  })),
};

/** 审计桩：断言调用参数真值（detail 含 result:'quota_exceeded'）。 */
const auditLog = { log: jest.fn(async () => undefined) };

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    const id = Number(rawId);
    req.user = {
      id,
      username: `quota-u${id}`,
      email: `quota-u${id}@autoflow.local`,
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

async function countRows(
  table: string,
  where: string,
  params: unknown[],
): Promise<number> {
  const rows = (await exec(
    `SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`,
    params,
  )) as { n: number }[];
  return rows[0].n;
}

async function countSessionsForEmployee(employeeId: string): Promise<number> {
  return countRows("agent_sessions", `"contextJson"->>'employeeId' = $1`, [
    employeeId,
  ]);
}

/** 配额事实源行数：user 主体 thread（隔离到 employee × user）。 */
async function countUserThreads(employeeId: string): Promise<number> {
  return countRows(
    "agent_thread",
    `"employee_id" = $1 AND "user_id" = $2 AND "principal_kind" = 'user'`,
    [employeeId, USER],
  );
}

function postSession(employeeId: string, body: Record<string, unknown>) {
  return request(app.getHttpServer())
    .post(`/api/employee-desk/${employeeId}/sessions`)
    .set("x-test-user", String(USER))
    .send(body);
}

function getDesk() {
  return request(app.getHttpServer())
    .get("/api/employee-desk")
    .set("x-test-user", String(USER));
}

/** 沿用 desk e2e 的 seed 形状，仅把 quota 从硬编码 '{}' 改成参数。 */
async function seedQuotaEmployee(
  name: string,
  quota: Record<string, unknown>,
): Promise<{ employeeId: string; versionId: string; grantId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  const grantId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id", "project_id", "name", "title", "avatar", "current_version_id",
        "status", "created_by", "published_at")
     VALUES ($1, NULL, $2, $3, NULL, $4, 'published', 'e2e', now())`,
    [employeeId, name, `${name} 岗位`, versionId],
  );
  await exec(
    `INSERT INTO "employee_version"
       ("id", "employee_id", "version", "persona_prompt", "capability_set",
        "memory_policy", "trigger_config", "approval_policy", "changelog",
        "status", "published_at")
     VALUES ($1, $2, 1, $3, $4::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb,
             NULL, 'published', now())`,
    [versionId, employeeId, `人格：${name}`, JSON.stringify(["report.daily"])],
  );
  await exec(
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "principal_kind", "principal_ref",
        "capability_subset", "scope_json", "quota", "device_binding",
        "expiry_at", "status", "granted_by", "granted_at", "revoked_at",
        "created_at", "updated_at")
     VALUES ($1, $2, $3, 'user', NULL, $4::jsonb, '{}'::jsonb, $5::jsonb,
             '[]'::jsonb, NULL, 'active', 'e2e', now(), NULL, now(), now())`,
    [
      grantId,
      employeeId,
      USER,
      JSON.stringify(["report.daily"]),
      JSON.stringify(quota),
    ],
  );
  return { employeeId, versionId, grantId };
}

/** 响应体以 params 承载 AppError 载荷；detail 兜底以防 filter 后续改形。 */
function expectQuotaRejected(
  res: any,
  employeeId: string,
  expected: {
    rule: string;
    used: number;
    limit: number;
    resetsAt: string | null;
  },
): void {
  expect(res.status).toBe(429);
  expect(res.body.errorCode).toBe("EMPLOYEE_QUOTA_EXCEEDED");
  expect(res.body.params ?? res.body.detail).toMatchObject({
    employeeId,
    layer: "grant",
    rule: expected.rule,
    used: expected.used,
    limit: expected.limit,
    resetsAt: expected.resetsAt,
  });
}

function expectQuotaAudit(
  callsBefore: number,
  employeeId: string,
  expected: { rule: string; used: number; limit: number },
): void {
  expect(auditLog.log).toHaveBeenCalledTimes(callsBefore + 1);
  const calls = auditLog.log.mock.calls as unknown as any[][];
  expect(calls[callsBefore][0]).toMatchObject({
    action: "employee.session.start",
    resource: "employee",
    resourceId: employeeId,
    detail: {
      action: "employee.session.start",
      result: "quota_exceeded",
      rule: expected.rule,
      used: expected.used,
      limit: expected.limit,
    },
  });
}

beforeAll(async () => {
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `本 spec 只允许连 *_test 库（实际 ${DB.database}）：它会建 schema、造夹具并跑 DDL。`,
    );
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
  await qr.query(
    `INSERT INTO "users" ("id", "username") VALUES ($1, 'quota-user')`,
    [USER],
  );
  // 启动会话 step ⑥ 要求 effective 的能力 key 有 capabilities 行。
  await exec(
    `INSERT INTO "capabilities" ("id", "key", "kind", "label", "manifest", "enabled", "createdBy")
     VALUES ($1, 'report.daily', 'skill', '日报生成', '{}'::jsonb, true, 'e2e')`,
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
      ]),
    ],
    controllers: [EmployeeDeskController],
    providers: [
      EmployeeThreadService,
      EmployeeGrantService,
      EmployeeDeskService,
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

afterEach(() => {
  auditLog.log.mockClear();
  fakeStream.sendMessageAndResume.mockClear();
  fakeSessions.create.mockClear();
  fakeSessions.finish.mockClear();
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

describe("员工配额治理 v1（真实 PG · grant.quota 强制）", () => {
  it("Q1 dailyRuns=1：首场落真行；第二场 429 + resetsAt + 零新增 + 审计 quota_exceeded", async () => {
    const { employeeId } = await seedQuotaEmployee("quota-daily1", {
      dailyRuns: 1,
    });
    const sessionsBefore = await countSessionsForEmployee(employeeId);
    const threadsBefore = await countUserThreads(employeeId);
    const first = await postSession(employeeId, { prompt: "配额首场" }).expect(
      201,
    );
    expect(first.body.sessionId).toBeTruthy();
    expect(first.body.threadId).toBeTruthy();
    expect(await countSessionsForEmployee(employeeId)).toBe(sessionsBefore + 1);
    expect(await countUserThreads(employeeId)).toBe(threadsBefore + 1);

    const desk = await getDesk().expect(200);
    const row = (desk.body.data as Array<Record<string, any>>).find(
      (item) => item.employeeId === employeeId,
    );
    expect(row?.remainingDailyRuns).toBe(0);

    const createsBefore = fakeSessions.create.mock.calls.length;
    const now = new Date();
    const denied = await postSession(employeeId, { prompt: "配额第二场" });
    // 行级副作用先断言：闸门被短路时这里先红，直接证明第二场 session/thread 真被建。
    expect(await countSessionsForEmployee(employeeId)).toBe(sessionsBefore + 1);
    expect(await countUserThreads(employeeId)).toBe(threadsBefore + 1);
    expect(fakeSessions.create).toHaveBeenCalledTimes(createsBefore);

    const resetsAt = nextUtcMidnight(now).toISOString();
    expectQuotaRejected(denied, employeeId, {
      rule: "dailyRuns",
      used: 1,
      limit: 1,
      resetsAt,
    });
    expect(resetsAt).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
    expect(
      nextUtcMidnight(new Date("2026-12-10T15:07:39.000Z")).toISOString(),
    ).toBe("2026-12-11T00:00:00.000Z");
    expectQuotaAudit(1, employeeId, {
      rule: "dailyRuns",
      used: 1,
      limit: 1,
    });
  });

  it("Q2 dailyRuns=2 + monthlyRuns=1：第二次由 monthlyRuns 绑定（独立计量、取最小）", async () => {
    const { employeeId } = await seedQuotaEmployee("quota-multi", {
      dailyRuns: 2,
      monthlyRuns: 1,
    });
    const sessionsBefore = await countSessionsForEmployee(employeeId);
    const threadsBefore = await countUserThreads(employeeId);
    await postSession(employeeId, { prompt: "双规则首场" }).expect(201);
    expect(await countSessionsForEmployee(employeeId)).toBe(sessionsBefore + 1);
    expect(await countUserThreads(employeeId)).toBe(threadsBefore + 1);

    const createsBefore = fakeSessions.create.mock.calls.length;
    const denied = await postSession(employeeId, { prompt: "双规则第二场" });
    expect(await countSessionsForEmployee(employeeId)).toBe(sessionsBefore + 1);
    expect(await countUserThreads(employeeId)).toBe(threadsBefore + 1);
    expect(fakeSessions.create).toHaveBeenCalledTimes(createsBefore);

    // today=1/2 < last30Days=1/1：绑定 monthlyRuns，证明不是并成一个池。
    expectQuotaRejected(denied, employeeId, {
      rule: "monthlyRuns",
      used: 1,
      limit: 1,
      resetsAt: null,
    });
    expectQuotaAudit(1, employeeId, {
      rule: "monthlyRuns",
      used: 1,
      limit: 1,
    });
  });

  it("Q3 quota={}：连续两场均 201（空配置兼容回归，行为逐字不变）", async () => {
    const { employeeId } = await seedQuotaEmployee("quota-empty", {});
    const sessionsBefore = await countSessionsForEmployee(employeeId);
    const threadsBefore = await countUserThreads(employeeId);
    await postSession(employeeId, { prompt: "不限首场" }).expect(201);
    await postSession(employeeId, { prompt: "不限第二场" }).expect(201);

    expect(await countSessionsForEmployee(employeeId)).toBe(sessionsBefore + 2);
    expect(await countUserThreads(employeeId)).toBe(threadsBefore + 2);
    expect(auditLog.log).toHaveBeenCalledTimes(2);
    const calls = auditLog.log.mock.calls as unknown as any[][];
    for (const call of calls) {
      expect(call[0].detail.result).toBeUndefined();
      expect(call[0].detail.sessionId).toBeTruthy();
    }

    const desk = await getDesk().expect(200);
    const row = (desk.body.data as Array<Record<string, any>>).find(
      (item) => item.employeeId === employeeId,
    );
    expect(row?.remainingDailyRuns).toBeNull();
  });

  it("Q4 maxActive=1：非终态线程占槽被拒；置 closed 后放行", async () => {
    const { employeeId } = await seedQuotaEmployee("quota-active", {
      maxActive: 1,
    });
    const first = await postSession(employeeId, { prompt: "并发首场" }).expect(
      201,
    );
    const threadId = first.body.threadId as string;
    expect(threadId).toBeTruthy();
    const sessionsBefore = await countSessionsForEmployee(employeeId);
    const threadsBefore = await countUserThreads(employeeId);

    const createsBefore = fakeSessions.create.mock.calls.length;
    const denied = await postSession(employeeId, { prompt: "并发第二场" });
    expect(await countSessionsForEmployee(employeeId)).toBe(sessionsBefore);
    expect(await countUserThreads(employeeId)).toBe(threadsBefore);
    expect(fakeSessions.create).toHaveBeenCalledTimes(createsBefore);
    expectQuotaRejected(denied, employeeId, {
      rule: "maxActive",
      used: 1,
      limit: 1,
      resetsAt: null,
    });
    expectQuotaAudit(1, employeeId, {
      rule: "maxActive",
      used: 1,
      limit: 1,
    });

    // 夹具支持真实终态迁移：closed 必须带 closed_at（chk_thread_closed_ts）。
    await exec(
      `UPDATE "agent_thread" SET "status" = 'closed', "closed_at" = now() WHERE "id" = $1`,
      [threadId],
    );
    const afterClose = await postSession(employeeId, {
      prompt: "并发终态后放行",
    }).expect(201);
    expect(afterClose.body.sessionId).toBeTruthy();
    expect(await countSessionsForEmployee(employeeId)).toBe(sessionsBefore + 1);
    expect(await countUserThreads(employeeId)).toBe(threadsBefore + 1);
  });
});
