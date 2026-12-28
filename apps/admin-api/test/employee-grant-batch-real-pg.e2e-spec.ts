/**
 * 数字员工批量授权 v1 · 切片 C —— 真 PG 验收 + 反假绿
 * （AGENTS §4.4 第 3 级：真 PG + 真 TypeORM + 真 Nest controller/service +
 * 真 HTTP + 真 AuditService 写真 audit_logs 表；仅鉴权传输桩为内存替身）。
 *
 * 契约：docs/plan/employee-grant-batch-v1.md §2.3（冻结）——
 *  C1 两个用户 ⇒ 201 + 真 employee_grant 多 2 行；逐字断言
 *     principalKind / userId / capabilitySubset / quota / status / grantedBy。
 *  C2 同批再提交 ⇒ created=0, skipped=2，行数不变，既有行 quota 不被覆盖。
 *  C3 含一个不存在 user id ⇒ 400 VALIDATION_FAILED + 零新增行（全成全不成）。
 *  C4 真 AuditService 写真 audit_logs 行：action=employee.grant.batch_create，
 *     detail 含 created / skipped / userIds。
 *
 * 反假绿（人工执行，产物在 artifacts/verification/employee-grant-batch-v1/patch/）：
 *  把 batchCreate 事务内插入临时短路成「只返回 created=N 不写库」⇒
 *  C1/C2 的 DB 行断言必须转红；cp 快照逐字还原 + diff -q exit 0 + 复跑全绿。
 *
 * 隔离：独立 schema `gbatch_${RUN}`，全部连接 search_path=<schema>；
 * 前置表（users / executors / agent_sessions）按真实主键形状建在本 schema，
 * employee/version/grant 跑真实迁移 209/210/211/215；audit_logs 用真实
 * InitialSchema 的列形状建在本 schema。只允许连 *_test 库，结束 DROP SCHEMA … CASCADE。
 *
 * 跑法（项目既有口径，勿用裸 npx jest）：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-grant-batch-real-pg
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
// 真 User 实体入册：batchCreate 走 manager.getRepository(User) 校验 user id。
import { User } from "../src/modules/users/entities/user.entity";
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

// 连接参数口径与 v1 / quota v2 同款：只取所需键，不把 .env 灌进 process.env。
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
const SCHEMA = `gbatch_${RUN}`;
const U1 = 301;
const U2 = 302;
const U3 = 303;
const MISSING_USER_ID = 399_999;
const BATCH_ACTION = "employee.grant.batch_create";
const BATCH_QUOTA = { dailyRuns: 2, monthlyRuns: 10, maxActive: 3 };

const ADMIN_USER = {
  id: 900,
  username: "gbatch-admin",
  email: "gbatch-admin@autoflow.local",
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

function batchGrant(employeeId: string, body: Record<string, unknown>): any {
  return asAdmin(
    request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/grants/batch`)
      .send(body),
  );
}

/** 沿用 employee-grant-real-pg / quota spec 的 seed 范式：固定主键便于逐字回读。 */
async function seedEmployee(
  name: string,
  capabilitySet: string[] = ["report.daily", "notify.send"],
): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id", "project_id", "name", "title", "avatar", "current_version_id",
        "status", "created_by", "published_at")
     VALUES ($1, NULL, $2, $3, NULL, $4, 'published', 'gbatch-e2e', now())`,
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

/** DB 事实源：直接读 employee_grant 原列，不经 DTO / 实体投影。 */
async function readGrantRows(employeeId: string): Promise<any[]> {
  return await exec(
    `SELECT "id", "user_id" AS "userId", "principal_kind" AS "principalKind",
            "principal_ref" AS "principalRef",
            "capability_subset" AS "capabilitySubset",
            "scope_json" AS "scopeJson", "quota",
            "device_binding" AS "deviceBinding",
            "expiry_at" AS "expiryAt", "status", "granted_by" AS "grantedBy",
            "revoked_at" AS "revokedAt"
       FROM "employee_grant" WHERE "employee_id" = $1 ORDER BY "user_id"`,
    [employeeId],
  );
}

async function grantCount(employeeId: string): Promise<number> {
  const rows = (await exec(
    `SELECT count(*)::int AS n FROM "employee_grant" WHERE "employee_id" = $1`,
    [employeeId],
  )) as Array<{ n: number }>;
  return rows[0].n;
}

async function countAudit(resourceId: string): Promise<number> {
  const rows = (await exec(
    `SELECT count(*)::int AS n FROM "audit_logs"
      WHERE "action" = $1 AND "resourceId" = $2`,
    [BATCH_ACTION, resourceId],
  )) as Array<{ n: number }>;
  return rows[0].n;
}

async function readLatestAudit(resourceId: string): Promise<any> {
  const rows = (await exec(
    `SELECT "userId", "username", "resource", "resourceId", "detail", "result"
       FROM "audit_logs"
      WHERE "action" = $1 AND "resourceId" = $2
      ORDER BY "id" DESC LIMIT 1`,
    [BATCH_ACTION, resourceId],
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

  // 前置表（只作 FK / User 仓储目标，列形状按真实实体/主键）。
  await qr.query(`CREATE TYPE "user_role_enum" AS ENUM ('admin', 'user')`);
  await qr.query(`
    CREATE TABLE "users" (
      "id" SERIAL PRIMARY KEY,
      "username" VARCHAR(128) NOT NULL UNIQUE,
      "email" VARCHAR NOT NULL UNIQUE,
      "password" VARCHAR NOT NULL,
      "role" "user_role_enum" NOT NULL DEFAULT 'user',
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "loginFailCount" INTEGER NOT NULL DEFAULT 0,
      "lockedUntil" TIMESTAMP NULL,
      "totpSecret" VARCHAR NULL,
      "totpEnabled" BOOLEAN NOT NULL DEFAULT false,
      "sessionVersion" INTEGER NOT NULL DEFAULT 0,
      "lastTotpCounter" INTEGER NULL,
      "oidcSub" VARCHAR(255) NULL,
      "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
      "updatedAt" TIMESTAMP NOT NULL DEFAULT now()
    )
  `);
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  for (const migration of migrations) {
    await migration.up(qr);
  }
  // 真 audit_logs 表（列形状逐字来自 1717473142678-InitialSchema，同 quota spec）。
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
    `INSERT INTO "users" ("id", "username", "email", "password", "role")
     VALUES ($1, 'gbatch-u301', 'gbatch-u301@autoflow.local', 'x', 'user'),
            ($2, 'gbatch-u302', 'gbatch-u302@autoflow.local', 'x', 'user'),
            ($3, 'gbatch-u303', 'gbatch-u303@autoflow.local', 'x', 'user')`,
    [U1, U2, U3],
  );

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        ...typeormOptions,
        entities: [Employee, EmployeeVersion, EmployeeGrant, User, AuditLog],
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
      // 真 AuditService（真 repo + 真 DataSource 写真 audit_logs），
      // @Optional() audit 参数由此真实例装配。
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

describe("员工批量授权 v1 · 真 PG 验收（C1–C4，契约 §2.3）", () => {
  it("C1 两个用户：201 + employee_grant 真多 2 行（逐字字段断言）", async () => {
    const { employeeId } = await seedEmployee("gbatch-c1");
    expect(await grantCount(employeeId)).toBe(0);

    const res = await batchGrant(employeeId, {
      userIds: [U1, U2],
      quota: BATCH_QUOTA,
    }).expect(201);

    // 行级副作用先断言（反假绿：事务内插入短路时这里先红）。
    const rows = await readGrantRows(employeeId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.userId).sort((a, b) => a - b)).toEqual([U1, U2]);
    for (const row of rows) {
      expect(row.principalKind).toBe("user");
      expect([U1, U2]).toContain(row.userId);
      expect(row.principalRef).toBeNull();
      expect(row.capabilitySubset).toEqual([]);
      expect(row.scopeJson).toEqual({});
      expect(row.quota).toEqual(BATCH_QUOTA);
      expect(row.deviceBinding).toEqual([]);
      expect(row.expiryAt).toBeNull();
      expect(row.status).toBe("active");
      expect(row.grantedBy).toBe(ADMIN_USER.username);
      expect(row.revokedAt).toBeNull();
    }

    expect(res.body.created).toBe(2);
    expect(res.body.skipped).toBe(0);
    expect(res.body.createdGrantIds).toHaveLength(2);
    expect([...res.body.createdGrantIds].sort()).toEqual(
      rows.map((r) => r.id).sort(),
    );
    expect(res.body.skippedUserIds).toEqual([]);
  });

  it("C2 同批再提交：created=0/skipped=2，行数不变且既有行 quota 不被覆盖", async () => {
    const { employeeId } = await seedEmployee("gbatch-c2");
    await batchGrant(employeeId, {
      userIds: [U1, U2],
      quota: BATCH_QUOTA,
    }).expect(201);

    // 给其中一行埋一个与本次请求不同的 quota 哨兵，专测「幂等跳过不覆盖」。
    const sentinelQuota = { dailyRuns: 7, monthlyRuns: 70, maxActive: 7 };
    await exec(
      `UPDATE "employee_grant" SET "quota" = $1::jsonb
        WHERE "employee_id" = $2 AND "user_id" = $3`,
      [JSON.stringify(sentinelQuota), employeeId, U1],
    );
    const before = await readGrantRows(employeeId);
    expect(before).toHaveLength(2);
    const quotaByUser = new Map<number, unknown>(
      before.map((r) => [r.userId, r.quota]),
    );

    const res = await batchGrant(employeeId, {
      userIds: [U1, U2],
      quota: { dailyRuns: 5, monthlyRuns: 50, maxActive: 5 },
    }).expect(201);

    // 行级副作用先断言（反假绿：第二次提交若重复插入，这里先红）。
    const after = await readGrantRows(employeeId);
    expect(after).toHaveLength(2);
    expect(await grantCount(employeeId)).toBe(2);
    for (const row of after) {
      expect(row.quota).toEqual(quotaByUser.get(row.userId));
    }
    expect(after.find((r) => r.userId === U1)?.quota).toEqual(sentinelQuota);
    expect(after.find((r) => r.userId === U2)?.quota).toEqual(BATCH_QUOTA);

    expect(res.body.created).toBe(0);
    expect(res.body.skipped).toBe(2);
    expect(res.body.createdGrantIds).toEqual([]);
    expect([...res.body.skippedUserIds].sort((a, b) => a - b)).toEqual([
      U1,
      U2,
    ]);
  });

  it("C3 含一个不存在 user id：400 VALIDATION_FAILED + 零新增行（全成全不成）", async () => {
    const { employeeId } = await seedEmployee("gbatch-c3");
    expect(await grantCount(employeeId)).toBe(0);

    const res = await batchGrant(employeeId, {
      userIds: [U1, MISSING_USER_ID],
      quota: BATCH_QUOTA,
    });

    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe("VALIDATION_FAILED");
    // 契约 A-3：列出缺失 id。
    expect(JSON.stringify(res.body)).toContain(String(MISSING_USER_ID));

    // 行级副作用：失败请求不得写库（连同批已存在的 U1 也不能落一行）。
    expect(await grantCount(employeeId)).toBe(0);
    expect(await readGrantRows(employeeId)).toEqual([]);
  });

  it("C4 真 AuditService 写真 audit_logs：created/skipped/userIds 逐字断言", async () => {
    const { employeeId } = await seedEmployee("gbatch-c4");
    expect(await countAudit(employeeId)).toBe(0);

    await batchGrant(employeeId, {
      userIds: [U1, U2],
      quota: BATCH_QUOTA,
    }).expect(201);

    expect(await countAudit(employeeId)).toBe(1);
    const createdAudit = await readLatestAudit(employeeId);
    expect(createdAudit).toMatchObject({
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
      resource: "employee",
      resourceId: employeeId,
      result: "success",
    });
    expect(createdAudit.detail).toMatchObject({
      employeeId,
      created: 2,
      skipped: 0,
      grantedBy: ADMIN_USER.username,
      quota: BATCH_QUOTA,
    });
    expect(
      [...createdAudit.detail.userIds].sort((a: number, b: number) => a - b),
    ).toEqual([U1, U2]);

    // 幂等重提同样写审计（skipped=2、userIds=[]）。
    await batchGrant(employeeId, {
      userIds: [U1, U2],
      quota: BATCH_QUOTA,
    }).expect(201);
    expect(await countAudit(employeeId)).toBe(2);
    const skippedAudit = await readLatestAudit(employeeId);
    expect(skippedAudit.detail).toMatchObject({
      employeeId,
      created: 0,
      skipped: 2,
      userIds: [],
    });
  });
});
