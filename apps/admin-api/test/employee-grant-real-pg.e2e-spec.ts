/**
 * R283-A · 员工授权（employee_grant）CRUD + 发布守卫 —— **真实 PG 进程内集成**
 * （AGENTS §4.4 第 3 级：真 PG + 真 Nest service/HTTP）。
 *
 * 被测对象：
 *  - `EmployeeGrantService` / `EmployeeGrantController`（`GET/POST /employees/:id/grants`、
 *    `POST /employees/:id/grants/:grantId/revoke`）；
 *  - `EmployeeVersionService.publishVersion` 的「既有 active grant 复核」守卫；
 *  - 迁移 `1790000000211` 的 `employee_grant_narrowing_guard` 触发器（SQLSTATE ACF42）
 *    与部分唯一索引 `uq_employee_grant_active`（23505）经服务层翻译后的 HTTP 语义。
 *
 * ## 隔离手段
 *
 * `autoflow_test` 是全仓 40+ 个 e2e 共用的库。本 spec 建独立 schema `r283eg_<runId>`，
 * 连接以 `search_path=<schema>` 打头；前置表（users / executors / agent_sessions）用
 * 最小列集只作 FK 目标，`employee` / `employee_version` / `employee_trigger` /
 * `employee_grant` 直接跑真实迁移 209/210/211。结束时 `DROP SCHEMA … CASCADE`。
 *
 * ## 覆盖
 *
 * ① 创建授权落库（真行断言：status/granted_by/user_id/capability_subset）；
 * ② 越岗能力 → 触发器 ACF42 → 400 `EMPLOYEE_GRANT_INVALID`（reason 透传）；
 * ③ 重复 active 授权 → 部分唯一索引 23505 → 409 `EMPLOYEE_GRANT_ALREADY_ACTIVE`；
 * ④ 列表读面 ADMIN-only（普通用户 403）；撤销是条件写；重复撤销 409、未知 404；
 * ⑤ 发布守卫：新版本不覆盖 active grant 子集 → 409 `EMPLOYEE_GRANT_PUBLISH_BLOCKED`
 *    （grant 仍 active、版本仍 draft、员工指针不变）；撤销后再次发布通过（旧版 deprecated）；
 * ⑥ 空子集 grant 不阻塞发布；阻塞文案最多列前 10 个 grant id + 总数；
 * ⑦ 迁移 `down()` 后 grant 表/索引/触发器消失，`up()` 可重建。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner, Repository } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule, getRepositoryToken } from "@nestjs/typeorm";
import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
} from "@nestjs/common";
import request from "supertest";

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeTrigger } from "../src/modules/employee/entities/employee-trigger.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
// EmployeeGrantService.list 现在 join users 取 grantedBy 用户名（R345 读面），
// 缺 User 元数据会以 EntityMetadataNotFoundError 500（CI 上 ④ 就是这么红的）。
import { User } from "../src/modules/users/entities/user.entity";
import { EmployeeService } from "../src/modules/employee/employee.service";
import { EmployeeVersionService } from "../src/modules/employee/employee-version.service";
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
// R339 给 EmployeeController 追加的使用情况读面依赖：本 spec 不触其方法，空桩仅满足 DI。
import { EmployeeUsageService } from "../src/modules/employee/employee-usage.service";
// R351 又追加了定时运行可见性读面：本 spec 不触其方法，空桩仅满足 DI。
import { EmployeeTriggerVisibilityService } from "../src/modules/employee/employee-trigger-visibility.service";
import { EmployeeTriggerControlService } from "../src/modules/employee/employee-trigger-control.service";
import { EmployeeController } from "../src/modules/employee/employee.controller";
import { EmployeeGrantController } from "../src/modules/employee/employee-grant.controller";
import { EmployeeTriggerService } from "../src/modules/employee/trigger/employee-trigger.service";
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

// ── 连接参数（与 R282-A / batch-write-real-pg.helpers.ts 同口径：只取 4 个键）──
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
const SCHEMA = `r283eg_${RUN}`;
const migration211 = new AddDigitalEmployeePhase1Tables1790000000211();

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;
let employeeRepo: Repository<Employee>;
let versionRepo: Repository<EmployeeVersion>;

const audit = { log: jest.fn(async () => undefined) };
const triggerSync = { syncTriggers: jest.fn(async () => undefined) };

const ADMIN_USER = {
  id: 1,
  username: "r283-admin",
  email: "r283-admin@autoflow.local",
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

const asAdmin = (req: any): any => req.set("x-test-role", "admin");

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

async function seedEmployee(
  name: string,
  capabilitySet: string[],
): Promise<{ employeeId: string; versionId: string }> {
  const employeeId = randomUUID();
  const versionId = randomUUID();
  await employeeRepo.save(
    employeeRepo.create({
      id: employeeId,
      name,
      status: "published",
      currentVersionId: null,
    }),
  );
  await versionRepo.save(
    versionRepo.create({
      id: versionId,
      employeeId,
      version: 1,
      capabilitySet,
      triggerConfig: [],
      status: "published",
    }),
  );
  await employeeRepo.update(
    { id: employeeId, status: "published" },
    { currentVersionId: versionId },
  );
  return { employeeId, versionId };
}

function createGrant(employeeId: string, body: Record<string, unknown>): any {
  return asAdmin(
    request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/grants`)
      .send(body),
  );
}

function publishVersion(employeeId: string, versionId: string): any {
  return asAdmin(
    request(app.getHttpServer()).post(
      `/api/employees/${employeeId}/versions/${versionId}/publish`,
    ),
  );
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
    // R344 起 list 会按 id 批量取 username/email 附在行上；夹具必须给这两列，
    // 否则 TypeORM 的 SELECT 直接 42703（CI 上 ④ 由 500 变成「column User.email does not exist」）。
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL, "email" varchar(255) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await new AddEmployeeTables1790000000209().up(qr);

  await new AddEmployeeManagerGrade1790000000235().up(qr);
  await new AddEmployeeTriggers1790000000210().up(qr);
  await migration211.up(qr);
  // R287-B：实体新增主体列，TypeORM 全列查询要求 schema 到 215。
  await new AddEmployeeGrantSystemPrincipal1790000000215().up(qr);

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
     SELECT i, 'r283-u' || i FROM generate_series(1, 80) AS i`,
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
          EmployeeTrigger,
          EmployeeGrant,
          User,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA}` },
      }),
      TypeOrmModule.forFeature([
        Employee,
        EmployeeVersion,
        EmployeeTrigger,
        EmployeeGrant,
        User,
      ]),
    ],
    controllers: [EmployeeController, EmployeeGrantController],
    providers: [
      EmployeeService,
      EmployeeVersionService,
      EmployeeGrantService,
      { provide: EmployeeUsageService, useValue: {} },
      { provide: EmployeeTriggerVisibilityService, useValue: {} },
      { provide: EmployeeTriggerControlService, useValue: {} },
      { provide: EmployeeTriggerService, useValue: triggerSync },
      { provide: AuditService, useValue: audit },
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();

  app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api");
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();

  employeeRepo = moduleRef.get(getRepositoryToken(Employee));
  versionRepo = moduleRef.get(getRepositoryToken(EmployeeVersion));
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

describe("R283-A 员工授权（真实 PG · 真 Nest HTTP）", () => {
  it("① 创建授权：201 落 active 行，granted_by=操作人（真行断言）", async () => {
    const { employeeId } = await seedEmployee("r283-grant-create", [
      "notify.send",
      "file.read",
      "crm.query",
    ]);

    const res = await createGrant(employeeId, {
      userId: 2,
      capabilitySubset: ["notify.send", "file.read"],
      scopeJson: { projects: ["42"] },
    }).expect(201);

    expect(res.body).toMatchObject({
      employeeId,
      userId: 2,
      capabilitySubset: ["notify.send", "file.read"],
      scopeJson: { projects: ["42"] },
      status: "active",
      grantedBy: "r283-admin",
    });

    const rows = (await exec(
      `SELECT "user_id", "status", "granted_by", "capability_subset", "revoked_at"
         FROM "employee_grant" WHERE "id" = $1`,
      [res.body.id],
    )) as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(2);
    expect(rows[0].status).toBe("active");
    expect(rows[0].granted_by).toBe("r283-admin");
    expect(rows[0].capability_subset).toEqual(["notify.send", "file.read"]);
    expect(rows[0].revoked_at).toBeNull();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.grant.create",
        resourceId: res.body.id,
      }),
    );
  });

  it("② 越岗能力：触发器 ACF42 → 400 EMPLOYEE_GRANT_INVALID，reason 透传，行未落库", async () => {
    const { employeeId } = await seedEmployee("r283-grant-invalid", [
      "notify.send",
    ]);

    const res = await createGrant(employeeId, {
      userId: 3,
      capabilitySubset: ["admin.delete"],
    }).expect(400);

    expect(res.body.errorCode).toBe("EMPLOYEE_GRANT_INVALID");
    expect(res.body.message).toContain("员工授权无效");
    expect(res.body.message).toContain(
      'capability "admin.delete" is outside employee current published capability set',
    );
    expect(res.body.params.reason).toContain(
      "outside employee current published capability set",
    );

    const count = (await exec(
      `SELECT count(*)::int AS n FROM "employee_grant"
        WHERE "employee_id" = $1 AND "user_id" = 3`,
      [employeeId],
    )) as { n: number }[];
    expect(count[0].n).toBe(0);
  });

  it("③ 重复 active 授权：23505 → 409 EMPLOYEE_GRANT_ALREADY_ACTIVE", async () => {
    const { employeeId } = await seedEmployee("r283-grant-dup", [
      "notify.send",
    ]);
    await createGrant(employeeId, { userId: 4 }).expect(201);

    const res = await createGrant(employeeId, {
      userId: 4,
      capabilitySubset: ["notify.send"],
    }).expect(409);

    expect(res.body.errorCode).toBe("EMPLOYEE_GRANT_ALREADY_ACTIVE");
    expect(res.body.params).toMatchObject({ employeeId, userId: 4 });
  });

  it("④ 列表 ADMIN-only：管理员 200，普通用户 403", async () => {
    const { employeeId } = await seedEmployee("r283-grant-list", [
      "notify.send",
      "file.read",
    ]);
    const created = await createGrant(employeeId, {
      userId: 5,
      capabilitySubset: ["notify.send"],
    }).expect(201);

    const res = await asAdmin(
      request(app.getHttpServer()).get(`/api/employees/${employeeId}/grants`),
    ).expect(200);
    expect(res.body.map((g: any) => g.id)).toContain(created.body.id);

    await request(app.getHttpServer())
      .get(`/api/employees/${employeeId}/grants`)
      .set("x-test-role", "user")
      .expect(403);
  });

  it("⑤ 撤销：条件写 active→revoked；重复撤销 409；未知 grant 404", async () => {
    const { employeeId } = await seedEmployee("r283-grant-revoke", [
      "notify.send",
    ]);
    const created = await createGrant(employeeId, { userId: 6 }).expect(201);

    const revoked = await asAdmin(
      request(app.getHttpServer()).post(
        `/api/employees/${employeeId}/grants/${created.body.id}/revoke`,
      ),
    ).expect(201);
    expect(revoked.body.status).toBe("revoked");
    expect(revoked.body.revokedAt).toBeTruthy();

    const rows = (await exec(
      `SELECT "status", "revoked_at" FROM "employee_grant" WHERE "id" = $1`,
      [created.body.id],
    )) as { status: string; revoked_at: Date | null }[];
    expect(rows[0].status).toBe("revoked");
    expect(rows[0].revoked_at).not.toBeNull();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.grant.revoke",
        resourceId: created.body.id,
      }),
    );

    const again = await asAdmin(
      request(app.getHttpServer()).post(
        `/api/employees/${employeeId}/grants/${created.body.id}/revoke`,
      ),
    ).expect(409);
    expect(again.body.errorCode).toBe("EMPLOYEE_GRANT_NOT_ACTIVE");

    const missing = await asAdmin(
      request(app.getHttpServer()).post(
        `/api/employees/${employeeId}/grants/${randomUUID()}/revoke`,
      ),
    ).expect(404);
    expect(missing.body.errorCode).toBe("EMPLOYEE_GRANT_NOT_FOUND");
  });

  it("⑥ 发布守卫：active grant 子集未被覆盖 → 409，撤销后再次发布通过（真实副作用断言）", async () => {
    const { employeeId, versionId } = await seedEmployee("r283-grant-publish", [
      "notify.send",
      "file.read",
    ]);
    const grant = await createGrant(employeeId, {
      userId: 7,
      capabilitySubset: ["file.read"],
    }).expect(201);

    const draft = await asAdmin(
      request(app.getHttpServer())
        .post(`/api/employees/${employeeId}/versions`)
        .send({ capabilitySet: ["notify.send"] }),
    ).expect(201);
    const draftId = draft.body.id as string;

    const blocked = await publishVersion(employeeId, draftId).expect(409);
    expect(blocked.body.errorCode).toBe("EMPLOYEE_GRANT_PUBLISH_BLOCKED");
    expect(blocked.body.message).toContain(grant.body.id);
    expect(blocked.body.params.count).toBe(1);

    // 不静默撤销：grant 仍 active；版本仍 draft；员工指针未切换。
    const afterBlocked = (await exec(
      `SELECT e."current_version_id" AS "currentVersionId",
              v."status" AS "versionStatus",
              g."status" AS "grantStatus"
         FROM "employee" e
         JOIN "employee_version" v ON v."id" = $2
         JOIN "employee_grant" g ON g."id" = $3
        WHERE e."id" = $1`,
      [employeeId, draftId, grant.body.id],
    )) as any[];
    expect(afterBlocked[0].currentVersionId).toBe(versionId);
    expect(afterBlocked[0].versionStatus).toBe("draft");
    expect(afterBlocked[0].grantStatus).toBe("active");

    await asAdmin(
      request(app.getHttpServer()).post(
        `/api/employees/${employeeId}/grants/${grant.body.id}/revoke`,
      ),
    ).expect(201);

    const published = await publishVersion(employeeId, draftId).expect(201);
    expect(published.body.status).toBe("published");

    const afterPublish = (await exec(
      `SELECT e."current_version_id" AS "currentVersionId",
              (SELECT "status" FROM "employee_version" WHERE "id" = $2) AS "oldStatus"
         FROM "employee" e WHERE e."id" = $1`,
      [employeeId, versionId],
    )) as any[];
    expect(afterPublish[0].currentVersionId).toBe(draftId);
    expect(afterPublish[0].oldStatus).toBe("deprecated");
  });

  it("⑦ 空子集 grant 不阻塞发布（空数组 = 不额外收窄）", async () => {
    const { employeeId } = await seedEmployee("r283-grant-empty", [
      "notify.send",
      "file.read",
    ]);
    await createGrant(employeeId, { userId: 8 }).expect(201);

    const draft = await asAdmin(
      request(app.getHttpServer())
        .post(`/api/employees/${employeeId}/versions`)
        .send({ capabilitySet: ["notify.send"] }),
    ).expect(201);

    await publishVersion(employeeId, draft.body.id).expect(201);
  });

  it("⑧ 阻塞文案最多列前 10 个 grant id + 总数（11 个 active 阻塞）", async () => {
    const { employeeId } = await seedEmployee("r283-grant-many", [
      "notify.send",
      "file.read",
    ]);
    const grantIds: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      const res = await createGrant(employeeId, {
        userId: 40 + i,
        capabilitySubset: ["file.read"],
      }).expect(201);
      grantIds.push(res.body.id);
    }

    const draft = await asAdmin(
      request(app.getHttpServer())
        .post(`/api/employees/${employeeId}/versions`)
        .send({ capabilitySet: ["notify.send"] }),
    ).expect(201);

    const blocked = await publishVersion(employeeId, draft.body.id).expect(409);
    expect(blocked.body.errorCode).toBe("EMPLOYEE_GRANT_PUBLISH_BLOCKED");
    expect(blocked.body.params.count).toBe(11);
    expect(blocked.body.message).toContain("11 个生效授权");
    const listed = grantIds.filter((id) => blocked.body.message.includes(id));
    expect(listed).toHaveLength(10);
  });

  it("⑨ 迁移 down/up：grant 表、索引、触发器随 down 消失，up 可重建", async () => {
    await migration211.down(qr);
    const gone = (await ds.query(
      `SELECT to_regclass('employee_grant') AS t`,
    )) as { t: string | null }[];
    expect(gone[0].t).toBeNull();
    const fnGone = (await ds.query(
      `SELECT count(*)::int AS n FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.proname = 'employee_grant_narrowing_guard'`,
      [SCHEMA],
    )) as { n: number }[];
    expect(fnGone[0].n).toBe(0);

    await migration211.up(qr);
    const back = (await ds.query(
      `SELECT to_regclass('employee_grant') AS t`,
    )) as { t: string | null }[];
    expect(back[0].t).not.toBeNull();
  });
});
