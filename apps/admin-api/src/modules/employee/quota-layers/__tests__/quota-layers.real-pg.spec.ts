/**
 * Phase 2 三层配额 · 真 PG 进程内集成验收（AGENTS §4.4 第 3 级）。
 *
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP；只把会话仓储、
 * 事件流与审计替换为内存替身。断言一律落到 `agent_sessions` / `agent_thread`
 * 真实行数与审计替身 detail，不只看 HTTP 码。
 *
 * 隔离：独立 schema `quota_layer_<runId>`；结束 DROP SCHEMA … CASCADE。
 * 只允许连 `*_test` 库。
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

import { AddAgentRuntimeTables1790000000040 } from "../../../../migrations/1790000000040-AddAgentRuntimeTables";
import { AddAgentSessionCreatedBy1790000000078 } from "../../../../migrations/1790000000078-AddAgentSessionCreatedBy";
import { CreateCapabilities1790000000103 } from "../../../../migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../../../../migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../../../../migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../../../../migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../../../../migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../../../../migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../../../../migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../../../../migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../../../../migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../../../../migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../../../../migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../../../../migrations/1790000000231-AddEmployeeClone";
import { CreateEmployeeQuotaLayer1790000000239 } from "../../../../migrations/1790000000239-CreateEmployeeQuotaLayer";
import { Employee } from "../../entities/employee.entity";
import { EmployeeVersion } from "../../entities/employee-version.entity";
import { EmployeeGrant } from "../../entities/employee-grant.entity";
import { AgentThread } from "../../entities/agent-thread.entity";
import { Capability } from "../../../capability/entities/capability.entity";
import { EmployeeDeskController } from "../../employee-desk.controller";
import { EmployeeDeskService } from "../../employee-desk.service";
import { EmployeeThreadService } from "../../employee-thread.service";
import { EmployeeGrantService } from "../../employee-grant.service";
import { EmployeeQuotaLayer } from "../entities/employee-quota-layer.entity";
import { EmployeeQuotaLayerService } from "../quota-layers.service";
import { EmployeeQuotaLayerController } from "../employee-quota-layer.controller";
import { nextUtcMidnight } from "../../employee-quota.util";
import { AgentSessionService } from "../../../agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../../../agent/runtime/agent-event-stream.service";
import { AuditService } from "../../../audit/audit.service";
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
import { AddTaskExecutionsClaimAck1790000000367 } from "../../../../migrations/1790000000367-AddTaskExecutionsClaimAck";
import { AddExecutionDispatchOverride1790000000374 } from "../../../../migrations/1790000000374-AddExecutionDispatchOverride";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../../../../migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../../../../migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../../../../migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../../../../migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../../../../migrations/1790000000347-AddAgentSessionTitleMeta";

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
  const file = path.resolve(__dirname, "../../../../../../../.env");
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

const SCHEMA = `quota_layer_${randomUUID().slice(0, 8)}`;
const USERS = [101, 102, 103, 104, 105, 106, 201, 202, 203, 204];

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;
let quotaLayers: EmployeeQuotaLayerService;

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
  finish: jest.fn(async () => undefined),
};

const fakeStream = {
  sendMessageAndResume: jest.fn(async (sessionId: string) => ({ sessionId })),
};

const auditLog = { log: jest.fn(async () => undefined) };

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    const id = Number(rawId);
    req.user = {
      id,
      role: String(req.headers["x-test-role"] ?? "user"),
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

function countSessionsForEmployee(employeeId: string): Promise<number> {
  return countRows("agent_sessions", `"contextJson"->>'employeeId' = $1`, [
    employeeId,
  ]);
}

function countThreadsForEmployeeUser(
  employeeId: string,
  userId: number,
): Promise<number> {
  return countRows(
    "agent_thread",
    `"employee_id" = $1 AND "user_id" = $2 AND "principal_kind" = 'user'`,
    [employeeId, userId],
  );
}

function postSession(
  employeeId: string,
  body: Record<string, unknown>,
  userId = USERS[0],
) {
  return request(app.getHttpServer())
    .post(`/api/employee-desk/${employeeId}/sessions`)
    .set("x-test-user", String(userId))
    .send(body);
}

async function seedEmployee(
  name: string,
  quota: Record<string, unknown> = {},
  userId = USERS[0],
): Promise<{ employeeId: string }> {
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
      userId,
      JSON.stringify(["report.daily"]),
      JSON.stringify(quota),
    ],
  );
  return { employeeId };
}

async function seedNode(
  ownerUserId: number,
  profile: "personal" | "shared" = "personal",
): Promise<string> {
  const nodeId = randomUUID();
  await exec(
    `INSERT INTO "node"
       ("id", "device_fingerprint", "machine_token_hash", "owner_user_id",
        "capability_profile", "asset_ownership", "status", "resource_limits")
     VALUES ($1, $2, $3, $4, $5, 'personal', 'online', '{}'::jsonb)`,
    [
      nodeId,
      `fp-${nodeId}`,
      "hash",
      profile === "personal" ? ownerUserId : null,
      profile,
    ],
  );
  return nodeId;
}

function expectRejected(
  res: any,
  employeeId: string,
  expected: {
    layer: string;
    rule: string;
    used: number;
    limit: number;
    resetsAt: string | null;
  },
): void {
  expect(res.status).toBe(429);
  expect(res.body.errorCode).toBe("EMPLOYEE_QUOTA_EXCEEDED");
  expect(res.body.params).toMatchObject({
    employeeId,
    ...expected,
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
  for (const id of USERS) {
    await qr.query(`INSERT INTO "users" ("id", "username") VALUES ($1, $2)`, [
      id,
      `layer-u${id}`,
    ]);
  }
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
    controllers: [EmployeeDeskController, EmployeeQuotaLayerController],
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

  quotaLayers = moduleRef.get(EmployeeQuotaLayerService);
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

describe("Phase 2 三层配额（真实 PG · 真 Nest HTTP）", () => {
  it("ADMIN API：PUT 合并 / null 清除 / GET 回读 / DELETE / 400 / 404 / 403", async () => {
    const scopeId = String(USERS[0]);
    const base = "/api/employee-quota-layers";
    const put = (
      body: Record<string, unknown>,
      role = "admin",
      target = scopeId,
    ) =>
      request(app.getHttpServer())
        .put(`${base}/user/${target}`)
        .set("x-test-user", String(USERS[0]))
        .set("x-test-role", role)
        .send(body);
    const list = (role = "admin") =>
      request(app.getHttpServer())
        .get(base)
        .query({ scope: "user", scopeId })
        .set("x-test-user", String(USERS[0]))
        .set("x-test-role", role);
    const readRules = async () =>
      (
        await exec(
          `SELECT "rules" FROM "employee_quota_layer"
          WHERE "scope" = 'user' AND "scope_id" = $1`,
          [scopeId],
        )
      )[0].rules;

    await put({ dailyRuns: 2, monthlyRuns: 20 }).expect(200);
    expect(await readRules()).toEqual({ dailyRuns: 2, monthlyRuns: 20 });

    await put({ monthlyRuns: null, maxActive: 2 }).expect(200);
    expect(await readRules()).toEqual({ dailyRuns: 2, maxActive: 2 });

    const invalid = await put({ dailyRuns: 0 });
    expect(invalid.status).toBe(400);
    expect(invalid.body.errorCode).toBe("EMPLOYEE_QUOTA_LAYER_INVALID");

    const missing = await put({ dailyRuns: 1 }, "admin", "999999");
    expect(missing.status).toBe(404);
    expect(missing.body.errorCode).toBe(
      "EMPLOYEE_QUOTA_LAYER_TARGET_NOT_FOUND",
    );

    expect((await list("user")).status).toBe(403);

    await request(app.getHttpServer())
      .delete(`${base}/user/${scopeId}`)
      .set("x-test-user", String(USERS[0]))
      .set("x-test-role", "admin")
      .expect(204);
    const gone = await request(app.getHttpServer())
      .delete(`${base}/user/${scopeId}`)
      .set("x-test-user", String(USERS[0]))
      .set("x-test-role", "admin");
    expect(gone.status).toBe(404);
    expect(gone.body.errorCode).toBe("EMPLOYEE_QUOTA_LAYER_NOT_FOUND");
  });

  it("user 层 dailyRuns=1：第二次 429 layer=user，零新增 session/thread", async () => {
    const userId = USERS[1];
    const { employeeId } = await seedEmployee("layer-user-daily", {}, userId);
    await quotaLayers.upsert("user", String(userId), { dailyRuns: 1 });

    const sessionsBefore = await countSessionsForEmployee(employeeId);
    const threadsBefore = await countThreadsForEmployeeUser(employeeId, userId);
    await postSession(employeeId, { prompt: "首场" }, userId).expect(201);
    expect(await countSessionsForEmployee(employeeId)).toBe(sessionsBefore + 1);
    expect(await countThreadsForEmployeeUser(employeeId, userId)).toBe(
      threadsBefore + 1,
    );

    const now = new Date();
    const denied = await postSession(employeeId, { prompt: "第二场" }, userId);
    expect(await countSessionsForEmployee(employeeId)).toBe(sessionsBefore + 1);
    expect(await countThreadsForEmployeeUser(employeeId, userId)).toBe(
      threadsBefore + 1,
    );
    expectRejected(denied, employeeId, {
      layer: "user",
      rule: "dailyRuns",
      used: 1,
      limit: 1,
      resetsAt: nextUtcMidnight(now).toISOString(),
    });
    expect(auditLog.log).toHaveBeenCalledTimes(2);
    const auditCalls = auditLog.log.mock.calls as unknown as any[][];
    expect(auditCalls[1][0].detail).toMatchObject({
      action: "employee.session.start",
      result: "quota_exceeded",
      layer: "user",
      rule: "dailyRuns",
      used: 1,
      limit: 1,
    });
  });

  it("employee 层 dailyRuns=2 + user 层 3：第 3 次 429 layer=employee", async () => {
    const userId = USERS[2];
    const { employeeId } = await seedEmployee(
      "layer-employee-daily",
      {},
      userId,
    );
    await quotaLayers.upsert("user", String(userId), { dailyRuns: 3 });
    await quotaLayers.upsert("employee", employeeId, { dailyRuns: 2 });

    await postSession(employeeId, { prompt: "第1场" }, userId).expect(201);
    await postSession(employeeId, { prompt: "第2场" }, userId).expect(201);
    const denied = await postSession(employeeId, { prompt: "第3场" }, userId);
    expectRejected(denied, employeeId, {
      layer: "employee",
      rule: "dailyRuns",
      used: 2,
      limit: 2,
      resetsAt: nextUtcMidnight(new Date()).toISOString(),
    });
  });

  it("node 层 dailyRuns=1：带合法 nodeId 第二次 layer=node；错 node/他人 node 403", async () => {
    const userId = USERS[3];
    const { employeeId } = await seedEmployee("layer-node-daily", {}, userId);
    const nodeId = await seedNode(userId);
    const otherNodeId = await seedNode(USERS[4]);
    const sharedNodeId = await seedNode(USERS[4], "shared");
    await quotaLayers.upsert("node", nodeId, { dailyRuns: 1 });

    await postSession(
      employeeId,
      { prompt: "节点首场", nodeId },
      userId,
    ).expect(201);
    const denied = await postSession(
      employeeId,
      { prompt: "节点第二场", nodeId },
      userId,
    );
    expectRejected(denied, employeeId, {
      layer: "node",
      rule: "dailyRuns",
      used: 1,
      limit: 1,
      resetsAt: nextUtcMidnight(new Date()).toISOString(),
    });

    const wrong = await postSession(
      employeeId,
      { prompt: "错节点", nodeId: randomUUID() },
      userId,
    );
    expect(wrong.status).toBe(403);
    expect(wrong.body.errorCode).toBe("EMPLOYEE_QUOTA_NODE_DENIED");

    for (const node of [otherNodeId, sharedNodeId]) {
      const res = await postSession(
        employeeId,
        { prompt: "越权节点", nodeId: node },
        userId,
      );
      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe("EMPLOYEE_QUOTA_NODE_DENIED");
    }
  });

  it("无任何配额层：连续两场 201（旧行为）；旧 grant quota 仍生效", async () => {
    const userId = USERS[5];
    const openEmployee = await seedEmployee("layer-empty", {}, userId);
    await postSession(
      openEmployee.employeeId,
      { prompt: "不限1" },
      userId,
    ).expect(201);
    await postSession(
      openEmployee.employeeId,
      { prompt: "不限2" },
      userId,
    ).expect(201);

    const grantEmployee = await seedEmployee(
      "layer-grant",
      { dailyRuns: 1 },
      userId,
    );
    await postSession(
      grantEmployee.employeeId,
      { prompt: "grant 首场" },
      userId,
    ).expect(201);
    const denied = await postSession(
      grantEmployee.employeeId,
      { prompt: "grant 第二场" },
      userId,
    );
    expectRejected(denied, grantEmployee.employeeId, {
      layer: "grant",
      rule: "dailyRuns",
      used: 1,
      limit: 1,
      resetsAt: nextUtcMidnight(new Date()).toISOString(),
    });
  });

  it("并发：同用户 10 并发 + user 层 dailyRuns=3 ⇒ 恰好 3 成功 / 7 个 429", async () => {
    const { employeeId } = await seedEmployee("layer-concurrent");
    const userId = USERS[0];
    await quotaLayers.upsert("user", String(userId), { dailyRuns: 3 });

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        postSession(employeeId, { prompt: `并发-${index}` }, userId),
      ),
    );
    const statuses = results.map((res) => res.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(3);
    expect(statuses.filter((status) => status === 429)).toHaveLength(7);
    expect(await countSessionsForEmployee(employeeId)).toBe(3);
    expect(await countThreadsForEmployeeUser(employeeId, userId)).toBe(3);
    for (const res of results.filter((item) => item.status === 429)) {
      expect(res.body.errorCode).toBe("EMPLOYEE_QUOTA_EXCEEDED");
      expect(res.body.params.layer).toBe("user");
    }
  });

  it("不同用户/员工 4 并发（pool max=4）：不超时、不 500", async () => {
    const pairs = await Promise.all(
      [6, 7, 8, 9].map(async (index) => {
        const userId = USERS[index];
        const { employeeId } = await seedEmployee(
          `layer-distinct-${index}`,
          {},
          userId,
        );
        await quotaLayers.upsert("user", String(userId), { dailyRuns: 2 });
        return { employeeId, userId };
      }),
    );
    const results = await Promise.all(
      pairs.map(({ employeeId, userId }) =>
        postSession(employeeId, { prompt: "不同 key 并发" }, userId),
      ),
    );
    expect(results.map((res) => res.status)).toEqual([201, 201, 201, 201]);
    for (const res of results) expect(res.body.sessionId).toBeTruthy();
  });
});
