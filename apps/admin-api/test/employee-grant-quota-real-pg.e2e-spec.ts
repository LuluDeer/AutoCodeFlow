/**
 * 员工配额治理 v2 · 切片 C —— 真 PG PATCH 验收 + 反假绿
 * （AGENTS §4.4 第 3 级：真 PG + 真 TypeORM + 真 Nest controller/service +
 * 真 HTTP + 真 AuditService 写真 audit_logs 表；仅鉴权传输桩为内存替身）。
 *
 * 契约：docs/plan/employee-quota-v2.md §2.3（冻结）——
 *  C1 只改 dailyRuns，其余两键 DB 回读逐字不变；
 *  C2 null 清规则（按实体 JSON 实际行为：键消失或 null）；
 *  C3 合并后 dailyRuns>monthlyRuns ⇒ 400 + DB 无变化；
 *  C4 员工不匹配 404 / 非 active、过期 grant 400 EMPLOYEE_GRANT_INVALID
 *      （lead 2026-12-10 勘误：catalog 既有码为 400，非契约初稿 409）；
 *  C5 真审计行：夹具装配真 AuditService（AuditLog repo + DataSource），
 *      断言 audit_logs 新增一行 action=employee.grant.quota.updated，
 *      detail.before/after 可查。
 *
 * 反假绿：把 A 的 updateQuota 合并保存临时短路成「直接返回原 grant」后，
 * C1/C2 的 DB 回读断言必须转红；cp 快照逐字还原 + diff -q exit 0 + 复跑全绿。
 *
 * 隔离：独立 schema `gquota_${RUN}`，全部连接 search_path=<schema>；
 * 前置表（users / executors）只作 FK 目标；employee/version/grant 跑真实迁移
 * 209/210/211/215；audit_logs 用真实 InitialSchema 的列形状建在本 schema。
 * 只允许连 *_test 库，结束 DROP SCHEMA … CASCADE。
 *
 * 跑法（项目既有口径，勿用裸 npx jest）：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-grant-quota-real-pg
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
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
import { EmployeeGrantController } from "../src/modules/employee/employee-grant.controller";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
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

// 连接参数口径与 v1 / employee-grant-real-pg 同款：只取所需键，不把 .env 灌进 process.env。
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
const SCHEMA = `gquota_${RUN}`;
const USER = 201;
const OTHER_USER = 202;
const THIRD_USER = 203;
const ADMIN_USER = {
  id: 900,
  username: "gquota-admin",
  email: "gquota-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

/** 测试用认证桩：x-test-role=admin 注入 ADMIN（真实 RolesGuard 仍生效）。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    if (!req.headers["x-test-role"]) throw new UnauthorizedException();
    req.user = ADMIN_USER;
    return true;
  },
};

const asAdmin = (req: any): any => req.set("x-test-role", "admin");

const migrations = [
  new AddEmployeeTables1790000000209(),
  new AddEmployeeManagerGrade1790000000235(),
  new AddEmployeeTriggers1790000000210(),
  new AddDigitalEmployeePhase1Tables1790000000211(),
  new AddEmployeeGrantSystemPrincipal1790000000215(),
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
];

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

/** DB 事实源：grant.quota 原始 JSONB（不经 DTO/实体投影）。 */
async function readQuota(grantId: string): Promise<Record<string, unknown>> {
  const rows = (await exec(
    `SELECT "quota" FROM "employee_grant" WHERE "id" = $1`,
    [grantId],
  )) as Array<{ quota: Record<string, unknown> }>;
  expect(rows).toHaveLength(1);
  return rows[0].quota;
}

/** C2 判据：null 清规则后该键消失或值为 null（按 A 实体 JSON 实际行为）。 */
function expectRuleCleared(quota: Record<string, unknown>, key: string): void {
  const value = Object.prototype.hasOwnProperty.call(quota, key)
    ? quota[key]
    : undefined;
  expect(value === undefined || value === null).toBe(true);
}

function patchQuota(
  employeeId: string,
  grantId: string,
  body: Record<string, unknown>,
): any {
  return asAdmin(
    request(app.getHttpServer())
      .patch(`/api/employees/${employeeId}/grants/${grantId}/quota`)
      .send(body),
  );
}

/** 沿用 employee-grant-real-pg 的 seed 范式，直接写真行、固定主键便于回读。 */
async function seedEmployee(
  name: string,
  capabilitySet: string[] = ["report.daily"],
): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id", "project_id", "name", "title", "avatar", "current_version_id",
        "status", "created_by", "published_at")
     VALUES ($1, NULL, $2, $3, NULL, $4, 'published', 'gquota-e2e', now())`,
    [employeeId, name, `${name} 岗位`, versionId],
  );
  await exec(
    `INSERT INTO "employee_version"
       ("id", "employee_id", "version", "persona_prompt", "capability_set",
        "memory_policy", "trigger_config", "approval_policy", "changelog",
        "status", "published_at")
     VALUES ($1, $2, 1, $3, $4::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb,
             NULL, 'published', now())`,
    [versionId, employeeId, `人格：${name}`, JSON.stringify(capabilitySet)],
  );
  await exec(
    `UPDATE "employee" SET "current_version_id" = $2 WHERE "id" = $1`,
    [employeeId, versionId],
  );
  return { employeeId, versionId };
}

async function seedGrant(
  employeeId: string,
  quota: Record<string, unknown>,
  options: {
    userId?: number | null;
    status?: "active" | "revoked";
    expiryAt?: string | null;
  } = {},
): Promise<string> {
  const grantId = randomUUID();
  const userId = options.userId === undefined ? USER : options.userId;
  const expired = options.expiryAt ?? null;
  const revokedAt = options.status === "revoked" ? "now()" : "NULL";
  await exec(
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "principal_kind", "principal_ref",
        "capability_subset", "scope_json", "quota", "device_binding",
        "expiry_at", "status", "granted_by", "granted_at", "revoked_at",
        "created_at", "updated_at")
     VALUES ($1, $2, $3, 'user', NULL, $4::jsonb, $5::jsonb, $6::jsonb,
             '[]'::jsonb, $7::timestamptz, $8, 'gquota-e2e', now(), ${revokedAt}, now(), now())`,
    [
      grantId,
      employeeId,
      userId,
      JSON.stringify(["report.daily"]),
      JSON.stringify({ projects: ["42"] }),
      JSON.stringify(quota),
      expired,
      options.status ?? "active",
    ],
  );
  return grantId;
}

/** C5 真审计行计数（只统计本 schema 的 audit_logs）。 */
async function countAudit(action: string, resourceId: string): Promise<number> {
  const rows = (await exec(
    `SELECT count(*)::int AS n FROM "audit_logs"
      WHERE "action" = $1 AND "resourceId" = $2`,
    [action, resourceId],
  )) as Array<{ n: number }>;
  return rows[0].n;
}

async function readAuditDetail(
  action: string,
  resourceId: string,
): Promise<any> {
  const rows = (await exec(
    `SELECT "userId", "username", "resource", "detail", "result"
       FROM "audit_logs"
      WHERE "action" = $1 AND "resourceId" = $2
      ORDER BY "id" DESC LIMIT 1`,
    [action, resourceId],
  )) as any[];
  expect(rows).toHaveLength(1);
  return rows[0];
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

  const typeormOptions = {
    type: "postgres" as const,
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA}` },
  };

  ds = await new DataSource({ ...typeormOptions, entities: [] }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}"`);

  // 前置表（只作 FK 目标，主键形状按真实主键）。
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  // 迁移 211 的 agent_thread.session_id 外键目标（同 v1 spec：最小列集）
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  for (const migration of migrations) {
    await migration.up(qr);
  }
  // C5：真 audit_logs 表（列形状逐字来自 1717473142678-InitialSchema）。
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
    `INSERT INTO "users" ("id", "username") VALUES
       ($1, 'gquota-u201'), ($2, 'gquota-u202'), ($3, 'gquota-u203')`,
    [USER, OTHER_USER, THIRD_USER],
  );

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        ...typeormOptions,
        entities: [Employee, EmployeeVersion, EmployeeGrant, AuditLog],
      }),
      TypeOrmModule.forFeature([
        Employee,
        EmployeeVersion,
        EmployeeGrant,
        AuditLog,
      ]),
    ],
    controllers: [EmployeeGrantController],
    providers: [
      EmployeeGrantService,
      // C5：真 AuditService（真 repo + 真 DataSource 写真 audit_logs），
      // 取代 v1 的 jest.fn 审计桩；@Optional() audit 参数由此真实例装配。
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

describe("员工配额治理 v2 · 真 PG PATCH 验收（C1–C5）", () => {
  it("C1 只改 dailyRuns：200 + DB 回读 monthlyRuns/maxActive 逐字不变 + 真审计 before/after", async () => {
    const { employeeId } = await seedEmployee("gquota-c1");
    const originalQuota = { dailyRuns: 1, monthlyRuns: 5, maxActive: 2 };
    const grantId = await seedGrant(employeeId, originalQuota);
    const auditBefore = await countAudit(
      "employee.grant.quota.updated",
      grantId,
    );

    const res = await patchQuota(employeeId, grantId, { dailyRuns: 2 }).expect(
      200,
    );
    // 行级副作用先断言：服务层短路成「原样返回不保存」时这里先红（DB 回读不变）。
    const dbQuota = await readQuota(grantId);
    expect(dbQuota.dailyRuns).toBe(2);
    expect(dbQuota.monthlyRuns).toBe(originalQuota.monthlyRuns);
    expect(dbQuota.maxActive).toBe(originalQuota.maxActive);

    expect(res.body.quota).toMatchObject({
      dailyRuns: 2,
      monthlyRuns: 5,
      maxActive: 2,
    });

    // C5：真审计表新增一行，before/after 为合并后三键对象。
    expect(await countAudit("employee.grant.quota.updated", grantId)).toBe(
      auditBefore + 1,
    );
    const auditRow = await readAuditDetail(
      "employee.grant.quota.updated",
      grantId,
    );
    expect(auditRow).toMatchObject({
      username: ADMIN_USER.username,
      resource: "employee",
      result: "success",
    });
    expect(auditRow.detail).toMatchObject({
      employeeId,
      grantId,
      updatedBy: ADMIN_USER.username,
      before: originalQuota,
      after: { dailyRuns: 2, monthlyRuns: 5, maxActive: 2 },
    });
  });

  it("C2 null 清规则：200 + DB 回读该键消失或 null + 真审计 after 反映清空", async () => {
    const { employeeId } = await seedEmployee("gquota-c2");
    const originalQuota = { dailyRuns: 3, monthlyRuns: 10, maxActive: 4 };
    const grantId = await seedGrant(employeeId, originalQuota);
    const auditBefore = await countAudit(
      "employee.grant.quota.updated",
      grantId,
    );

    const res = await patchQuota(employeeId, grantId, {
      dailyRuns: null,
    }).expect(200);
    // DB 回读先断言（反假绿：短路保存时这里先红）。
    const dbQuota = await readQuota(grantId);
    expectRuleCleared(dbQuota, "dailyRuns");
    // 未传入的两键逐字不变（与 C1 同款回读，反假绿也覆盖此处）。
    expect(dbQuota.monthlyRuns).toBe(10);
    expect(dbQuota.maxActive).toBe(4);
    expect(res.body.quota.dailyRuns).toBeFalsy();

    expect(await countAudit("employee.grant.quota.updated", grantId)).toBe(
      auditBefore + 1,
    );
    const auditRow = await readAuditDetail(
      "employee.grant.quota.updated",
      grantId,
    );
    expect(auditRow.detail.before).toMatchObject(originalQuota);
    expectRuleCleared(auditRow.detail.after, "dailyRuns");
    expect(auditRow.detail.after).toMatchObject({
      monthlyRuns: 10,
      maxActive: 4,
    });
  });

  it("C3 合并后 dailyRuns>monthlyRuns：400 VALIDATION_FAILED + DB 零变化 + 无审计", async () => {
    const { employeeId } = await seedEmployee("gquota-c3");
    const originalQuota = { dailyRuns: 1, monthlyRuns: 4, maxActive: 2 };
    const grantId = await seedGrant(employeeId, originalQuota);
    const auditBefore = await countAudit(
      "employee.grant.quota.updated",
      grantId,
    );

    const res = await patchQuota(employeeId, grantId, { dailyRuns: 9 });
    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe("VALIDATION_FAILED");

    // 行级副作用：失败请求不得写库（逐字回读）。
    expect(await readQuota(grantId)).toEqual(originalQuota);
    expect(await countAudit("employee.grant.quota.updated", grantId)).toBe(
      auditBefore,
    );
  });

  it("C4 员工不匹配 404；非 active / 过期 grant 400 EMPLOYEE_GRANT_INVALID + DB 零变化", async () => {
    const { employeeId } = await seedEmployee("gquota-c4");
    const { employeeId: otherEmployeeId } =
      await seedEmployee("gquota-c4-other");
    const quota = { dailyRuns: 1, monthlyRuns: 3 };

    const grantId = await seedGrant(employeeId, quota);
    const mismatch = await patchQuota(otherEmployeeId, grantId, {
      dailyRuns: 2,
    });
    expect(mismatch.status).toBe(404);
    expect(mismatch.body.errorCode).toBe("EMPLOYEE_GRANT_NOT_FOUND");
    expect(await readQuota(grantId)).toEqual(quota);

    const revokedId = await seedGrant(employeeId, quota, {
      status: "revoked",
      userId: OTHER_USER,
    });
    const revoked = await patchQuota(employeeId, revokedId, { dailyRuns: 2 });
    expect(revoked.status).toBe(400);
    expect(revoked.body.errorCode).toBe("EMPLOYEE_GRANT_INVALID");
    expect(await readQuota(revokedId)).toEqual(quota);

    const expiredId = await seedGrant(employeeId, quota, {
      expiryAt: "2020-01-01T00:00:00Z",
      userId: THIRD_USER,
    });
    const expired = await patchQuota(employeeId, expiredId, { dailyRuns: 2 });
    expect(expired.status).toBe(400);
    expect(expired.body.errorCode).toBe("EMPLOYEE_GRANT_INVALID");
    expect(await readQuota(expiredId)).toEqual(quota);

    // 三种拒绝分支均不得留下配额变更审计。
    expect(await countAudit("employee.grant.quota.updated", grantId)).toBe(0);
    expect(await countAudit("employee.grant.quota.updated", revokedId)).toBe(0);
    expect(await countAudit("employee.grant.quota.updated", expiredId)).toBe(0);
  });

  it("C5 真审计行完备性：无变化 PATCH 不写审计（before === after 短路）", async () => {
    const { employeeId } = await seedEmployee("gquota-c5");
    const quota = { dailyRuns: 2, monthlyRuns: 6, maxActive: 3 };
    const grantId = await seedGrant(employeeId, quota);

    const res = await patchQuota(employeeId, grantId, { dailyRuns: 2 }).expect(
      200,
    );
    expect(res.body.quota).toMatchObject(quota);
    expect(await readQuota(grantId)).toEqual(quota);
    // A-4：完全相同返回 200 不写审计。
    expect(await countAudit("employee.grant.quota.updated", grantId)).toBe(0);
  });
});
