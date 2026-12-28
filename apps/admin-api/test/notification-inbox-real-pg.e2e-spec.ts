/**
 * R359 站内通知中心 v1 · 切片 C —— 真 PG 真实进程内集成验收（AGENTS §4.4 第 3 级）
 *
 * 契约：docs/plan/notification-inbox-v1.md §2.3 C1–C3（冻结）。
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP + 真 AuditService
 * 写真 audit_logs；仅鉴权传输桩为内存替身（同既有真 PG 夹具口径）。
 *
 * 覆盖：
 *  C1 用户 A 申请 → ADMIN approve → A 收件箱 1 行正确 kind/payload、unread=1；
 *     reject 同理；真 employee_grant / 真 audit_logs 行为不变；
 *  C2 B 收件箱不含 A 通知；B 标记 A 通知 404 且 DB 零影响；A 单条/全部已读
 *     count=0 且幂等；
 *  C3 注入通知写入失败不回滚 approve/reject；分页 20/100；非法 id 400；无登录 401。
 *
 * 隔离：独立 schema `ntin_${RUN}`，只允许连 `*_test` 库；业务迁移按依赖跑
 * 103/107/209/210/211/213/215/217/222/227（后 7 条为 §2.3 必需，前 3 条为
 * Capability/AgentThread 实体与 trigger 前置）；结束 DROP SCHEMA … CASCADE。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand notification-inbox-real-pg
 *
 * 反假绿（人工执行，产物在 artifacts/verification/notification-inbox-v1/patch/）：
 *  ① approve/reject 不写通知 ⇒ C1 的 user_notification 行断言转红；
 *  ② 收件箱查询去掉 user_id ⇒ C2 的跨用户隔离断言转红。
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
import { CreateUserNotification1790000000227 } from "../src/migrations/1790000000227-CreateUserNotification";
import { CreateApprovalDelegations1790000000295 } from "../src/migrations/1790000000295-CreateApprovalDelegations";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { EmployeeGrantRequest } from "../src/modules/employee/entities/employee-grant-request.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { User } from "../src/modules/users/entities/user.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { UserNotification } from "../src/modules/user-notification/entities/user-notification.entity";

import { EmployeeDeskController } from "../src/modules/employee/employee-desk.controller";
import { EmployeeDeskService } from "../src/modules/employee/employee-desk.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
import { EmployeeGrantRequestController } from "../src/modules/employee/employee-grant-request.controller";
import { EmployeeGrantRequestService } from "../src/modules/employee/employee-grant-request.service";
import { UserNotificationController } from "../src/modules/user-notification/user-notification.controller";
import { UserNotificationService } from "../src/modules/user-notification/user-notification.service";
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
const SCHEMA = `ntin_${RUN}`;

const USER_A = {
  id: 4711,
  username: "ntin-a",
  email: "ntin-a@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USER_B = {
  id: 4712,
  username: "ntin-b",
  email: "ntin-b@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USER_C = {
  id: 4713,
  username: "ntin-c",
  email: "ntin-c@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const ADMIN_USER = {
  id: 4710,
  username: "ntin-admin",
  email: "ntin-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;
type SeedUser =
  typeof USER_A | typeof USER_B | typeof USER_C | typeof ADMIN_USER;
const USERS = new Map<number, SeedUser>([
  [USER_A.id, USER_A],
  [USER_B.id, USER_B],
  [USER_C.id, USER_C],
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

const ids = {
  employeeE: "", // C1 approve
  employeeF: "", // C1 reject
  employeeG: "", // C3 故障注入 approve
  employeeH: "", // C3 故障注入 reject
};

const req = {
  eApproved: "",
  fRejected: "",
  gFaultApprove: "",
  hFaultReject: "",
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

const listNotifications = (
  userId: number,
  query: Record<string, number> = {},
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get("/api/user-notifications"),
  ).query(query);

const unreadCount = (userId: number): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get("/api/user-notifications/unread-count"),
  );

const markRead = (userId: number, id: string): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).post(`/api/user-notifications/${id}/read`),
  );

const markAllRead = (userId: number): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).post("/api/user-notifications/read-all"),
  );

interface NotificationRow {
  id: string;
  userId: number;
  kind: string;
  payload: Record<string, any>;
  readAt: string | null;
  createdAt: string;
}

const NOTIFICATION_SELECT = `
  SELECT "id", "user_id" AS "userId", "kind", "payload",
         "read_at" AS "readAt", "created_at" AS "createdAt"
    FROM "user_notification"`;

async function notificationRows(
  h: DbHarness,
  userId: number,
): Promise<NotificationRow[]> {
  return (await exec(
    h,
    `${NOTIFICATION_SELECT} WHERE "user_id" = $1 ORDER BY "created_at" DESC, "id" DESC`,
    [userId],
  )) as NotificationRow[];
}

async function notificationById(
  h: DbHarness,
  id: string,
): Promise<NotificationRow | undefined> {
  const rows = (await exec(h, `${NOTIFICATION_SELECT} WHERE "id" = $1`, [
    id,
  ])) as NotificationRow[];
  return rows[0];
}

async function decisionNotificationsForRequest(
  h: DbHarness,
  requestId: string,
): Promise<NotificationRow[]> {
  const rows = (await exec(
    h,
    `${NOTIFICATION_SELECT} WHERE "payload"->>'requestId' = $1`,
    [requestId],
  )) as NotificationRow[];
  // 仅有一名启用的管理员且无委托；提交时就已送达待办，早于审批结果的故障注入。
  const pending = "employee.grant.request.pending";
  expect(rows.filter((row) => row.kind === pending)).toMatchObject([
    { userId: ADMIN_USER.id, payload: { requesterUserId: USER_A.id } },
  ]);
  return rows.filter((row) => row.kind !== pending);
}

async function countAudit(
  h: DbHarness,
  action: string,
  resourceId: string,
): Promise<number> {
  return countRows(h, "audit_logs", `"action" = $1 AND "resourceId" = $2`, [
    action,
    resourceId,
  ]);
}

beforeAll(async () => {
  h = await createDbHarness(SCHEMA);
  await h.qr.query(`SET search_path TO "${SCHEMA}"`);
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
    new CreateUserNotification1790000000227(),
    new CreateApprovalDelegations1790000000295(),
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
  await seedUser(h, { ...USER_C, password: "p@ss-C-never-in-audit" });
  await seedUser(h, { ...ADMIN_USER, password: "p@ss-ADMIN-never-in-audit" });
  await exec(
    h,
    `INSERT INTO "capabilities" ("id", "key", "kind", "label", "manifest", "enabled", "createdBy")
     VALUES ($1, 'report.daily', 'skill', '日报生成', '{}'::jsonb, true, 'ntin-e2e'),
            ($2, 'notify.send', 'skill', '通知发送', '{}'::jsonb, true, 'ntin-e2e')`,
    [randomUUID(), randomUUID()],
  );

  const e = await seedEmployee(h, {
    name: "ntin-员工E",
    capabilitySet: ["report.daily"],
  });
  ids.employeeE = e.employeeId;
  const f = await seedEmployee(h, {
    name: "ntin-员工F",
    capabilitySet: ["notify.send"],
  });
  ids.employeeF = f.employeeId;
  const g = await seedEmployee(h, {
    name: "ntin-员工G",
    capabilitySet: ["report.daily"],
  });
  ids.employeeG = g.employeeId;
  const i = await seedEmployee(h, {
    name: "ntin-员工H",
    capabilitySet: ["notify.send"],
  });
  ids.employeeH = i.employeeId;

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
          UserNotification,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA}` },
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
        UserNotification,
      ]),
    ],
    controllers: [
      EmployeeDeskController,
      EmployeeGrantRequestController,
      UserNotificationController,
    ],
    providers: [
      { provide: AgentSessionService, useValue: fakeSessions },
      { provide: AgentEventStreamService, useValue: fakeStream },
      EmployeeThreadService,
      EmployeeGrantService,
      EmployeeDeskService,
      EmployeeGrantRequestService,
      UserNotificationService,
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

describe("R359 站内通知中心 v1 · 真 PG 验收（C1–C3 + 反假绿）", () => {
  it("C1 approve → A 收件箱 1 行 kind/payload + unread=1；grant/审计不变", async () => {
    expect(await notificationRows(h!, USER_A.id)).toHaveLength(0);
    expect((await unreadCount(USER_A.id).expect(200)).body).toMatchObject({
      count: 0,
    });

    const created = await applyAccess(USER_A.id, ids.employeeE, {
      reason: "需要日报员工",
    }).expect(201);
    req.eApproved = created.body.id;
    expect(created.body.status).toBe("pending");

    const res = await approve(req.eApproved, { note: "同意开通" }).expect(200);
    const grantId = res.body.grantId as string;
    expect(grantId).toBeTruthy();
    expect(res.body).toMatchObject({
      id: req.eApproved,
      status: "approved",
      grantId,
    });

    const rows = await decisionNotificationsForRequest(h!, req.eApproved);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: USER_A.id,
      kind: "employee.grant.request.approved",
      readAt: null,
    });
    expect(rows[0].id).toBeTruthy();
    expect(rows[0].createdAt).toBeTruthy();
    expect(rows[0].payload).toMatchObject({
      requestId: req.eApproved,
      employeeId: ids.employeeE,
      grantId,
      note: "同意开通",
      decidedBy: ADMIN_USER.username,
    });

    const listed = await listNotifications(USER_A.id).expect(200);
    expect(listed.body.total).toBe(1);
    const item = (listed.body.data as Record<string, any>[]).find(
      (row) => row.id === rows[0].id,
    );
    expect(item).toMatchObject({
      id: rows[0].id,
      kind: rows[0].kind,
      payload: rows[0].payload,
      readAt: null,
    });
    expect(item?.createdAt).toBeTruthy();
    expect(item).not.toHaveProperty("userId");

    expect((await unreadCount(USER_A.id).expect(200)).body).toMatchObject({
      count: 1,
    });

    // grant/审计行为不被通知写入改变。
    const grants = await readGrantRows(h!, ids.employeeE, USER_A.id);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ id: grantId, status: "active" });
    expect(
      await countAudit(h!, "employee.grant.request.approve", req.eApproved),
    ).toBe(1);
  });

  it("C1 reject → A 收件箱 1 行 kind/payload + unread 累加；无 grant；审计不变", async () => {
    const created = await applyAccess(USER_A.id, ids.employeeF, {
      reason: "需要通知员工",
    }).expect(201);
    req.fRejected = created.body.id;

    const res = await reject(req.fRejected, { note: "暂不开放" }).expect(200);
    expect(res.body).toMatchObject({ id: req.fRejected, status: "rejected" });

    const rows = await decisionNotificationsForRequest(h!, req.fRejected);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: USER_A.id,
      kind: "employee.grant.request.rejected",
      readAt: null,
    });
    expect(rows[0].payload).toMatchObject({
      requestId: req.fRejected,
      employeeId: ids.employeeF,
      note: "暂不开放",
      decidedBy: ADMIN_USER.username,
    });
    expect(rows[0].payload.grantId ?? null).toBeNull();

    expect((await unreadCount(USER_A.id).expect(200)).body).toMatchObject({
      count: 2,
    });
    expect(await readGrantRows(h!, ids.employeeF, USER_A.id)).toHaveLength(0);
    expect(
      await countAudit(h!, "employee.grant.request.reject", req.fRejected),
    ).toBe(1);
    expect(
      await decisionNotificationsForRequest(h!, req.eApproved),
    ).toHaveLength(1);
  });

  it("C2 B 隔离 + 标记 A 通知 404/零影响 + A 单条/全部已读 count=0 且幂等", async () => {
    const aRows = await notificationRows(h!, USER_A.id);
    expect(aRows).toHaveLength(2);
    const notifA = aRows.find(
      (row) => row.kind === "employee.grant.request.approved",
    );
    expect(notifA).toBeTruthy();

    const bList = await listNotifications(USER_B.id).expect(200);
    expect(bList.body.total).toBe(0);
    expect(bList.body.data).toHaveLength(0);
    expect((await unreadCount(USER_B.id).expect(200)).body).toMatchObject({
      count: 0,
    });

    const foreign = await markRead(USER_B.id, notifA!.id).expect(404);
    expect(foreign.body.errorCode).toBe("NOTIFICATION_NOT_FOUND");
    expect((await notificationById(h!, notifA!.id))?.readAt).toBeNull();
    expect(await notificationRows(h!, USER_B.id)).toHaveLength(0);
    expect((await markAllRead(USER_B.id).expect(200)).body).toMatchObject({
      updated: 0,
    });
    expect((await notificationById(h!, notifA!.id))?.readAt).toBeNull();

    const first = await markRead(USER_A.id, notifA!.id).expect(200);
    expect(first.body.readAt).toBeTruthy();
    expect((await notificationById(h!, notifA!.id))?.readAt).toBeTruthy();
    const again = await markRead(USER_A.id, notifA!.id).expect(200);
    expect(again.body.readAt).toBe(first.body.readAt);
    expect((await unreadCount(USER_A.id).expect(200)).body).toMatchObject({
      count: 1,
    });

    const all = await markAllRead(USER_A.id).expect(200);
    expect(all.body).toMatchObject({ updated: 1 });
    for (const row of await notificationRows(h!, USER_A.id)) {
      expect(row.readAt).toBeTruthy();
    }
    expect((await markAllRead(USER_A.id).expect(200)).body).toMatchObject({
      updated: 0,
    });
    expect((await unreadCount(USER_A.id).expect(200)).body).toMatchObject({
      count: 0,
    });
  });

  it("C3a 通知写入失败不回滚 approve/reject（真 grant/审计保留）", async () => {
    const service = moduleRef.get(UserNotificationService);
    const beforeNotifications = await notificationRows(h!, USER_A.id);

    const createdG = await applyAccess(USER_A.id, ids.employeeG, {
      reason: "故障注入批准",
    }).expect(201);
    req.gFaultApprove = createdG.body.id;

    const spyApprove = jest
      .spyOn(service, "create")
      .mockRejectedValue(new Error("notification-down"));
    try {
      const approved = await approve(req.gFaultApprove, {
        note: "降级批准",
      }).expect(200);
      expect(approved.body.grantId).toBeTruthy();
    } finally {
      spyApprove.mockRestore();
    }
    expect((await readRequestRow(h!, req.gFaultApprove))?.status).toBe(
      "approved",
    );
    expect(
      await decisionNotificationsForRequest(h!, req.gFaultApprove),
    ).toHaveLength(0);
    expect(await notificationRows(h!, USER_A.id)).toHaveLength(
      beforeNotifications.length,
    );
    expect(await readGrantRows(h!, ids.employeeG, USER_A.id)).toHaveLength(1);
    expect(
      await countAudit(h!, "employee.grant.request.approve", req.gFaultApprove),
    ).toBe(1);

    const createdH = await applyAccess(USER_A.id, ids.employeeH, {
      reason: "故障注入拒绝",
    }).expect(201);
    req.hFaultReject = createdH.body.id;

    const spyReject = jest
      .spyOn(service, "create")
      .mockRejectedValue(new Error("notification-down"));
    try {
      await reject(req.hFaultReject, { note: "降级拒绝" }).expect(200);
    } finally {
      spyReject.mockRestore();
    }
    expect((await readRequestRow(h!, req.hFaultReject))?.status).toBe(
      "rejected",
    );
    expect(
      await decisionNotificationsForRequest(h!, req.hFaultReject),
    ).toHaveLength(0);
    expect(await readGrantRows(h!, ids.employeeH, USER_A.id)).toHaveLength(0);
    expect(
      await countAudit(h!, "employee.grant.request.reject", req.hFaultReject),
    ).toBe(1);
  });

  it("C3b 分页 20/100 + 非法 id 400 + 无登录 401", async () => {
    for (let i = 0; i < 21; i += 1) {
      await exec(
        h!,
        `INSERT INTO "user_notification"
           ("id", "user_id", "kind", "payload", "created_at")
         VALUES ($1, $2, 'employee.grant.request.approved', $3::jsonb, $4)`,
        [
          randomUUID(),
          USER_C.id,
          JSON.stringify({ seq: i }),
          new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
        ],
      );
    }

    const page1 = await listNotifications(USER_C.id).expect(200);
    expect(page1.body.page).toBe(1);
    expect(page1.body.pageSize).toBe(20);
    expect(page1.body.total).toBe(21);
    expect(page1.body.data).toHaveLength(20);
    expect(page1.body.data[0].payload.seq).toBe(20);
    const page2 = await listNotifications(USER_C.id, { page: 2 }).expect(200);
    expect(page2.body.data).toHaveLength(1);
    const page100 = await listNotifications(USER_C.id, {
      pageSize: 100,
    }).expect(200);
    expect(page100.body.data).toHaveLength(21);

    const before = await notificationRows(h!, USER_A.id);
    const bad = await markRead(USER_A.id, "not-a-uuid").expect(400);
    expect(bad.body.errorCode).toBe("INVALID_VALUE_FORMAT");
    expect(await notificationRows(h!, USER_A.id)).toHaveLength(before.length);

    await request(app.getHttpServer())
      .get("/api/user-notifications")
      .expect(401);
    await request(app.getHttpServer())
      .get("/api/user-notifications/unread-count")
      .expect(401);
    await request(app.getHttpServer())
      .post("/api/user-notifications/read-all")
      .expect(401);
    await request(app.getHttpServer())
      .post(`/api/user-notifications/${randomUUID()}/read`)
      .expect(401);
  });
});
