/**
 * R345-C · 员工记忆中心 v1 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：
 * 真 PG + 真 TypeORM + 真 Nest HTTP + 真 `AuditService` 写真 `audit_logs`）。
 *
 * 被测对象：
 *  - `MemoryController` / `MemoryService`（`GET/POST /employees/:id/memories`、
 *    `DELETE /memories/:id`）；
 *  - A 切片接入的真实审计写点：`employee.memory.create` / `employee.memory.delete`；
 *  - 迁移 `1790000000209` / `1790000000211` / `1790000000212`（employee / memory /
 *    audit_action）+ 真实列形状的 `audit_logs`（同 `1717473142678-InitialSchema`）。
 *
 * ## 为什么必须真 PG
 *
 * D-41 的隔离核心是 SQL WHERE 谓词 `(employee_id, owner_user_id, scope='private')`：
 * 内存替身只能证明「我们想过滤」，证明不了 PG 实际执行了这些谓词。本 spec 在
 * 独立 schema `memcen_<runId>` 上跑真实迁移 + 真实 Nest HTTP，并逐条对数据库行
 * 与 `audit_logs` 行断言。
 *
 * ## 隔离手段
 *
 * `autoflow_test` 是全仓 40+ 个 e2e 共用的库。本 spec 建独立 schema
 * `memcen_<runId>`，所有连接以 `search_path=<schema>` 打头；前置表
 * （users / executors / agent_sessions）用最小列集只作 FK 目标，结束时
 * `DROP SCHEMA … CASCADE`。只允许连 `*_test` 库。
 *
 * ## 覆盖（契约 §2.3 C1–C4）
 *
 *  C1 创建/列表/搜索隔离：%/_ 字面量、B 零可见、DB 行 owner/scope；
 *  C2 删除与越权：本人删除行消失、B 删 A 的 404 且行保留、删不存在 id 404；
 *  C3 真 audit_logs：create×2 / delete×1 detail 仅元数据、无 content/ownerUserId，
 *     B 的 404 不产审计；
 *  C4 分页 pageSize=1、pageSize 越界不 500、q>200 DTO 400。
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
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { AuditModule } from "../src/modules/audit/audit.module";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { AuditAction } from "../src/modules/employee/entities/audit-action.entity";
import { Memory } from "../src/modules/memory/entities/memory.entity";
import { MemoryModule } from "../src/modules/memory/memory.module";
import { MemoryEpisodeListener } from "../src/modules/memory/episode.listener";
import { MEMORY_LIST_SQL } from "../src/modules/memory/memory.service";
import { clampPageSize } from "../src/common/utils/pagination-bounds.util";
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

// ── 连接参数（与 memory-private / grant 系列真 PG 夹具同口径：只取 4 个键）────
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
const SCHEMA = `memcen_${RUN}`;

/** 固定用户：2=A，3=B（1 留给未使用的一致性口径）。 */
const USER = { a: 2, b: 3 } as const;
const USERNAME: Record<number, string> = { 2: "memcen-a", 3: "memcen-b" };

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
      username: USERNAME[id] ?? `memcen-u${id}`,
      email: `memcen-u${id}@autoflow.local`,
      role: "user",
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

interface AuditRow {
  id: number;
  userId: number | null;
  username: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, unknown>;
  result: string;
}

async function readAudits(
  action: string,
  resourceId: string,
): Promise<AuditRow[]> {
  return (await exec(
    `SELECT "id", "userId", "username", "action", "resource", "resourceId",
            "detail", "result"
       FROM "audit_logs"
      WHERE "action" = $1 AND "resourceId" = $2
      ORDER BY "id"`,
    [action, resourceId],
  )) as AuditRow[];
}

/** 审计是 best-effort：最多等 3s，避免事件循环时序造成假红。 */
async function waitForAudits(
  action: string,
  resourceId: string,
  count: number,
): Promise<AuditRow[]> {
  const deadline = Date.now() + 3_000;
  let rows = await readAudits(action, resourceId);
  while (rows.length < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    rows = await readAudits(action, resourceId);
  }
  return rows;
}

/** 负断言前给潜在异步写点一个小窗口（404 路径本就不应产生任何审计）。 */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 150));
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
  await new AddEmployeeClone1790000000231().up(qr);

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
  // 真 audit_logs 表（列形状逐字来自 1717473142678-InitialSchema，同 quota/batch spec）。
  await qr.query(`
    CREATE TABLE "audit_logs" (
      "id"         SERIAL PRIMARY KEY,
      "userId"     INTEGER,
      "username"   VARCHAR,
      "action"     VARCHAR NOT NULL,
      "resource"   VARCHAR,
      "resourceId" VARCHAR,
      "detail"     JSONB,
      "ip"         VARCHAR,
      "result"     VARCHAR NOT NULL DEFAULT 'success',
      "prevHash"   VARCHAR(64) NULL,
      "rowHash"    VARCHAR(64) NULL,
      "createdAt"  TIMESTAMP NOT NULL DEFAULT now()
    )
  `);

  await qr.query(
    `INSERT INTO "users" ("id", "username")
     VALUES ($1, 'memcen-a'), ($2, 'memcen-b')`,
    [USER.a, USER.b],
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
        entities: [Memory, AuditLog, AuditAction],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA}` },
      }),
      // AuditModule 是 @Global()：standalone TestingModule 必须显式 import 一次，
      // MemoryService 的 @Optional() AuditService 才会拿到真实例（而非 null）。
      AuditModule,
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

describe("R345-C 员工记忆中心（真实 PG · 独立 schema · 真 Nest HTTP · 真 AuditService）", () => {
  it("C1 创建/列表/搜索：A 两条可见、%/_ 字面量、B 同员工零可见、DB owner/scope 正确", async () => {
    const employeeId = await seedEmployee("memcen-c1-create");
    const percentContent = "客户返点 50% 已确认";
    const underscoreContent = "客户编号 A_100 的偏好";

    const m1 = await createMemory(employeeId, USER.a, {
      content: percentContent,
      sensitivity: "internal",
    }).expect(201);
    const m2 = await createMemory(employeeId, USER.a, {
      content: underscoreContent,
      sensitivity: "sensitive",
    }).expect(201);

    const listA = await listMemories(employeeId, USER.a).expect(200);
    expect(listA.body.total).toBe(2);
    expect(listA.body.data).toHaveLength(2);
    expect(new Set(listA.body.data.map((m: any) => m.id))).toEqual(
      new Set([m1.body.id, m2.body.id]),
    );

    // `%` 只命中真正含字面量百分号的那条（未转义会命中全部 2 条）。
    const searchPercent = await listMemories(
      employeeId,
      USER.a,
      `?q=${encodeURIComponent("%")}`,
    ).expect(200);
    expect(searchPercent.body.total).toBe(1);
    expect(searchPercent.body.data.map((m: any) => m.id)).toEqual([m1.body.id]);

    // `_` 只命中真正含下划线的那条（未转义会命中任意单字符 → 2 条）。
    const searchUnderscore = await listMemories(
      employeeId,
      USER.a,
      `?q=${encodeURIComponent("_")}`,
    ).expect(200);
    expect(searchUnderscore.body.total).toBe(1);
    expect(searchUnderscore.body.data.map((m: any) => m.id)).toEqual([
      m2.body.id,
    ]);

    // 组合元字符按两个字面字符匹配：没有任何内容同时含 `%_`。
    const searchBothMeta = await listMemories(
      employeeId,
      USER.a,
      `?q=${encodeURIComponent("%_")}`,
    ).expect(200);
    expect(searchBothMeta.body.total).toBe(0);

    const search50 = await listMemories(
      employeeId,
      USER.a,
      `?q=${encodeURIComponent("50%")}`,
    ).expect(200);
    expect(search50.body.total).toBe(1);
    expect(search50.body.data[0].id).toBe(m1.body.id);

    const searchA100 = await listMemories(
      employeeId,
      USER.a,
      `?q=${encodeURIComponent("A_100")}`,
    ).expect(200);
    expect(searchA100.body.total).toBe(1);
    expect(searchA100.body.data[0].id).toBe(m2.body.id);

    // B（同员工、不同用户）列表与搜索都必须零可见。
    const bList = await listMemories(employeeId, USER.b).expect(200);
    expect(bList.body.total).toBe(0);
    expect(bList.body.data).toEqual([]);
    const bSearch = await listMemories(
      employeeId,
      USER.b,
      `?q=${encodeURIComponent("客户")}`,
    ).expect(200);
    expect(bSearch.body.total).toBe(0);
    expect(bSearch.body.data).toEqual([]);

    // DB 行级事实：owner_user_id=A、scope=private（不是靠响应推断）。
    const dbRows = (await exec(
      `SELECT "owner_user_id" AS "ownerUserId", "scope", "content"
         FROM "memory" WHERE "employee_id" = $1`,
      [employeeId],
    )) as { ownerUserId: number; scope: string; content: string }[];
    expect(dbRows).toHaveLength(2);
    for (const row of dbRows) {
      expect(row.ownerUserId).toBe(USER.a);
      expect(row.scope).toBe("private");
    }
    expect(dbRows.map((r) => r.content).sort()).toEqual(
      [percentContent, underscoreContent].sort(),
    );

    // 红队静态断言：list SQL 必须同时携带 employee/owner/scope 三谓词。
    expect(MEMORY_LIST_SQL).toMatch(/"employee_id"\s*=\s*\$1/);
    expect(MEMORY_LIST_SQL).toMatch(/"owner_user_id"\s*=\s*\$2/);
    expect(MEMORY_LIST_SQL).toMatch(/"scope"\s*=\s*'private'/);
  });

  it("C2 删除与越权：A 删自己行消失、B 删 A 的行 404 且行保留、删不存在 id 404", async () => {
    const employeeId = await seedEmployee("memcen-c2-delete");
    const keep = await createMemory(employeeId, USER.a, {
      content: "C2 保留的私人记忆",
    }).expect(201);
    const removed = await createMemory(employeeId, USER.a, {
      content: "C2 待删除的私人记忆",
    }).expect(201);

    const del = await deleteMemory(removed.body.id, USER.a).expect(200);
    expect(del.body).toEqual({ id: removed.body.id, deleted: true });

    const removedRows = (await exec(
      `SELECT count(*)::int AS n FROM "memory" WHERE "id" = $1`,
      [removed.body.id],
    )) as { n: number }[];
    expect(removedRows[0].n).toBe(0);

    const aList = await listMemories(employeeId, USER.a).expect(200);
    expect(aList.body.total).toBe(1);
    expect(aList.body.data[0].id).toBe(keep.body.id);

    // B 删 A 的剩余行：404 MEMORY_NOT_FOUND，A 的行仍在。
    const bDelete = await deleteMemory(keep.body.id, USER.b).expect(404);
    expect(bDelete.body.errorCode).toBe("MEMORY_NOT_FOUND");
    expect(bDelete.body.message).toContain("不存在或无权访问");
    const keptRows = (await exec(
      `SELECT count(*)::int AS n FROM "memory" WHERE "id" = $1 AND "owner_user_id" = $2`,
      [keep.body.id, USER.a],
    )) as { n: number }[];
    expect(keptRows[0].n).toBe(1);

    // 不存在 id → 同样 404（不区分不存在 / 别人的）。
    const missingId = randomUUID();
    const missingDelete = await deleteMemory(missingId, USER.b).expect(404);
    expect(missingDelete.body.errorCode).toBe("MEMORY_NOT_FOUND");

    const afterwards = await listMemories(employeeId, USER.a).expect(200);
    expect(afterwards.body.total).toBe(1);
  });

  it("C3 真 audit_logs：create×2 / delete×1 仅元数据，无 content/ownerUserId，B 的 404 不产审计", async () => {
    const employeeId = await seedEmployee("memcen-c3-audit");
    const content1 = "C3 审计创建第一条";
    const content2 = "C3 审计创建第二条 含 50% 符号";

    const m1 = await createMemory(employeeId, USER.a, {
      content: content1,
      sensitivity: "internal",
    }).expect(201);
    const m2 = await createMemory(employeeId, USER.a, {
      content: content2,
      sensitivity: "sensitive",
    }).expect(201);

    const creates = await waitForAudits(
      "employee.memory.create",
      employeeId,
      2,
    );
    expect(creates).toHaveLength(2);
    const createByMemory = new Map(
      creates.map((row) => [row.detail.memoryId, row]),
    );
    const expected = [
      { id: m1.body.id as string, content: content1, sensitivity: "internal" },
      { id: m2.body.id as string, content: content2, sensitivity: "sensitive" },
    ];
    for (const item of expected) {
      const audit = createByMemory.get(item.id);
      expect(audit).toBeTruthy();
      expect(audit!.action).toBe("employee.memory.create");
      expect(audit!.resource).toBe("employee");
      expect(audit!.resourceId).toBe(employeeId);
      expect(audit!.userId).toBe(USER.a);
      expect(audit!.username).toBe(USERNAME[USER.a]);
      expect(audit!.result).toBe("success");
      expect(Object.keys(audit!.detail).sort()).toEqual([
        "contentLength",
        "employeeId",
        "memoryId",
        "sensitivity",
      ]);
      expect(audit!.detail.employeeId).toBe(employeeId);
      expect(audit!.detail.memoryId).toBe(item.id);
      expect(audit!.detail.sensitivity).toBe(item.sensitivity);
      expect(audit!.detail.contentLength).toBe(item.content.length);
      expect(audit!.detail).not.toHaveProperty("content");
      expect(audit!.detail).not.toHaveProperty("ownerUserId");
      expect(JSON.stringify(audit!.detail)).not.toContain(item.content);
      expect(JSON.stringify(audit!.detail)).not.toContain("ownerUserId");
    }

    // A 删除 1 条 → 恰 1 行 delete 审计，detail 仅 employeeId/memoryId/sensitivity。
    await deleteMemory(m1.body.id, USER.a).expect(200);
    const deletes = await waitForAudits(
      "employee.memory.delete",
      employeeId,
      1,
    );
    expect(deletes).toHaveLength(1);
    const deleteAudit = deletes[0];
    expect(deleteAudit.action).toBe("employee.memory.delete");
    expect(deleteAudit.resource).toBe("employee");
    expect(deleteAudit.resourceId).toBe(employeeId);
    expect(deleteAudit.userId).toBe(USER.a);
    expect(deleteAudit.username).toBe(USERNAME[USER.a]);
    expect(Object.keys(deleteAudit.detail).sort()).toEqual([
      "employeeId",
      "memoryId",
      "sensitivity",
    ]);
    expect(deleteAudit.detail.employeeId).toBe(employeeId);
    expect(deleteAudit.detail.memoryId).toBe(m1.body.id);
    expect(deleteAudit.detail.sensitivity).toBe("internal");
    expect(deleteAudit.detail).not.toHaveProperty("content");
    expect(deleteAudit.detail).not.toHaveProperty("ownerUserId");
    expect(JSON.stringify(deleteAudit.detail)).not.toContain(content1);

    // B 的 404 不产审计：delete 仍只有 1 行，且不是 m2。
    const bDelete = await deleteMemory(m2.body.id, USER.b).expect(404);
    expect(bDelete.body.errorCode).toBe("MEMORY_NOT_FOUND");
    await settle();
    const deletesAfter = await readAudits("employee.memory.delete", employeeId);
    expect(deletesAfter).toHaveLength(1);
    expect(deletesAfter[0].detail.memoryId).toBe(m1.body.id);
    const createsAfter = await readAudits("employee.memory.create", employeeId);
    expect(createsAfter).toHaveLength(2);
  });

  it("C4 分页/边界：pageSize=1 翻页正确、pageSize 越界不 500、q>200 DTO 400", async () => {
    const employeeId = await seedEmployee("memcen-c4-page");
    const createdIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const res = await createMemory(employeeId, USER.a, {
        content: `C4 分页记忆第 ${i} 条`,
      }).expect(201);
      createdIds.push(res.body.id);
    }

    const page1 = await listMemories(
      employeeId,
      USER.a,
      "?page=1&pageSize=1",
    ).expect(200);
    expect(page1.body).toMatchObject({ total: 3, page: 1, pageSize: 1 });
    expect(page1.body.data).toHaveLength(1);

    const page2 = await listMemories(
      employeeId,
      USER.a,
      "?page=2&pageSize=1",
    ).expect(200);
    expect(page2.body).toMatchObject({ total: 3, page: 2, pageSize: 1 });
    expect(page2.body.data).toHaveLength(1);

    const page3 = await listMemories(
      employeeId,
      USER.a,
      "?page=3&pageSize=1",
    ).expect(200);
    expect(page3.body).toMatchObject({ total: 3, page: 3, pageSize: 1 });
    expect(page3.body.data).toHaveLength(1);

    const seenIds = [
      ...page1.body.data,
      ...page2.body.data,
      ...page3.body.data,
    ].map((m: any) => m.id);
    expect(new Set(seenIds)).toEqual(new Set(createdIds));

    const page4 = await listMemories(
      employeeId,
      USER.a,
      "?page=4&pageSize=1",
    ).expect(200);
    expect(page4.body).toMatchObject({ total: 3, page: 4, pageSize: 1 });
    expect(page4.body.data).toEqual([]);

    // clampPageSize 收敛口径（非法/越界值不向调用方抛 500）。
    expect(clampPageSize(101)).toBe(100);
    expect(clampPageSize(9999)).toBe(100);
    expect(clampPageSize(0)).toBe(1);
    expect(clampPageSize(-7)).toBe(1);
    expect(clampPageSize(Number.NaN)).toBe(20);

    // HTTP 面：DTO 的 @Max(100) 既可 400 拒绝、也不得出现 500；若放行则必须已收敛。
    for (const rawPageSize of ["101", "100000"]) {
      const res = await listMemories(
        employeeId,
        USER.a,
        `?pageSize=${rawPageSize}`,
      );
      expect(res.status).not.toBe(500);
      if (res.status === 200) {
        expect(res.body.pageSize).toBe(100);
        expect(res.body.data.length).toBeLessThanOrEqual(100);
      } else {
        expect(res.status).toBe(400);
        expect(res.body.errorCode).toBe("VALIDATION_FAILED");
      }
    }

    // q > 200 由 DTO @MaxLength(200) → 400（不是静默截断、不是 500）。
    const longQ = await listMemories(
      employeeId,
      USER.a,
      `?q=${encodeURIComponent("x".repeat(201))}`,
    ).expect(400);
    expect(longQ.body.errorCode).toBe("VALIDATION_FAILED");

    // 边界值 200 放行（无命中 → total 0）。
    const boundaryQ = await listMemories(
      employeeId,
      USER.a,
      `?q=${encodeURIComponent("x".repeat(200))}`,
    ).expect(200);
    expect(boundaryQ.body.total).toBe(0);
  });
});
