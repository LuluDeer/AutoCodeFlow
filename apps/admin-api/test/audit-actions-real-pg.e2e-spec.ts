/**
 * R285-D · `GET /audit-actions`（audit_action 求值审计查询面）—— **真实 PG
 * 进程内集成**（AGENTS §4.4 第 3 级：真 PG + 真 TypeORM + 真 Nest HTTP + 真
 * RolesGuard）。
 *
 * ## 为什么用独立 schema
 *
 * `autoflow_test` 是全仓 e2e 共用库。本 spec 建独立 schema `r285aa_<runId>`，
 * 所有连接以 `search_path=<schema>` 打头；前置表（users / executors /
 * agent_sessions）按真实迁移的 FK 目标建最小列集，`employee` / `employee_version`
 * / `node` / `agent_thread` / `audit_action` 直接跑真实迁移 209 / 211 / 212。
 * 结束时 `DROP SCHEMA … CASCADE`，不触碰既有数据。
 *
 * ## 权限怎么测
 *
 * 认证用测试桩（按 `x-test-role` 头注入 admin/user，`@nestjs/testing` 的
 * `overrideGuard(JwtAuthGuard)`），但 **RolesGuard 是真实的**且以 `APP_GUARD`
 * 全局挂载——403 走的就是生产同一条 `@Roles(UserRole.ADMIN)` 元数据判定链。
 * 这样既能快速覆盖 RBAC，又不需要在隔离 schema 里搭完整 users/auth 栈。
 *
 * ## 覆盖
 *
 * ① 默认分页（page=1/pageSize=50）、createdAt DESC + id DESC 全序；
 * ② employeeId / principalId / capabilityId / decision / reasonCode 过滤；
 * ③ startTime/endTime 闭区间、组合过滤、空结果 200；
 * ④ 分页 total 恒定、页边界、同刻 id 决胜；非法分页/枚举/UUID 400；
 * ⑤ 非 ADMIN 403、未认证 401；
 * ⑥ argsHash 定长 64 十六进制、响应无 args 原值键、id 为字符串。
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

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { AuditAction } from "../src/modules/employee/entities/audit-action.entity";
import { AuditActionReadController } from "../src/modules/audit/audit-action-read.controller";
import { AuditActionReadService } from "../src/modules/audit/audit-action-read.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";

jest.setTimeout(180_000);

// ── 连接参数（与 R282/R283/R284 real-pg spec 同口径：只取 4 个键）──────────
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
const SCHEMA = `r285aa_${RUN}`;

const EMP_A = randomUUID();
const EMP_B = randomUUID();
const NODE_A = randomUUID();
const VERSION_A = randomUUID();
const THREAD_A = randomUUID();

const ADMIN_USER = {
  id: 1,
  username: "r285-admin",
  email: "r285-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;

/** 测试用认证桩：按 `x-test-role` 头注入 ADMIN / USER（真实 RolesGuard 仍生效）。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const role = req.headers["x-test-role"];
    if (!role) throw new UnauthorizedException();
    req.user = role === "admin" ? ADMIN_USER : { ...ADMIN_USER, role: "user" };
    return true;
  },
};

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

const ids: Record<string, string> = {};

const T = (hour: number): string =>
  `2026-01-01T${String(hour).padStart(2, "0")}:00:00.000Z`;

interface SeedRow {
  employeeId: string;
  principalId: string;
  capabilityId: string;
  nodeId?: string | null;
  threadId?: string | null;
  argsHash: string;
  decision: "allow" | "ask" | "deny";
  reasonCode?: string | null;
  resultStatus?: "success" | "failure" | "rejected" | null;
  createdAt: string;
}

async function insertAuditRow(row: SeedRow): Promise<string> {
  const result = (await ds.query(
    `INSERT INTO "audit_action"
       ("employee_id", "principal_id", "capability_id", "node_id", "thread_id",
        "args_hash", "decision", "reason_code", "result_status", "created_at")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING "id"::text AS id`,
    [
      row.employeeId,
      row.principalId,
      row.capabilityId,
      row.nodeId ?? null,
      row.threadId ?? null,
      row.argsHash,
      row.decision,
      row.reasonCode ?? null,
      row.resultStatus ?? null,
      row.createdAt,
    ],
  )) as { id: string }[];
  return result[0].id;
}

/** 9 行确定性种子：跨员工/主体/能力/决策/原因/时间，含同刻并列与各种 resultStatus。 */
async function seedAll(): Promise<void> {
  // 前置行：employee A/B（B 无版本/节点/线程）、A 的版本 + personal 节点 + 会话。
  await ds.query(
    `INSERT INTO "employee" ("id", "name", "status", "current_version_id")
     VALUES ($1, 'r285-a', 'published', $3), ($2, 'r285-b', 'published', NULL)`,
    [EMP_A, EMP_B, VERSION_A],
  );
  await ds.query(
    `INSERT INTO "employee_version"
       ("id", "employee_id", "version", "capability_set", "trigger_config", "status")
     VALUES ($1, $2, 1, '["notify.send"]'::jsonb, '[]'::jsonb, 'published')`,
    [VERSION_A, EMP_A],
  );
  await ds.query(
    `INSERT INTO "node"
       ("id", "device_fingerprint", "machine_token_hash", "owner_user_id",
        "capability_profile", "asset_ownership", "status")
     VALUES ($1, 'r285-fp', 'r285-hash', 1, 'personal', 'personal', 'online')`,
    [NODE_A],
  );
  await ds.query(
    `INSERT INTO "agent_thread"
       ("id", "employee_id", "user_id", "employee_version_id", "node_id", "status")
     VALUES ($1, $2, 1, $3, $4, 'active')`,
    [THREAD_A, EMP_A, VERSION_A, NODE_A],
  );

  ids.a1 = await insertAuditRow({
    employeeId: EMP_A,
    principalId: "user:1",
    capabilityId: "notify.send",
    nodeId: NODE_A,
    threadId: THREAD_A,
    argsHash: "a".repeat(64),
    decision: "allow",
    resultStatus: "success",
    createdAt: T(10),
  });
  ids.a2 = await insertAuditRow({
    employeeId: EMP_A,
    principalId: "user:2",
    capabilityId: "file.read",
    argsHash: "b".repeat(64),
    decision: "deny",
    reasonCode: "NO_GRANT",
    createdAt: T(11),
  });
  ids.a3 = await insertAuditRow({
    employeeId: EMP_A,
    principalId: "user:1",
    capabilityId: "notify.send",
    argsHash: "c".repeat(64),
    decision: "ask",
    reasonCode: "ASK_PENDING_APPROVAL",
    createdAt: T(12),
  });
  ids.a4 = await insertAuditRow({
    employeeId: EMP_A,
    principalId: "system:schedule",
    capabilityId: "crm.query",
    argsHash: "d".repeat(64),
    decision: "deny",
    reasonCode: "POLICY_DENY",
    resultStatus: "failure",
    createdAt: T(13),
  });
  ids.b1 = await insertAuditRow({
    employeeId: EMP_B,
    principalId: "user:2",
    capabilityId: "file.read",
    argsHash: "e".repeat(64),
    decision: "deny",
    reasonCode: "NO_GRANT",
    createdAt: T(14),
  });
  // 与 b1 同一 created_at：id 更大 ⇒ 应排在 b1 之前（id DESC 决胜）。
  ids.a5 = await insertAuditRow({
    employeeId: EMP_A,
    principalId: "user:2",
    capabilityId: "notify.send",
    argsHash: "f".repeat(64),
    decision: "allow",
    createdAt: T(14),
  });
  ids.b2 = await insertAuditRow({
    employeeId: EMP_B,
    principalId: "user:3",
    capabilityId: "crm.query",
    argsHash: "1".repeat(64),
    decision: "allow",
    createdAt: T(15),
  });
  ids.a6 = await insertAuditRow({
    employeeId: EMP_A,
    principalId: "user:3",
    capabilityId: "file.read",
    argsHash: "2".repeat(64),
    decision: "deny",
    reasonCode: "NOT_IN_SESSION",
    createdAt: T(16),
  });
  ids.b3 = await insertAuditRow({
    employeeId: EMP_B,
    principalId: "user:1",
    capabilityId: "notify.send",
    argsHash: "3".repeat(64),
    decision: "deny",
    reasonCode: "NO_GRANT",
    resultStatus: "rejected",
    createdAt: T(17),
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
  await qr.query(
    `INSERT INTO "users" ("id", "username")
     SELECT i, 'r285-u' || i FROM generate_series(1, 5) AS i`,
  );

  await new AddEmployeeTables1790000000209().up(qr);

  await new AddEmployeeManagerGrade1790000000235().up(qr);
  await new AddDigitalEmployeePhase1Tables1790000000211().up(qr);
  await new CreateAuditAction1790000000212().up(qr);
  await new AddEmployeeClone1790000000231().up(qr);

  await seedAll();

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [AuditAction],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA}` },
      }),
      TypeOrmModule.forFeature([AuditAction]),
    ],
    controllers: [AuditActionReadController],
    providers: [
      AuditActionReadService,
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
      forbidNonWhitelisted: true,
      transform: true,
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

const get = (qs = "", role: "admin" | "user" | null = "admin") => {
  let req = request(app.getHttpServer()).get(`/api/audit-actions${qs}`);
  if (role) req = req.set("x-test-role", role);
  return req;
};
const getIds = (body: any): string[] => body.data.map((r: any) => r.id);

describe("R285-D GET /audit-actions（真实 PG · 真 Nest HTTP）", () => {
  it("① 默认分页 page=1/pageSize=50，createdAt DESC + id DESC 全序，行字段完整", async () => {
    const res = await get().expect(200);

    expect(res.body.total).toBe(9);
    expect(res.body.page).toBe(1);
    expect(res.body.pageSize).toBe(50);
    // 17,16,15,14(a5),14(b1),13,12,11,10 —— 同刻 14:00 由 id DESC 决胜（a5 后插）。
    expect(getIds(res.body)).toEqual([
      ids.b3,
      ids.a6,
      ids.b2,
      ids.a5,
      ids.b1,
      ids.a4,
      ids.a3,
      ids.a2,
      ids.a1,
    ]);

    const first = res.body.data[0];
    expect(Object.keys(first).sort()).toEqual([
      "argsHash",
      "capabilityId",
      "createdAt",
      "decision",
      "employeeId",
      "id",
      "nodeId",
      "principalId",
      "reasonCode",
      "resultStatus",
      "threadId",
    ]);
    expect(first).toMatchObject({
      employeeId: EMP_B,
      principalId: "user:1",
      capabilityId: "notify.send",
      nodeId: null,
      threadId: null,
      decision: "deny",
      reasonCode: "NO_GRANT",
      resultStatus: "rejected",
    });
    expect(typeof first.id).toBe("string");
    expect(first.id).toMatch(/^\d+$/);
    expect(first.createdAt).toBe("2026-01-01T17:00:00.000Z");
    expect(first.argsHash).toMatch(/^[0-9a-f]{64}$/);
    // 参数原值不落库、也不在响应里出现（审计行只有摘要）。
    expect(first).not.toHaveProperty("args");
    expect(JSON.stringify(res.body)).not.toContain('"args"');
  });

  it("② employeeId 过滤：仅该员工的 6 行（真实 SQL WHERE）", async () => {
    const res = await get(`?employeeId=${EMP_A}`).expect(200);
    expect(res.body.total).toBe(6);
    expect(getIds(res.body)).toEqual([
      ids.a6,
      ids.a5,
      ids.a4,
      ids.a3,
      ids.a2,
      ids.a1,
    ]);
    expect(res.body.data.every((r: any) => r.employeeId === EMP_A)).toBe(true);
  });

  it("③ principalId 过滤：user:2 的 3 行（含同刻 id 决胜）", async () => {
    const res = await get(
      `?principalId=${encodeURIComponent("user:2")}`,
    ).expect(200);
    expect(res.body.total).toBe(3);
    expect(getIds(res.body)).toEqual([ids.a5, ids.b1, ids.a2]);
    expect(res.body.data.every((r: any) => r.principalId === "user:2")).toBe(
      true,
    );
  });

  it("④ capabilityId 过滤：file.read 的 3 行", async () => {
    const res = await get("?capabilityId=file.read").expect(200);
    expect(res.body.total).toBe(3);
    expect(getIds(res.body)).toEqual([ids.a6, ids.b1, ids.a2]);
    expect(
      res.body.data.every((r: any) => r.capabilityId === "file.read"),
    ).toBe(true);
  });

  it("⑤ decision 过滤：deny 的 5 行", async () => {
    const res = await get("?decision=deny").expect(200);
    expect(res.body.total).toBe(5);
    expect(getIds(res.body)).toEqual([ids.b3, ids.a6, ids.b1, ids.a4, ids.a2]);
    expect(res.body.data.every((r: any) => r.decision === "deny")).toBe(true);
  });

  it("⑥ reasonCode 过滤：NO_GRANT 的 3 行", async () => {
    const res = await get("?reasonCode=NO_GRANT").expect(200);
    expect(res.body.total).toBe(3);
    expect(getIds(res.body)).toEqual([ids.b3, ids.b1, ids.a2]);
    expect(res.body.data.every((r: any) => r.reasonCode === "NO_GRANT")).toBe(
      true,
    );
  });

  it("⑦ 组合过滤：employeeId + decision=deny 取交集（3 行）", async () => {
    const res = await get(`?employeeId=${EMP_A}&decision=deny`).expect(200);
    expect(res.body.total).toBe(3);
    expect(getIds(res.body)).toEqual([ids.a6, ids.a4, ids.a2]);
  });

  it("⑧ 时间窗（闭区间）：12:00–14:00 ⇒ 4 行，两端各自含头含尾", async () => {
    const qs =
      `?startTime=${encodeURIComponent("2026-01-01T12:00:00.000Z")}` +
      `&endTime=${encodeURIComponent("2026-01-01T14:00:00.000Z")}`;
    const res = await get(qs).expect(200);
    expect(res.body.total).toBe(4);
    expect(getIds(res.body)).toEqual([ids.a5, ids.b1, ids.a4, ids.a3]);
  });

  it("⑨ 单边时间：startTime 14:30 ⇒ 3 行；endTime 10:30 ⇒ 1 行", async () => {
    const after = await get(
      `?startTime=${encodeURIComponent("2026-01-01T14:30:00.000Z")}`,
    ).expect(200);
    expect(after.body.total).toBe(3);
    expect(getIds(after.body)).toEqual([ids.b3, ids.a6, ids.b2]);

    const before = await get(
      `?endTime=${encodeURIComponent("2026-01-01T10:30:00.000Z")}`,
    ).expect(200);
    expect(before.body.total).toBe(1);
    expect(getIds(before.body)).toEqual([ids.a1]);
  });

  it("⑩ 分页：total 恒定；页边界与空页；pageSize 回显", async () => {
    const p1 = await get("?page=1&pageSize=2").expect(200);
    expect(p1.body).toMatchObject({ total: 9, page: 1, pageSize: 2 });
    expect(getIds(p1.body)).toEqual([ids.b3, ids.a6]);

    const p2 = await get("?page=2&pageSize=2").expect(200);
    expect(p2.body.total).toBe(9);
    expect(getIds(p2.body)).toEqual([ids.b2, ids.a5]);

    const p5 = await get("?page=5&pageSize=2").expect(200);
    expect(p5.body).toMatchObject({ total: 9, page: 5, pageSize: 2 });
    expect(getIds(p5.body)).toEqual([ids.a1]);

    const p6 = await get("?page=6&pageSize=2").expect(200);
    expect(p6.body).toMatchObject({ total: 9, page: 6, pageSize: 2 });
    expect(p6.body.data).toEqual([]);
  });

  it("⑪ 空结果：200 + {data:[],total:0}，不是 404", async () => {
    const res = await get(
      `?employeeId=${EMP_A}&principalId=${encodeURIComponent("user:99")}`,
    ).expect(200);
    expect(res.body).toEqual({ data: [], total: 0, page: 1, pageSize: 50 });
  });

  it("⑫ 非法参数：pageSize>200 / page=0 / decision 非枚举 / employeeId 非 UUID ⇒ 400", async () => {
    for (const qs of [
      "?pageSize=201",
      "?page=0",
      "?decision=maybe",
      "?employeeId=not-a-uuid",
      "?pageSize=abc",
    ]) {
      const res = await get(qs).expect(400);
      expect(res.body.errorCode).toBe("VALIDATION_FAILED");
    }
  });

  it("⑬ startTime > endTime ⇒ 400 VALIDATION_FAILED（服务层 fail-closed）", async () => {
    const qs =
      `?startTime=${encodeURIComponent("2026-01-02T00:00:00.000Z")}` +
      `&endTime=${encodeURIComponent("2026-01-01T00:00:00.000Z")}`;
    const res = await get(qs).expect(400);
    expect(res.body.errorCode).toBe("VALIDATION_FAILED");
    expect(String(res.body.message)).toContain("startTime 不能晚于 endTime");
  });

  it("⑭ RBAC：普通用户 403；未认证 401（真实 RolesGuard + @Roles(ADMIN)）", async () => {
    const forbidden = await get("", "user").expect(403);
    expect(forbidden.body.message).toBeDefined();
    await get("", null).expect(401);
  });

  it("⑮ 真实落库对照：DB 行数 = 响应 total；resultStatus 三态均回传", async () => {
    const rows = (await ds.query(
      `SELECT count(*)::int AS n FROM "audit_action"`,
    )) as { n: number }[];
    expect(rows[0].n).toBe(9);

    const res = await get().expect(200);
    const byId = new Map(res.body.data.map((r: any) => [r.id, r]));
    expect((byId.get(ids.a1) as any).resultStatus).toBe("success");
    expect((byId.get(ids.a4) as any).resultStatus).toBe("failure");
    expect((byId.get(ids.b3) as any).resultStatus).toBe("rejected");
    expect((byId.get(ids.a2) as any).resultStatus).toBeNull();
    expect((byId.get(ids.a1) as any).nodeId).toBe(NODE_A);
    expect((byId.get(ids.a1) as any).threadId).toBe(THREAD_A);
  });
});
