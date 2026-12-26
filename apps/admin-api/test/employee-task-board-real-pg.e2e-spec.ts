/**
 * R358 工作事实看板 v1 · 切片 C —— 真 PG 真实进程内集成验收（AGENTS §4.4 第 3 级）
 *
 * 契约：docs/plan/employee-task-board-v1.md §2.1 / §2.3 C1–C3（冻结）。
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP + 真 `AuditService`
 * 写真 `audit_logs`；仅鉴权传输桩为内存替身（同既有真 PG 夹具口径）。
 *
 * 覆盖：
 *  C1 创建 `customer/C-001` → 201 + DB version=1；GET 列表/单条；同员工另一事实；
 *     同键重复创建 409 且行数/版本不变；
 *  C2 并发乐观锁：A 读 v1，B expected=1 → v2；A expected=1 → 409
 *     `TASK_BOARD_VERSION_CONFLICT` 带 currentVersion=2/currentState；A expected=2 → v3；
 *  C3 无 grant 403；其它员工同 entityType/entityId 隔离；不存在 404；
 *     state 非 object / 超 64KiB 400；审计 create/update 正确且无 state 明文。
 *
 * 隔离：独立 schema `etb_${RUN}`，只允许连 `*_test` 库；业务迁移按依赖跑
 * 209 / 210 / 211 / 213 / 215 / 217 / 226；结束 DROP SCHEMA … CASCADE。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-task-board-real-pg
 *
 * 反假绿（人工执行，产物在 artifacts/verification/employee-task-board-v1/patch/）：
 *  ① PUT 去掉 `version = expected` 条件写 ⇒ C2 旧 expected 不再 409，C2 转红；
 *  ② GET 列表去掉 employee_id 过滤 ⇒ C3 跨员工串行断言转红。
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

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { CreateEmployeeTaskBoard1790000000226 } from "../src/migrations/1790000000226-CreateEmployeeTaskBoard";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { EmployeeTaskBoard } from "../src/modules/employee/entities/employee-task-board.entity";
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { User } from "../src/modules/users/entities/user.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { EmployeeDeskController } from "../src/modules/employee/employee-desk.controller";
import { EmployeeDeskService } from "../src/modules/employee/employee-desk.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
import { EmployeeTaskBoardService } from "../src/modules/employee/employee-task-board.service";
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
  readAuditRows,
  readTaskBoardRows,
  seedEmployee,
  seedGrant,
  seedUser,
  type DbHarness,
} from "./employee-task-board-real-pg.helpers";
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
const SCHEMA = `etb_${RUN}`;

const USER_A = {
  id: 4901,
  username: "etb-a",
  email: "etb-a@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USER_B = {
  id: 4902,
  username: "etb-b",
  email: "etb-b@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USERS = new Map<number, typeof USER_A | typeof USER_B>([
  [USER_A.id, USER_A],
  [USER_B.id, USER_B],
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
  employeeE: "", // 主路径员工（A/B 都有 active grant）
  employeeG: "", // C3 隔离员工（只有 A 有 grant）
};

const ENTITY_CUSTOMER = { type: "customer", id: "C-001" };
const ENTITY_ORDER = { type: "order", id: "O-100" };
const SECRET = `etb-state-secret-${RUN}`;
const STATE_V1 = { name: "客户一", stage: "lead", secret: SECRET };
const STATE_V2 = { name: "客户一", stage: "v2", secret: SECRET };
const STATE_V3 = { name: "客户一", stage: "v3", secret: SECRET };
const STATE_G = { name: "G客户", stage: "isolation", secret: SECRET };

const asUser = (userId: number, r: request.Test): request.Test =>
  r.set("x-test-user", String(userId));

const boardPath = (
  employeeId: string,
  entityType?: string,
  entityId?: string,
): string =>
  `/api/employee-desk/${employeeId}/task-board` +
  (entityType
    ? `/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId!)}`
    : "");

const listBoard = (
  userId: number,
  employeeId: string,
  query: Record<string, unknown> = { page: 1, pageSize: 100 },
): request.Test =>
  asUser(userId, request(app.getHttpServer()).get(boardPath(employeeId))).query(
    query,
  );

const getBoard = (
  userId: number,
  employeeId: string,
  entityType: string,
  entityId: string,
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get(
      boardPath(employeeId, entityType, entityId),
    ),
  );

const putBoard = (
  userId: number,
  employeeId: string,
  entityType: string,
  entityId: string,
  body: Record<string, unknown>,
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).put(
      boardPath(employeeId, entityType, entityId),
    ),
  ).send(body);

const customerRow = async (employeeId: string) => {
  const rows = await readTaskBoardRows(h!, {
    employeeId,
    entityType: ENTITY_CUSTOMER.type,
    entityId: ENTITY_CUSTOMER.id,
  });
  return rows[0];
};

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
    new CreateEmployeeTaskBoard1790000000226(),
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

  await seedUser(h, { ...USER_A, password: "etb-p@ss-A" });
  await seedUser(h, { ...USER_B, password: "etb-p@ss-B" });

  const e = await seedEmployee(h, { name: "etb-员工E" });
  ids.employeeE = e.employeeId;
  const g = await seedEmployee(h, { name: "etb-员工G" });
  ids.employeeG = g.employeeId;

  // A：E + G 都有 active grant；B：只有 E。G 对 B 无 grant（C3 403 面）。
  await seedGrant(h, { employeeId: ids.employeeE, userId: USER_A.id });
  await seedGrant(h, { employeeId: ids.employeeE, userId: USER_B.id });
  await seedGrant(h, { employeeId: ids.employeeG, userId: USER_A.id });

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
          AgentThread,
          EmployeeTaskBoard,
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
        AgentThread,
        EmployeeTaskBoard,
        Capability,
        User,
        AuditLog,
      ]),
    ],
    controllers: [EmployeeDeskController],
    providers: [
      { provide: AgentSessionService, useValue: fakeSessions },
      { provide: AgentEventStreamService, useValue: fakeStream },
      EmployeeThreadService,
      EmployeeGrantService,
      EmployeeDeskService,
      EmployeeTaskBoardService,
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

describe("R358 工作事实看板 v1 · 真 PG 验收（C1–C3）", () => {
  it("C1 创建 customer/C-001 → 201/DB version=1；列表/单条；同员工另一事实；唯一", async () => {
    const empty = await listBoard(USER_A.id, ids.employeeE).expect(200);
    expect(empty.body).toMatchObject({ total: 0, data: [] });

    const created = await putBoard(
      USER_A.id,
      ids.employeeE,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
      { state: STATE_V1 },
    ).expect(201);
    expect(created.body).toMatchObject({
      employeeId: ids.employeeE,
      entityType: ENTITY_CUSTOMER.type,
      entityId: ENTITY_CUSTOMER.id,
      state: STATE_V1,
      version: 1,
      updatedByUserId: USER_A.id,
      updatedByThread: null,
    });
    expect(created.body.id).toEqual(expect.any(String));
    expect(created.body.createdAt).toBeTruthy();
    expect(created.body.updatedAt).toBeTruthy();

    const rows = await readTaskBoardRows(h!, {
      employeeId: ids.employeeE,
      entityType: ENTITY_CUSTOMER.type,
      entityId: ENTITY_CUSTOMER.id,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: created.body.id,
      version: 1,
      updatedByUserId: USER_A.id,
      updatedByThread: null,
      state: STATE_V1,
    });

    const single = await getBoard(
      USER_A.id,
      ids.employeeE,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
    ).expect(200);
    expect(single.body).toMatchObject({
      id: created.body.id,
      version: 1,
      state: STATE_V1,
    });

    const listed = await listBoard(USER_A.id, ids.employeeE, {
      page: 1,
      pageSize: 20,
    }).expect(200);
    expect(listed.body).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0]).toMatchObject({
      id: created.body.id,
      entityType: ENTITY_CUSTOMER.type,
      entityId: ENTITY_CUSTOMER.id,
      version: 1,
      state: STATE_V1,
    });

    const order = await putBoard(
      USER_A.id,
      ids.employeeE,
      ENTITY_ORDER.type,
      ENTITY_ORDER.id,
      { state: { orderNo: ENTITY_ORDER.id, amount: 128 } },
    ).expect(201);
    expect(order.body).toMatchObject({
      entityType: ENTITY_ORDER.type,
      entityId: ENTITY_ORDER.id,
      version: 1,
    });

    const two = await listBoard(USER_A.id, ids.employeeE, {
      page: 1,
      pageSize: 20,
    }).expect(200);
    expect(two.body.total).toBe(2);
    expect(
      (two.body.data as Record<string, any>[]).map(
        (row) => `${row.entityType}/${row.entityId}`,
      ),
    ).toEqual(
      expect.arrayContaining([
        `${ENTITY_CUSTOMER.type}/${ENTITY_CUSTOMER.id}`,
        `${ENTITY_ORDER.type}/${ENTITY_ORDER.id}`,
      ]),
    );
    const page1 = await listBoard(USER_A.id, ids.employeeE, {
      page: 1,
      pageSize: 1,
    }).expect(200);
    expect(page1.body).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(page1.body.data).toHaveLength(1);

    const dup = await putBoard(
      USER_A.id,
      ids.employeeE,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
      { state: { ...STATE_V1, stage: "dup" } },
    ).expect(409);
    expect(dup.body.errorCode).toBe("TASK_BOARD_ALREADY_EXISTS");
    expect(
      await countRows(
        h!,
        "employee_task_board",
        `"employee_id" = $1 AND "entity_type" = $2 AND "entity_id" = $3`,
        [ids.employeeE, ENTITY_CUSTOMER.type, ENTITY_CUSTOMER.id],
      ),
    ).toBe(1);
    expect(await customerRow(ids.employeeE)).toMatchObject({ version: 1 });
  });

  it("C2 并发：A 读 v1，B expected=1 → v2；A expected=1 → 409 currentVersion=2/currentState；A expected=2 → v3", async () => {
    const readA = await getBoard(
      USER_A.id,
      ids.employeeE,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
    ).expect(200);
    expect(readA.body).toMatchObject({ version: 1, state: STATE_V1 });

    const b = await putBoard(
      USER_B.id,
      ids.employeeE,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
      { state: STATE_V2, expectedVersion: 1 },
    ).expect(200);
    expect(b.body).toMatchObject({
      version: 2,
      state: STATE_V2,
      updatedByUserId: USER_B.id,
    });
    expect(await customerRow(ids.employeeE)).toMatchObject({
      version: 2,
      state: STATE_V2,
      updatedByUserId: USER_B.id,
    });

    const stale = await putBoard(
      USER_A.id,
      ids.employeeE,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
      { state: { ...STATE_V2, stage: "stale-overwrite" }, expectedVersion: 1 },
    ).expect(409);
    expect(stale.body.errorCode).toBe("TASK_BOARD_VERSION_CONFLICT");
    expect(stale.body.params).toMatchObject({
      currentVersion: 2,
      currentState: STATE_V2,
    });
    // 冲突不得留下任何写入：版本/状态/更新人仍是 B 的 v2。
    expect(await customerRow(ids.employeeE)).toMatchObject({
      version: 2,
      state: STATE_V2,
      updatedByUserId: USER_B.id,
    });

    const v3 = await putBoard(
      USER_A.id,
      ids.employeeE,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
      { state: STATE_V3, expectedVersion: 2 },
    ).expect(200);
    expect(v3.body).toMatchObject({
      version: 3,
      state: STATE_V3,
      updatedByUserId: USER_A.id,
    });
    expect(await customerRow(ids.employeeE)).toMatchObject({
      version: 3,
      state: STATE_V3,
      updatedByUserId: USER_A.id,
    });
    expect(
      await countRows(
        h!,
        "employee_task_board",
        `"employee_id" = $1 AND "entity_type" = $2 AND "entity_id" = $3`,
        [ids.employeeE, ENTITY_CUSTOMER.type, ENTITY_CUSTOMER.id],
      ),
    ).toBe(1);
  });

  it("C3a 无 grant 403；其它员工同 entity 隔离；不存在 404", async () => {
    const beforeG = await readTaskBoardRows(h!, { employeeId: ids.employeeG });
    expect(beforeG).toHaveLength(0);

    const deniedGet = await getBoard(
      USER_B.id,
      ids.employeeG,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
    ).expect(403);
    expect(deniedGet.body.errorCode).toBe("EMPLOYEE_GRANT_MISSING");
    const deniedList = await listBoard(USER_B.id, ids.employeeG).expect(403);
    expect(deniedList.body.errorCode).toBe("EMPLOYEE_GRANT_MISSING");
    const deniedPut = await putBoard(
      USER_B.id,
      ids.employeeG,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
      { state: { name: "越权写入" } },
    ).expect(403);
    expect(deniedPut.body.errorCode).toBe("EMPLOYEE_GRANT_MISSING");
    expect(
      await readTaskBoardRows(h!, { employeeId: ids.employeeG }),
    ).toHaveLength(0);

    const gCreated = await putBoard(
      USER_A.id,
      ids.employeeG,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
      { state: STATE_G },
    ).expect(201);
    expect(gCreated.body).toMatchObject({
      employeeId: ids.employeeG,
      entityType: ENTITY_CUSTOMER.type,
      entityId: ENTITY_CUSTOMER.id,
      state: STATE_G,
      version: 1,
    });

    const gSingle = await getBoard(
      USER_A.id,
      ids.employeeG,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
    ).expect(200);
    expect(gSingle.body).toMatchObject({ version: 1, state: STATE_G });
    const eSingle = await getBoard(
      USER_A.id,
      ids.employeeE,
      ENTITY_CUSTOMER.type,
      ENTITY_CUSTOMER.id,
    ).expect(200);
    expect(eSingle.body).toMatchObject({ version: 3, state: STATE_V3 });

    const eList = await listBoard(USER_A.id, ids.employeeE).expect(200);
    expect(eList.body.total).toBe(2);
    expect(
      (eList.body.data as Record<string, any>[]).every(
        (row) =>
          row.entityId !== ENTITY_CUSTOMER.id || row.state.stage === "v3",
      ),
    ).toBe(true);
    const gList = await listBoard(USER_A.id, ids.employeeG).expect(200);
    expect(gList.body.total).toBe(1);
    expect(gList.body.data[0]).toMatchObject({
      employeeId: ids.employeeG,
      entityType: ENTITY_CUSTOMER.type,
      entityId: ENTITY_CUSTOMER.id,
      version: 1,
      state: STATE_G,
    });

    // DB 事实自证：gCreated 只落 G；E 只有 C1 的两条，无 C1 额外行/G 串入。
    const gRows = await readTaskBoardRows(h!, { employeeId: ids.employeeG });
    expect(gRows).toHaveLength(1);
    expect(gRows[0]).toMatchObject({
      employeeId: ids.employeeG,
      entityType: ENTITY_CUSTOMER.type,
      entityId: ENTITY_CUSTOMER.id,
      version: 1,
    });
    const eRows = await readTaskBoardRows(h!, { employeeId: ids.employeeE });
    expect(eRows).toHaveLength(2);
    expect(
      eRows.map((row) => `${row.entityType}/${row.entityId}`).sort(),
    ).toEqual([
      `${ENTITY_CUSTOMER.type}/${ENTITY_CUSTOMER.id}`,
      `${ENTITY_ORDER.type}/${ENTITY_ORDER.id}`,
    ]);

    const missing = await getBoard(
      USER_A.id,
      ids.employeeE,
      "customer",
      "NO-SUCH",
    ).expect(404);
    expect(missing.body.errorCode).toBe("TASK_BOARD_NOT_FOUND");
  });

  it("C3b state 非 object / 超 64KiB → 400，零落库", async () => {
    for (const [entityId, state] of [
      ["BAD-ARRAY", [1, 2, 3]],
      ["BAD-STRING", "not-an-object"],
      ["BAD-NULL", null],
    ] as const) {
      const res = await putBoard(
        USER_A.id,
        ids.employeeE,
        "invalid",
        entityId,
        { state },
      ).expect(400);
      expect(res.body.errorCode).toBe("TASK_BOARD_INVALID_STATE");
    }

    const oversized = { blob: "x".repeat(65536) };
    expect(
      Buffer.byteLength(JSON.stringify(oversized), "utf8"),
    ).toBeGreaterThan(65536);
    const tooBig = await putBoard(
      USER_A.id,
      ids.employeeE,
      "invalid",
      "BAD-TOO-BIG",
      { state: oversized },
    ).expect(400);
    expect(tooBig.body.errorCode).toBe("TASK_BOARD_INVALID_STATE");

    expect(
      await countRows(
        h!,
        "employee_task_board",
        `"employee_id" = $1 AND "entity_type" = 'invalid'`,
        [ids.employeeE],
      ),
    ).toBe(0);
  });

  it("C3c 审计 create/update 各正确，detail 无 state 明文", async () => {
    const createAudits = await readAuditRows(
      h!,
      "employee.task_board.create",
      ids.employeeE,
    );
    expect(createAudits).toHaveLength(2);
    const customerCreate = createAudits.find(
      (row) => row.detail?.entityId === ENTITY_CUSTOMER.id,
    );
    expect(customerCreate).toMatchObject({
      action: "employee.task_board.create",
      resource: "employee",
      resourceId: ids.employeeE,
    });
    expect(customerCreate?.detail).toEqual({
      employeeId: ids.employeeE,
      entityType: ENTITY_CUSTOMER.type,
      entityId: ENTITY_CUSTOMER.id,
      version: 1,
    });
    const orderCreate = createAudits.find(
      (row) => row.detail?.entityId === ENTITY_ORDER.id,
    );
    expect(orderCreate?.detail).toEqual({
      employeeId: ids.employeeE,
      entityType: ENTITY_ORDER.type,
      entityId: ENTITY_ORDER.id,
      version: 1,
    });

    const updateAudits = await readAuditRows(
      h!,
      "employee.task_board.update",
      ids.employeeE,
    );
    expect(updateAudits).toHaveLength(2);
    expect(updateAudits.map((row) => row.detail?.version)).toEqual([2, 3]);
    for (const row of updateAudits) {
      expect(row).toMatchObject({
        resource: "employee",
        resourceId: ids.employeeE,
      });
      expect(row.detail).toEqual({
        employeeId: ids.employeeE,
        entityType: ENTITY_CUSTOMER.type,
        entityId: ENTITY_CUSTOMER.id,
        version: row.detail?.version,
      });
    }

    const gCreateAudits = await readAuditRows(
      h!,
      "employee.task_board.create",
      ids.employeeG,
    );
    expect(gCreateAudits).toHaveLength(1);
    expect(gCreateAudits[0].detail).toEqual({
      employeeId: ids.employeeG,
      entityType: ENTITY_CUSTOMER.type,
      entityId: ENTITY_CUSTOMER.id,
      version: 1,
    });

    // state 明文（唯一哨兵字符串）不得出现在任何审计行；detail 也没有 state 键。
    const serialized = JSON.stringify([
      ...createAudits,
      ...updateAudits,
      ...gCreateAudits,
    ]);
    expect(serialized).not.toContain(SECRET);
    for (const row of [...createAudits, ...updateAudits, ...gCreateAudits]) {
      expect(row.detail).not.toHaveProperty("state");
      expect(row.detail?.secret).toBeUndefined();
    }
  });
});
