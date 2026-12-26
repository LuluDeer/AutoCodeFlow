/**
 * P1 S1 · 分身与隔离 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP；仅会话仓储 /
 * 事件流为内存替身，审计走真 `audit_logs` 表）。
 *
 * 验收任务书 §4.4：
 *  - 张三 / 李四 / 王五各开一次会话 → `employee_clone` 三行、`agent_thread.clone_id`
 *    三行互异且与 owners 一一对应；
 *  - 张三的私人记忆不出现在李四检索结果（同一关键词、不同值）；
 *  - 暂停张三分身后，张三开会话 403 `EMPLOYEE_CLONE_INACTIVE`，李四不受影响；
 *  - 审计行（`audit_logs.detail`）含 `cloneId` 与 `humanOwner`，`principal` 仍是原用户；
 *  - 自主权「只能更紧」在真 PG 落库/拒绝；
 *  - 迁移 231 的 `employee_clone` / `agent_thread.clone_id` / `audit_action` 四列真实存在。
 *
 * ## 隔离手段
 *
 * 与既有真 PG 夹具一致：建独立 schema `clone_<runId>`，所有连接以
 * `search_path=<schema>,public` 打头；业务表跑真实迁移 209/211/212/213/215/217/231，
 * 前置 users / agent_sessions / capabilities / audit_logs 按最小列集建表。结束
 * `DROP SCHEMA … CASCADE`。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-clone-isolation.real-pg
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

import { AddEmployeeTables1790000000209 } from "../../../migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../../../migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../../../migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../../../migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../../../migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../../../migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../../../migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../../../migrations/1790000000231-AddEmployeeClone";
import { CreateCapabilities1790000000103 } from "../../../migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../../../migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../../../migrations/1790000000107-AddCapabilityAttestation";

import { Employee } from "../entities/employee.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { AgentThread } from "../entities/agent-thread.entity";
import { EmployeeClone } from "../entities/employee-clone.entity";
import { Capability } from "../../capability/entities/capability.entity";
import { Memory } from "../../memory/entities/memory.entity";
import { AuditLog } from "../../audit/entities/audit-log.entity";
import { EmployeeDeskController } from "../employee-desk.controller";
import { EmployeeCloneController } from "../employee-clone.controller";
import { EmployeeDeskService } from "../employee-desk.service";
import { EmployeeCloneService } from "../employee-clone.service";
import { EmployeeThreadService } from "../employee-thread.service";
import { MemoryService } from "../../memory/memory.service";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../../agent/runtime/agent-event-stream.service";
import { AuditService } from "../../audit/audit.service";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";
import { CreateCapabilityVersions1790000000253 } from "../../../migrations/1790000000253-CreateCapabilityVersions";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../../../migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddAuditLogHashChain1790000000379 } from "../../../migrations/1790000000379-AddAuditLogHashChain";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../../../migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../../../migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../../../migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../../../migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../../../migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../../../migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../../../migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../../../migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../../../migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../../../migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../../../migrations/1790000000347-AddAgentSessionTitleMeta";

jest.setTimeout(180_000);

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}

const FILE_ENV = readRootEnv();

/** DB_PASSWORD：单测 setupFiles 会注入夹具 "test-db-password"，真 PG 必须用 .env。 */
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
  database:
    process.env.E2E_DB_DATABASE ??
    process.env.DB_DATABASE ??
    FILE_ENV.DB_DATABASE ??
    "autoflow_test",
};

/** 与仓内真 PG 夹具同门控：无 DB_HOST 自动 skip（普通 npm test 不连库）。 */
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `clone_${RUN}`;

/** 张三 / 李四 / 王五；admin 仅用于 ADMIN 接口。 */
const USER = { zhang: 101, li: 102, wang: 103, admin: 100 } as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;
let memoryService: MemoryService;

/** 会话仓储替身：create/finish 写真 agent_sessions 行；不接 LLM / 队列。 */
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
  sendMessageAndResume: jest.fn(async (sessionId: string) => ({
    sessionId,
    status: "pending",
    stepSeq: 1,
    action: "queued",
  })),
};

/** 测试用认证桩：x-test-user 给用户 id，x-test-role 给角色。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    const id = Number(rawId);
    req.user = {
      id,
      username: `clone-u${id}`,
      email: `clone-u${id}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "user"),
      isActive: true,
    };
    return true;
  },
};

const migrations = [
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
  new AddCapabilityContentHash1790000000248(),
  new CreateCapabilityVersions1790000000253(),
  new AddUserDepartmentAndCostSnapshots1790000000378(),
  new AddAuditLogHashChain1790000000379(),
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
];

/** 夹具 id（beforeAll 回填）。 */
const ids = {
  employee: "",
  version: "",
};

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

function asUser(
  userId: number,
  req: request.Test,
  role = "user",
): request.Test {
  return req.set("x-test-user", String(userId)).set("x-test-role", role);
}

function postSession(
  userId: number,
  employeeId: string,
  prompt: string,
): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer())
      .post(`/api/employee-desk/${employeeId}/sessions`)
      .send({ prompt }),
  );
}

async function seedEmployee(): Promise<{
  employeeId: string;
  versionId: string;
}> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id", "project_id", "name", "title", "avatar", "current_version_id",
        "status", "created_by", "published_at")
     VALUES ($1, NULL, $2, $3, NULL, $4, 'published', 'e2e', now())`,
    [employeeId, "clone-财务小美", "财务", versionId],
  );
  await exec(
    `INSERT INTO "employee_version"
       ("id", "employee_id", "version", "persona_prompt", "capability_set",
        "memory_policy", "trigger_config", "approval_policy", "changelog",
        "status", "published_at")
     VALUES ($1, $2, 1, '你是财务助手', '["report.daily"]'::jsonb, '{}'::jsonb,
             '[]'::jsonb,
             '{"tiers":[{"action":"notify.send","tier":"red"},{"action":"report.read","tier":"green"}]}'::jsonb,
             NULL, 'published', now())`,
    [versionId, employeeId],
  );
  return { employeeId, versionId };
}

async function seedGrant(employeeId: string, userId: number): Promise<string> {
  const grantId = randomUUID();
  await exec(
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "principal_kind", "principal_ref",
        "capability_subset", "scope_json", "quota", "device_binding",
        "expiry_at", "status", "granted_by", "granted_at", "revoked_at",
        "created_at", "updated_at")
     VALUES ($1, $2, $3, 'user', NULL, '["report.daily"]'::jsonb, '{}'::jsonb,
             '{}'::jsonb, '[]'::jsonb, NULL, 'active', 'e2e', now(), NULL,
             now(), now())`,
    [grantId, employeeId, userId],
  );
  return grantId;
}

async function seedCapability(key: string, label: string): Promise<void> {
  await exec(
    `INSERT INTO "capabilities"
       ("id", "key", "kind", "label", "manifest", "enabled", "createdBy")
     VALUES ($1, $2, 'skill', $3, '{}'::jsonb, true, 'e2e')`,
    [randomUUID(), key, label],
  );
}

async function rebuildAuditLogTable(): Promise<void> {
  // AuditLog 实体列（camelCase）；只建本 spec 消费的最小完整列集。
  await qr.query(`
    CREATE TABLE IF NOT EXISTS "audit_logs" (
      "id" serial PRIMARY KEY,
      "userId" int NULL,
      "username" varchar NULL,
      "action" varchar NOT NULL,
      "resource" varchar NULL,
      "resourceId" varchar NULL,
      "detail" jsonb NULL,
      "ip" varchar NULL,
      "result" varchar NOT NULL DEFAULT 'success',
      "createdAt" timestamp NOT NULL DEFAULT now()
    )
  `);
}

beforeAll(async () => {
  if (!HAS_DB) return;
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
  // 前置表：只作 FK 目标 / 假仓储写真行。
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL, "email" varchar(128) NULL)`,
  );
  await qr.query(`
    CREATE TABLE "agent_sessions" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "kind" varchar(32) NULL,
      "status" varchar(16) NULL,
      "title" varchar(256) NULL,
      "triggerSource" varchar(32) NULL,
      "createdBy" varchar(64) NULL,
      "contextJson" jsonb NULL,
      "scopeJson" jsonb NULL,
      "budgetJson" jsonb NULL,
      "errorMessage" text NULL
    )
  `);
  await rebuildAuditLogTable();

  for (const migration of migrations) {
    await migration.up(qr);
  }
  // 迁移 231 幂等：重复 up 不应报错。
  await new AddEmployeeClone1790000000231().up(qr);

  await qr.query(
    `INSERT INTO "users" ("id", "username", "email") VALUES
       ($1, 'clone-admin', 'admin@autoflow.local'),
       ($2, 'clone-zhang', 'zhang@autoflow.local'),
       ($3, 'clone-li', 'li@autoflow.local'),
       ($4, 'clone-wang', 'wang@autoflow.local')`,
    [USER.admin, USER.zhang, USER.li, USER.wang],
  );
  await seedCapability("report.daily", "日报生成");

  const employee = await seedEmployee();
  ids.employee = employee.employeeId;
  ids.version = employee.versionId;
  await seedGrant(ids.employee, USER.zhang);
  await seedGrant(ids.employee, USER.li);
  await seedGrant(ids.employee, USER.wang);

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
          EmployeeClone,
          Capability,
          Memory,
          AuditLog,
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
        EmployeeClone,
        Capability,
        Memory,
        AuditLog,
      ]),
    ],
    controllers: [EmployeeDeskController, EmployeeCloneController],
    providers: [
      EmployeeThreadService,
      EmployeeDeskService,
      EmployeeCloneService,
      MemoryService,
      { provide: AgentSessionService, useValue: fakeSessions },
      { provide: AgentEventStreamService, useValue: fakeStream },
      AuditService,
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
  memoryService = moduleRef.get(MemoryService);
});

afterEach(() => {
  fakeStream.sendMessageAndResume.mockClear();
  fakeSessions.create.mockClear();
  fakeSessions.finish.mockClear();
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

describeWithPg(
  "P1 S1 分身与隔离（真实 PG · 独立 schema · 真 Nest HTTP）",
  () => {
    let zhangCloneId = "";
    let liCloneId = "";
    let wangCloneId = "";

    it("三用户各开会话 → employee_clone 三行、agent_thread.clone_id 三行互异且与 owner 一致", async () => {
      const zhang = await postSession(
        USER.zhang,
        ids.employee,
        "张三的会话",
      ).expect(201);
      const li = await postSession(USER.li, ids.employee, "李四的会话").expect(
        201,
      );
      const wang = await postSession(
        USER.wang,
        ids.employee,
        "王五的会话",
      ).expect(201);
      expect(zhang.body.threadId).toBeTruthy();
      expect(li.body.threadId).toBeTruthy();
      expect(wang.body.threadId).toBeTruthy();

      const clones = (await exec(
        `SELECT "id", "owner_user_id", "employee_version_id", "status", "grant_id"
         FROM "employee_clone" WHERE "employee_id" = $1 ORDER BY "owner_user_id"`,
        [ids.employee],
      )) as any[];
      expect(clones).toHaveLength(3);
      expect(clones.map((row) => row.owner_user_id)).toEqual([
        USER.zhang,
        USER.li,
        USER.wang,
      ]);
      expect(clones.every((row) => row.status === "active")).toBe(true);
      expect(
        clones.every((row) => row.employee_version_id === ids.version),
      ).toBe(true);
      expect(clones.every((row) => row.grant_id !== null)).toBe(true);
      zhangCloneId = clones[0].id;
      liCloneId = clones[1].id;
      wangCloneId = clones[2].id;
      expect(new Set([zhangCloneId, liCloneId, wangCloneId]).size).toBe(3);

      const threads = (await exec(
        `SELECT "id", "user_id", "clone_id" FROM "agent_thread"
        WHERE "employee_id" = $1 ORDER BY "user_id"`,
        [ids.employee],
      )) as any[];
      expect(threads).toHaveLength(3);
      expect(threads.map((row) => row.user_id)).toEqual([
        USER.zhang,
        USER.li,
        USER.wang,
      ]);
      expect(threads.map((row) => row.clone_id)).toEqual([
        zhangCloneId,
        liCloneId,
        wangCloneId,
      ]);
      expect(new Set(threads.map((row) => row.clone_id)).size).toBe(3);
    });

    it("GET /employees/:id/clones 返回三个分身及 owner 身份；POST 幂等返回现有行", async () => {
      const list = await asUser(
        USER.admin,
        request(app.getHttpServer()).get(
          `/api/employees/${ids.employee}/clones`,
        ),
        "admin",
      ).expect(200);
      expect(list.body).toHaveLength(3);
      expect(list.body.map((row: any) => row.ownerUserId).sort()).toEqual(
        [USER.zhang, USER.li, USER.wang].sort(),
      );
      const zhangRow = list.body.find(
        (row: any) => row.ownerUserId === USER.zhang,
      );
      expect(zhangRow.ownerUsername).toBe("clone-zhang");
      expect(zhangRow.ownerEmail).toBe("zhang@autoflow.local");

      const created = await asUser(
        USER.admin,
        request(app.getHttpServer())
          .post(`/api/employees/${ids.employee}/clones`)
          .send({ userId: USER.zhang }),
        "admin",
      ).expect(201);
      expect(created.body.id).toBe(zhangCloneId);
      const countRows = (await exec(
        `SELECT count(*)::int AS n FROM "employee_clone" WHERE "employee_id" = $1`,
        [ids.employee],
      )) as { n: number }[];
      expect(countRows[0].n).toBe(3);
    });

    it("私有记忆 A/B 不交叉：同一关键词、不同值只召回自己的行", async () => {
      const memA = await memoryService.rememberPrivate({
        employeeId: ids.employee,
        ownerUserId: USER.zhang,
        content: "客户预算 = 100 万",
      });
      const memB = await memoryService.rememberPrivate({
        employeeId: ids.employee,
        ownerUserId: USER.li,
        content: "客户预算 = 200 万",
      });
      expect(memA.id).not.toBe(memB.id);

      const zhangResult = await memoryService.searchPrivate(
        ids.employee,
        USER.zhang,
        "客户预算",
      );
      expect(zhangResult.data.map((row) => row.content)).toEqual([
        "客户预算 = 100 万",
      ]);
      expect(zhangResult.data.map((row) => row.id)).not.toContain(memB.id);

      const liResult = await memoryService.searchPrivate(
        ids.employee,
        USER.li,
        "客户预算",
      );
      expect(liResult.data.map((row) => row.content)).toEqual([
        "客户预算 = 200 万",
      ]);
      expect(liResult.data.map((row) => row.id)).not.toContain(memA.id);

      const wangResult = await memoryService.searchPrivate(
        ids.employee,
        USER.wang,
        "客户预算",
      );
      expect(wangResult.data).toEqual([]);
    });

    it("暂停张三的分身：张三 403 EMPLOYEE_CLONE_INACTIVE，李四照常 201，王五 unaffected", async () => {
      const paused = await asUser(
        USER.admin,
        request(app.getHttpServer()).post(
          `/api/employee-clones/${zhangCloneId}/pause`,
        ),
        "admin",
      ).expect(200);
      expect(paused.body.status).toBe("paused");

      const beforeZhangSessions = (await exec(
        `SELECT count(*)::int AS n FROM "agent_sessions"
        WHERE "contextJson"->>'employeeId' = $1 AND "createdBy" = $2`,
        [ids.employee, `user:${USER.zhang}`],
      )) as { n: number }[];

      const blocked = await postSession(
        USER.zhang,
        ids.employee,
        "暂停后还能开吗",
      ).expect(403);
      expect(blocked.body.errorCode).toBe("EMPLOYEE_CLONE_INACTIVE");
      expect(blocked.body.message).toContain("paused");

      const afterZhangSessions = (await exec(
        `SELECT count(*)::int AS n FROM "agent_sessions"
        WHERE "contextJson"->>'employeeId' = $1 AND "createdBy" = $2`,
        [ids.employee, `user:${USER.zhang}`],
      )) as { n: number }[];
      expect(afterZhangSessions[0].n).toBe(beforeZhangSessions[0].n);

      await postSession(USER.li, ids.employee, "李四不受影响").expect(201);
      await postSession(USER.wang, ids.employee, "王五不受影响").expect(201);

      const statuses = (await exec(
        `SELECT "owner_user_id", "status" FROM "employee_clone"
        WHERE "employee_id" = $1 ORDER BY "owner_user_id"`,
        [ids.employee],
      )) as any[];
      expect(statuses).toEqual([
        { owner_user_id: USER.zhang, status: "paused" },
        { owner_user_id: USER.li, status: "active" },
        { owner_user_id: USER.wang, status: "active" },
      ]);
    });

    it("自主权：放宽 → 400 EMPLOYEE_CLONE_AUTONOMY_INVALID；收紧/持平 → 200 且落库", async () => {
      const loosen = await asUser(
        USER.admin,
        request(app.getHttpServer())
          .patch(`/api/employee-clones/${liCloneId}/autonomy`)
          .send({ rules: [{ action: "notify.send", tier: "green" }] }),
        "admin",
      ).expect(400);
      expect(loosen.body.errorCode).toBe("EMPLOYEE_CLONE_AUTONOMY_INVALID");

      const unknown = await asUser(
        USER.admin,
        request(app.getHttpServer())
          .patch(`/api/employee-clones/${liCloneId}/autonomy`)
          .send({ rules: [{ action: "refund.issue", tier: "red" }] }),
        "admin",
      ).expect(400);
      expect(unknown.body.errorCode).toBe("EMPLOYEE_CLONE_AUTONOMY_INVALID");

      const ok = await asUser(
        USER.admin,
        request(app.getHttpServer())
          .patch(`/api/employee-clones/${liCloneId}/autonomy`)
          .send({
            rules: [
              { action: "notify.send", tier: "red" },
              { action: "report.read", tier: "green" },
            ],
          }),
        "admin",
      ).expect(200);
      expect(ok.body.autonomyPolicy).toEqual({
        version: 1,
        rules: [
          { action: "notify.send", tier: "red" },
          { action: "report.read", tier: "green" },
        ],
      });

      const rows = (await exec(
        `SELECT "autonomy_policy" FROM "employee_clone" WHERE "id" = $1`,
        [liCloneId],
      )) as any[];
      expect(rows[0].autonomy_policy).toEqual({
        version: 1,
        rules: [
          { action: "notify.send", tier: "red" },
          { action: "report.read", tier: "green" },
        ],
      });
    });

    it("审计行含 cloneId / humanOwner，principal 仍是原用户；audit_action 四列真实存在", async () => {
      const auditRows = (await exec(
        `SELECT "detail" FROM "audit_logs"
        WHERE "action" = 'employee.session.start' AND "resourceId" = $1
        ORDER BY "id" ASC`,
        [ids.employee],
      )) as any[];
      expect(auditRows.length).toBeGreaterThanOrEqual(3);
      const zhangAudit = auditRows.find(
        (row) => row.detail?.humanOwner === USER.zhang,
      );
      expect(zhangAudit).toBeTruthy();
      expect(zhangAudit.detail.cloneId).toBe(zhangCloneId);
      expect(zhangAudit.detail.humanOwner).toBe(USER.zhang);
      expect(zhangAudit.detail.principal).toBe(`user:${USER.zhang}`);

      const columns = (await exec(
        `SELECT "column_name" FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'audit_action'`,
        [SCHEMA],
      )) as { column_name: string }[];
      const names = columns.map((row) => row.column_name);
      expect(names).toEqual(
        expect.arrayContaining([
          "clone_id",
          "brain_version",
          "manager_employee_id",
          "human_owner",
        ]),
      );
    });

    it("迁移 231 down 可重复执行：employee_clone 表与 agent_thread.clone_id / audit_action 四列全部回收", async () => {
      await new AddEmployeeClone1790000000231().down(qr);
      await new AddEmployeeClone1790000000231().down(qr);

      const table = (await exec(`SELECT to_regclass($1) AS "reg"`, [
        `${SCHEMA}.employee_clone`,
      ])) as { reg: string | null }[];
      expect(table[0].reg).toBeNull();

      const cloneColumn = (await exec(
        `SELECT 1 FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'agent_thread' AND column_name = 'clone_id'`,
        [SCHEMA],
      )) as unknown[];
      expect(cloneColumn).toHaveLength(0);

      const auditColumns = (await exec(
        `SELECT "column_name" FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'audit_action'
          AND "column_name" IN ('clone_id', 'brain_version', 'manager_employee_id', 'human_owner')`,
        [SCHEMA],
      )) as unknown[];
      expect(auditColumns).toHaveLength(0);
    });
  },
);
