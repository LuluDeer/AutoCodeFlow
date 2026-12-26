/**
 * R354 员工授权申请撤销 v1 · 切片 C —— 真 PG 真实进程内集成验收（AGENTS §4.4 第 3 级）
 *
 * 契约：docs/plan/employee-grant-cancel-v1.md §2.3 C1–C4（冻结）。
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP + 真 `AuditService`
 * 写真 `audit_logs`；仅鉴权传输桩为内存替身（同既有真 PG 夹具口径）。
 *
 * 覆盖：
 *  C1 用户 A pending → cancel 200 cancelled；真 DB status/decidedAt/decidedBy/
 *     decisionNote、无 grant、`employee.grant.request.cancel` 审计 1 行；
 *     同员工再申请 201 新 pending（不占 pending 唯一槽）。
 *  C2 用户 B 撤 A 的请求 404；A 撤 approved/rejected/cancelled 均 409
 *     `EMPLOYEE_GRANT_REQUEST_NOT_PENDING`；错误路径零写入/零审计。
 *  C3 ADMIN pending 队列 / summary 不含 cancelled；`?status=cancelled` 可查且 count 正确。
 *  C4 未登录 401；不存在 404；reason 超 200 → 400；失败零副作用。
 *
 * 隔离：独立 schema `egcn_${RUN}`，只允许连 `*_test` 库；业务迁移按依赖跑
 * 209/210/211/215/217/222/224（前置 103/107/213 同既有夹具口径）；结束 DROP SCHEMA … CASCADE。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-grant-cancel-real-pg
 *
 * 反假绿（人工执行，产物在 artifacts/verification/employee-grant-cancel-v1/patch/）：
 *  ① cancel 只返回成功不写 DB ⇒ C1 的 DB status/decided 断言转红；
 *  ② 条件写去掉 `status='pending'` ⇒ C2 的 approved 行被改 cancelled 断言转红。
 *  两处均 `cp` 快照 → 临时改 → 跑红 → `cp` 逐字还原 → `diff -q` 0 → sha256 一致 → 复跑全绿。
 */
import { randomUUID } from "node:crypto";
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

import { CreateCapabilities1790000000103 } from "../src/migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../src/migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../src/migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { CreateEmployeeGrantRequest1790000000222 } from "../src/migrations/1790000000222-CreateEmployeeGrantRequest";
import { AddEmployeeGrantRequestCancelled1790000000224 } from "../src/migrations/1790000000224-AddEmployeeGrantRequestCancelled";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { EmployeeGrantRequest } from "../src/modules/employee/entities/employee-grant-request.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { User } from "../src/modules/users/entities/user.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { EmployeeDeskController } from "../src/modules/employee/employee-desk.controller";
import { EmployeeDeskService } from "../src/modules/employee/employee-desk.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
import { EmployeeGrantRequestController } from "../src/modules/employee/employee-grant-request.controller";
import { EmployeeGrantRequestService } from "../src/modules/employee/employee-grant-request.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import {
  DB,
  countRows,
  createAuditLogsTable,
  createDbHarness,
  destroyDbHarness,
  exec,
  readGrantRows,
  readRequestRow,
  seedEmployee,
  seedUser,
  type DbHarness,
} from "./employee-grant-request-real-pg.helpers";
import { CreateCapabilityVersions1790000000253 } from "../src/migrations/1790000000253-CreateCapabilityVersions";
import { AddAuditLogHashChain1790000000379 } from "../src/migrations/1790000000379-AddAuditLogHashChain";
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

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `egcn_${RUN}`;

const USER_A = {
  id: 4801,
  username: "egcn-a",
  email: "egcn-a@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USER_B = {
  id: 4802,
  username: "egcn-b",
  email: "egcn-b@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const ADMIN_USER = {
  id: 4800,
  username: "egcn-admin",
  email: "egcn-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;
const USERS = new Map<
  number,
  typeof USER_A | typeof USER_B | typeof ADMIN_USER
>([
  [USER_A.id, USER_A],
  [USER_B.id, USER_B],
  [ADMIN_USER.id, ADMIN_USER],
]);

/** 测试用认证桩：`x-test-user` 选定已 seed 的真实用户；RolesGuard 仍按真实 role 生效。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const raw = req.headers["x-test-user"];
    if (!raw) throw new UnauthorizedException();
    const user = USERS.get(Number(raw));
    if (!user) throw new UnauthorizedException();
    req.user = user;
    return true;
  },
};

/** 工位读面依赖的下游替身：本 spec 不启动会话，只满足 DI（同 employee-desk 夹具口径）。 */
const fakeSessions = {
  create: jest.fn(async () => ({ id: randomUUID(), status: "pending" })),
  finish: jest.fn(async () => undefined),
};
const fakeStream = {
  sendMessageAndResume: jest.fn(async () => ({ action: "queued" })),
};

let h: DbHarness | null = null;
let moduleRef: TestingModule;
let app: INestApplication;

// 夹具 id（beforeAll 回填）。
const ids = {
  employeeE: "", // C1：主撤销路径员工
  employeeApproved: "", // C2：已批准态申请
  employeeRejected: "", // C2：已拒绝态申请
  employeeCancelled: "", // C2/C3：已撤销态申请
  employeeGuard: "", // C2/C4：保持 pending 的保护用例员工
};

// 用例间共享的申请 id（顺序执行，同既有真 PG 夹具口径）。
const req = {
  e: "", // C1 申请 E（被撤销）
  eReapply: "", // C1 撤销后重新申请
  approved: "", // C2 approved 状态
  rejected: "", // C2 rejected 状态
  cancelledFixture: "", // C2/C3 cancelled 状态
  guard: "", // C2/C4 保持 pending
};

const asUser = (userId: number, r: request.Test): request.Test =>
  r.set("x-test-user", String(userId));

const applyAccess = (
  userId: number,
  employeeId: string,
  body: Record<string, unknown> = {},
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).post(
      `/api/employee-desk/${employeeId}/access-requests`,
    ),
  ).send(body);

const cancelAs = (
  userId: number,
  requestId: string,
  body: Record<string, unknown> = {},
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).post(
      `/api/employee-desk/access-requests/${requestId}/cancel`,
    ),
  ).send(body);

const approve = (
  id: string,
  body: Record<string, unknown> = {},
): request.Test =>
  asUser(
    ADMIN_USER.id,
    request(app.getHttpServer()).post(
      `/api/employee-grant-requests/${id}/approve`,
    ),
  ).send(body);

const reject = (id: string, body: Record<string, unknown> = {}): request.Test =>
  asUser(
    ADMIN_USER.id,
    request(app.getHttpServer()).post(
      `/api/employee-grant-requests/${id}/reject`,
    ),
  ).send(body);

const adminList = (status: string): request.Test =>
  asUser(
    ADMIN_USER.id,
    request(app.getHttpServer()).get("/api/employee-grant-requests"),
  ).query({ status, page: 1, pageSize: 100 });

const adminSummary = (): request.Test =>
  asUser(
    ADMIN_USER.id,
    request(app.getHttpServer()).get("/api/employee-grant-requests/summary"),
  );

const totals = async () => ({
  requests: await countRows(h!, "employee_grant_request", `1 = 1`, []),
  grants: await countRows(h!, "employee_grant", `1 = 1`, []),
  audits: await countRows(h!, "audit_logs", `1 = 1`, []),
  cancels: await countRows(
    h!,
    "audit_logs",
    `"action" = 'employee.grant.request.cancel'`,
    [],
  ),
});

const readCancelAudits = (resourceId: string): Promise<Record<string, any>[]> =>
  exec(
    h!,
    `SELECT "id", "userId", "username", "action", "resource", "resourceId",
            "detail", "result"
       FROM "audit_logs"
      WHERE "action" = 'employee.grant.request.cancel' AND "resourceId" = $1
      ORDER BY "id" ASC`,
    [resourceId],
  ) as Promise<Record<string, any>[]>;

beforeAll(async () => {
  h = await createDbHarness(SCHEMA);
  await createAuditLogsTable(h);
  for (const migration of [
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
    new CreateEmployeeGrantRequest1790000000222(),
    // R354：cancelled 枚举/decision CHECK（迁移 224）。
    new AddEmployeeGrantRequestCancelled1790000000224(),
    new AddCapabilityContentHash1790000000248(),
    new CreateCapabilityVersions1790000000253(),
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
  ]) {
    await migration.up(h.qr);
  }

  await seedUser(h, { ...USER_A, password: "p@ss-A-never-in-audit" });
  await seedUser(h, { ...USER_B, password: "p@ss-B-never-in-audit" });
  await seedUser(h, { ...ADMIN_USER, password: "p@ss-ADMIN-never-in-audit" });
  await exec(
    h,
    `INSERT INTO "capabilities" ("id", "key", "kind", "label", "manifest", "enabled", "createdBy")
     VALUES ($1, 'report.daily', 'skill', '日报生成', '{}'::jsonb, true, 'egcn-e2e'),
            ($2, 'notify.send', 'skill', '通知发送', '{}'::jsonb, true, 'egcn-e2e')`,
    [randomUUID(), randomUUID()],
  );

  ids.employeeE = (await seedEmployee(h, { name: "egcn-员工E" })).employeeId;
  ids.employeeApproved = (
    await seedEmployee(h, { name: "egcn-员工Approved" })
  ).employeeId;
  ids.employeeRejected = (
    await seedEmployee(h, { name: "egcn-员工Rejected" })
  ).employeeId;
  ids.employeeCancelled = (
    await seedEmployee(h, { name: "egcn-员工Cancelled" })
  ).employeeId;
  ids.employeeGuard = (
    await seedEmployee(h, { name: "egcn-员工Guard" })
  ).employeeId;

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
          EmployeeGrantRequest,
          AgentThread,
          Capability,
          User,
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
        EmployeeGrantRequest,
        AgentThread,
        Capability,
        User,
        AuditLog,
      ]),
    ],
    controllers: [EmployeeDeskController, EmployeeGrantRequestController],
    providers: [
      { provide: AgentSessionService, useValue: fakeSessions },
      { provide: AgentEventStreamService, useValue: fakeStream },
      EmployeeThreadService,
      EmployeeGrantService,
      EmployeeDeskService,
      EmployeeGrantRequestService,
      // 真 AuditService（真 repo + 真 DataSource 写真 audit_logs）。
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

  // 构造各状态夹具（全部走真 HTTP，落真 DB）。
  req.e = (
    await applyAccess(USER_A.id, ids.employeeE, {
      reason: "需要日报员工",
    }).expect(201)
  ).body.id;

  req.approved = (
    await applyAccess(USER_A.id, ids.employeeApproved, {
      reason: "申请批准态",
    }).expect(201)
  ).body.id;
  await approve(req.approved, { note: "同意" }).expect(200);

  req.rejected = (
    await applyAccess(USER_A.id, ids.employeeRejected, {
      reason: "申请拒绝态",
    }).expect(201)
  ).body.id;
  await reject(req.rejected, { note: "暂不开放" }).expect(200);

  req.cancelledFixture = (
    await applyAccess(USER_A.id, ids.employeeCancelled, {
      reason: "申请撤销态",
    }).expect(201)
  ).body.id;
  await cancelAs(USER_A.id, req.cancelledFixture, {
    reason: "重复撤销用例",
  }).expect(200);

  req.guard = (
    await applyAccess(USER_A.id, ids.employeeGuard, {
      reason: "保留 pending 供保护用例",
    }).expect(201)
  ).body.id;
});

afterAll(async () => {
  await app?.close();
  await destroyDbHarness(h, SCHEMA);
});

describe("R354 员工授权申请撤销 v1 · 真 PG 验收（C1–C4）", () => {
  it("C1 pending → cancel 200 cancelled；真 DB 决定字段/无 grant/审计 1 行/同员工可再申请", async () => {
    const pending = await readRequestRow(h!, req.e);
    expect(pending).toMatchObject({
      employeeId: ids.employeeE,
      userId: USER_A.id,
      status: "pending",
      reason: "需要日报员工",
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      grantId: null,
    });
    expect(await readGrantRows(h!, ids.employeeE, USER_A.id)).toHaveLength(0);

    const cancelled = await cancelAs(USER_A.id, req.e, {
      reason: "选错了员工",
    }).expect(200);
    expect(cancelled.body).toMatchObject({
      id: req.e,
      status: "cancelled",
    });
    expect(cancelled.body.decidedAt).toBeTruthy();

    // 反假绿①：接口返回成功不等于副作用，必须读真 DB 断言。
    const row = await readRequestRow(h!, req.e);
    expect(row).toMatchObject({
      id: req.e,
      employeeId: ids.employeeE,
      userId: USER_A.id,
      status: "cancelled",
      reason: "需要日报员工",
      decidedBy: USER_A.username,
      decisionNote: "选错了员工",
      grantId: null,
    });
    expect(row?.decidedAt).toBeTruthy();
    expect(await readGrantRows(h!, ids.employeeE, USER_A.id)).toHaveLength(0);

    const audits = await readCancelAudits(req.e);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      userId: USER_A.id,
      username: USER_A.username,
      action: "employee.grant.request.cancel",
      resource: "employee_grant_request",
      resourceId: req.e,
      result: "success",
    });
    expect(audits[0].detail).toMatchObject({
      requestId: req.e,
      employeeId: ids.employeeE,
      userId: USER_A.id,
      reason: "选错了员工",
    });

    // 撤销不占 pending 唯一槽：同员工立即再申请 201 新 pending。
    const reapply = await applyAccess(USER_A.id, ids.employeeE, {
      reason: "重新申请",
    }).expect(201);
    req.eReapply = reapply.body.id;
    expect(req.eReapply).not.toBe(req.e);
    expect(reapply.body).toMatchObject({ status: "pending" });
    expect(await readRequestRow(h!, req.eReapply)).toMatchObject({
      status: "pending",
      reason: "重新申请",
      decidedAt: null,
      grantId: null,
    });
    expect(await readRequestRow(h!, req.e)).toMatchObject({
      status: "cancelled",
      decisionNote: "选错了员工",
    });
  });

  it("C2 B 撤 A 请求 404；A 撤 approved/rejected/cancelled 均 409；错误路径零写入零审计", async () => {
    const before = await totals();
    const approvedBefore = await readRequestRow(h!, req.approved);
    const rejectedBefore = await readRequestRow(h!, req.rejected);
    const cancelledBefore = await readRequestRow(h!, req.cancelledFixture);

    const byOther = await cancelAs(USER_B.id, req.guard, {
      reason: "不是我的",
    });
    const approvedRes = await cancelAs(USER_A.id, req.approved, {
      reason: "再撤一次",
    });
    const rejectedRes = await cancelAs(USER_A.id, req.rejected, {
      reason: "再撤一次",
    });
    const cancelledRes = await cancelAs(USER_A.id, req.cancelledFixture, {
      reason: "再撤一次",
    });

    // 反假绿②：先断言 DB 未被改动——条件写若去掉 status='pending'，
    // approved 行会被改成 cancelled（此断言即为红点，先于 HTTP 状态码）。
    expect(await readRequestRow(h!, req.approved)).toMatchObject({
      status: "approved",
      decidedBy: ADMIN_USER.username,
      grantId: approvedBefore?.grantId,
      decisionNote: approvedBefore?.decisionNote ?? null,
    });
    expect((await readRequestRow(h!, req.approved))?.decidedAt).toEqual(
      approvedBefore?.decidedAt,
    );
    expect(await readRequestRow(h!, req.rejected)).toMatchObject({
      status: "rejected",
      decidedBy: ADMIN_USER.username,
      decisionNote: "暂不开放",
      grantId: null,
    });
    expect((await readRequestRow(h!, req.rejected))?.decidedAt).toEqual(
      rejectedBefore?.decidedAt,
    );
    expect(await readRequestRow(h!, req.cancelledFixture)).toMatchObject({
      status: "cancelled",
      decidedBy: USER_A.username,
      decisionNote: "重复撤销用例",
      grantId: null,
    });
    expect((await readRequestRow(h!, req.cancelledFixture))?.decidedAt).toEqual(
      cancelledBefore?.decidedAt,
    );
    expect(await readRequestRow(h!, req.guard)).toMatchObject({
      status: "pending",
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      grantId: null,
    });

    expect(byOther.status).toBe(404);
    expect(byOther.body.errorCode).toBe("EMPLOYEE_GRANT_REQUEST_NOT_FOUND");
    for (const res of [approvedRes, rejectedRes, cancelledRes]) {
      expect(res.status).toBe(409);
      expect(res.body.errorCode).toBe("EMPLOYEE_GRANT_REQUEST_NOT_PENDING");
    }

    const after = await totals();
    expect(after).toEqual(before);
  });

  it("C3 ADMIN pending 队列/summary 不含 cancelled；?status=cancelled 可查且 count 正确", async () => {
    const cancelledIds = [req.e, req.cancelledFixture];
    const pendingDb = await countRows(
      h!,
      "employee_grant_request",
      `"status" = $1`,
      ["pending"],
    );
    const cancelledDb = await countRows(
      h!,
      "employee_grant_request",
      `"status" = $1`,
      ["cancelled"],
    );
    expect(cancelledDb).toBeGreaterThanOrEqual(2);

    const pendingList = await adminList("pending").expect(200);
    expect(pendingList.body.total).toBe(pendingDb);
    expect(pendingList.body.data).toHaveLength(pendingDb);
    for (const row of pendingList.body.data as Record<string, any>[]) {
      expect(row.status).toBe("pending");
      expect(cancelledIds).not.toContain(row.id);
    }

    const cancelledList = await adminList("cancelled").expect(200);
    expect(cancelledList.body.total).toBe(cancelledDb);
    expect(cancelledList.body.data).toHaveLength(cancelledDb);
    const returnedIds = (cancelledList.body.data as Record<string, any>[]).map(
      (row) => row.id,
    );
    for (const id of cancelledIds) {
      expect(returnedIds).toContain(id);
    }
    for (const row of cancelledList.body.data as Record<string, any>[]) {
      expect(row.status).toBe("cancelled");
    }

    const summary = await adminSummary().expect(200);
    expect(summary.body.pending).toBe(pendingDb);
    expect(summary.body.pending).not.toBe(pendingDb + cancelledDb);
  });

  it("C4 未登录 401；不存在 404；reason 超 200 → 400；失败零副作用", async () => {
    const before = await totals();
    const guardBefore = await readRequestRow(h!, req.guard);
    const missingId = randomUUID();

    const anonymous = await request(app.getHttpServer())
      .post(`/api/employee-desk/access-requests/${req.guard}/cancel`)
      .send({ reason: "未登录" })
      .expect(401);
    expect(anonymous.body).toBeTruthy();

    const missing = await cancelAs(USER_A.id, missingId, {
      reason: "不存在",
    }).expect(404);
    expect(missing.body.errorCode).toBe("EMPLOYEE_GRANT_REQUEST_NOT_FOUND");

    const tooLong = await cancelAs(USER_A.id, req.guard, {
      reason: "x".repeat(201),
    }).expect(400);
    expect(tooLong.body).toBeTruthy();

    expect(await readRequestRow(h!, req.guard)).toMatchObject({
      status: "pending",
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      grantId: null,
    });
    expect((await readRequestRow(h!, req.guard))?.decidedAt).toEqual(
      guardBefore?.decidedAt,
    );
    expect(await readRequestRow(h!, missingId)).toBeUndefined();

    const after = await totals();
    expect(after).toEqual(before);
  });
});
