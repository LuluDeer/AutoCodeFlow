/**
 * R347 员工授权申请 v1 · 切片 C —— 真 PG 真实进程内集成验收（AGENTS §4.4 第 3 级）
 *
 * 契约：docs/plan/employee-grant-request-v1.md §2.3 C1–C6（冻结）。
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP + 真 `AuditService`
 * 写真 `audit_logs`；仅鉴权传输桩为内存替身（同既有真 PG 夹具口径）。
 *
 * 覆盖：
 *  C1 申请 201 pending / directory 状态 pending / 重复申请 409 / 跨用户隔离；
 *  C2 ADMIN pending 队列（员工/申请人/理由）+ summary 计数 + 非 ADMIN 403；
 *  C3 ADMIN approve → 200 approved + grantId；真 `employee_grant` active 行；
 *     A 的 `GET /employee-desk` 出现 E；重复 approve 409 且 grant 行数不变；
 *  C4 reject(note) → rejected 无 grant；同员工再申请 201 新 pending，rejected 历史保留；
 *  C5 真 `audit_logs` 三类 action 正确行，detail 字段按动作齐全，无密码/令牌；
 *  C6 不存在 request 404 / 非 pending 409 / 未发布员工 409，失败零副作用。
 *
 * 隔离：独立 schema `egreq_${RUN}`，只允许连 `*_test` 库；业务迁移按依赖跑
 * 103（capabilities）+ 209 / 210 / 211 / 215 / 222；结束 DROP SCHEMA … CASCADE。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-grant-request-real-pg
 *
 * 反假绿（人工执行，产物在 artifacts/verification/employee-grant-request-v1/patch/）：
 *  ① approve 事务只改 request status、不插 grant ⇒ C3 的 grant 行 / desk 可见断言转红；
 *  ② directory 的 grantState 去掉 pending 映射 ⇒ C1 状态断言转红。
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
const SCHEMA = `egreq_${RUN}`;

const USER_A = {
  id: 4701,
  username: "egreq-a",
  email: "egreq-a@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USER_B = {
  id: 4702,
  username: "egreq-b",
  email: "egreq-b@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const ADMIN_USER = {
  id: 4700,
  username: "egreq-admin",
  email: "egreq-admin@autoflow.local",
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
  employeeE: "", // C1/C3：主路径员工
  employeeF: "", // C4：拒绝后重新申请
  employeeDraft: "", // C6：员工未发布
  employeeVersionDraft: "", // C6：当前版本未发布
  employeeApproveDraft: "", // C6：申请后转 draft，approve 必须拒绝
};

// 用例间共享的申请 id（顺序执行，同既有真 PG 夹具口径）。
const req = {
  e: "", // C1 申请 E
  fRejected: "", // C4 第一次申请 F（被拒）
  fPending: "", // C4 第二次申请 F
  approveDraft: "", // C6 申请后转 draft
};

const asUser = (userId: number, r: request.Test): request.Test =>
  r.set("x-test-user", String(userId));

const getDirectory = (userId: number): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get("/api/employee-desk/directory"),
  ).query({ page: 1, pageSize: 100 });

const getMyRequests = (userId: number): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get("/api/employee-desk/access-requests"),
  ).query({ page: 1, pageSize: 100 });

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

function directoryItem(
  body: Record<string, any>,
  employeeId: string,
): Record<string, any> | undefined {
  return (body.data as Record<string, any>[]).find(
    (row) => row.employeeId === employeeId,
  );
}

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
     VALUES ($1, 'report.daily', 'skill', '日报生成', '{}'::jsonb, true, 'egreq-e2e'),
            ($2, 'notify.send', 'skill', '通知发送', '{}'::jsonb, true, 'egreq-e2e')`,
    [randomUUID(), randomUUID()],
  );

  const e = await seedEmployee(h, {
    name: "egreq-员工E",
    capabilitySet: ["report.daily"],
  });
  ids.employeeE = e.employeeId;
  const f = await seedEmployee(h, {
    name: "egreq-员工F",
    capabilitySet: ["notify.send"],
  });
  ids.employeeF = f.employeeId;
  const draft = await seedEmployee(h, {
    name: "egreq-员工Draft",
    employeeStatus: "draft",
    capabilitySet: ["report.daily"],
  });
  ids.employeeDraft = draft.employeeId;
  const versionDraft = await seedEmployee(h, {
    name: "egreq-员工版本Draft",
    versionStatus: "draft",
    capabilitySet: ["report.daily"],
  });
  ids.employeeVersionDraft = versionDraft.employeeId;
  const approveDraft = await seedEmployee(h, {
    name: "egreq-员工审批前发布",
    capabilitySet: ["report.daily"],
  });
  ids.employeeApproveDraft = approveDraft.employeeId;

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
});

afterAll(async () => {
  await app?.close();
  await destroyDbHarness(h, SCHEMA);
});

describe("R347 员工授权申请 v1 · 真 PG 验收（C1–C6）", () => {
  it("C1 申请 201 pending；directory 状态 pending；重复申请 409；B 隔离", async () => {
    const before = await getDirectory(USER_A.id).expect(200);
    expect(directoryItem(before.body, ids.employeeE)).toMatchObject({
      grantState: "none",
      pendingRequestId: null,
    });

    const created = await applyAccess(USER_A.id, ids.employeeE, {
      reason: "需要日报员工",
    }).expect(201);
    req.e = created.body.id;
    expect(created.body).toMatchObject({ status: "pending" });
    expect(created.body.requestedAt).toBeTruthy();

    const row = await readRequestRow(h!, req.e);
    expect(row).toMatchObject({
      employeeId: ids.employeeE,
      userId: USER_A.id,
      status: "pending",
      reason: "需要日报员工",
      decisionNote: null,
      decidedAt: null,
      decidedBy: null,
      grantId: null,
    });

    const dirA = await getDirectory(USER_A.id).expect(200);
    expect(directoryItem(dirA.body, ids.employeeE)).toMatchObject({
      grantState: "pending",
      pendingRequestId: req.e,
    });
    const mine = await getMyRequests(USER_A.id).expect(200);
    expect(mine.body.total).toBe(1);
    expect(mine.body.data[0]).toMatchObject({
      id: req.e,
      employeeId: ids.employeeE,
      employeeName: "egreq-员工E",
      status: "pending",
      reason: "需要日报员工",
    });

    const again = await applyAccess(USER_A.id, ids.employeeE, {
      reason: "重复申请",
    }).expect(409);
    expect(again.body.errorCode).toBe("EMPLOYEE_GRANT_REQUEST_PENDING");
    expect(
      await countRows(
        h!,
        "employee_grant_request",
        `"employee_id" = $1 AND "user_id" = $2`,
        [ids.employeeE, USER_A.id],
      ),
    ).toBe(1);

    const dirB = await getDirectory(USER_B.id).expect(200);
    expect(directoryItem(dirB.body, ids.employeeE)).toMatchObject({
      grantState: "none",
      pendingRequestId: null,
    });
    const bRequests = await getMyRequests(USER_B.id).expect(200);
    expect(bRequests.body.total).toBe(0);
    expect(bRequests.body.data).toHaveLength(0);
  });

  it("C2 ADMIN pending 队列含员工/申请人/理由；summary 计数；非 ADMIN 403", async () => {
    const list = await adminList("pending").expect(200);
    expect(list.body.total).toBe(1);
    const item = (list.body.data as Record<string, any>[]).find(
      (row) => row.id === req.e,
    );
    expect(item).toMatchObject({
      id: req.e,
      employeeId: ids.employeeE,
      employeeName: "egreq-员工E",
      userId: USER_A.id,
      username: USER_A.username,
      email: USER_A.email,
      status: "pending",
      reason: "需要日报员工",
    });
    expect(item?.requestedAt).toBeTruthy();

    const summary = await adminSummary().expect(200);
    expect(summary.body).toMatchObject({ pending: 1 });

    await asUser(
      USER_A.id,
      request(app.getHttpServer())
        .get("/api/employee-grant-requests")
        .query({ status: "pending" }),
    ).expect(403);
    await asUser(
      USER_A.id,
      request(app.getHttpServer()).get("/api/employee-grant-requests/summary"),
    ).expect(403);
  });

  it("C3 approve → 200 approved + grantId；真 grant 行 + desk 可见；重复 approve 409 行数不变", async () => {
    expect(await readGrantRows(h!, ids.employeeE, USER_A.id)).toHaveLength(0);
    const deskBefore = await asUser(
      USER_A.id,
      request(app.getHttpServer()).get("/api/employee-desk"),
    ).expect(200);
    expect(
      (deskBefore.body.data as Record<string, any>[]).map((r) => r.employeeId),
    ).not.toContain(ids.employeeE);

    const res = await approve(req.e, { note: "同意开通" }).expect(200);
    const grantId = res.body.grantId as string;
    expect(grantId).toBeTruthy();
    expect(res.body).toMatchObject({
      id: req.e,
      status: "approved",
      grantId,
    });
    expect(res.body.decidedAt).toBeTruthy();

    const grants = await readGrantRows(h!, ids.employeeE, USER_A.id);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      id: grantId,
      employeeId: ids.employeeE,
      userId: USER_A.id,
      principalKind: "user",
      principalRef: null,
      capabilitySubset: [],
      scopeJson: {},
      quota: {},
      deviceBinding: [],
      expiryAt: null,
      status: "active",
      grantedBy: ADMIN_USER.username,
      revokedAt: null,
    });

    const requestRow = await readRequestRow(h!, req.e);
    expect(requestRow).toMatchObject({
      status: "approved",
      decidedBy: ADMIN_USER.username,
      grantId,
    });
    expect(requestRow?.decidedAt).toBeTruthy();

    const deskA = await asUser(
      USER_A.id,
      request(app.getHttpServer()).get("/api/employee-desk"),
    ).expect(200);
    const deskRow = (deskA.body.data as Record<string, any>[]).find(
      (r) => r.employeeId === ids.employeeE,
    );
    expect(deskRow).toBeTruthy();
    expect(deskRow?.grant.id).toBe(grantId);
    expect(deskRow?.capabilities).toEqual([
      { key: "report.daily", label: "日报生成" },
    ]);

    const countBefore = await countRows(
      h!,
      "employee_grant",
      `"employee_id" = $1`,
      [ids.employeeE],
    );
    const repeat = await approve(req.e, { note: "再批一次" }).expect(409);
    expect(repeat.body.errorCode).toBe("EMPLOYEE_GRANT_REQUEST_NOT_PENDING");
    expect(
      await countRows(h!, "employee_grant", `"employee_id" = $1`, [
        ids.employeeE,
      ]),
    ).toBe(countBefore);
    expect((await readRequestRow(h!, req.e))?.grantId).toBe(grantId);
  });

  it("C4 reject(note) → rejected 无 grant；同员工再申请 201 新 pending，rejected 保留", async () => {
    const created = await applyAccess(USER_A.id, ids.employeeF, {
      reason: "需要通知员工",
    }).expect(201);
    req.fRejected = created.body.id;
    expect(await readGrantRows(h!, ids.employeeF, USER_A.id)).toHaveLength(0);

    const rejected = await reject(req.fRejected, { note: "暂不开放" }).expect(
      200,
    );
    expect(rejected.body).toMatchObject({
      id: req.fRejected,
      status: "rejected",
    });
    expect(rejected.body.decidedAt).toBeTruthy();
    expect(await readRequestRow(h!, req.fRejected)).toMatchObject({
      status: "rejected",
      decisionNote: "暂不开放",
      decidedBy: ADMIN_USER.username,
      grantId: null,
      reason: "需要通知员工",
    });
    expect(
      await countRows(
        h!,
        "employee_grant",
        `"employee_id" = $1 AND "user_id" = $2`,
        [ids.employeeF, USER_A.id],
      ),
    ).toBe(0);

    const again = await applyAccess(USER_A.id, ids.employeeF, {
      reason: "再试一次",
    }).expect(201);
    req.fPending = again.body.id;
    expect(again.body.status).toBe("pending");
    expect(await readRequestRow(h!, req.fRejected)).toMatchObject({
      status: "rejected",
      decisionNote: "暂不开放",
    });
    expect(await readRequestRow(h!, req.fPending)).toMatchObject({
      status: "pending",
      reason: "再试一次",
    });
    expect(
      await countRows(
        h!,
        "employee_grant_request",
        `"employee_id" = $1 AND "user_id" = $2 AND "status" = 'rejected'`,
        [ids.employeeF, USER_A.id],
      ),
    ).toBe(1);
    expect(
      await countRows(
        h!,
        "employee_grant_request",
        `"employee_id" = $1 AND "user_id" = $2 AND "status" = 'pending'`,
        [ids.employeeF, USER_A.id],
      ),
    ).toBe(1);
    const dir = await getDirectory(USER_A.id).expect(200);
    expect(directoryItem(dir.body, ids.employeeF)).toMatchObject({
      grantState: "pending",
      pendingRequestId: req.fPending,
    });
  });

  it("C5 真 audit_logs：create/approve/reject 三类 action 正确行，detail 齐全，无密码/令牌", async () => {
    const actions = [
      "employee.grant.request.create",
      "employee.grant.request.approve",
      "employee.grant.request.reject",
    ];
    const rows = (await exec(
      h!,
      `SELECT "id", "userId", "username", "action", "resource", "resourceId",
              "detail", "result"
         FROM "audit_logs"
        WHERE "action" = ANY($1::text[])
        ORDER BY "id" ASC`,
      [actions],
    )) as Record<string, any>[];
    const byAction = new Map<string, Record<string, any>[]>();
    for (const action of actions) {
      byAction.set(
        action,
        rows.filter((row) => row.action === action),
      );
    }

    const creates = byAction.get("employee.grant.request.create") ?? [];
    expect(creates).toHaveLength(3);
    const createRow = creates.find((row) => row.resourceId === req.e);
    expect(createRow).toMatchObject({
      userId: USER_A.id,
      username: USER_A.username,
      resource: "employee_grant_request",
      resourceId: req.e,
      result: "success",
    });
    expect(createRow?.detail).toMatchObject({
      employeeId: ids.employeeE,
      userId: USER_A.id,
      reason: "需要日报员工",
    });
    expect(createRow?.detail.requestedAt).toBeTruthy();

    const approves = byAction.get("employee.grant.request.approve") ?? [];
    expect(approves).toHaveLength(1);
    expect(approves[0]).toMatchObject({
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
      resource: "employee_grant_request",
      resourceId: req.e,
      result: "success",
    });
    expect(approves[0].detail).toMatchObject({
      requestId: req.e,
      employeeId: ids.employeeE,
      userId: USER_A.id,
      grantId: (await readRequestRow(h!, req.e))?.grantId,
      note: "同意开通",
      decidedBy: ADMIN_USER.username,
    });

    const rejects = byAction.get("employee.grant.request.reject") ?? [];
    expect(rejects).toHaveLength(1);
    expect(rejects[0]).toMatchObject({
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
      resource: "employee_grant_request",
      resourceId: req.fRejected,
      result: "success",
    });
    expect(rejects[0].detail).toMatchObject({
      requestId: req.fRejected,
      employeeId: ids.employeeF,
      userId: USER_A.id,
      note: "暂不开放",
      decidedBy: ADMIN_USER.username,
    });
    expect(rejects[0].detail.grantId ?? null).toBeNull();

    for (const row of rows) {
      const text = JSON.stringify(row);
      expect(text).not.toMatch(
        /password|passwd|token|secret|authorization|bearer/i,
      );
      expect(text).not.toContain("p@ss-");
    }
  });

  it("C6 保护：404 / 非 pending 409 / 未发布 409，失败零副作用", async () => {
    const totalRequests = () =>
      countRows(h!, "employee_grant_request", `1 = 1`, []);
    const totalGrants = () => countRows(h!, "employee_grant", `1 = 1`, []);
    const totalAudits = () => countRows(h!, "audit_logs", `1 = 1`, []);
    const before = {
      requests: await totalRequests(),
      grants: await totalGrants(),
      audits: await totalAudits(),
    };

    const missing = await approve(randomUUID(), { note: "不存在" }).expect(404);
    expect(missing.body.errorCode).toBe("EMPLOYEE_GRANT_REQUEST_NOT_FOUND");
    const missingReject = await reject(randomUUID()).expect(404);
    expect(missingReject.body.errorCode).toBe(
      "EMPLOYEE_GRANT_REQUEST_NOT_FOUND",
    );

    const approveApproved = await approve(req.e).expect(409);
    expect(approveApproved.body.errorCode).toBe(
      "EMPLOYEE_GRANT_REQUEST_NOT_PENDING",
    );
    const rejectApproved = await reject(req.e).expect(409);
    expect(rejectApproved.body.errorCode).toBe(
      "EMPLOYEE_GRANT_REQUEST_NOT_PENDING",
    );
    const approveRejected = await approve(req.fRejected).expect(409);
    expect(approveRejected.body.errorCode).toBe(
      "EMPLOYEE_GRANT_REQUEST_NOT_PENDING",
    );

    expect(await totalRequests()).toBe(before.requests);
    expect(await totalGrants()).toBe(before.grants);
    expect(await totalAudits()).toBe(before.audits);

    const draftApply = await applyAccess(USER_A.id, ids.employeeDraft, {
      reason: "未发布员工",
    }).expect(409);
    expect(draftApply.body.errorCode).toBe("EMPLOYEE_NOT_PUBLISHED");
    const versionDraftApply = await applyAccess(
      USER_A.id,
      ids.employeeVersionDraft,
      { reason: "版本未发布" },
    ).expect(409);
    expect(versionDraftApply.body.errorCode).toBe("EMPLOYEE_NOT_PUBLISHED");
    for (const employeeId of [ids.employeeDraft, ids.employeeVersionDraft]) {
      expect(
        await countRows(h!, "employee_grant_request", `"employee_id" = $1`, [
          employeeId,
        ]),
      ).toBe(0);
      expect(
        await countRows(
          h!,
          "audit_logs",
          `"action" = 'employee.grant.request.create' AND "detail"->>'employeeId' = $1`,
          [employeeId],
        ),
      ).toBe(0);
    }

    // 审批时发布状态已变：申请保持 pending，零 grant、零 approve 审计。
    const created = await applyAccess(USER_A.id, ids.employeeApproveDraft, {
      reason: "审批前发布",
    }).expect(201);
    req.approveDraft = created.body.id;
    await exec(h!, `UPDATE "employee" SET "status" = 'draft' WHERE "id" = $1`, [
      ids.employeeApproveDraft,
    ]);
    const blocked = await approve(req.approveDraft, { note: "批准" }).expect(
      409,
    );
    expect(blocked.body.errorCode).toBe("EMPLOYEE_NOT_PUBLISHED");
    const blockedRow = await readRequestRow(h!, req.approveDraft);
    expect(blockedRow).toMatchObject({
      status: "pending",
      grantId: null,
    });
    expect(blockedRow?.decidedAt).toBeNull();
    expect(
      await countRows(h!, "employee_grant", `"employee_id" = $1`, [
        ids.employeeApproveDraft,
      ]),
    ).toBe(0);
    expect(
      await countRows(
        h!,
        "audit_logs",
        `"action" = 'employee.grant.request.approve' AND "resourceId" = $1`,
        [req.approveDraft],
      ),
    ).toBe(0);

    // 已有 active grant 后再申请：409 EMPLOYEE_GRANT_ALREADY_ACTIVE，零新申请。
    const activeAgain = await applyAccess(USER_A.id, ids.employeeE, {
      reason: "已有授权",
    }).expect(409);
    expect(activeAgain.body.errorCode).toBe("EMPLOYEE_GRANT_ALREADY_ACTIVE");
    expect(
      await countRows(
        h!,
        "employee_grant_request",
        `"employee_id" = $1 AND "user_id" = $2`,
        [ids.employeeE, USER_A.id],
      ),
    ).toBe(1);
  });
});
