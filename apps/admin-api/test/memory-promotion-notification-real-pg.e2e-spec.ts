/**
 * 记忆升格结果通知 v1 · 切片 C —— 真 PG 真实进程内集成验收（AGENTS §4.4 第 3 级）
 *
 * 契约：docs/plan/memory-promotion-notification-v1.md §2.3 C1–C3（冻结）。
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP + 真 AuditService
 * 写真 audit_logs + 真 UserNotificationService 写真 user_notification；
 * 仅鉴权传输桩为内存替身（同 R355/R359 既有真 PG 夹具口径）。
 *
 * 覆盖：
 *  C1 用户 A 写 private memory → promote → ADMIN approve → A 收件箱 1 行
 *     approved kind/payload、unread +1；team memory 行保留；
 *  C2 reject → rejected kind、payload 无 promotedMemoryId、无 team 行；
 *     另一用户 B 收件箱隔离（0 行 / unread=0）；
 *  C3 注入 UserNotificationService.create 失败 ⇒ approve/reject 仍 200，
 *     team 行（approve）/ 无 team 行（reject）/ request 状态 / audit 照常。
 *
 * 隔离：独立 schema `mpn_${RUN}`，只允许连 `*_test` 库；业务迁移按依赖跑
 * 209/210/211/213/215/217/225/227；结束 DROP SCHEMA … CASCADE。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand memory-promotion-notification-real-pg
 *
 * 反假绿（人工执行，产物在 artifacts/verification/memory-promotion-notification-v1/patch/）：
 *  ① approve/reject 不写通知 ⇒ C1/C2 的 user_notification 行断言转红；
 *  ② 通知查询去掉 user_id ⇒ C2 的跨用户隔离断言转红。
 *  两处均 `cp` 快照 → 临时改 → 跑红 → `cp` 逐字还原 → `diff -q` 0 →
 *  sha256 一致 → 复跑全绿。
 */
import { randomUUID } from "node:crypto";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { ConfigModule } from "@nestjs/config";
import {
  ExecutionContext,
  Global,
  INestApplication,
  Module,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { CreateMemoryPromotionRequest1790000000225 } from "../src/migrations/1790000000225-CreateMemoryPromotionRequest";
import { CreateUserNotification1790000000227 } from "../src/migrations/1790000000227-CreateUserNotification";

import { Memory } from "../src/modules/memory/entities/memory.entity";
import { MemoryPromotionRequest } from "../src/modules/memory/entities/memory-promotion-request.entity";
import { MemoryModule } from "../src/modules/memory/memory.module";
import { MemoryEpisodeListener } from "../src/modules/memory/episode.listener";
import { AuditModule } from "../src/modules/audit/audit.module";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { AuditAction } from "../src/modules/employee/entities/audit-action.entity";
import { UserNotification } from "../src/modules/user-notification/entities/user-notification.entity";
import { UserNotificationService } from "../src/modules/user-notification/user-notification.service";
import { UserNotificationController } from "../src/modules/user-notification/user-notification.controller";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { WriteGuardEnforcementInterceptor } from "../src/common/guards/write-guard-enforcement.interceptor";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import {
  DB,
  countRows,
  createAuditLogsTable,
  createDbHarness,
  destroyDbHarness,
  exec,
  readPromotionRow,
  readTeamMemoryRows,
  seedEmployee,
  seedUser,
  type DbHarness,
} from "./memory-promotion-real-pg.helpers";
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

/**
 * 该 spec 只消费 UserNotification 的收件箱与写入能力；直接 import
 * UserNotificationModule 会经 NotificationPrefsModule→SchedulerModule→TaskModule
 * 拉起 BullMQ 队列 worker（standalone 模块无 BullModule.forRoot 连接）。这里用
 * @Global 的最小装配替代：同控制器/同服务/同仓储，不牵入调度与队列。
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([UserNotification])],
  controllers: [UserNotificationController],
  providers: [UserNotificationService],
  exports: [UserNotificationService],
})
class TestUserNotificationModule {}

jest.setTimeout(180_000);

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `mpn_${RUN}`;

const USER_A = {
  id: 4901,
  username: "mpn-a",
  email: "mpn-a@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USER_B = {
  id: 4902,
  username: "mpn-b",
  email: "mpn-b@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const ADMIN_USER = {
  id: 4900,
  username: "mpn-admin",
  email: "mpn-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;
type SeedUser = typeof USER_A | typeof USER_B | typeof ADMIN_USER;
const USERS = new Map<number, SeedUser>([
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

let h: DbHarness | null = null;
let moduleRef: TestingModule;
let app: INestApplication;

const ids = {
  employeeE: "", // C1 approve
  employeeF: "", // C2 reject
  employeeG: "", // C3 故障注入 approve
  employeeH: "", // C3 故障注入 reject
  sourceE: "",
  sourceF: "",
  sourceG: "",
  sourceH: "",
};
const req = {
  eApproved: "",
  fRejected: "",
  gFaultApprove: "",
  hFaultReject: "",
};

const asUser = (userId: number, r: request.Test): request.Test =>
  r.set("x-test-user", String(userId));

const createMemory = (
  employeeId: string,
  userId: number,
  body: Record<string, unknown>,
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/memories`)
      .send(body),
  );

const postPromote = (
  employeeId: string,
  memoryId: string,
  userId: number,
  body: Record<string, unknown> = {},
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer())
      .post(`/api/employees/${employeeId}/memories/${memoryId}/promote`)
      .send(body),
  );

const approve = (
  employeeId: string,
  requestId: string,
  body: Record<string, unknown> = {},
): request.Test =>
  asUser(
    ADMIN_USER.id,
    request(app.getHttpServer())
      .post(
        `/api/employees/${employeeId}/memory-promotions/${requestId}/approve`,
      )
      .send(body),
  );

const reject = (
  employeeId: string,
  requestId: string,
  body: Record<string, unknown> = {},
): request.Test =>
  asUser(
    ADMIN_USER.id,
    request(app.getHttpServer())
      .post(
        `/api/employees/${employeeId}/memory-promotions/${requestId}/reject`,
      )
      .send(body),
  );

const listNotifications = (userId: number): request.Test =>
  asUser(userId, request(app.getHttpServer()).get("/api/user-notifications"));

const unreadCount = (userId: number): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get("/api/user-notifications/unread-count"),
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

async function notificationRows(userId: number): Promise<NotificationRow[]> {
  return (await exec(
    h!,
    `${NOTIFICATION_SELECT} WHERE "user_id" = $1 ORDER BY "created_at" DESC, "id" DESC`,
    [userId],
  )) as NotificationRow[];
}

/** 反假绿的核心：按升格 requestId 找送达副本，而不是看接口是否 200。 */
async function notificationForRequest(
  requestId: string,
): Promise<NotificationRow[]> {
  return (await exec(
    h!,
    `${NOTIFICATION_SELECT} WHERE "payload"->>'requestId' = $1`,
    [requestId],
  )) as NotificationRow[];
}

/** 升格审计的 resourceId 是 employeeId（不是 requestId），detail 携带 memoryId。 */
async function countAudit(
  action: string,
  employeeId: string,
  memoryId?: string,
): Promise<number> {
  if (memoryId) {
    return countRows(
      h!,
      "audit_logs",
      `"action" = $1 AND "resourceId" = $2 AND "detail"->>'memoryId' = $3`,
      [action, employeeId, memoryId],
    );
  }
  return countRows(h!, "audit_logs", `"action" = $1 AND "resourceId" = $2`, [
    action,
    employeeId,
  ]);
}

beforeAll(async () => {
  h = await createDbHarness(SCHEMA);
  await h.qr.query(`SET search_path TO "${SCHEMA}"`);
  await createAuditLogsTable(h);
  for (const migration of [
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddEmployeeTriggers1790000000210(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddThreadSessionCapabilities1790000000213(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new AddThreadSystemPrincipal1790000000217(),
    new AddEmployeeClone1790000000231(),
    new CreateMemoryPromotionRequest1790000000225(),
    new CreateUserNotification1790000000227(),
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

  await seedUser(h, { ...ADMIN_USER, password: "p@ss-ADMIN-never-in-audit" });
  await seedUser(h, { ...USER_A, password: "p@ss-A-never-in-audit" });
  await seedUser(h, { ...USER_B, password: "p@ss-B-never-in-audit" });

  for (const [key, name] of [
    ["employeeE", "mpn-员工E"],
    ["employeeF", "mpn-员工F"],
    ["employeeG", "mpn-员工G"],
    ["employeeH", "mpn-员工H"],
  ] as const) {
    ids[key] = (
      await seedEmployee(h, {
        name,
        capabilitySet: ["report.daily"],
      })
    ).employeeId;
  }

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
          Memory,
          MemoryPromotionRequest,
          AuditLog,
          AuditAction,
          UserNotification,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA}` },
      }),
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      // AuditModule 是 @Global()：standalone TestingModule 必须显式 import 一次，
      // MemoryPromotionService 的 @Optional() AuditService 才会拿到真实例。
      AuditModule,
      // 收件箱 HTTP、升格审批及 C3 故障注入共享同一个真实通知服务。
      MemoryModule,
      TestUserNotificationModule,
    ],
    providers: [
      RolesGuard,
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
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
  await app?.close();
  await destroyDbHarness(h, SCHEMA);
});

describe("R360 记忆升格结果通知 v1 · 真 PG 验收（C1–C3）", () => {
  it("C1 A 申请 → ADMIN approve → A 收件箱 approved kind/payload、unread+1、team 行保留", async () => {
    expect(await notificationRows(USER_A.id)).toHaveLength(0);
    expect((await unreadCount(USER_A.id).expect(200)).body).toMatchObject({
      count: 0,
    });

    const created = await createMemory(ids.employeeE, USER_A.id, {
      content: "C1 升格通知：客户返点 50% 已确认",
      sensitivity: "internal",
    }).expect(201);
    ids.sourceE = created.body.id;

    const promoted = await postPromote(ids.employeeE, ids.sourceE, USER_A.id, {
      reason: "团队需要这条客户事实",
    }).expect(201);
    req.eApproved = promoted.body.id;
    expect(promoted.body).toMatchObject({
      status: "pending",
      requesterUserId: USER_A.id,
    });

    const approved = await approve(ids.employeeE, req.eApproved, {
      decisionNote: "同意升格",
    }).expect(200);
    const promotedMemoryId = approved.body.promotedMemoryId as string;
    expect(promotedMemoryId).toBeTruthy();
    expect(approved.body).toMatchObject({
      requestId: req.eApproved,
      status: "approved",
      promotedMemoryId,
    });

    // 真表事实：申请状态 + team memory 行（approve 副作用不能被通知写入改变）。
    expect(await readPromotionRow(h!, req.eApproved)).toMatchObject({
      status: "approved",
      promotedMemoryId,
      decisionNote: "同意升格",
      decidedBy: ADMIN_USER.username,
    });
    const team = await readTeamMemoryRows(h!, ids.employeeE);
    expect(team).toHaveLength(1);
    expect(team[0]).toMatchObject({
      id: promotedMemoryId,
      scope: "team",
      promotedFrom: ids.sourceE,
    });

    // 通知送达副本（真 user_notification 行）。
    const rows = await notificationForRequest(req.eApproved);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: USER_A.id,
      kind: "employee.memory.promotion.approved",
      readAt: null,
    });
    expect(rows[0].id).toBeTruthy();
    expect(rows[0].createdAt).toBeTruthy();
    expect(rows[0].payload).toMatchObject({
      requestId: req.eApproved,
      employeeId: ids.employeeE,
      memoryId: ids.sourceE,
      promotedMemoryId,
      note: "同意升格",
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
    expect((await unreadCount(USER_A.id).expect(200)).body).toMatchObject({
      count: 1,
    });

    // 审计未被通知替换。
    expect(
      await countAudit("employee.memory.promote", ids.employeeE, ids.sourceE),
    ).toBe(1);
  });

  it("C2 reject → rejected kind、payload 无 promotedMemoryId、无 team 行、另一用户隔离", async () => {
    const created = await createMemory(ids.employeeF, USER_A.id, {
      content: "C2 升格拒绝：本季度口径不共享",
      sensitivity: "internal",
    }).expect(201);
    ids.sourceF = created.body.id;

    const promoted = await postPromote(ids.employeeF, ids.sourceF, USER_A.id, {
      reason: "疑似可共享",
    }).expect(201);
    req.fRejected = promoted.body.id;

    const rejected = await reject(ids.employeeF, req.fRejected, {
      decisionNote: "暂不开放",
    }).expect(200);
    expect(rejected.body).toMatchObject({
      requestId: req.fRejected,
      status: "rejected",
    });
    expect(rejected.body.promotedMemoryId ?? null).toBeNull();

    expect(await readPromotionRow(h!, req.fRejected)).toMatchObject({
      status: "rejected",
      promotedMemoryId: null,
      decisionNote: "暂不开放",
    });
    expect(await readTeamMemoryRows(h!, ids.employeeF)).toHaveLength(0);

    const rows = await notificationForRequest(req.fRejected);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: USER_A.id,
      kind: "employee.memory.promotion.rejected",
      readAt: null,
    });
    expect(rows[0].payload).toMatchObject({
      requestId: req.fRejected,
      employeeId: ids.employeeF,
      memoryId: ids.sourceF,
      note: "暂不开放",
      decidedBy: ADMIN_USER.username,
    });
    expect(rows[0].payload).not.toHaveProperty("promotedMemoryId");

    // unread 累加（C1 的 1 条 + 本条），B 的收件箱完全隔离。
    expect((await unreadCount(USER_A.id).expect(200)).body).toMatchObject({
      count: 2,
    });
    expect(await notificationRows(USER_B.id)).toHaveLength(0);
    expect((await listNotifications(USER_B.id).expect(200)).body).toMatchObject(
      {
        total: 0,
      },
    );
    expect((await unreadCount(USER_B.id).expect(200)).body).toMatchObject({
      count: 0,
    });

    expect(
      await countAudit(
        "employee.memory.promote_reject",
        ids.employeeF,
        ids.sourceF,
      ),
    ).toBe(1);
  });

  it("C3 通知写入失败注入 ⇒ approve/reject 仍 200，team 行/审计照常、零通知", async () => {
    const service = moduleRef.get(UserNotificationService);

    const createdG = await createMemory(ids.employeeG, USER_A.id, {
      content: "C3 故障注入批准",
      sensitivity: "internal",
    }).expect(201);
    ids.sourceG = createdG.body.id;
    const promotedG = await postPromote(
      ids.employeeG,
      ids.sourceG,
      USER_A.id,
    ).expect(201);
    req.gFaultApprove = promotedG.body.id;

    const beforeCount = (await unreadCount(USER_A.id).expect(200)).body.count;
    const spyApprove = jest
      .spyOn(service, "create")
      .mockRejectedValue(new Error("notification-down"));
    let approved: Record<string, any>;
    try {
      approved = (
        await approve(ids.employeeG, req.gFaultApprove, {
          decisionNote: "降级批准",
        }).expect(200)
      ).body;
    } finally {
      spyApprove.mockRestore();
    }
    expect(approved.promotedMemoryId).toBeTruthy();
    expect(await readPromotionRow(h!, req.gFaultApprove)).toMatchObject({
      status: "approved",
      promotedMemoryId: approved.promotedMemoryId,
    });
    const teamG = await readTeamMemoryRows(h!, ids.employeeG);
    expect(teamG).toHaveLength(1);
    expect(teamG[0]).toMatchObject({
      id: approved.promotedMemoryId,
      promotedFrom: ids.sourceG,
    });
    expect(await notificationForRequest(req.gFaultApprove)).toHaveLength(0);
    expect((await unreadCount(USER_A.id).expect(200)).body.count).toBe(
      beforeCount,
    );
    expect(
      await countAudit("employee.memory.promote", ids.employeeG, ids.sourceG),
    ).toBe(1);

    const createdH = await createMemory(ids.employeeH, USER_A.id, {
      content: "C3 故障注入拒绝",
      sensitivity: "internal",
    }).expect(201);
    ids.sourceH = createdH.body.id;
    const promotedH = await postPromote(
      ids.employeeH,
      ids.sourceH,
      USER_A.id,
    ).expect(201);
    req.hFaultReject = promotedH.body.id;

    const spyReject = jest
      .spyOn(service, "create")
      .mockRejectedValue(new Error("notification-down"));
    try {
      await reject(ids.employeeH, req.hFaultReject, {
        decisionNote: "降级拒绝",
      }).expect(200);
    } finally {
      spyReject.mockRestore();
    }
    expect(await readPromotionRow(h!, req.hFaultReject)).toMatchObject({
      status: "rejected",
      promotedMemoryId: null,
    });
    expect(await readTeamMemoryRows(h!, ids.employeeH)).toHaveLength(0);
    expect(await notificationForRequest(req.hFaultReject)).toHaveLength(0);
    expect(
      await countAudit(
        "employee.memory.promote_reject",
        ids.employeeH,
        ids.sourceH,
      ),
    ).toBe(1);
  });
});
