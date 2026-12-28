/**
 * P1.5 会话归档 · 真 PG 进程内集成验收（AGENTS §4.4 第 3 级）。
 *
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP（supertest）；
 * 只把 JWT 主体注入换成 x-test-user/x-test-role 头。断言一律落到
 * `employee_session_archive` 真实行数与索引，不只看 HTTP 码。
 *
 * 隔离：独立 schema `session_archive_<runId>`；结束 DROP SCHEMA … CASCADE。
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
import { CreateEmployeeSessionArchive1790000000241 } from "../../../../migrations/1790000000241-CreateEmployeeSessionArchive";
import { AgentSession } from "../../../agent/entities/agent-session.entity";
import { AgentThread } from "../../entities/agent-thread.entity";
import { Employee } from "../../entities/employee.entity";
import { EmployeeVersion } from "../../entities/employee-version.entity";
import { SessionArchiveController } from "../session-archive.controller";
import { EmployeeSessionArchive } from "../entities/employee-session-archive.entity";
import { SessionArchiveService } from "../session-archive.service";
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

const SCHEMA = `session_archive_${randomUUID().slice(0, 8)}`;
const USERS = [301, 302, 303];
const BASE = "/api/employee-session-archives";

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      role: String(req.headers["x-test-role"] ?? "user"),
    };
    return true;
  },
};

/** 与 quota-layers 真 PG spec 同款 bootstrap：241 追加在最后。 */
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
  new CreateEmployeeSessionArchive1790000000241(),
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

async function seedEmployee(name: string, userId: number) {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    `INSERT INTO "employee" ("id","project_id","name","title","current_version_id",
       "status","created_by","published_at")
     VALUES ($1,NULL,$2,$3,$4,'published','e2e',now())`,
    [employeeId, name, `${name} 岗位`, versionId],
  );
  await exec(
    `INSERT INTO "employee_version" ("id","employee_id","version","persona_prompt",
       "capability_set","memory_policy","trigger_config","approval_policy","status")
     VALUES ($1,$2,1,$3,'[]'::jsonb,'{}'::jsonb,'[]'::jsonb,'{}'::jsonb,'published')`,
    [versionId, employeeId, `人格：${name}`],
  );
  const cloneId = randomUUID();
  await exec(
    `INSERT INTO "employee_clone" ("id","employee_id","employee_version_id",
       "owner_user_id","status") VALUES ($1,$2,$3,$4,'active')`,
    [cloneId, employeeId, versionId, userId],
  );
  return { employeeId, versionId, cloneId };
}

/** 造一个「用户线程 + agent_sessions 标题」的归档目标。 */
async function seedThread(input: {
  employeeId: string;
  versionId: string;
  cloneId: string;
  userId: number;
  title: string;
  status?: string;
}) {
  const sessionId = randomUUID();
  const threadId = randomUUID();
  const createdAt = new Date("2026-12-14T02:03:04.000Z");
  await exec(
    `INSERT INTO "agent_sessions" ("id","kind","status","title","triggerSource",
       "createdBy","contextJson","scopeJson","budgetJson","createdAt")
     VALUES ($1,'employee','completed',$2,'user:' || $3, 'user:' || $3,
       '{}'::jsonb,'{}'::jsonb,'{}'::jsonb,$4)`,
    [sessionId, input.title, String(input.userId), createdAt],
  );
  await exec(
    `INSERT INTO "agent_thread" ("id","employee_id","user_id","employee_version_id",
       "clone_id","session_id","status","created_at","closed_at")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      threadId,
      input.employeeId,
      input.userId,
      input.versionId,
      input.cloneId,
      sessionId,
      input.status ?? "closed",
      createdAt,
      input.status === "active" ? null : createdAt,
    ],
  );
  return { threadId, sessionId, createdAt };
}

function post(body: Record<string, unknown>, userId = USERS[0], role = "user") {
  return request(app.getHttpServer())
    .post(BASE)
    .set("x-test-user", String(userId))
    .set("x-test-role", role)
    .send(body);
}

function list(
  query: Record<string, unknown>,
  userId = USERS[0],
  role = "user",
) {
  return request(app.getHttpServer())
    .get(BASE)
    .query(query)
    .set("x-test-user", String(userId))
    .set("x-test-role", role);
}

function read(id: string, userId = USERS[0], role = "user") {
  return request(app.getHttpServer())
    .get(`${BASE}/${id}`)
    .set("x-test-user", String(userId))
    .set("x-test-role", role);
}

function remove(id: string, userId = USERS[0], role = "user") {
  return request(app.getHttpServer())
    .delete(`${BASE}/${id}`)
    .set("x-test-user", String(userId))
    .set("x-test-role", role);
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
      `archive-u${id}`,
    ]);
  }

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
          EmployeeSessionArchive,
          AgentThread,
          Employee,
          EmployeeVersion,
          AgentSession,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature([
        EmployeeSessionArchive,
        AgentThread,
        Employee,
        AgentSession,
      ]),
    ],
    controllers: [SessionArchiveController],
    providers: [
      SessionArchiveService,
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

describe("会话归档（真实 PG · 真 Nest HTTP）", () => {
  it("迁移 241 up/down 幂等：重复 up 不报错，down 拆索引与表，再 up 完整重建", async () => {
    const migration = new CreateEmployeeSessionArchive1790000000241();
    await migration.up(qr);
    const exists = async () =>
      (await exec(`SELECT to_regclass('employee_session_archive') AS t`))[0]
        .t !== null;
    expect(await exists()).toBe(true);

    await migration.down(qr);
    await migration.down(qr);
    expect(await exists()).toBe(false);

    await migration.up(qr);
    await migration.up(qr);
    expect(await exists()).toBe(true);
    const indexes = (
      await exec(
        `SELECT indexname FROM pg_indexes
         WHERE schemaname = current_schema() AND tablename = 'employee_session_archive'
         ORDER BY indexname`,
      )
    ).map((r: { indexname: string }) => r.indexname);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "uq_employee_session_archive_thread",
        "idx_employee_session_archive_employee",
        "idx_employee_session_archive_user",
      ]),
    );
  });

  it("owner 归档成功：确定性摘要落库 = 员工名 + 状态 + 线程创建时间 + 会话标题", async () => {
    const { employeeId, versionId, cloneId } = await seedEmployee(
      "归档财务",
      USERS[0],
    );
    const { threadId, sessionId, createdAt } = await seedThread({
      employeeId,
      versionId,
      cloneId,
      userId: USERS[0],
      title: "月度报表核对",
    });

    const res = await post({ threadId });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      threadId,
      sessionId,
      employeeId,
      cloneId,
      userId: USERS[0],
    });
    expect(res.body.summary).toContain("归档财务");
    expect(res.body.summary).toContain("closed");
    expect(res.body.summary).toContain(createdAt.toISOString());
    expect(res.body.summary).toContain("月度报表核对");

    const rows = await exec(
      `SELECT * FROM "employee_session_archive" WHERE "thread_id" = $1`,
      [threadId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].summary).toBe(res.body.summary);
    // 同一线程重复归档 → 409，且真实行数不变。
    const dup = await post({ threadId });
    expect(dup.status).toBe(409);
    expect(dup.body.errorCode).toBe("EMPLOYEE_SESSION_ALREADY_ARCHIVED");
    expect(
      (
        await exec(`SELECT count(*)::int AS n FROM "employee_session_archive"`)
      )[0].n,
    ).toBe(1);
  });

  it("他人不可见：列表为空、详情 404、尝试归档他人线程也 404", async () => {
    const first = (
      await exec(
        `SELECT id, "thread_id" FROM "employee_session_archive" LIMIT 1`,
      )
    )[0];
    const otherList = await list({}, USERS[1]);
    expect(otherList.status).toBe(200);
    expect(otherList.body.data).toEqual([]);
    expect(otherList.body.total).toBe(0);

    const otherRead = await read(first.id, USERS[1]);
    expect(otherRead.status).toBe(404);
    expect(otherRead.body.errorCode).toBe("EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND");

    const otherPost = await post({ threadId: first.thread_id }, USERS[1]);
    expect(otherPost.status).toBe(404);
    expect(otherPost.body.errorCode).toBe("EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND");
  });

  it("ADMIN 读全量：普通用户只见自己；employeeId 过滤生效", async () => {
    const { employeeId, versionId, cloneId } = await seedEmployee(
      "他人员工",
      USERS[1],
    );
    const { threadId } = await seedThread({
      employeeId,
      versionId,
      cloneId,
      userId: USERS[1],
      title: "他人会话",
      status: "active",
    });
    const created = await post({ threadId }, USERS[1]);
    expect(created.status).toBe(201);

    const mine = await list({}, USERS[1]);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0].threadId).toBe(threadId);

    const all = await list({}, USERS[0], "admin");
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(2);
    expect(all.body.data.map((r: any) => r.threadId)).toEqual(
      expect.arrayContaining([threadId]),
    );

    const filtered = await list({ employeeId }, USERS[0], "admin");
    expect(filtered.body.total).toBe(1);
    expect(filtered.body.data[0].threadId).toBe(threadId);

    const adminRead = await read(created.body.id, USERS[0], "admin");
    expect(adminRead.status).toBe(200);
    expect(adminRead.body.threadId).toBe(threadId);
  });

  it("分页稳定：createdAt DESC + id DESC，跨页不重不漏", async () => {
    const { employeeId, versionId, cloneId } = await seedEmployee(
      "分页员工",
      USERS[0],
    );
    for (let i = 0; i < 3; i += 1) {
      const { threadId } = await seedThread({
        employeeId,
        versionId,
        cloneId,
        userId: USERS[0],
        title: `分页会话 ${i}`,
      });
      const res = await post({ threadId, summary: `人工摘要 ${i}` });
      expect(res.status).toBe(201);
    }

    const page1 = await list({ page: 1, pageSize: 2 });
    const page2 = await list({ page: 2, pageSize: 2 });
    const page3 = await list({ page: 3, pageSize: 2 });
    expect(page1.body.total).toBe(4);
    expect(page1.body.pageSize).toBe(2);
    expect(page1.body.data).toHaveLength(2);
    expect(page2.body.data).toHaveLength(2);
    expect(page3.body.data).toHaveLength(0);

    const ids = [...page1.body.data, ...page2.body.data].map((r: any) => r.id);
    expect(new Set(ids).size).toBe(4);
    const expected = (
      await exec(
        `SELECT "id" FROM "employee_session_archive" WHERE "user_id" = $1
         ORDER BY "created_at" DESC, "id" DESC`,
        [USERS[0]],
      )
    ).map((r: { id: string }) => r.id);
    expect(ids).toEqual(expected);
  });

  it("DTO 闸：summary 超过 4000 字被 400 拦截，非法 threadId 被 400 拦截", async () => {
    const long = await post({
      threadId: randomUUID(),
      summary: "x".repeat(4001),
    });
    expect(long.status).toBe(400);
    expect(long.body.errorCode).toBe("VALIDATION_FAILED");
    const badId = await post({ threadId: "bad-id" });
    expect(badId.status).toBe(400);
  });

  it("取消归档：本人 200 返回被删 DTO 且真实行消失；删除后可重新归档；重复删除 404", async () => {
    const { employeeId, versionId, cloneId } = await seedEmployee(
      "撤销归档员工",
      USERS[0],
    );
    const { threadId, sessionId } = await seedThread({
      employeeId,
      versionId,
      cloneId,
      userId: USERS[0],
      title: "可撤销归档会话",
    });
    const created = await post({ threadId, summary: "待撤销摘要" });
    expect(created.status).toBe(201);
    const archiveId = created.body.id;

    const before = (
      await exec(
        `SELECT count(*)::int AS n FROM "employee_session_archive" WHERE "thread_id" = $1`,
        [threadId],
      )
    )[0].n;
    expect(before).toBe(1);

    const removed = await remove(archiveId);
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({
      id: archiveId,
      employeeId,
      threadId,
      sessionId,
      userId: USERS[0],
      summary: "待撤销摘要",
    });
    expect(removed.body.archivedAt).toEqual(expect.any(String));

    // 真实行已删除；线程本体仍在（取消归档只删归档记录，不删会话/线程）。
    expect(
      (
        await exec(
          `SELECT count(*)::int AS n FROM "employee_session_archive" WHERE "id" = $1`,
          [archiveId],
        )
      )[0].n,
    ).toBe(0);
    expect(
      (
        await exec(
          `SELECT count(*)::int AS n FROM "agent_thread" WHERE "id" = $1`,
          [threadId],
        )
      )[0].n,
    ).toBe(1);

    // 列表里消失、详情 404。
    const mine = await list({ employeeId }, USERS[0]);
    expect(mine.body.total).toBe(0);
    expect(mine.body.data).toEqual([]);
    const gone = await read(archiveId);
    expect(gone.status).toBe(404);
    expect(gone.body.errorCode).toBe("EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND");

    // 重复删除 404（同码同形，不再影响行数）。
    const again = await remove(archiveId);
    expect(again.status).toBe(404);
    expect(again.body.errorCode).toBe("EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND");

    // 唯一索引随删除释放：同一线程可再次归档，新行 id 不同。
    const rearchived = await post({ threadId, summary: "重新归档摘要" });
    expect(rearchived.status).toBe(201);
    expect(rearchived.body.id).not.toBe(archiveId);
    expect(rearchived.body.threadId).toBe(threadId);
    expect(rearchived.body.summary).toBe("重新归档摘要");
    expect(
      (
        await exec(
          `SELECT count(*)::int AS n FROM "employee_session_archive" WHERE "thread_id" = $1`,
          [threadId],
        )
      )[0].n,
    ).toBe(1);
  });

  it("取消归档归属：他人 404（与不存在同形）且行保留；ADMIN 可删他人归档", async () => {
    const { employeeId, versionId, cloneId } = await seedEmployee(
      "归属校验员工",
      USERS[1],
    );
    const { threadId } = await seedThread({
      employeeId,
      versionId,
      cloneId,
      userId: USERS[1],
      title: "归属校验会话",
    });
    const created = await post({ threadId }, USERS[1]);
    expect(created.status).toBe(201);
    const archiveId = created.body.id;

    // 他人删除 → 404；不存在的 id → 同形 404（同 errorCode / status / params.archiveId 形态）。
    const missingId = randomUUID();
    const otherDel = await remove(archiveId, USERS[0]);
    const missingDel = await remove(missingId, USERS[0]);
    expect(otherDel.status).toBe(404);
    expect(missingDel.status).toBe(404);
    expect(otherDel.body.errorCode).toBe("EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND");
    expect(missingDel.body.errorCode).toBe(
      "EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND",
    );
    expect(otherDel.body.errorCode).toBe(missingDel.body.errorCode);
    expect(otherDel.body.params).toEqual({ archiveId });
    expect(missingDel.body.params).toEqual({ archiveId: missingId });

    // 行仍在，属主仍可见。
    const stillThere = await read(archiveId, USERS[1]);
    expect(stillThere.status).toBe(200);

    // ADMIN 可越过属主删除他人归档。
    const adminDel = await remove(archiveId, USERS[0], "admin");
    expect(adminDel.status).toBe(200);
    expect(adminDel.body.id).toBe(archiveId);
    expect(
      (
        await exec(
          `SELECT count(*)::int AS n FROM "employee_session_archive" WHERE "id" = $1`,
          [archiveId],
        )
      )[0].n,
    ).toBe(0);
  });

  it("取消归档路由闸：非法 UUID 400；未登录 401", async () => {
    const bad = await remove("bad-id");
    expect(bad.status).toBe(400);

    const anon = await request(app.getHttpServer()).delete(
      `${BASE}/${randomUUID()}`,
    );
    expect(anon.status).toBe(401);
  });
});
