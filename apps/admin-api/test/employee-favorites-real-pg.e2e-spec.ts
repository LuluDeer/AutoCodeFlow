/**
 * R353 员工收藏与置顶 v1 · 切片 C —— 真 PG 真实进程内集成验收（AGENTS §4.4 第 3 级）
 *
 * 契约：docs/plan/employee-favorites-v1.md §2.3 C1–C4（冻结）。
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP；仅鉴权传输桩为
 * 内存替身（同既有真 PG 夹具口径）。断言一律落到**真实副作用**（`employee_favorite`
 * 表行、desk/directory 出参、排序），不只看 HTTP 2xx。
 *
 * 覆盖：
 *  C1 星标已发布员工 → 表 1 行、GET desk/directory favorite=true；重复 PUT 幂等
 *     仍 1 行；DELETE 后 0 行 / false；
 *  C2 两用户各自收藏同一员工 → 表 2 行、各自 favorite=true；A 收藏 B 不收藏 →
 *     各自 GET 正确；收藏不新增 grant / 不改 grantState；
 *  C3 工位排序收藏优先：两个已授权员工，第二个 lastActive 更旧、名称更靠后，
 *     收藏它 → 它排第一（覆盖 lastActive/name）；目录排序同样，B 不受 A 影响；
 *  C4 未发布 409 EMPLOYEE_NOT_PUBLISHED、不存在 404 EMPLOYEE_NOT_FOUND、未登录
 *     401；失败路径零写入；收藏不是授权（无 grant 的用户可收藏，desk 仍空）。
 *
 * 隔离：独立 schema `efav_${RUN}`，只允许连 `*_test` 库；业务迁移按依赖跑
 * 103 / 107（capabilities 实体列）+ 209 / 210 / 211 / 215 / 222 / 223，另加
 * 213 / 217（agent_thread / employee_grant 实体列）；结束 DROP SCHEMA … CASCADE。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-favorites-real-pg
 *
 * 反假绿（人工执行，产物在 artifacts/verification/employee-favorites-v1/patch/）：
 *  ① favorite 只改内存不写表 ⇒ C1 的「表 1 行」断言转红；
 *  ② 排序不加 favorite ⇒ C3 的顺序断言转红；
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
import { CreateEmployeeFavorite1790000000223 } from "../src/migrations/1790000000223-CreateEmployeeFavorite";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { EmployeeGrantRequest } from "../src/modules/employee/entities/employee-grant-request.entity";
import { EmployeeFavorite } from "../src/modules/employee/entities/employee-favorite.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { User } from "../src/modules/users/entities/user.entity";
import { EmployeeDeskController } from "../src/modules/employee/employee-desk.controller";
import { EmployeeDeskService } from "../src/modules/employee/employee-desk.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import {
  DB,
  countRows,
  createDbHarness,
  destroyDbHarness,
  exec,
  readFavoriteRows,
  seedEmployee,
  seedGrant,
  seedThread,
  seedUser,
  type DbHarness,
} from "./employee-favorites-real-pg.helpers";
import { CreateCapabilityVersions1790000000253 } from "../src/migrations/1790000000253-CreateCapabilityVersions";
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
const SCHEMA = `efav_${RUN}`;

const USER_A = {
  id: 4781,
  username: "efav-a",
  email: "efav-a@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USER_B = {
  id: 4782,
  username: "efav-b",
  email: "efav-b@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USER_C = {
  id: 4783,
  username: "efav-c",
  email: "efav-c@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const USERS = new Map<number, typeof USER_A | typeof USER_B | typeof USER_C>([
  [USER_A.id, USER_A],
  [USER_B.id, USER_B],
  [USER_C.id, USER_C],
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

/** 工位读面依赖的下游替身：本 spec 不启动会话，只满足 DI（同既有真 PG 夹具口径）。 */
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
  e1: "",
  e2: "",
  e3: "",
  e4: "",
  draft: "",
  draftVersion: "",
  e3Version: "",
};

const asUser = (userId: number, r: request.Test): request.Test =>
  r.set("x-test-user", String(userId));

const getDesk = (userId: number): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get("/api/employee-desk?page=1&pageSize=100"),
  );

const getDirectory = (userId: number, q = ""): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get(
      `/api/employee-desk/directory?q=${encodeURIComponent(q)}&page=1&pageSize=100`,
    ),
  );

const favoriteUrl = (employeeId: string): string =>
  `/api/employee-desk/${employeeId}/favorite`;

const putFavorite = (userId: number, employeeId: string): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).put(favoriteUrl(employeeId)),
  ).send({});

const deleteFavorite = (userId: number, employeeId: string): request.Test =>
  asUser(userId, request(app.getHttpServer()).delete(favoriteUrl(employeeId)));

const rowOf = (
  rows: Record<string, any>[],
  employeeId: string,
): Record<string, any> | undefined =>
  rows.find((row) => row.employeeId === employeeId);

beforeAll(async () => {
  h = await createDbHarness(SCHEMA);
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
    new CreateEmployeeFavorite1790000000223(),
    new AddCapabilityContentHash1790000000248(),
    new CreateCapabilityVersions1790000000253(),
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

  for (const user of [USER_A, USER_B, USER_C]) {
    await seedUser(h, { ...user, password: "p@ss-efav-never-in-audit" });
  }
  await exec(
    h,
    `INSERT INTO "capabilities"
       ("id", "key", "kind", "label", "manifest", "enabled", "createdBy")
     VALUES ($1, 'report.daily', 'skill', '日报生成', '{}'::jsonb, true, 'efav-e2e')`,
    [randomUUID()],
  );

  // C1/C2：E1 是两用户共同可见的已发布员工；E2 用于「A 收藏 / B 不收藏」对照。
  const e1 = await seedEmployee(h, {
    name: "EFAV-C1-员工",
    capabilitySet: ["report.daily"],
  });
  ids.e1 = e1.employeeId;
  const e2 = await seedEmployee(h, {
    name: "EFAV-C2-员工",
    capabilitySet: ["report.daily"],
  });
  ids.e2 = e2.employeeId;
  for (const employeeId of [ids.e1, ids.e2]) {
    await seedGrant(h, { employeeId, userId: USER_A.id });
    await seedGrant(h, { employeeId, userId: USER_B.id });
  }

  // C3：alpha 最近活跃且名称靠前；beta 更旧且名称靠后，收藏 beta 必须把它顶到前面。
  const e3 = await seedEmployee(h, {
    name: "C3-alpha",
    capabilitySet: ["report.daily"],
  });
  ids.e3 = e3.employeeId;
  ids.e3Version = e3.versionId;
  const e4 = await seedEmployee(h, {
    name: "C3-beta",
    capabilitySet: ["report.daily"],
  });
  ids.e4 = e4.employeeId;
  await seedGrant(h, { employeeId: ids.e3, userId: USER_A.id });
  await seedGrant(h, { employeeId: ids.e4, userId: USER_A.id });
  await seedThread(h, {
    employeeId: ids.e3,
    userId: USER_A.id,
    versionId: ids.e3Version,
    lastActiveAt: new Date(Date.now() - 60 * 60 * 1000),
  });
  await seedThread(h, {
    employeeId: ids.e4,
    userId: USER_A.id,
    versionId: e4.versionId,
    lastActiveAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
  });

  // C4：员工 draft（版本 published）——收藏必须 409，且不得写表。
  const draft = await seedEmployee(h, {
    name: "EFAV-C4-草稿",
    employeeStatus: "draft",
    capabilitySet: ["report.daily"],
  });
  ids.draft = draft.employeeId;
  // 员工 published 但当前版本 draft：同样算「未发布」。
  const draftVersion = await seedEmployee(h, {
    name: "EFAV-C4-版本草稿",
    versionStatus: "draft",
    capabilitySet: ["report.daily"],
  });
  ids.draftVersion = draftVersion.employeeId;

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
          EmployeeFavorite,
          AgentThread,
          Capability,
          User,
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
        EmployeeFavorite,
        AgentThread,
        Capability,
        User,
      ]),
    ],
    controllers: [EmployeeDeskController],
    providers: [
      { provide: AgentSessionService, useValue: fakeSessions },
      { provide: AgentEventStreamService, useValue: fakeStream },
      EmployeeThreadService,
      EmployeeDeskService,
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

describe("R353 员工收藏与置顶 v1 · 真 PG 验收（C1–C4）", () => {
  it("C1 星标 → 表 1 行、desk/directory favorite=true；重复 PUT 幂等；DELETE 归零", async () => {
    expect(await readFavoriteRows(h!, { employeeId: ids.e1 })).toHaveLength(0);

    const created = await putFavorite(USER_A.id, ids.e1).expect(200);
    expect(created.body).toMatchObject({
      employeeId: ids.e1,
      favorite: true,
    });
    const rows = await readFavoriteRows(h!, { employeeId: ids.e1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: USER_A.id,
      employeeId: ids.e1,
    });
    expect(rows[0].createdAt).toBeTruthy();

    const desk = await getDesk(USER_A.id).expect(200);
    expect(rowOf(desk.body.data, ids.e1)).toMatchObject({
      favorite: true,
      grant: expect.objectContaining({
        id: expect.any(String),
        expiresAt: null,
      }),
    });
    const directory = await getDirectory(USER_A.id, "EFAV-C1").expect(200);
    expect(directory.body.total).toBe(1);
    expect(rowOf(directory.body.data, ids.e1)).toMatchObject({
      favorite: true,
      grantState: "granted",
    });

    // 重复 PUT：响应仍成功，但表里仍只有同一行（不是再插一行 / 不是 409）。
    const again = await putFavorite(USER_A.id, ids.e1).expect(200);
    expect(again.body).toMatchObject({
      employeeId: ids.e1,
      favorite: true,
    });
    const rowsAgain = await readFavoriteRows(h!, { employeeId: ids.e1 });
    expect(rowsAgain).toHaveLength(1);
    expect(rowsAgain[0].id).toBe(rows[0].id);

    const removed = await deleteFavorite(USER_A.id, ids.e1).expect(200);
    expect(removed.body).toMatchObject({
      employeeId: ids.e1,
      favorite: false,
    });
    expect(await readFavoriteRows(h!, { employeeId: ids.e1 })).toHaveLength(0);

    const deskAfter = await getDesk(USER_A.id).expect(200);
    expect(rowOf(deskAfter.body.data, ids.e1)?.favorite).toBe(false);
    const directoryAfter = await getDirectory(USER_A.id, "EFAV-C1").expect(200);
    expect(rowOf(directoryAfter.body.data, ids.e1)?.favorite).toBe(false);
  });

  it("C2 两用户各自收藏同一员工互不影响；A 收藏 B 不收藏 → GET 各自正确；不新增 grant", async () => {
    await putFavorite(USER_A.id, ids.e1).expect(200);
    await putFavorite(USER_B.id, ids.e1).expect(200);
    await putFavorite(USER_A.id, ids.e2).expect(200);

    const e1Rows = await readFavoriteRows(h!, { employeeId: ids.e1 });
    expect(e1Rows).toHaveLength(2);
    expect(e1Rows.map((row) => row.userId).sort()).toEqual(
      [USER_A.id, USER_B.id].sort(),
    );
    const e2Rows = await readFavoriteRows(h!, { employeeId: ids.e2 });
    expect(e2Rows).toHaveLength(1);
    expect(e2Rows[0].userId).toBe(USER_A.id);

    const deskA = await getDesk(USER_A.id).expect(200);
    expect(rowOf(deskA.body.data, ids.e1)?.favorite).toBe(true);
    expect(rowOf(deskA.body.data, ids.e2)?.favorite).toBe(true);
    const deskB = await getDesk(USER_B.id).expect(200);
    expect(rowOf(deskB.body.data, ids.e1)?.favorite).toBe(true);
    expect(rowOf(deskB.body.data, ids.e2)?.favorite).toBe(false);

    const dirA = await getDirectory(USER_A.id, "EFAV-C2").expect(200);
    expect(rowOf(dirA.body.data, ids.e2)).toMatchObject({
      favorite: true,
      grantState: "granted",
    });
    const dirB = await getDirectory(USER_B.id, "EFAV-C2").expect(200);
    expect(rowOf(dirB.body.data, ids.e2)).toMatchObject({
      favorite: false,
      grantState: "granted",
    });

    // 个人偏好不是授权：收藏不新增 grant 行，grantState / grant.id 不变。
    for (const employeeId of [ids.e1, ids.e2]) {
      expect(
        await countRows(
          h!,
          "employee_grant",
          `"employee_id" = $1 AND "user_id" = $2 AND "status" = 'active'`,
          [employeeId, USER_A.id],
        ),
      ).toBe(1);
    }
    expect(rowOf(dirA.body.data, ids.e2)?.grantState).toBe("granted");
  });

  it("C3 工位排序收藏优先（覆盖 lastActive）；目录排序同样，且不影响 B", async () => {
    const deskBefore = await getDesk(USER_A.id).expect(200);
    const beforeRows = deskBefore.body.data as Record<string, any>[];
    const indexOf = (rows: Record<string, any>[], employeeId: string): number =>
      rows.findIndex((row) => row.employeeId === employeeId);
    // C2 的收藏仍在：只比较两个 C3 员工之间的相对顺序（e3 最近活跃 → 靠前）。
    expect(indexOf(beforeRows, ids.e3)).toBeLessThan(
      indexOf(beforeRows, ids.e4),
    );
    expect(rowOf(beforeRows, ids.e3)?.favorite).toBe(false);
    expect(rowOf(beforeRows, ids.e4)?.favorite).toBe(false);

    const dirBefore = await getDirectory(USER_A.id, "C3-").expect(200);
    expect(dirBefore.body.total).toBe(2);
    expect(
      (dirBefore.body.data as Record<string, any>[]).map(
        (row) => row.employeeId,
      ),
    ).toEqual([ids.e3, ids.e4]);

    await putFavorite(USER_A.id, ids.e4).expect(200);

    const deskAfter = await getDesk(USER_A.id).expect(200);
    const deskRows = deskAfter.body.data as Record<string, any>[];
    // beta 的 lastActive 更旧、名称更靠后，仍必须排到 alpha 前面：
    // 证明 favorite DESC 优先于 lastActive DESC / name ASC。
    expect(indexOf(deskRows, ids.e4)).toBeLessThan(indexOf(deskRows, ids.e3));
    expect(rowOf(deskRows, ids.e4)?.favorite).toBe(true);
    expect(rowOf(deskRows, ids.e3)?.favorite).toBe(false);
    expect(
      new Date(rowOf(deskRows, ids.e4)!.lastActiveAt).getTime(),
    ).toBeLessThan(new Date(rowOf(deskRows, ids.e3)!.lastActiveAt).getTime());

    const dirAfter = await getDirectory(USER_A.id, "C3-").expect(200);
    expect(
      (dirAfter.body.data as Record<string, any>[]).map(
        (row) => row.employeeId,
      ),
    ).toEqual([ids.e4, ids.e3]);
    expect(rowOf(dirAfter.body.data, ids.e4)?.favorite).toBe(true);

    // B 的目录排序不受 A 的收藏影响（favorite 是个人维度）。
    const dirB = await getDirectory(USER_B.id, "C3-").expect(200);
    expect(
      (dirB.body.data as Record<string, any>[]).map((row) => row.employeeId),
    ).toEqual([ids.e3, ids.e4]);
    expect(rowOf(dirB.body.data, ids.e4)?.favorite).toBe(false);
    expect(
      await readFavoriteRows(h!, {
        userId: USER_B.id,
        employeeId: ids.e4,
      }),
    ).toHaveLength(0);
  });

  it("C4 未发布 409 / 不存在 404 / 未登录 401，失败零写入；收藏不是授权", async () => {
    const before = await countRows(h!, "employee_favorite", "TRUE", []);
    expect(
      await countRows(h!, "employee_favorite", `"user_id" = $1`, [USER_C.id]),
    ).toBe(0);

    const notPublished = await putFavorite(USER_C.id, ids.draft).expect(409);
    expect(notPublished.body.errorCode).toBe("EMPLOYEE_NOT_PUBLISHED");
    expect(
      await countRows(h!, "employee_favorite", `"employee_id" = $1`, [
        ids.draft,
      ]),
    ).toBe(0);

    const versionDraft = await putFavorite(USER_C.id, ids.draftVersion).expect(
      409,
    );
    expect(versionDraft.body.errorCode).toBe("EMPLOYEE_NOT_PUBLISHED");
    expect(
      await countRows(h!, "employee_favorite", `"employee_id" = $1`, [
        ids.draftVersion,
      ]),
    ).toBe(0);

    const missingId = randomUUID();
    const missing = await putFavorite(USER_C.id, missingId).expect(404);
    expect(missing.body.errorCode).toBe("EMPLOYEE_NOT_FOUND");
    expect(
      await countRows(h!, "employee_favorite", `"employee_id" = $1`, [
        missingId,
      ]),
    ).toBe(0);

    // 未登录（无 x-test-user）：401，且不写表。
    await request(app.getHttpServer())
      .put(favoriteUrl(ids.e1))
      .send({})
      .expect(401);
    await request(app.getHttpServer()).delete(favoriteUrl(ids.e1)).expect(401);
    expect(await countRows(h!, "employee_favorite", "TRUE", [])).toBe(before);

    // 收藏不是授权：C 无任何 grant，仍可收藏已发布员工；desk 为空、目录 favorite=true。
    const created = await putFavorite(USER_C.id, ids.e1).expect(200);
    expect(created.body).toMatchObject({
      employeeId: ids.e1,
      favorite: true,
    });
    const deskC = await getDesk(USER_C.id).expect(200);
    expect(deskC.body.total).toBe(0);
    expect(deskC.body.data).toEqual([]);
    const dirC = await getDirectory(USER_C.id, "EFAV-C1").expect(200);
    expect(rowOf(dirC.body.data, ids.e1)).toMatchObject({
      favorite: true,
      grantState: "none",
    });
    const beforeDelete = await countRows(h!, "employee_favorite", "TRUE", []);

    // DELETE 同样做已发布校验：draft 409 / 不存在 404，均不得删掉其它收藏行。
    const deleteDraft = await deleteFavorite(USER_C.id, ids.draft).expect(409);
    expect(deleteDraft.body.errorCode).toBe("EMPLOYEE_NOT_PUBLISHED");
    const deleteMissing = await deleteFavorite(USER_C.id, missingId).expect(
      404,
    );
    expect(deleteMissing.body.errorCode).toBe("EMPLOYEE_NOT_FOUND");
    expect(await countRows(h!, "employee_favorite", "TRUE", [])).toBe(
      beforeDelete,
    );
    expect(
      await readFavoriteRows(h!, { userId: USER_C.id, employeeId: ids.e1 }),
    ).toHaveLength(1);
  });
});
