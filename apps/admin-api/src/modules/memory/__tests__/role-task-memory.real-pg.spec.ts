/**
 * Phase 2 · role / task 两域记忆——**真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 被测对象：MemoryController / MemoryService 的 4 个新端点 + 真实迁移
 * 209/211/212/215/217/260 落出的 employee / employee_grant / agent_thread / memory 表。
 *
 * ## 隔离手段
 * `autoflow_test` 是全仓 e2e 共用库；本 spec 建独立 schema `r2mem_<runId>`，
 * 连接以 `search_path=<schema>` 打头，结束时 DROP SCHEMA CASCADE。
 *
 * ## 断言口径
 * 不只断言 HTTP 状态——逐条对**数据库行**断言 scope / owner / thread / ttl，
 * 并验证过期行「API 不可见但 DB 仍在」、越权写「零落库」。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import request from "supertest";

import { AddEmployeeTables1790000000209 } from "../../../migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../../../migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../../../migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../../../migrations/1790000000212-CreateAuditAction";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../../../migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../../../migrations/1790000000217-AddThreadSystemPrincipal";
import { AddMemoryEpisodeKind1790000000260 } from "../../../migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../../../migrations/1790000000288-AddMemoryImportanceAndStatus";
import { Memory } from "../../../modules/memory/entities/memory.entity";
import { MemoryModule } from "../../../modules/memory/memory.module";
import { MemoryEpisodeListener } from "../../../modules/memory/episode.listener";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { WriteGuardEnforcementInterceptor } from "../../../common/guards/write-guard-enforcement.interceptor";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";

jest.setTimeout(180_000);

// 默认 jest 的 setup-env-file.ts 会注入**假** DB_PASSWORD（"test-db-password"，
// 只为让 ConfigModule 的 Joi 校验通过）。真 PG spec 必须自己读仓库根 .env，
// 否则在本机直接 `npm test` 时会用假密码连库而误报。
const envFile = path.resolve(__dirname, "../../../../../../.env");
const fileEnv = fs.existsSync(envFile)
  ? dotenv.parse(fs.readFileSync(envFile))
  : {};

function dbValue(key: string): string | undefined {
  const fromProcess = process.env[key];
  const fromFile = fileEnv[key];
  if (key === "DB_PASSWORD" && fromProcess === "test-db-password") {
    return fromFile; // 忽略夹具假值，使用真实 .env。
  }
  return fromProcess ?? fromFile;
}

function dbHost(): string {
  const host = dbValue("DB_HOST");
  return !host || host === "postgres" || host === "localhost"
    ? "127.0.0.1"
    : host;
}

const DB = {
  host: dbHost(),
  port: Number(dbValue("DB_PORT") ?? 5432),
  username: dbValue("DB_USERNAME") ?? "autoflow",
  password: dbValue("DB_PASSWORD") ?? "",
  database:
    process.env.E2E_DB_DATABASE ?? process.env.DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `r2mem_${RUN}`;
/** 1=ADMIN，2=A，3=B。 */
const USER = { admin: 1, a: 2, b: 3 } as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const raw = req.headers["x-test-user"];
    if (!raw) throw new UnauthorizedException();
    const id = Number(raw);
    req.user = {
      id,
      username: `r2-u${id}`,
      email: `r2-u${id}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "user"),
      isActive: true,
    };
    return true;
  },
};

function asUser(
  userId: number,
  req: request.Test,
  isAdmin = false,
): request.Test {
  return req
    .set("x-test-user", String(userId))
    .set("x-test-role", isAdmin ? "admin" : "user");
}

function listRole(
  employeeId: string,
  userId: number,
  query = "",
  isAdmin = false,
): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer()).get(
      `/api/employees/${employeeId}/memories/role${query}`,
    ),
    isAdmin,
  );
}

function createRole(
  employeeId: string,
  userId: number,
  body: Record<string, unknown>,
  isAdmin = false,
): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/memories/role`)
      .send(body),
    isAdmin,
  );
}

function listTask(
  employeeId: string,
  userId: number,
  query = "",
): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer()).get(
      `/api/employees/${employeeId}/memories/task${query}`,
    ),
  );
}

function createTask(
  employeeId: string,
  userId: number,
  body: Record<string, unknown>,
): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/memories/task`)
      .send(body),
  );
}

function createPrivate(
  employeeId: string,
  userId: number,
  body: Record<string, unknown>,
): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/memories`)
      .send(body),
  );
}

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

async function seedEmployee(name: string): Promise<string> {
  const rows = (await qr.query(
    `INSERT INTO "employee" ("name", "status") VALUES ($1, 'published') RETURNING "id"`,
    [name],
  )) as { id: string }[];
  const employeeId = rows[0].id;
  await qr.query(
    `INSERT INTO "employee_version" ("employee_id", "version", "capability_set", "status")
     VALUES ($1, 1, '[]'::jsonb, 'published')`,
    [employeeId],
  );
  await qr.query(
    `UPDATE "employee" SET "current_version_id" =
       (SELECT "id" FROM "employee_version" WHERE "employee_id" = $1 AND "version" = 1)
     WHERE "id" = $1`,
    [employeeId],
  );
  return employeeId;
}

async function seedGrant(employeeId: string, userId: number): Promise<void> {
  await qr.query(
    `INSERT INTO "employee_grant" ("employee_id", "user_id", "principal_kind", "status")
     VALUES ($1, $2, 'user', 'active')`,
    [employeeId, userId],
  );
}

async function seedThread(
  employeeId: string,
  userId: number,
  principalKind: "user" | "system" = "user",
): Promise<string> {
  const rows = (await qr.query(
    `INSERT INTO "agent_thread"
       ("employee_id", "user_id", "employee_version_id", "principal_kind", "status")
     VALUES ($1, $2, (SELECT "id" FROM "employee_version" WHERE "employee_id" = $1 ORDER BY "version" DESC LIMIT 1),
             $3, 'active')
     RETURNING "id"`,
    [employeeId, principalKind === "user" ? userId : null, principalKind],
  )) as { id: string }[];
  return rows[0].id;
}

async function countRows(employeeId: string, scope?: string): Promise<number> {
  const rows = (await exec(
    `SELECT count(*)::int AS n FROM "memory"
      WHERE "employee_id" = $1 ${scope ? 'AND "scope" = $2' : ""}`,
    scope ? [employeeId, scope] : [employeeId],
  )) as { n: number }[];
  return rows[0].n;
}

beforeAll(async () => {
  // 允许面：e2e 共用库 *_test 与本批 r40 隔离草稿库 autoflow_r40_<letter>；
  // 主开发库 autoflow / autoflow_r40 不在允许面内。
  const allowedDb = /(?:_test$|^autoflow_r40_[a-z]$)/;
  if (!allowedDb.test(DB.database)) {
    throw new Error(
      `本 spec 只允许连 *_test / autoflow_r40_* 草稿库（实际 ${DB.database}）`,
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
    extra: { max: 2, options: `-c search_path=${SCHEMA}` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}"`);

  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await new AddEmployeeTables1790000000209().up(qr);
  await new AddEmployeeManagerGrade1790000000235().up(qr);
  await new AddDigitalEmployeePhase1Tables1790000000211().up(qr);
  await new CreateAuditAction1790000000212().up(qr);
  // principal_kind 判别列：grant 在 215、thread 在 217，本服务两处都查。
  await new AddEmployeeGrantSystemPrincipal1790000000215().up(qr);
  await new AddThreadSystemPrincipal1790000000217().up(qr);
  // R40-S3：memory 的 kind/outcome/source_type/source_id/tags/updated_at 列。
  await new AddMemoryEpisodeKind1790000000260().up(qr);
  // W4-8：importance / status / supersededById 治理列与索引。
  await new AddMemoryImportanceAndStatus1790000000288().up(qr);

  await qr.query(
    `INSERT INTO "users" ("id", "username")
     VALUES (1,'r2-admin'),(2,'r2-a'),(3,'r2-b')`,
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
        entities: [Memory],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA}` },
      }),
      MemoryModule,
    ],
    providers: [
      // 顺序必须与 AppModule 一致：JWT 先解析 req.user，RolesGuard 再读 role。
      // 只靠 .overrideGuard(JwtAuthGuard) 会让全局 RolesGuard 先执行而误 403。
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
      { provide: APP_INTERCEPTOR, useClass: WriteGuardEnforcementInterceptor },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    // standalone 装配不带 DomainEventModule；本 spec 不触发工作项终态事件，
    // 把挂总线的 listener 覆写为空实现，绕开其 DomainEventBus 依赖。
    .overrideProvider(MemoryEpisodeListener)
    .useValue({ onModuleInit(): void {} })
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
    if (admin?.isInitialized)
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describe("role 域：ADMIN 写 / 授权读 / 未授权拒绝", () => {
  it("① ADMIN 写 public/internal → 201 + DB 三列 NULL；sensitive 400；非 ADMIN 403；零脏行", async () => {
    const employeeId = await seedEmployee("r2-role-write");

    const pub = await createRole(
      employeeId,
      USER.admin,
      { content: "  岗位公开知识  ", sensitivity: "public" },
      true,
    ).expect(201);
    await createRole(
      employeeId,
      USER.admin,
      { content: "岗位内部知识", sensitivity: "internal" },
      true,
    ).expect(201);

    expect(pub.body).toMatchObject({
      employeeId,
      scope: "role",
      content: "岗位公开知识",
      sensitivity: "public",
    });
    const rows = (await exec(
      `SELECT "employee_id", "scope", "owner_user_id", "team_id", "thread_id", "ttl_at"
         FROM "memory" WHERE "id" = $1`,
      [pub.body.id],
    )) as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].scope).toBe("role");
    expect(rows[0].owner_user_id).toBeNull();
    expect(rows[0].team_id).toBeNull();
    expect(rows[0].thread_id).toBeNull();
    expect(rows[0].ttl_at).toBeNull();

    const bad = await createRole(
      employeeId,
      USER.admin,
      { content: "x", sensitivity: "sensitive" },
      true,
    ).expect(400);
    expect(bad.body.errorCode).toBe("VALIDATION_FAILED");
    await createRole(employeeId, USER.a, {
      content: "普通用户越权写",
      sensitivity: "public",
    }).expect(403);
    expect(await countRows(employeeId, "role")).toBe(2);
  });

  it("② 有 grant 用户读 200；ADMIN 可读；无 grant 用户 403 EMPLOYEE_GRANT_MISSING", async () => {
    const employeeId = await seedEmployee("r2-role-read");
    await seedGrant(employeeId, USER.a);
    await createRole(
      employeeId,
      USER.admin,
      { content: "共享岗位知识", sensitivity: "internal" },
      true,
    ).expect(201);

    const aList = await listRole(employeeId, USER.a).expect(200);
    expect(aList.body).toMatchObject({ total: 1 });
    expect(aList.body.data[0].scope).toBe("role");

    const qList = await listRole(
      employeeId,
      USER.a,
      "?q=" + encodeURIComponent("岗位"),
    ).expect(200);
    expect(qList.body.total).toBe(1);

    const adminList = await listRole(employeeId, USER.admin, "", true).expect(
      200,
    );
    expect(adminList.body.total).toBe(1);

    const denied = await listRole(employeeId, USER.b).expect(403);
    expect(denied.body.errorCode).toBe("EMPLOYEE_GRANT_MISSING");
  });
});

describe("task 域：TTL 可见性 / 线程隔离 / 越权写零落库", () => {
  it("③ A 本人线程写 TTL=2s：立即可见；2.2s 后列表/搜索不可见，DB 行仍在", async () => {
    const employeeId = await seedEmployee("r2-task-ttl");
    await seedGrant(employeeId, USER.a);
    const threadId = await seedThread(employeeId, USER.a);

    const created = await createTask(employeeId, USER.a, {
      threadId,
      content: "短暂任务记忆",
      sensitivity: "internal",
      ttlSeconds: 2,
    }).expect(201);
    expect(created.body).toMatchObject({
      employeeId,
      scope: "task",
      content: "短暂任务记忆",
    });
    expect(created.body.ttlAt).toBeTruthy();

    const dbRows = (await exec(
      `SELECT "scope", "owner_user_id", "team_id", "thread_id", "source_thread_id", "ttl_at"
         FROM "memory" WHERE "id" = $1`,
      [created.body.id],
    )) as any[];
    expect(dbRows).toHaveLength(1);
    expect(dbRows[0].scope).toBe("task");
    expect(dbRows[0].owner_user_id).toBeNull();
    expect(dbRows[0].team_id).toBeNull();
    expect(dbRows[0].thread_id).toBe(threadId);
    expect(dbRows[0].source_thread_id).toBe(threadId);
    expect(dbRows[0].ttl_at).toBeTruthy();

    const immediate = await listTask(employeeId, USER.a).expect(200);
    expect(immediate.body.total).toBe(1);
    const search = await listTask(
      employeeId,
      USER.a,
      "?q=" + encodeURIComponent("短暂"),
    ).expect(200);
    expect(search.body.total).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 2200));

    const expired = await listTask(employeeId, USER.a).expect(200);
    expect(expired.body).toMatchObject({ total: 0, data: [] });
    const expiredSearch = await listTask(
      employeeId,
      USER.a,
      "?q=" + encodeURIComponent("短暂"),
    ).expect(200);
    expect(expiredSearch.body.total).toBe(0);
    const stillThere = (await exec(
      `SELECT count(*)::int AS n FROM "memory" WHERE "id" = $1`,
      [created.body.id],
    )) as { n: number }[];
    expect(stillThere[0].n).toBe(1);
  });

  it("④ B 的线程记忆 A 不可见（列表/搜索/threadId 定向均 0）；朴素 SQL 反证先过滤后召回", async () => {
    const employeeId = await seedEmployee("r2-task-iso");
    await seedGrant(employeeId, USER.a);
    await seedGrant(employeeId, USER.b);
    const threadA = await seedThread(employeeId, USER.a);
    const threadB = await seedThread(employeeId, USER.b);

    await createTask(employeeId, USER.b, {
      threadId: threadB,
      content: "B 的机密任务记忆",
    }).expect(201);
    await createTask(employeeId, USER.a, {
      threadId: threadA,
      content: "A 的普通任务记忆",
    }).expect(201);

    const aList = await listTask(employeeId, USER.a).expect(200);
    expect(aList.body.total).toBe(1);
    expect(aList.body.data[0].content).toBe("A 的普通任务记忆");
    const aTargeted = await listTask(
      employeeId,
      USER.a,
      `?threadId=${threadB}`,
    ).expect(200);
    expect(aTargeted.body).toMatchObject({ total: 0, data: [] });
    const aSearch = await listTask(
      employeeId,
      USER.a,
      "?q=" + encodeURIComponent("机密"),
    ).expect(200);
    expect(aSearch.body.total).toBe(0);

    const bList = await listTask(employeeId, USER.b).expect(200);
    expect(bList.body.total).toBe(1);
    expect(bList.body.data[0].content).toBe("B 的机密任务记忆");

    // 反证：不带归属谓词的朴素 SQL 会召回 B 的行——API 0 条证明过滤在 SQL 层。
    const naive = (await exec(
      `SELECT count(*)::int AS n FROM "memory" m
        JOIN "agent_thread" t ON t."id" = m."thread_id"
       WHERE m."scope" = 'task' AND m."content" ILIKE '%' || $1 || '%'`,
      ["机密"],
    )) as { n: number }[];
    expect(naive[0].n).toBe(1);
  });

  it("⑤ 用他人 threadId 写 → 404 MEMORY_NOT_FOUND，零落库", async () => {
    const employeeId = await seedEmployee("r2-task-forbidden");
    await seedGrant(employeeId, USER.a);
    await seedGrant(employeeId, USER.b);
    await seedThread(employeeId, USER.a);
    const threadB = await seedThread(employeeId, USER.b);
    const before = await countRows(employeeId);

    const denied = await createTask(employeeId, USER.a, {
      threadId: threadB,
      content: "越权写入",
    }).expect(404);
    expect(denied.body.errorCode).toBe("MEMORY_NOT_FOUND");
    expect(await countRows(employeeId)).toBe(before);
  });

  it("⑥ 跨员工/系统主体线程写均 404；无 grant 用户写 403", async () => {
    const emp1 = await seedEmployee("r2-task-cross-1");
    const emp2 = await seedEmployee("r2-task-cross-2");
    await seedGrant(emp1, USER.a);
    const threadB = await seedThread(emp2, USER.a);
    const systemThread = await seedThread(emp1, USER.a, "system");

    await createTask(emp1, USER.a, {
      threadId: threadB,
      content: "跨员工",
    }).expect(404);
    await createTask(emp1, USER.a, {
      threadId: systemThread,
      content: "系统主体",
    }).expect(404);
    await createTask(emp1, USER.b, {
      threadId: await seedThread(emp1, USER.b),
      content: "无授权",
    }).expect(403);
    expect(await countRows(emp1)).toBe(0);
    expect(await countRows(emp2)).toBe(0);
  });

  it("⑦ 非法参数 400：ttlSeconds 越界 / sensitive 之外的枚举 / 超长正文", async () => {
    const employeeId = await seedEmployee("r2-task-invalid");
    await seedGrant(employeeId, USER.a);
    const threadId = await seedThread(employeeId, USER.a);

    for (const ttlSeconds of [0, 2592001]) {
      const res = await createTask(employeeId, USER.a, {
        threadId,
        content: "x",
        ttlSeconds,
      }).expect(400);
      expect(res.body.errorCode).toBe("VALIDATION_FAILED");
    }
    await createTask(employeeId, USER.a, {
      threadId,
      content: "x",
      sensitivity: "secret",
    }).expect(400);
    await createTask(employeeId, USER.a, {
      threadId,
      content: "x".repeat(4001),
    }).expect(400);
    expect(await countRows(employeeId)).toBe(0);
  });
});

describe("跨域不回归", () => {
  it("⑧ private / role / task 三域共存时互不串台，旧 private 写仍为 scope='private'", async () => {
    const employeeId = await seedEmployee("r2-cross-domain");
    await seedGrant(employeeId, USER.a);
    const threadId = await seedThread(employeeId, USER.a);

    const priv = await createPrivate(employeeId, USER.a, {
      content: "私人记忆",
    }).expect(201);
    await createRole(
      employeeId,
      USER.admin,
      { content: "岗位记忆", sensitivity: "internal" },
      true,
    ).expect(201);
    await createTask(employeeId, USER.a, {
      threadId,
      content: "任务记忆",
    }).expect(201);

    expect(priv.body.scope).toBe("private");
    expect(priv.body.ttlAt).toBeNull();

    const roleList = await listRole(employeeId, USER.a).expect(200);
    expect(roleList.body.total).toBe(1);
    expect(roleList.body.data.every((m: any) => m.scope === "role")).toBe(true);
    const taskList = await listTask(employeeId, USER.a).expect(200);
    expect(taskList.body.total).toBe(1);
    expect(taskList.body.data.every((m: any) => m.scope === "task")).toBe(true);

    const counts = (await exec(
      `SELECT "scope", count(*)::int AS n FROM "memory" WHERE "employee_id" = $1 GROUP BY "scope"`,
      [employeeId],
    )) as { scope: string; n: number }[];
    expect(Object.fromEntries(counts.map((r) => [r.scope, r.n]))).toEqual({
      private: 1,
      role: 1,
      task: 1,
    });
  });

  it("⑨ 未认证请求 401（JWT 仍是唯一入口）", async () => {
    const employeeId = await seedEmployee("r2-auth");
    await request(app.getHttpServer())
      .get(`/api/employees/${employeeId}/memories/role`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/memories/role`)
      .send({ content: "x", sensitivity: "public" })
      .expect(401);
    await request(app.getHttpServer())
      .get(`/api/employees/${employeeId}/memories/task`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/memories/task`)
      .send({ threadId: randomUUID(), content: "x" })
      .expect(401);
  });
});
