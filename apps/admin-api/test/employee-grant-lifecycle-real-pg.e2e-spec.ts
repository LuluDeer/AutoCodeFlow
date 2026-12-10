/**
 * 数字员工授权生命周期 v1 · 切片 C —— 真 PG 验收 + 反假绿
 * （AGENTS §4.4 第 3 级：真 PG + 真 TypeORM + 真 Nest controller/service +
 * 真 HTTP + 真 AuditService 写真 audit_logs 表；仅鉴权传输桩为内存替身）。
 *
 * 契约：docs/plan/employee-grant-lifecycle-v1.md §2.3（冻结）——
 *  C1 过期后批量重发：旧 active 行到期 ⇒ POST /grants/batch 同 userId
 *     ⇒ 201 created=1 skipped=0；旧行 expired + revoked_at=expiry_at，新行 active；
 *     真审计 employee.grant.expire（trigger=lazy）逐字对得上。
 *  C2 过期后单条重发：同场景走 POST /grants ⇒ 201；旧行 expired；
 *     不得再出现 409 EMPLOYEE_GRANT_ALREADY_ACTIVE。
 *  C3 清扫：2 条过期 active + 1 条未来 active ⇒ expireOverdue(fixedNow)
 *     ⇒ 返回 2 行；状态/revoked_at 逐字；未来行不动；真审计 2 行（trigger=sweep）。
 *  C4 批量撤销：2 条 active ⇒ POST /grants/batch-revoke ⇒ revoked=2；
 *     DB 两行 revoked + revoked_at 非空；真审计 detail 含 reason/userIds；
 *     同批重提 ⇒ revoked=0 skipped=2 行数不变；含不存在 userId ⇒ 400
 *     VALIDATION_FAILED 且零状态变化。
 *  C5 读面：GET /grants 对「DB active 但已过期」返回 status='expired'；
 *     username/email 与 seed 一致；system 行 username/email 为 null。
 *  C6 迁移 221：up 后 CHECK 接受 expired；down 把 expired 转 revoked 并恢复
 *     旧 CHECK（插 expired 被拒）；再 up 恢复；up/up 与 down/down 幂等。
 *
 * 反假绿（人工执行，产物在 artifacts/verification/employee-grant-lifecycle-v1/patch/）：
 *  ① 短路 create/batchCreate 事务内懒失效 ⇒ C1 红、C2 撞 23505 转红；
 *  ② 短路批量撤销 UPDATE ⇒ C4 的 DB 行断言转红；
 *  两次都 cp 快照逐字还原 + diff -q exit 0 + sha256 一致 + 复跑全绿。
 *
 * 隔离：主 schema `glife_${RUN}`，全部连接 search_path=<schema>；C6 另用
 * `glife_${RUN}_m` 独立 schema 跑迁移 up/down/up，避免污染主用例数据。
 * 前置表（users / executors / agent_sessions）按真实主键形状建在各自 schema，
 * employee/version/grant 跑真实迁移 209/210/211/215/221；audit_logs 用真实
 * InitialSchema 的列形状建在主 schema。只允许连 *_test 库，结束 DROP SCHEMA … CASCADE。
 *
 * 跑法（项目既有口径，勿用裸 npx jest）：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-grant-lifecycle-real-pg
 */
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

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
import { EmployeeGrantController } from "../src/modules/employee/employee-grant.controller";
import { User } from "../src/modules/users/entities/user.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";

import {
  ADMIN_USER,
  BATCH_REVOKE_ACTION,
  DB,
  EXPIRE_ACTION,
  FIXED_NOW,
  FUTURE,
  MIG_SCHEMA,
  MISSING_USER_ID,
  PAST,
  PAST_2,
  SCHEMA,
  U1,
  U2,
  U3,
  U4,
  bootstrapSchema,
  constraintDef,
  expectFlatNumberArray,
  expectFlatRowArray,
  expectFlatStringArray,
  expectSqlState,
  field,
  migration221,
  readAudits,
  readGrantOn,
  readGrantRows,
  seedEmployeeOn,
  seedGrantOn,
  waitForAudits,
  type SeedGrantOptions,
} from "./employee-grant-lifecycle-real-pg.helpers";

jest.setTimeout(180_000);

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;
let grantService: EmployeeGrantService;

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

function batchGrant(employeeId: string, body: Record<string, unknown>): any {
  return asAdmin(
    request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/grants/batch`)
      .send(body),
  );
}

function createGrant(employeeId: string, body: Record<string, unknown>): any {
  return asAdmin(
    request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/grants`)
      .send(body),
  );
}

function batchRevoke(employeeId: string, body: Record<string, unknown>): any {
  return asAdmin(
    request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/grants/batch-revoke`)
      .send(body),
  );
}

function listGrants(employeeId: string): any {
  return asAdmin(
    request(app.getHttpServer()).get(`/api/employees/${employeeId}/grants`),
  );
}

/** 接受契约允许的 200/201（A 实际用 @Post 默认 201；spec 不把状态码钉死到单一值）。 */
function expectCreatedOrOk(res: { status: number }): void {
  expect([200, 201]).toContain(res.status);
}

const seedEmployee = (name: string): Promise<string> =>
  seedEmployeeOn(qr, name);

const seedGrant = (opts: SeedGrantOptions): Promise<string> =>
  seedGrantOn(qr, opts);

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
  await bootstrapSchema(qr, SCHEMA);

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
        User,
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

  grantService = moduleRef.get(EmployeeGrantService);
});

afterAll(async () => {
  try {
    await app?.close();
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${MIG_SCHEMA}" CASCADE`);
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describe("员工授权生命周期 v1 · 真 PG 验收（C1–C6，契约 §2.3）", () => {
  it("C1 过期后批量重发：201 created=1 skipped=0；旧行 expired/revoked_at=expiry_at，新行 active；真审计 trigger=lazy", async () => {
    const employeeId = await seedEmployee("glife-c1");
    const oldId = await seedGrant({
      employeeId,
      userId: U1,
      status: "active",
      expiryAt: PAST,
    });
    expect(await readGrantRows(ds, employeeId)).toHaveLength(1);

    const res = await batchGrant(employeeId, { userIds: [U1] }).expect(201);
    expect(res.body.created).toBe(1);
    expect(res.body.skipped).toBe(0);
    const createdIds = expectFlatStringArray(
      res.body.createdGrantIds,
      "batchCreate.createdGrantIds",
    );
    expect(createdIds).toHaveLength(1);
    expect(res.body.skippedUserIds).toEqual([]);

    // 行级副作用先断言（反假绿：事务内懒失效短路时这里先红）。
    const rows = await readGrantRows(ds, employeeId);
    expect(rows).toHaveLength(2);
    const oldRow = rows.find((row) => row.id === oldId);
    expect(oldRow).toBeTruthy();
    expect(oldRow!.status).toBe("expired");
    expect(oldRow!.revokedAt).not.toBeNull();
    expect(oldRow!.revokedAt!.getTime()).toBe(oldRow!.expiryAt!.getTime());
    expect(new Date(oldRow!.expiryAt!).getTime()).toBe(
      new Date(PAST).getTime(),
    );

    const newRow = rows.find((row) => row.id !== oldId);
    expect(newRow).toBeTruthy();
    expect(newRow!.status).toBe("active");
    expect(newRow!.userId).toBe(U1);
    expect(newRow!.principalKind).toBe("user");
    expect(newRow!.revokedAt).toBeNull();
    expect(newRow!.expiryAt).toBeNull();
    expect(newRow!.id).toBe(res.body.createdGrantIds[0]);

    // 真 AuditService：懒失效逐行写 employee.grant.expire，detail 逐字对得上。
    const audits = await waitForAudits(ds, EXPIRE_ACTION, employeeId, 1);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      // 到期终止是系统动作，没有操作人（userId/username 为 null）。
      userId: null,
      username: null,
      action: EXPIRE_ACTION,
      resource: "employee",
      resourceId: employeeId,
      result: "success",
    });
    expect(audits[0].detail).toMatchObject({
      employeeId,
      grantId: oldId,
      userId: U1,
      principalKind: "user",
      principalRef: null,
      trigger: "lazy",
    });
    expect(new Date(audits[0].detail.expiredAt).getTime()).toBe(
      new Date(PAST).getTime(),
    );
  });

  it("C2 过期后单条重发：201 新行 active，旧行 expired，不得 409 EMPLOYEE_GRANT_ALREADY_ACTIVE", async () => {
    const employeeId = await seedEmployee("glife-c2");
    const oldId = await seedGrant({
      employeeId,
      userId: U2,
      status: "active",
      expiryAt: PAST,
    });

    const res = await createGrant(employeeId, { userId: U2 }).expect(201);
    expect(res.body).toMatchObject({
      userId: U2,
      principalKind: "user",
      status: "active",
      revokedAt: null,
    });
    expect(res.body.id).not.toBe(oldId);

    const rows = await readGrantRows(ds, employeeId);
    expect(rows).toHaveLength(2);
    const oldRow = rows.find((row) => row.id === oldId);
    expect(oldRow).toBeTruthy();
    expect(oldRow!.status).toBe("expired");
    expect(oldRow!.revokedAt).not.toBeNull();
    expect(oldRow!.revokedAt!.getTime()).toBe(oldRow!.expiryAt!.getTime());

    const newRow = rows.find((row) => row.id !== oldId);
    expect(newRow).toBeTruthy();
    expect(newRow!.status).toBe("active");
    expect(newRow!.userId).toBe(U2);
    expect(newRow!.id).toBe(res.body.id);

    const audits = await waitForAudits(ds, EXPIRE_ACTION, employeeId, 1);
    expect(audits).toHaveLength(1);
    expect(audits[0].detail).toMatchObject({
      employeeId,
      grantId: oldId,
      userId: U2,
      principalKind: "user",
      principalRef: null,
      trigger: "lazy",
    });
    expect(new Date(audits[0].detail.expiredAt).getTime()).toBe(
      new Date(PAST).getTime(),
    );
  });

  it("C3 清扫：expireOverdue(fixedNow) 返回 2 行，过期行逐字 expired，未来行不动，真审计 2 行 trigger=sweep", async () => {
    const employeeId = await seedEmployee("glife-c3");
    const expired1 = await seedGrant({
      employeeId,
      userId: U1,
      status: "active",
      expiryAt: PAST,
    });
    const expired2 = await seedGrant({
      employeeId,
      userId: U2,
      status: "active",
      expiryAt: PAST_2,
    });
    const futureId = await seedGrant({
      employeeId,
      userId: U3,
      status: "active",
      expiryAt: FUTURE,
    });
    const futureBefore = (await readGrantRows(ds, employeeId)).find(
      (row) => row.id === futureId,
    )!;

    const returned = expectFlatRowArray(
      await (
        grantService as unknown as {
          expireOverdue: (now?: Date) => Promise<any[]>;
        }
      ).expireOverdue(FIXED_NOW),
      "expireOverdue 返回值",
    );
    const mine = returned.filter(
      (row) => field(row, "employeeId", "employee_id") === employeeId,
    );
    expect(mine).toHaveLength(2);
    expect(mine.map((row) => row.id).sort()).toEqual(
      [expired1, expired2].sort(),
    );
    for (const row of mine) {
      expect(field(row, "employeeId", "employee_id")).toBe(employeeId);
      expect(field(row, "principalKind", "principal_kind")).toBe("user");
      expect(field(row, "principalRef", "principal_ref")).toBeNull();
      const expectedExpiry = row.id === expired1 ? PAST : PAST_2;
      expect(new Date(field(row, "expiryAt", "expiry_at")).getTime()).toBe(
        new Date(expectedExpiry).getTime(),
      );
    }
    expect(
      mine
        .map((row) => Number(field(row, "userId", "user_id")))
        .sort((a, b) => a - b),
    ).toEqual([U1, U2]);

    // DB 逐字：两条过期行 status/revoked_at 改写；未来行完全不动。
    const rows = await readGrantRows(ds, employeeId);
    expect(rows).toHaveLength(3);
    for (const [id, expiry] of [
      [expired1, PAST],
      [expired2, PAST_2],
    ] as const) {
      const row = rows.find((candidate) => candidate.id === id)!;
      expect(row.status).toBe("expired");
      expect(row.revokedAt).not.toBeNull();
      expect(row.revokedAt!.getTime()).toBe(row.expiryAt!.getTime());
      expect(row.expiryAt!.getTime()).toBe(new Date(expiry).getTime());
    }
    const futureAfter = rows.find((row) => row.id === futureId)!;
    expect(futureAfter.status).toBe("active");
    expect(futureAfter.revokedAt).toBeNull();
    expect(futureAfter.expiryAt!.getTime()).toBe(new Date(FUTURE).getTime());
    expect(futureAfter.updatedAt.getTime()).toBe(
      futureBefore.updatedAt.getTime(),
    );

    // 真 AuditService：2 行 trigger=sweep，逐行 detail 对得上；未来行无审计。
    const audits = await waitForAudits(ds, EXPIRE_ACTION, employeeId, 2);
    expect(audits).toHaveLength(2);
    const detailByGrant = new Map<string, any>(
      audits.map((audit): [string, any] => [
        audit.detail.grantId,
        audit.detail,
      ]),
    );
    for (const [id, userId, expiry] of [
      [expired1, U1, PAST],
      [expired2, U2, PAST_2],
    ] as const) {
      const detail = detailByGrant.get(id);
      expect(detail).toBeTruthy();
      expect(detail).toMatchObject({
        employeeId,
        grantId: id,
        userId,
        principalKind: "user",
        principalRef: null,
        trigger: "sweep",
      });
      expect(new Date(detail.expiredAt).getTime()).toBe(
        new Date(expiry).getTime(),
      );
    }
    expect(detailByGrant.has(futureId)).toBe(false);
  });

  it("C4 批量撤销：revoked=2 + DB 两行 revoked/revoked_at 非空 + 真审计；同批重提 revoked=0 skipped=2 行数不变；不存在 userId 400 零状态变化", async () => {
    const employeeId = await seedEmployee("glife-c4");
    const grant1 = await seedGrant({ employeeId, userId: U1 });
    const grant2 = await seedGrant({ employeeId, userId: U2 });
    expect(await readGrantRows(ds, employeeId)).toHaveLength(2);

    const res = await batchRevoke(employeeId, {
      userIds: [U1, U2],
      reason: "离职交接",
    });
    expectCreatedOrOk(res);
    expect(res.body).toMatchObject({ revoked: 2, skipped: 0 });
    expect(typeof res.body.revoked).toBe("number");
    expect(typeof res.body.skipped).toBe("number");
    const revokedIds = expectFlatStringArray(
      res.body.revokedGrantIds,
      "batchRevoke.revokedGrantIds",
    );
    expect([...revokedIds].sort()).toEqual([grant1, grant2].sort());
    expect(
      expectFlatNumberArray(
        res.body.skippedUserIds,
        "batchRevoke.skippedUserIds",
      ),
    ).toEqual([]);

    // 行级副作用先断言（反假绿：短路批量撤销 UPDATE 时这里先红）。
    const rows = await readGrantRows(ds, employeeId);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.status).toBe("revoked");
      expect(row.revokedAt).not.toBeNull();
    }
    const revokedAtSnapshot = new Map<string, number>(
      rows.map((row): [string, number] => [row.id, row.revokedAt!.getTime()]),
    );

    // 真 AuditService：detail 含 reason / userIds / skippedUserIds / revokedBy。
    const audits = await waitForAudits(ds, BATCH_REVOKE_ACTION, employeeId, 1);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
      action: BATCH_REVOKE_ACTION,
      resource: "employee",
      resourceId: employeeId,
      result: "success",
    });
    expect(audits[0].detail).toMatchObject({
      employeeId,
      revoked: 2,
      skipped: 0,
      reason: "离职交接",
      revokedBy: ADMIN_USER.username,
    });
    expect(
      [...audits[0].detail.userIds].sort((a: number, b: number) => a - b),
    ).toEqual([U1, U2]);
    expect(audits[0].detail.skippedUserIds).toEqual([]);

    // 同批重提：幂等，revoked=0/skipped=2，行数与 revoked_at 都不变。
    const again = await batchRevoke(employeeId, {
      userIds: [U1, U2],
      reason: "离职交接",
    });
    expectCreatedOrOk(again);
    expect(again.body).toMatchObject({ revoked: 0, skipped: 2 });
    expect(
      expectFlatStringArray(
        again.body.revokedGrantIds,
        "batchRevoke.revokedGrantIds(again)",
      ),
    ).toEqual([]);
    expect(
      [
        ...expectFlatNumberArray(
          again.body.skippedUserIds,
          "batchRevoke.skippedUserIds(again)",
        ),
      ].sort((a: number, b: number) => a - b),
    ).toEqual([U1, U2]);

    const rowsAgain = await readGrantRows(ds, employeeId);
    expect(rowsAgain).toHaveLength(2);
    for (const row of rowsAgain) {
      expect(row.status).toBe("revoked");
      expect(row.revokedAt!.getTime()).toBe(revokedAtSnapshot.get(row.id));
    }

    const auditsAgain = await waitForAudits(
      ds,
      BATCH_REVOKE_ACTION,
      employeeId,
      2,
    );
    expect(auditsAgain).toHaveLength(2);
    expect(auditsAgain[1].detail).toMatchObject({
      employeeId,
      revoked: 0,
      skipped: 2,
      reason: "离职交接",
      revokedBy: ADMIN_USER.username,
    });
    expect(auditsAgain[1].detail.userIds).toEqual([]);
    expect(
      [...auditsAgain[1].detail.skippedUserIds].sort(
        (a: number, b: number) => a - b,
      ),
    ).toEqual([U1, U2]);

    // 含不存在 userId：400 VALIDATION_FAILED，且零新增/零状态变化。
    const invalidEmployee = await seedEmployee("glife-c4-invalid");
    const untouchedGrant = await seedGrant({
      employeeId: invalidEmployee,
      userId: U4,
    });
    const invalid = await batchRevoke(invalidEmployee, {
      userIds: [U4, MISSING_USER_ID],
      reason: "不应落库",
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.errorCode).toBe("VALIDATION_FAILED");
    expect(JSON.stringify(invalid.body)).toContain(String(MISSING_USER_ID));

    const untouchedRows = await readGrantRows(ds, invalidEmployee);
    expect(untouchedRows).toHaveLength(1);
    expect(untouchedRows[0].id).toBe(untouchedGrant);
    expect(untouchedRows[0].status).toBe("active");
    expect(untouchedRows[0].revokedAt).toBeNull();
    expect(
      await readAudits(ds, BATCH_REVOKE_ACTION, invalidEmployee),
    ).toHaveLength(0);
  });

  it("C5 读面：GET /grants 对 DB active 但已过期返回 status=expired；username/email 与 seed 一致；system 行 null", async () => {
    const employeeId = await seedEmployee("glife-c5");
    const expiredId = await seedGrant({
      employeeId,
      userId: U1,
      status: "active",
      expiryAt: PAST,
    });
    const activeId = await seedGrant({
      employeeId,
      userId: U2,
      status: "active",
      expiryAt: FUTURE,
    });
    const systemId = await seedGrant({
      employeeId,
      userId: null,
      principalKind: "system",
      principalRef: "system:schedule",
      status: "active",
      expiryAt: null,
    });

    const res = await listGrants(employeeId).expect(200);
    expect(Array.isArray(res.body)).toBe(true);
    const byId = new Map<string, any>(
      res.body.map((row: any): [string, any] => [row.id, row]),
    );
    expect(byId.size).toBe(3);

    const expired = byId.get(expiredId);
    expect(expired).toBeTruthy();
    expect(expired).toMatchObject({
      id: expiredId,
      userId: U1,
      principalKind: "user",
      status: "expired",
      revokedAt: null,
    });
    expect(expired.username).toBe("glife-u401");
    expect(expired.email).toBe("glife-u401@autoflow.local");

    const active = byId.get(activeId);
    expect(active).toBeTruthy();
    expect(active).toMatchObject({
      id: activeId,
      userId: U2,
      principalKind: "user",
      status: "active",
    });
    expect(active.username).toBe("glife-u402");
    expect(active.email).toBe("glife-u402@autoflow.local");

    const system = byId.get(systemId);
    expect(system).toBeTruthy();
    expect(system).toMatchObject({
      id: systemId,
      userId: null,
      principalKind: "system",
      principalRef: "system:schedule",
      status: "active",
    });
    expect(system.username ?? null).toBeNull();
    expect(system.email ?? null).toBeNull();
  });

  it("C6 迁移 221 up/down/up：CHECK 接受 expired；down 转 revoked + 旧 CHECK 拒绝；up/down 幂等", async () => {
    const migQr = admin.createQueryRunner();
    await migQr.connect();
    try {
      await admin.query(`CREATE SCHEMA "${MIG_SCHEMA}"`);
      await bootstrapSchema(migQr, MIG_SCHEMA);
      const employeeId = await seedEmployeeOn(migQr, "glife-c6");

      // up 后：两个 CHECK 都接受 expired；expired 行可插入。
      expect(await constraintDef(migQr, "chk_employee_grant_status")).toContain(
        "expired",
      );
      expect(
        await constraintDef(migQr, "chk_employee_grant_revoked_ts"),
      ).toContain("expired");
      const expired1 = await seedGrantOn(migQr, {
        employeeId,
        userId: U1,
        status: "expired",
        expiryAt: PAST,
        revokedAt: PAST,
      });
      expect((await readGrantOn(migQr, expired1)).status).toBe("expired");

      // up 幂等：再跑一次，行与约束终态不变。
      await migration221.up(migQr);
      expect((await readGrantOn(migQr, expired1)).status).toBe("expired");
      expect(await constraintDef(migQr, "chk_employee_grant_status")).toContain(
        "expired",
      );

      // down：expired → revoked，revoked_at 保留；旧 CHECK 恢复，插 expired 被拒。
      await migration221.down(migQr);
      const afterDown = await readGrantOn(migQr, expired1);
      expect(afterDown.status).toBe("revoked");
      expect(afterDown.revokedAt).not.toBeNull();
      expect(afterDown.revokedAt!.getTime()).toBe(new Date(PAST).getTime());

      const statusDefDown = await constraintDef(
        migQr,
        "chk_employee_grant_status",
      );
      expect(statusDefDown).not.toContain("expired");
      expect(statusDefDown).toContain("active");
      expect(statusDefDown).toContain("revoked");
      expect(
        await constraintDef(migQr, "chk_employee_grant_revoked_ts"),
      ).not.toContain("expired");
      await expectSqlState(
        seedGrantOn(migQr, {
          employeeId,
          userId: U2,
          status: "expired",
          expiryAt: PAST,
          revokedAt: PAST,
        }),
        "23514",
      );

      // down 幂等：再跑一次仍收敛到旧 CHECK，已转 revoked 的行不被二次改写。
      await migration221.down(migQr);
      const afterDownAgain = await readGrantOn(migQr, expired1);
      expect(afterDownAgain.status).toBe("revoked");
      expect(afterDownAgain.revokedAt!.getTime()).toBe(
        new Date(PAST).getTime(),
      );
      expect(
        await constraintDef(migQr, "chk_employee_grant_status"),
      ).not.toContain("expired");
      await expectSqlState(
        seedGrantOn(migQr, {
          employeeId,
          userId: U2,
          status: "expired",
          expiryAt: PAST,
          revokedAt: PAST,
        }),
        "23514",
      );

      // 再 up：恢复 expired 值域；up 幂等。
      await migration221.up(migQr);
      expect(await constraintDef(migQr, "chk_employee_grant_status")).toContain(
        "expired",
      );
      const expired2 = await seedGrantOn(migQr, {
        employeeId,
        userId: U2,
        status: "expired",
        expiryAt: PAST_2,
        revokedAt: PAST_2,
      });
      expect((await readGrantOn(migQr, expired2)).status).toBe("expired");

      await migration221.up(migQr);
      expect((await readGrantOn(migQr, expired2)).status).toBe("expired");
      expect(await constraintDef(migQr, "chk_employee_grant_status")).toContain(
        "expired",
      );
    } finally {
      await migQr.query(`SET search_path TO public`);
      await migQr.query(`DROP SCHEMA IF EXISTS "${MIG_SCHEMA}" CASCADE`);
      await migQr.release();
    }
  });
});
