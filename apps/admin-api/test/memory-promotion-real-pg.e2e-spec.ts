/**
 * R355 团队记忆升格 v1 · 切片 C —— 真 PG 真实进程内集成验收（AGENTS §4.4 第 3 级）
 *
 * 契约：docs/plan/team-memory-promotion-v1.md §2.3 C1–C4（冻结）。
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP + 真 `AuditService`
 * 写真 `audit_logs`；仅鉴权传输桩为内存替身（同既有真 PG 夹具口径）。
 *
 * 覆盖：
 *  C1 A 写 private memory → promote pending；真表 team_id/requester/reason；
 *     重复 409；sensitive 409；他人 memory 404；源行保持 private；
 *  C2 ADMIN approve → 真 team memory（scope=team/owner NULL/team_id/promoted_from）；
 *     request approved/promotedMemoryId；审计 promote 1 行；A/B（有 grant）team
 *     列表可见；无 grant C 403；team 读面不混入 private；
 *  C3 reject → rejected、无 team row、审计 promote_reject；source private 可读；
 *     重复审批 409；
 *  C4 非 ADMIN 403；不存在员工/request 404；非法 status 400；源失效 409；
 *     失败零副作用。
 *
 * 隔离：独立 schema `mprm_${RUN}`，只允许连 `*_test` 库；业务迁移按依赖跑
 * 209 / 210 / 211 / 213 / 215 / 217 / 225；结束 DROP SCHEMA … CASCADE。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand memory-promotion-real-pg
 *
 * 反假绿（人工执行，产物在 artifacts/verification/memory-promotion-v1/patch/）：
 *  ① approve 事务只改 request status、不插 team memory ⇒ C2 的团队行/审计断言转红；
 *  ② team read 去掉 `scope='team'` 谓词 ⇒ C2 混入 private 行、total 断言转红。
 *  两处均 `cp` 快照 → 临时改 → 跑红 → `cp` 逐字还原 → `diff -q` 0 → sha256 一致 → 复跑全绿。
 */
import { randomUUID } from "node:crypto";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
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
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { CreateMemoryPromotionRequest1790000000225 } from "../src/migrations/1790000000225-CreateMemoryPromotionRequest";

import { Memory } from "../src/modules/memory/entities/memory.entity";
import { MemoryPromotionRequest } from "../src/modules/memory/entities/memory-promotion-request.entity";
import { MemoryModule } from "../src/modules/memory/memory.module";
import { MemoryEpisodeListener } from "../src/modules/memory/episode.listener";
import { TEAM_MEMORY_LIST_SQL } from "../src/modules/memory/memory.service";
import { DEFAULT_PROJECT_ID } from "../src/modules/project/project.entity";
import { AuditModule } from "../src/modules/audit/audit.module";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { AuditAction } from "../src/modules/employee/entities/audit-action.entity";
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
  readMemoryRow,
  readPromotionRow,
  readTeamMemoryRows,
  seedEmployee,
  seedGrant,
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

jest.setTimeout(180_000);

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `mprm_${RUN}`;

const USER_A = {
  id: 4801,
  username: "mprm-a",
  email: "mprm-a@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USER_B = {
  id: 4802,
  username: "mprm-b",
  email: "mprm-b@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USER_C = {
  id: 4803,
  username: "mprm-c",
  email: "mprm-c@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const ADMIN_USER = {
  id: 4800,
  username: "mprm-admin",
  email: "mprm-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;
const USERS = new Map<
  number,
  typeof USER_A | typeof USER_B | typeof USER_C | typeof ADMIN_USER
>([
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

let h: DbHarness | null = null;
let moduleRef: TestingModule;
let app: INestApplication;

// 夹具 id（beforeAll 回填；source/request 在用例内回填）。
const PROJECT_E = randomUUID();
const PROJECT_G = randomUUID();
const ids = {
  employeeE: "",
  employeeF: "",
  employeeG: "",
  employeeH: "",
  sourceE: "",
  sourceF: "",
  sensitiveE: "",
  requestE: "",
  requestF: "",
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

const listPrivate = (
  employeeId: string,
  userId: number,
  query = "",
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get(
      `/api/employees/${employeeId}/memories${query}`,
    ),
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

const getTeam = (
  employeeId: string,
  userId: number,
  query = "?page=1&pageSize=20",
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get(
      `/api/employees/${employeeId}/memories/team${query}`,
    ),
  );

const listPromotions = (
  employeeId: string,
  status: string | undefined,
  userId: number = ADMIN_USER.id,
): request.Test => {
  const q = status === undefined ? "" : `&status=${encodeURIComponent(status)}`;
  return asUser(
    userId,
    request(app.getHttpServer()).get(
      `/api/employees/${employeeId}/memory-promotions?page=1&pageSize=100${q}`,
    ),
  );
};

const approve = (
  employeeId: string,
  requestId: string,
  body: Record<string, unknown> = {},
  userId: number = ADMIN_USER.id,
): request.Test =>
  asUser(
    userId,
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
  userId: number = ADMIN_USER.id,
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer())
      .post(
        `/api/employees/${employeeId}/memory-promotions/${requestId}/reject`,
      )
      .send(body),
  );

interface AuditRow {
  id: number;
  userId: number | null;
  username: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, any>;
  result: string;
}

async function readAudits(action: string): Promise<AuditRow[]> {
  return (await exec(
    h!,
    `SELECT "id", "userId", "username", "action", "resource", "resourceId",
            "detail", "result"
       FROM "audit_logs"
      WHERE "action" = $1
      ORDER BY "id"`,
    [action],
  )) as AuditRow[];
}

/** 审计是 best-effort：最多等 3s，避免事件循环时序造成假红。 */
async function waitForAudits(
  action: string,
  count: number,
): Promise<AuditRow[]> {
  const deadline = Date.now() + 3_000;
  let rows = await readAudits(action);
  while (rows.length < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    rows = await readAudits(action);
  }
  return rows;
}

/** 负断言前给潜在异步写点一个小窗口（404/403 路径本就不应产生任何审计）。 */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 150));
}

beforeAll(async () => {
  h = await createDbHarness(SCHEMA);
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
  await seedUser(h, { ...USER_C, password: "p@ss-C-never-in-audit" });

  ids.employeeE = (
    await seedEmployee(h, {
      name: "mprm-员工E",
      projectId: PROJECT_E,
      capabilitySet: ["report.daily"],
    })
  ).employeeId;
  ids.employeeF = (
    await seedEmployee(h, {
      name: "mprm-员工F",
      capabilitySet: ["report.daily"],
    })
  ).employeeId;
  ids.employeeG = (
    await seedEmployee(h, {
      name: "mprm-员工G",
      projectId: PROJECT_G,
      capabilitySet: ["report.daily"],
    })
  ).employeeId;
  ids.employeeH = (
    await seedEmployee(h, {
      name: "mprm-员工H",
      capabilitySet: ["report.daily"],
    })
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
        entities: [Memory, MemoryPromotionRequest, AuditLog, AuditAction],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      // AuditModule 是 @Global()：standalone TestingModule 必须显式 import 一次，
      // 两个 memory service 的 @Optional() AuditService 才会拿到真实例（而非 null）。
      AuditModule,
      MemoryModule,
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

describe("R355 团队记忆升格 v1 · 真 PG 验收（C1–C4）", () => {
  it("C1 A 写 private → promote pending；真表 team_id/requester/reason；重复 409；sensitive 409；他人 404", async () => {
    const sourceContent = "C1 客户返点 50% 已确认，团队需要共享";
    const created = await createMemory(ids.employeeE, USER_A.id, {
      content: sourceContent,
      sensitivity: "internal",
    }).expect(201);
    ids.sourceE = created.body.id;
    expect(created.body).toMatchObject({
      employeeId: ids.employeeE,
      scope: "private",
      content: sourceContent,
      sensitivity: "internal",
    });

    const promoted = await postPromote(ids.employeeE, ids.sourceE, USER_A.id, {
      reason: "团队需要这条客户事实",
    }).expect(201);
    ids.requestE = promoted.body.id;
    expect(promoted.body).toMatchObject({
      id: ids.requestE,
      memoryId: ids.sourceE,
      employeeId: ids.employeeE,
      requesterUserId: USER_A.id,
      teamId: PROJECT_E,
      status: "pending",
      reason: "团队需要这条客户事实",
      decisionNote: null,
      decidedAt: null,
      decidedBy: null,
      promotedMemoryId: null,
    });
    expect(promoted.body.createdAt).toBeTruthy();
    expect(promoted.body.updatedAt).toBeTruthy();

    // 真表事实：team_id 来自员工 projectId，requester/reason 原样落库。
    const row = await readPromotionRow(h!, ids.requestE);
    expect(row).toMatchObject({
      id: ids.requestE,
      memoryId: ids.sourceE,
      employeeId: ids.employeeE,
      requesterUserId: USER_A.id,
      teamId: PROJECT_E,
      status: "pending",
      reason: "团队需要这条客户事实",
      decisionNote: null,
      decidedAt: null,
      decidedBy: null,
      promotedMemoryId: null,
    });
    expect(row?.createdAt).toBeTruthy();
    expect(row?.updatedAt).toBeTruthy();

    // 申请只建申请行，源 private 记忆不能被搬走/改写。
    const sourceRow = await readMemoryRow(h!, ids.sourceE);
    expect(sourceRow).toMatchObject({
      employeeId: ids.employeeE,
      scope: "private",
      ownerUserId: USER_A.id,
      content: sourceContent,
      promotedFrom: null,
    });

    // 重复申请：409 MEMORY_PROMOTION_PENDING，pending 行仍只有 1 条。
    const again = await postPromote(ids.employeeE, ids.sourceE, USER_A.id, {
      reason: "重复申请",
    }).expect(409);
    expect(again.body.errorCode).toBe("MEMORY_PROMOTION_PENDING");
    expect(
      await countRows(
        h!,
        "memory_promotion_request",
        `"memory_id" = $1 AND "status" = 'pending'`,
        [ids.sourceE],
      ),
    ).toBe(1);

    // sensitive 永不可升格：409 + 零申请行。
    const sensitive = await createMemory(ids.employeeE, USER_A.id, {
      content: "C1 sensitive 客户密钥，不可共享",
      sensitivity: "sensitive",
    }).expect(201);
    ids.sensitiveE = sensitive.body.id;
    const sensitivePromote = await postPromote(
      ids.employeeE,
      sensitive.body.id,
      USER_A.id,
      { reason: "试图升格敏感记忆" },
    ).expect(409);
    expect(sensitivePromote.body.errorCode).toBe(
      "MEMORY_TEAM_SENSITIVE_FORBIDDEN",
    );
    expect(
      await countRows(h!, "memory_promotion_request", `"memory_id" = $1`, [
        sensitive.body.id,
      ]),
    ).toBe(0);

    // 他人 memory：404 MEMORY_NOT_FOUND（不泄露存在性），且不落申请行。
    const other = await postPromote(ids.employeeE, ids.sourceE, USER_B.id, {
      reason: "B 试图升格 A 的记忆",
    }).expect(404);
    expect(other.body.errorCode).toBe("MEMORY_NOT_FOUND");
    expect(
      await countRows(h!, "memory_promotion_request", `"memory_id" = $1`, [
        ids.sourceE,
      ]),
    ).toBe(1);

    // 员工不匹配：同一 memory 用另一个员工 id 申请，同样 404。
    const wrongEmployee = await postPromote(
      ids.employeeF,
      ids.sourceE,
      USER_A.id,
    ).expect(404);
    expect(wrongEmployee.body.errorCode).toBe("MEMORY_NOT_FOUND");

    // 申请审计：1 行 promote_request，detail 只含元数据（无正文）。
    const requestAudits = await waitForAudits(
      "employee.memory.promote_request",
      1,
    );
    expect(requestAudits).toHaveLength(1);
    expect(requestAudits[0]).toMatchObject({
      userId: USER_A.id,
      username: USER_A.username,
      action: "employee.memory.promote_request",
      resource: "employee",
      resourceId: ids.employeeE,
      result: "success",
    });
    expect(requestAudits[0].detail).toMatchObject({
      memoryId: ids.sourceE,
      employeeId: ids.employeeE,
      requesterUserId: USER_A.id,
      teamId: PROJECT_E,
      reason: "团队需要这条客户事实",
    });
    expect(JSON.stringify(requestAudits[0].detail)).not.toContain(
      sourceContent,
    );

    // ADMIN 队列：join memory 正文/敏感级 + 申请人 username，status 过滤生效。
    const adminPending = await listPromotions(ids.employeeE, "pending").expect(
      200,
    );
    expect(adminPending.body).toMatchObject({
      total: 1,
      page: 1,
      pageSize: 100,
    });
    expect(adminPending.body.data).toHaveLength(1);
    expect(adminPending.body.data[0]).toMatchObject({
      id: ids.requestE,
      memoryId: ids.sourceE,
      employeeId: ids.employeeE,
      requesterUserId: USER_A.id,
      requesterUsername: USER_A.username,
      status: "pending",
      reason: "团队需要这条客户事实",
      memoryContent: sourceContent,
      memorySensitivity: "internal",
    });
  });

  it("C2 ADMIN approve → 真 team memory + request 状态 + 审计；A/B 有 grant 可见；C 无 grant 403；不混 private", async () => {
    // A/B 持该员工 active grant；C 不授权。B 另有 private 行用于验证团队读面不混入。
    await seedGrant(h!, { employeeId: ids.employeeE, userId: USER_A.id });
    await seedGrant(h!, { employeeId: ids.employeeE, userId: USER_B.id });
    const bPrivateContent = "C2 B 的私人记忆，绝不应出现在团队读面";
    await createMemory(ids.employeeE, USER_B.id, {
      content: bPrivateContent,
      sensitivity: "internal",
    }).expect(201);

    // 批准前：A/B 的 grant 已能被团队读面识别，但还没有 team 行。
    const beforeA = await getTeam(ids.employeeE, USER_A.id).expect(200);
    expect(beforeA.body).toMatchObject({ total: 0, data: [] });
    const beforeB = await getTeam(ids.employeeE, USER_B.id).expect(200);
    expect(beforeB.body).toMatchObject({ total: 0, data: [] });
    const beforeC = await getTeam(ids.employeeE, USER_C.id).expect(403);
    expect(beforeC.body.errorCode).toBe("EMPLOYEE_GRANT_MISSING");

    const res = await approve(ids.employeeE, ids.requestE, {
      decisionNote: "同意共享",
    }).expect(200);
    const teamMemoryId = res.body.promotedMemoryId as string;
    expect(teamMemoryId).toBeTruthy();
    expect(res.body).toMatchObject({
      requestId: ids.requestE,
      status: "approved",
      promotedMemoryId: teamMemoryId,
    });

    // 真 team memory 行：scope=team、owner NULL、team_id=员工 projectId、promoted_from 源。
    const teamRows = await readTeamMemoryRows(h!, ids.employeeE);
    expect(teamRows).toHaveLength(1);
    expect(teamRows[0]).toMatchObject({
      id: teamMemoryId,
      employeeId: ids.employeeE,
      scope: "team",
      ownerUserId: null,
      teamId: PROJECT_E,
      content: "C1 客户返点 50% 已确认，团队需要共享",
      sensitivity: "internal",
      promotedFrom: ids.sourceE,
    });
    expect(teamRows[0].createdAt).toBeTruthy();

    // 申请行 approved + promotedMemoryId 桥接。
    const requestRow = await readPromotionRow(h!, ids.requestE);
    expect(requestRow).toMatchObject({
      status: "approved",
      decidedBy: ADMIN_USER.username,
      promotedMemoryId: teamMemoryId,
    });
    expect(requestRow?.decidedAt).toBeTruthy();

    // 审计 promote 恰好 1 行，detail 齐全且无正文。
    const promoteAudits = await waitForAudits("employee.memory.promote", 1);
    expect(promoteAudits).toHaveLength(1);
    expect(promoteAudits[0]).toMatchObject({
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
      action: "employee.memory.promote",
      resource: "employee",
      resourceId: ids.employeeE,
      result: "success",
    });
    expect(promoteAudits[0].detail).toMatchObject({
      memoryId: ids.sourceE,
      promotedMemoryId: teamMemoryId,
      employeeId: ids.employeeE,
      teamId: PROJECT_E,
      note: "同意共享",
    });
    expect(JSON.stringify(promoteAudits[0].detail)).not.toContain(
      "C1 客户返点 50% 已确认，团队需要共享",
    );

    // A/B（有 grant）可见；ADMIN 旁路可见；无 grant C 403。
    for (const userId of [USER_A.id, USER_B.id]) {
      const teamList = await getTeam(ids.employeeE, userId).expect(200);
      expect(teamList.body).toMatchObject({
        total: 1,
        page: 1,
        pageSize: 20,
      });
      expect(teamList.body.data).toHaveLength(1);
      expect(teamList.body.data[0]).toMatchObject({
        id: teamMemoryId,
        employeeId: ids.employeeE,
        scope: "team",
        content: "C1 客户返点 50% 已确认，团队需要共享",
        sensitivity: "internal",
        promotedFrom: ids.sourceE,
      });
      expect(teamList.body.data[0].createdAt).toBeTruthy();
    }
    const adminTeam = await getTeam(ids.employeeE, ADMIN_USER.id).expect(200);
    expect(adminTeam.body.total).toBe(1);
    expect(adminTeam.body.data[0].id).toBe(teamMemoryId);

    const cTeam = await getTeam(ids.employeeE, USER_C.id).expect(403);
    expect(cTeam.body.errorCode).toBe("EMPLOYEE_GRANT_MISSING");

    // private 读面仍只看到 A 自己的 private 行（team 行绝不混入）。
    const aPrivate = await listPrivate(ids.employeeE, USER_A.id).expect(200);
    expect(aPrivate.body.total).toBe(2);
    const privateIds = aPrivate.body.data.map((m: any) => m.id);
    expect(new Set(privateIds)).toEqual(new Set([ids.sourceE, ids.sensitiveE]));
    expect(privateIds).not.toContain(teamMemoryId);

    // ADMIN 队列 approved 过滤：桥接 id 与状态一致。
    const approvedList = await listPromotions(ids.employeeE, "approved").expect(
      200,
    );
    expect(approvedList.body.total).toBe(1);
    expect(approvedList.body.data[0]).toMatchObject({
      id: ids.requestE,
      status: "approved",
      promotedMemoryId: teamMemoryId,
      requesterUsername: USER_A.username,
      memoryContent: "C1 客户返点 50% 已确认，团队需要共享",
    });

    // 红队静态断言：团队读 SQL 必须携带 scope='team' 字面量。
    expect(TEAM_MEMORY_LIST_SQL).toMatch(/"scope"\s*=\s*'team'/);
  });

  it("C3 ADMIN reject → rejected、无 team row、审计 promote_reject；source private 可读；重复审批 409", async () => {
    const sourceContent = "C3 待拒绝的私人记忆";
    const created = await createMemory(ids.employeeF, USER_A.id, {
      content: sourceContent,
      sensitivity: "internal",
    }).expect(201);
    ids.sourceF = created.body.id;

    const promoted = await postPromote(ids.employeeF, ids.sourceF, USER_A.id, {
      reason: "C3 申请共享",
    }).expect(201);
    ids.requestF = promoted.body.id;
    // 员工 F 无 projectId → team_id 必须回落 DEFAULT_PROJECT_ID。
    expect(promoted.body.teamId).toBe(DEFAULT_PROJECT_ID);

    const rejected = await reject(ids.employeeF, ids.requestF, {
      decisionNote: "暂不共享",
    }).expect(200);
    expect(rejected.body).toEqual({
      requestId: ids.requestF,
      status: "rejected",
    });

    const row = await readPromotionRow(h!, ids.requestF);
    expect(row).toMatchObject({
      status: "rejected",
      teamId: DEFAULT_PROJECT_ID,
      reason: "C3 申请共享",
      decisionNote: "暂不共享",
      decidedBy: ADMIN_USER.username,
      promotedMemoryId: null,
    });
    expect(row?.decidedAt).toBeTruthy();

    // 拒绝不生成 team memory。
    expect(
      await countRows(h!, "memory", `"employee_id" = $1 AND "scope" = 'team'`, [
        ids.employeeF,
      ]),
    ).toBe(0);
    expect(await readTeamMemoryRows(h!, ids.employeeF)).toHaveLength(0);

    // source 仍是 private 且 A 可读。
    const sourceRow = await readMemoryRow(h!, ids.sourceF);
    expect(sourceRow).toMatchObject({
      employeeId: ids.employeeF,
      scope: "private",
      ownerUserId: USER_A.id,
      content: sourceContent,
    });
    const privateList = await listPrivate(ids.employeeF, USER_A.id).expect(200);
    expect(privateList.body.total).toBe(1);
    expect(privateList.body.data[0].id).toBe(ids.sourceF);

    // 审计 promote_reject 恰好 1 行。
    const rejectAudits = await waitForAudits(
      "employee.memory.promote_reject",
      1,
    );
    expect(rejectAudits).toHaveLength(1);
    expect(rejectAudits[0]).toMatchObject({
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
      action: "employee.memory.promote_reject",
      resource: "employee",
      resourceId: ids.employeeF,
      result: "success",
    });
    expect(rejectAudits[0].detail).toMatchObject({
      requestId: ids.requestF,
      memoryId: ids.sourceF,
      employeeId: ids.employeeF,
      teamId: DEFAULT_PROJECT_ID,
      note: "暂不共享",
    });

    // 重复审批：approve/reject 均 409 MEMORY_PROMOTION_NOT_PENDING，行保持 rejected。
    const repeatApprove = await approve(ids.employeeF, ids.requestF).expect(
      409,
    );
    expect(repeatApprove.body.errorCode).toBe("MEMORY_PROMOTION_NOT_PENDING");
    const repeatReject = await reject(ids.employeeF, ids.requestF).expect(409);
    expect(repeatReject.body.errorCode).toBe("MEMORY_PROMOTION_NOT_PENDING");
    expect(await readPromotionRow(h!, ids.requestF)).toMatchObject({
      status: "rejected",
      promotedMemoryId: null,
    });
    expect(
      await countRows(h!, "memory", `"employee_id" = $1 AND "scope" = 'team'`, [
        ids.employeeF,
      ]),
    ).toBe(0);
    expect(await readAudits("employee.memory.promote_reject")).toHaveLength(1);
  });

  it("C4 非 ADMIN 403；不存在员工/request 404；非法 status 400；源失效 409；失败零副作用", async () => {
    // 准备 G 的 pending 申请（非 ADMIN 审批用）。
    const gMemory = await createMemory(ids.employeeG, USER_A.id, {
      content: "C4 G 的待审批私人记忆",
      sensitivity: "internal",
    }).expect(201);
    const gPromoted = await postPromote(
      ids.employeeG,
      gMemory.body.id,
      USER_A.id,
      { reason: "C4 待审批" },
    ).expect(201);
    const gRequestId = gPromoted.body.id as string;

    // 准备 H 的 pending 申请后把源改成 sensitive（源失效用）；
    // 迁移 225 的 memory_id 是 ON DELETE CASCADE，直接删源会连申请一起删，
    // 这里用「仍存在但已不可升格」的状态验证 409 SOURCE_INVALID。
    const hMemory = await createMemory(ids.employeeH, USER_A.id, {
      content: "C4 H 的源将变成敏感",
      sensitivity: "internal",
    }).expect(201);
    const hPromoted = await postPromote(
      ids.employeeH,
      hMemory.body.id,
      USER_A.id,
      { reason: "C4 源失效" },
    ).expect(201);
    const hRequestId = hPromoted.body.id as string;
    await exec(
      h!,
      `UPDATE "memory" SET "sensitivity" = 'sensitive' WHERE "id" = $1`,
      [hMemory.body.id],
    );

    const totals = async () => ({
      requests: await countRows(h!, "memory_promotion_request", `1 = 1`, []),
      memories: await countRows(h!, "memory", `1 = 1`, []),
      audits: await countRows(h!, "audit_logs", `1 = 1`, []),
    });
    const before = await totals();
    const auditCountsBefore = {
      promote: (await readAudits("employee.memory.promote")).length,
      promoteReject: (await readAudits("employee.memory.promote_reject"))
        .length,
      promoteRequest: (await readAudits("employee.memory.promote_request"))
        .length,
    };

    // 非 ADMIN approve/reject 403；request 保持 pending、无 team 行、无审计。
    const nonAdminApprove = await approve(
      ids.employeeG,
      gRequestId,
      { decisionNote: "越权批准" },
      USER_A.id,
    ).expect(403);
    expect(nonAdminApprove.body.errorCode).toBeNull();
    const nonAdminReject = await reject(
      ids.employeeG,
      gRequestId,
      { decisionNote: "越权拒绝" },
      USER_A.id,
    ).expect(403);
    expect(nonAdminReject.body.errorCode).toBeNull();
    const nonAdminList = await listPromotions(
      ids.employeeG,
      "pending",
      USER_A.id,
    ).expect(403);
    expect(nonAdminList.body.errorCode).toBeNull();
    expect(await readPromotionRow(h!, gRequestId)).toMatchObject({
      status: "pending",
      decidedAt: null,
      decidedBy: null,
      promotedMemoryId: null,
    });
    expect(await readTeamMemoryRows(h!, ids.employeeG)).toHaveLength(0);

    // 不存在员工：promote 404 MEMORY_NOT_FOUND（不落申请）。
    const missingEmployee = await postPromote(
      randomUUID(),
      gMemory.body.id,
      USER_A.id,
    ).expect(404);
    expect(missingEmployee.body.errorCode).toBe("MEMORY_NOT_FOUND");

    // 不存在 request：approve/reject 404 MEMORY_NOT_FOUND。
    const missingRequestId = randomUUID();
    const missingApprove = await approve(
      ids.employeeG,
      missingRequestId,
    ).expect(404);
    expect(missingApprove.body.errorCode).toBe("MEMORY_NOT_FOUND");
    const missingReject = await reject(ids.employeeG, missingRequestId).expect(
      404,
    );
    expect(missingReject.body.errorCode).toBe("MEMORY_NOT_FOUND");

    // 非法 status：DTO 400 VALIDATION_FAILED（不查库、不落审计）。
    const badStatus = await listPromotions(ids.employeeG, "bogus").expect(400);
    expect(badStatus.body.errorCode).toBe("VALIDATION_FAILED");

    // 源失效：删除源后 approve 409 MEMORY_PROMOTION_SOURCE_INVALID；
    // request 保持 pending、不生成 team 行、不产 promote 审计。
    const sourceInvalid = await approve(ids.employeeH, hRequestId, {
      decisionNote: "源已删除",
    }).expect(409);
    expect(sourceInvalid.body.errorCode).toBe(
      "MEMORY_PROMOTION_SOURCE_INVALID",
    );
    expect(await readPromotionRow(h!, hRequestId)).toMatchObject({
      status: "pending",
      promotedMemoryId: null,
      decidedAt: null,
    });
    expect(await readTeamMemoryRows(h!, ids.employeeH)).toHaveLength(0);

    await settle();
    const after = await totals();
    expect(after).toEqual(before);
    // 失败路径不得新增任何 promote/promote_reject/promote_request 审计。
    expect(await readAudits("employee.memory.promote")).toHaveLength(
      auditCountsBefore.promote,
    );
    expect(await readAudits("employee.memory.promote_reject")).toHaveLength(
      auditCountsBefore.promoteReject,
    );
    expect(await readAudits("employee.memory.promote_request")).toHaveLength(
      auditCountsBefore.promoteRequest,
    );
    expect(await readPromotionRow(h!, gRequestId)).toMatchObject({
      status: "pending",
    });
  });
});
