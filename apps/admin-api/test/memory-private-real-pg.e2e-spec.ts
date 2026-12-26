/**
 * R285-C · 私人记忆（private 域）—— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：
 * 真 PG + 真 Nest HTTP）。
 *
 * 被测对象：
 *  - `MemoryController` / `MemoryService`（`GET/POST /employees/:id/memories`、
 *    `DELETE /memories/:id`）；
 *  - 迁移 `1790000000209` / `1790000000211` / `1790000000212` 三张真实表结构
 *    （employee / memory / audit_action；本 spec 只消费 employee + memory）。
 *
 * ## 为什么必须真 PG
 *
 * 隔离断言（D-41）的核心是 **SQL 的 WHERE 谓词**：`employee_id` +
 * `owner_user_id` + `scope='private'` 必须同时出现在 SQL 层（先过滤后召回）。
 * 内存替身只能证明「我们想过滤」，证明不了 PG 实际执行了这些谓词；本 spec 在
 * 独立 schema 上跑真实迁移 + 真实 Nest HTTP，并逐条对**数据库行**断言。
 *
 * ## 隔离手段
 *
 * `autoflow_test` 是全仓 40+ 个 e2e 共用的库。本 spec 建独立 schema
 * `r285mem_<runId>`，连接以 `search_path=<schema>` 打头；前置表
 * （users / executors / agent_sessions）用最小列集只作 FK 目标，
 * `employee` / `memory` 直接跑真实迁移 209/211/212。结束时 `DROP SCHEMA … CASCADE`。
 *
 * ## 红队覆盖
 *
 *  ① A 写 B 读零结果；同员工不同用户隔离；同用户跨员工不可见；
 *  ② ADMIN 角色也只能看/删自己的（D-41：private 域「仅该 user」）；
 *  ③ search 的 SQL 谓词静态断言 + 「不带 owner 谓词的朴素 SQL 会多召回」反证；
 *  ④ LIKE 元字符（%/_）按字面量转义；
 *  ⑤ sensitivity 非法 / content 空/超长 / 调用方传 ownerUserId 一律 400；
 *  ⑥ delete 非本人 404（不泄露存在性），行保留；
 *  ⑦ 分页 + created_at DESC, id DESC 排序。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_INTERCEPTOR } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { Memory } from "../src/modules/memory/entities/memory.entity";
import { MemoryModule } from "../src/modules/memory/memory.module";
import { MemoryEpisodeListener } from "../src/modules/memory/episode.listener";
import { MEMORY_SEARCH_SQL } from "../src/modules/memory/memory.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { WriteGuardEnforcementInterceptor } from "../src/common/guards/write-guard-enforcement.interceptor";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../src/migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../src/migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../src/migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../src/migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../src/migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../src/migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../src/migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../src/migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../src/migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";

jest.setTimeout(180_000);

// ── 连接参数（与 R282/R283/R284 真 PG 夹具同口径：只取 4 个键）──────────────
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
const SCHEMA = `r285mem_${RUN}`;

/** 固定用户：1=ADMIN，2=A，3=B，4=C。 */
const USER = { admin: 1, a: 2, b: 3, c: 4 } as const;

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
      username: `r285-u${id}`,
      email: `r285-u${id}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "user"),
      isActive: true,
    };
    return true;
  },
};

/** 以某个用户身份发请求（userId 来自 JWT 桩，不来自 body/query）。 */
function asUser(userId: number, req: request.Test): request.Test {
  return req.set("x-test-user", String(userId));
}

function listMemories(
  employeeId: string,
  userId: number,
  query = "",
): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer()).get(
      `/api/employees/${employeeId}/memories${query}`,
    ),
  );
}

function createMemory(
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

function deleteMemory(memoryId: string, userId: number): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer()).delete(`/api/memories/${memoryId}`),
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
  return rows[0].id;
}

async function countRows(employeeId: string): Promise<number> {
  const rows = (await exec(
    `SELECT count(*)::int AS n FROM "memory" WHERE "employee_id" = $1`,
    [employeeId],
  )) as { n: number }[];
  return rows[0].n;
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
    extra: { max: 2, options: `-c search_path=${SCHEMA}` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}"`);

  // 前置表（只作 FK 目标，形状按真实主键）。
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

  await new AddUserDepartmentAndCostSnapshots1790000000378().up(qr);
  await new AddEmployeeAppointmentsAndLifecycle1790000000382().up(qr);
  await new AddMemoryEpisodeKind1790000000260().up(qr);
  await new AddMemoryImportanceAndStatus1790000000288().up(qr);
  await new AddMemoryPendingReviewStatus1790000000291().up(qr);
  await new AddMemoryVitality1790000000341().up(qr);
  await new AddAgentSessionAssignedToUser1790000000376().up(qr);
  await new AddAgentSessionAutoResumeCount1790000000074().up(qr);
  await new AddAgentContextFoldLedger1790000000086().up(qr);
  await new AddBacklogReenqueueCount1790000000099().up(qr);
  await new AddSubagentTimeoutAt1790000000337().up(qr);
  await new AddAgentSessionTitleMeta1790000000347().up(qr);
  await qr.query(
    `INSERT INTO "users" ("id", "username")
     VALUES (1,'r285-admin'),(2,'r285-a'),(3,'r285-b'),(4,'r285-c')`,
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
      { provide: APP_INTERCEPTOR, useClass: WriteGuardEnforcementInterceptor },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .overrideProvider(MemoryEpisodeListener)
    .useValue({ onModuleInit: jest.fn() })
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

describe("R285-C 私人记忆（真实 PG · 独立 schema · 真 Nest HTTP）", () => {
  it("① A 写 B 读零结果；落库 scope/owner/team/thread 全部符合 private 域约束", async () => {
    const employeeId = await seedEmployee("r285-mem-write");

    const res = await createMemory(employeeId, USER.a, {
      content: "  A 的私人记忆：客户偏好邮件  ",
      sensitivity: "sensitive",
    }).expect(201);

    expect(res.body).toMatchObject({
      employeeId,
      scope: "private",
      content: "A 的私人记忆：客户偏好邮件",
      sensitivity: "sensitive",
    });

    const rows = (await exec(
      `SELECT "employee_id", "scope", "owner_user_id", "team_id", "thread_id",
              "content", "sensitivity"
         FROM "memory" WHERE "id" = $1`,
      [res.body.id],
    )) as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].employee_id).toBe(employeeId);
    expect(rows[0].scope).toBe("private");
    expect(rows[0].owner_user_id).toBe(USER.a);
    expect(rows[0].team_id).toBeNull();
    expect(rows[0].thread_id).toBeNull();
    expect(rows[0].content).toBe("A 的私人记忆：客户偏好邮件");
    expect(rows[0].sensitivity).toBe("sensitive");

    // B（同员工、不同用户）读面零结果；ADMIN 也不是例外。
    const bList = await listMemories(employeeId, USER.b).expect(200);
    expect(bList.body).toMatchObject({ total: 0, data: [] });
    const adminList = await listMemories(employeeId, USER.admin).expect(200);
    expect(adminList.body).toMatchObject({ total: 0, data: [] });

    const aList = await listMemories(employeeId, USER.a).expect(200);
    expect(aList.body.total).toBe(1);
    expect(aList.body.data[0].id).toBe(res.body.id);
  });

  it("② 同员工不同用户隔离：A/B 各看各的；同用户跨员工不可见", async () => {
    const emp1 = await seedEmployee("r285-mem-iso-1");
    const emp2 = await seedEmployee("r285-mem-iso-2");

    const a1 = await createMemory(emp1, USER.a, { content: "A@emp1" }).expect(
      201,
    );
    await createMemory(emp1, USER.b, { content: "B@emp1" }).expect(201);
    const a2 = await createMemory(emp2, USER.a, { content: "A@emp2" }).expect(
      201,
    );

    const aOnEmp1 = await listMemories(emp1, USER.a).expect(200);
    expect(aOnEmp1.body.total).toBe(1);
    expect(aOnEmp1.body.data.map((m: any) => m.id)).toEqual([a1.body.id]);

    const bOnEmp1 = await listMemories(emp1, USER.b).expect(200);
    expect(bOnEmp1.body.total).toBe(1);
    expect(bOnEmp1.body.data[0].content).toBe("B@emp1");

    const aOnEmp2 = await listMemories(emp2, USER.a).expect(200);
    expect(aOnEmp2.body.total).toBe(1);
    expect(aOnEmp2.body.data[0].id).toBe(a2.body.id);

    const bOnEmp2 = await listMemories(emp2, USER.b).expect(200);
    expect(bOnEmp2.body.total).toBe(0);
  });

  it("③ search：SQL 谓词同时带 employee+owner；跨用户零结果；LIKE 元字符按字面量", async () => {
    // 红队静态断言：service 的搜索 SQL 必须同时携带三个隔离谓词。
    expect(MEMORY_SEARCH_SQL).toMatch(/"employee_id"\s*=\s*\$1/);
    expect(MEMORY_SEARCH_SQL).toMatch(/"owner_user_id"\s*=\s*\$2/);
    expect(MEMORY_SEARCH_SQL).toMatch(/"scope"\s*=\s*'private'/);

    const employeeId = await seedEmployee("r285-mem-search");
    await createMemory(employeeId, USER.a, {
      content: "客户报价 50% 折扣记录",
    }).expect(201);
    await createMemory(employeeId, USER.a, {
      content: "客户普通记录",
    }).expect(201);
    await createMemory(employeeId, USER.b, {
      content: "客户机密 B 记录",
    }).expect(201);

    const aSearch = await listMemories(
      employeeId,
      USER.a,
      `?q=${encodeURIComponent("客户")}`,
    ).expect(200);
    expect(aSearch.body.total).toBe(2);
    expect(aSearch.body.data.every((m: any) => !m.content.includes("B"))).toBe(
      true,
    );

    const bSearch = await listMemories(
      employeeId,
      USER.b,
      `?q=${encodeURIComponent("客户")}`,
    ).expect(200);
    expect(bSearch.body.total).toBe(1);
    expect(bSearch.body.data[0].content).toBe("客户机密 B 记录");

    const adminSearch = await listMemories(
      employeeId,
      USER.admin,
      `?q=${encodeURIComponent("客户")}`,
    ).expect(200);
    expect(adminSearch.body.total).toBe(0);

    // 反证：不带 owner 谓词的「先按员工召回」朴素 SQL 会召回全部 3 行——
    // API 结果被 owner 谓词限制为各自可见行，证明过滤发生在 SQL 而非内存。
    const naive = (await exec(
      `SELECT count(*)::int AS n FROM "memory"
        WHERE "employee_id" = $1 AND "scope" = 'private'
          AND "content" ILIKE '%' || $2 || '%'`,
      [employeeId, "客户"],
    )) as { n: number }[];
    expect(naive[0].n).toBe(3);
    expect(aSearch.body.total).toBe(2);
    expect(bSearch.body.total).toBe(1);

    // `_` 如果不转义会匹配任意单字符（命中全部行）；转义后字面量匹配 → 0。
    const underscore = await listMemories(
      employeeId,
      USER.a,
      `?q=${encodeURIComponent("_")}`,
    ).expect(200);
    expect(underscore.body.total).toBe(0);
    // `%` 只命中真正含字面量百分号的那条。
    const percent = await listMemories(
      employeeId,
      USER.a,
      `?q=${encodeURIComponent("%")}`,
    ).expect(200);
    expect(percent.body.total).toBe(1);
    expect(percent.body.data[0].content).toContain("50%");
  });

  it("④ sensitivity 非法 / content 空或超长 / 调用方传 ownerUserId → 400", async () => {
    const employeeId = await seedEmployee("r285-mem-invalid");

    const badSensitivity = await createMemory(employeeId, USER.a, {
      content: "x",
      sensitivity: "secret",
    }).expect(400);
    expect(badSensitivity.body.errorCode).toBe("VALIDATION_FAILED");

    await createMemory(employeeId, USER.a, { content: "   \n\t " }).expect(400);
    await createMemory(employeeId, USER.a, {
      content: "x".repeat(8001),
    }).expect(400);

    // 调用方不得传 ownerUserId：DTO 未声明 + forbidNonWhitelisted ⇒ 400。
    const ownerInjection = await createMemory(employeeId, USER.b, {
      content: "试图冒充 A 写入",
      ownerUserId: USER.a,
    }).expect(400);
    expect(ownerInjection.body.errorCode).toBe("VALIDATION_FAILED");

    expect(await countRows(employeeId)).toBe(0);

    // 边界值 8000 允许写入。
    await createMemory(employeeId, USER.a, {
      content: "x".repeat(8000),
    }).expect(201);
    expect(await countRows(employeeId)).toBe(1);
  });

  it("⑤ delete 非本人 404（不泄露存在性）且行保留；本人删除成功；重复删除 404", async () => {
    const employeeId = await seedEmployee("r285-mem-delete");
    const created = await createMemory(employeeId, USER.a, {
      content: "A 要删除的记忆",
    }).expect(201);
    const memoryId = created.body.id as string;

    // B 删除 A 的行 → 404 MEMORY_NOT_FOUND（不是 403，避免存在性预言机）。
    const bDelete = await deleteMemory(memoryId, USER.b).expect(404);
    expect(bDelete.body.errorCode).toBe("MEMORY_NOT_FOUND");
    expect(bDelete.body.message).toContain("不存在或无权访问");
    expect(await countRows(employeeId)).toBe(1);

    // ADMIN 也不是例外。
    const adminDelete = await deleteMemory(memoryId, USER.admin).expect(404);
    expect(adminDelete.body.errorCode).toBe("MEMORY_NOT_FOUND");
    expect(await countRows(employeeId)).toBe(1);

    // 本人删除成功（真行消失）。
    const okDelete = await deleteMemory(memoryId, USER.a).expect(200);
    expect(okDelete.body).toMatchObject({ id: memoryId, deleted: true });
    const remaining = (await exec(
      `SELECT count(*)::int AS n FROM "memory" WHERE "id" = $1`,
      [memoryId],
    )) as { n: number }[];
    expect(remaining[0].n).toBe(0);

    // 重复删除 → 404（同样不泄露曾经的归属）。
    await deleteMemory(memoryId, USER.a).expect(404);
  });

  it("⑥ employee 不存在 → POST 422 RELATED_RESOURCE_NOT_FOUND；GET 返回空列表（不泄露存在性）", async () => {
    const missing = randomUUID();
    const res = await createMemory(missing, USER.a, { content: "x" }).expect(
      422,
    );
    expect(res.body.errorCode).toBe("RELATED_RESOURCE_NOT_FOUND");

    const list = await listMemories(missing, USER.a).expect(200);
    expect(list.body).toMatchObject({ total: 0, data: [] });
  });

  it("⑦ 分页 + created_at DESC, id DESC 排序（B 同员工仍看不到）", async () => {
    const employeeId = await seedEmployee("r285-mem-page");
    const older = randomUUID();
    const middle = randomUUID();
    const newer = randomUUID();
    await exec(
      `INSERT INTO "memory" ("id","employee_id","scope","owner_user_id","content","sensitivity","created_at")
       VALUES ($1,$2,'private',$3,'older','internal','2026-01-01T00:00:00Z'),
              ($4,$2,'private',$3,'middle','internal','2026-01-02T00:00:00Z'),
              ($5,$2,'private',$3,'newer','internal','2026-01-03T00:00:00Z')`,
      [older, employeeId, USER.a, middle, newer],
    );

    const page1 = await listMemories(
      employeeId,
      USER.a,
      "?page=1&pageSize=2",
    ).expect(200);
    expect(page1.body).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(page1.body.data.map((m: any) => m.id)).toEqual([newer, middle]);

    const page2 = await listMemories(
      employeeId,
      USER.a,
      "?page=2&pageSize=2",
    ).expect(200);
    expect(page2.body.data.map((m: any) => m.id)).toEqual([older]);

    const bList = await listMemories(employeeId, USER.b).expect(200);
    expect(bList.body).toMatchObject({ total: 0, data: [] });
  });

  it("⑧ ADMIN 只能看/删自己：同员工下 admin 与 A 的记忆互不可见", async () => {
    const employeeId = await seedEmployee("r285-mem-admin");

    const aMemory = await createMemory(employeeId, USER.a, {
      content: "A 的私有记忆",
    }).expect(201);
    const adminMemory = await createMemory(employeeId, USER.admin, {
      content: "ADMIN 自己的私有记忆",
    }).expect(201);

    const adminList = await listMemories(employeeId, USER.admin).expect(200);
    expect(adminList.body.total).toBe(1);
    expect(adminList.body.data[0].id).toBe(adminMemory.body.id);

    const aList = await listMemories(employeeId, USER.a).expect(200);
    expect(aList.body.total).toBe(1);
    expect(aList.body.data[0].id).toBe(aMemory.body.id);

    // ADMIN 删 A 的记忆 → 404；删自己的 → 200。
    await deleteMemory(aMemory.body.id, USER.admin).expect(404);
    await deleteMemory(adminMemory.body.id, USER.admin).expect(200);
  });

  it("⑨ 未认证请求 401（JWT 是唯一入口，没有公开旁路）", async () => {
    const employeeId = await seedEmployee("r285-mem-auth");
    await request(app.getHttpServer())
      .get(`/api/employees/${employeeId}/memories`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/memories`)
      .send({ content: "x" })
      .expect(401);
    await request(app.getHttpServer())
      .delete(`/api/memories/${randomUUID()}`)
      .expect(401);
  });
});
