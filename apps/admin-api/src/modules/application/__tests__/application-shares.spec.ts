import "reflect-metadata";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { ApplicationController } from "../application.controller";
import { ApplicationService } from "../application.service";
import { ApplicationShareService } from "../application-share.service";
import { AppDeploymentService } from "../app-deployment.service";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";
import { ResponseInterceptor } from "../../../common/interceptors/response.interceptor";
import { ErrorCode } from "../../../common/errors/error-codes";
import { UserRole } from "../../users/entities/user.entity";
import { DEFAULT_PROJECT_ID } from "../../project/project.entity";
import {
  AppRow,
  DeploymentRow,
  appEntityMetadata,
  makeQueryBuilderFake,
  newRecorder,
} from "./list-query-fixture";

/**
 * 应用成员分享 + 项目归属写面（ADR-013）契约回归。
 *
 * HTTP 层用真 Nest 路由 + 真 ValidationPipe/Guard/Filter + 真 ApplicationService，
 * 持久化层用受控内存替身（与 list-query-fixture 同口径：QL 形态由夹具核对）。
 * 覆盖：分享 CRUD/权限/上限/upsert、可见性集成、projectId 写入与项目角色、
 * share editor/viewer 的写面差异。
 */
const ADMIN_ID = 1;
const OWNER_ID = 7; // alice — app-1 owner
const EDITOR_ID = 8; // bob — P1 editor, share editor on app-1
const VIEWER_ID = 9; // carol — share viewer on app-1
const STRANGER_ID = 10; // dave — no project role, no share

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const APP1 = "aaaa0000-0000-4000-8000-000000000001";
const APP2 = "aaaa0000-0000-4000-8000-000000000002";
const APP3 = "aaaa0000-0000-4000-8000-000000000003";
const APP_MISSING = "aaaa0000-0000-4000-8000-000000000099";

const USERS: Array<{
  id: number;
  username: string;
  displayName: string | null;
}> = [
  { id: ADMIN_ID, username: "admin", displayName: "平台管理员" },
  { id: OWNER_ID, username: "alice", displayName: "Alice" },
  { id: EDITOR_ID, username: "bob", displayName: null },
  { id: VIEWER_ID, username: "carol", displayName: "Carol" },
  { id: STRANGER_ID, username: "dave", displayName: null },
  ...Array.from({ length: 100 }, (_, i) => ({
    id: 1000 + i,
    username: `member-${i}`,
    displayName: null,
  })),
];

type ShareRole = "viewer" | "editor";
type ShareRow = {
  applicationId: string;
  userId: number;
  role: ShareRole;
  createdBy: number | null;
  createdAt: Date;
};

const APPS: AppRow[] = [
  {
    id: APP1,
    name: "app-one",
    version: "1.0.0",
    runtime: "node",
    projectId: P1,
    ownerUserId: OWNER_ID,
    createdAt: "2026-01-05",
    env: {},
    manifest: null,
  },
  {
    id: APP2,
    name: "app-two",
    version: "1.0.0",
    runtime: "node",
    projectId: P2,
    ownerUserId: STRANGER_ID,
    createdAt: "2026-01-04",
    env: {},
    manifest: null,
  },
  {
    id: APP3,
    name: "app-three",
    version: "1.0.0",
    runtime: "node",
    projectId: null,
    ownerUserId: OWNER_ID,
    createdAt: "2026-01-03",
    env: {},
    manifest: null,
  },
];

const DEPLOYMENTS: DeploymentRow[] = [
  { applicationId: APP1, executorId: "dev-other" },
  { applicationId: APP2, executorId: "dev-other" },
];

const PROJECT_ROLES: Array<{
  userId: number;
  projectId: string;
  role: "viewer" | "editor" | "admin";
}> = [
  { userId: EDITOR_ID, projectId: P1, role: "editor" },
  { userId: OWNER_ID, projectId: P1, role: "editor" },
];

/** 测试 JWT 守卫：x-test-role / x-test-user-id 模拟 JWT 主体。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const role = req.headers["x-test-role"];
    if (!role) throw new UnauthorizedException();
    req.user = {
      id: Number(
        req.headers["x-test-user-id"] ??
          (role === UserRole.ADMIN ? ADMIN_ID : OWNER_ID),
      ),
      username:
        USERS.find(
          (u) =>
            u.id ===
            Number(
              req.headers["x-test-user-id"] ??
                (role === UserRole.ADMIN ? ADMIN_ID : OWNER_ID),
            ),
        )?.username ?? "unknown",
      role,
    };
    return true;
  },
};

type Fixture = {
  app: INestApplication;
  apps: AppRow[];
  shares: ShareRow[];
  appService: ApplicationService;
  callCount: () => number;
};

async function buildApp(opts?: {
  shares?: ShareRow[];
  bound?: Record<number, string[]>;
}): Promise<Fixture> {
  const apps = APPS.map((a) => ({ ...a }));
  const shares: ShareRow[] = (opts?.shares ?? []).map((s) => ({ ...s }));
  const bound = opts?.bound ?? { 7: ["dev-me"], 8: ["dev-me"], 9: [], 10: [] };
  const fake = makeQueryBuilderFake({
    apps,
    deployments: DEPLOYMENTS,
    shares,
    recorder: newRecorder(),
  });
  const appRepo: Record<string, any> = {
    metadata: appEntityMetadata,
    createQueryBuilder: jest.fn(() => fake.createQueryBuilder()),
    find: jest.fn(async () => apps.map((a) => ({ ...a }))),
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      const hit = apps.find((a) => a.id === where.id);
      return hit ? { ...hit } : null;
    }),
    create: jest.fn((dto: Record<string, unknown>) => ({ ...dto })),
    save: jest.fn(async (row: AppRow) => {
      apps.push({ ...row });
      return { ...row };
    }),
    update: jest.fn(
      async ({ id }: { id: string }, patch: Record<string, unknown>) => {
        const row = apps.find((a) => a.id === id);
        if (row) Object.assign(row, patch);
        return { affected: row ? 1 : 0 };
      },
    ),
    remove: jest.fn(async (row: AppRow) => {
      const idx = apps.findIndex((a) => a.id === row.id);
      if (idx >= 0) apps.splice(idx, 1);
    }),
  };
  const shareRepo: Record<string, any> = {
    find: jest.fn(async () => shares.map((s) => ({ ...s }))),
    findOne: jest.fn(
      async ({
        where,
      }: {
        where: { applicationId: string; userId: number; role?: ShareRole };
      }) =>
        shares.find(
          (s) =>
            s.applicationId === where.applicationId &&
            s.userId === where.userId &&
            (where.role === undefined || s.role === where.role),
        ) ?? null,
    ),
    manager: {
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM "applications"')) {
          const row = apps.find((a) => a.id === params[0]);
          return row ? [{ ownerUserId: row.ownerUserId }] : [];
        }
        if (sql.includes('FROM "users" WHERE "id"')) {
          return USERS.some((u) => u.id === params[0])
            ? [{ id: params[0] }]
            : [];
        }
        if (sql.includes('FROM "projects" WHERE "id"')) {
          return [DEFAULT_PROJECT_ID, P1, P2].includes(String(params[0]))
            ? [{ id: params[0] }]
            : [];
        }
        if (
          sql.includes(
            'SELECT "user_id" AS "userId", "role" FROM "application_shares"',
          )
        ) {
          const hit = shares.find(
            (s) => s.applicationId === params[0] && s.userId === params[1],
          );
          return hit ? [{ userId: hit.userId, role: hit.role }] : [];
        }
        if (sql.includes("JOIN users")) {
          return shares
            .filter((s) => s.applicationId === params[0])
            .map((s) => {
              const u = USERS.find((x) => x.id === s.userId);
              return {
                userId: s.userId,
                username: u?.username ?? `user-${s.userId}`,
                displayName: u?.displayName ?? null,
                role: s.role,
                createdAt: s.createdAt,
              };
            });
        }
        if (sql.includes("COUNT(*)")) {
          return [
            {
              count: shares.filter((s) => s.applicationId === params[0]).length,
            },
          ];
        }
        if (sql.includes("INSERT INTO")) {
          // params: [applicationId, userId, role, createdBy]
          const existing = shares.find(
            (s) => s.applicationId === params[0] && s.userId === params[1],
          );
          if (existing) {
            existing.role = params[2] as ShareRole;
            return [{ ...existing }];
          }
          const created: ShareRow = {
            applicationId: params[0] as string,
            userId: params[1] as number,
            role: params[2] as ShareRole,
            createdBy: (params[3] as number | null) ?? null,
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
          };
          shares.push(created);
          return [{ ...created }];
        }
        if (sql.includes("UPDATE")) {
          const row = shares.find(
            (s) => s.applicationId === params[1] && s.userId === params[2],
          );
          if (row) row.role = params[0] as ShareRole;
          return [];
        }
        if (sql.includes("DELETE FROM")) {
          const idx = shares.findIndex(
            (s) => s.applicationId === params[0] && s.userId === params[1],
          );
          if (idx >= 0) shares.splice(idx, 1);
          return [];
        }
        throw new Error(`unexpected share SQL: ${sql}`);
      }),
    },
  };
  appRepo.manager = shareRepo.manager;
  const projectAccess = {
    hasProjectRole: jest.fn(
      async (
        userId: number | null | undefined,
        projectId: string | null | undefined,
        minRole: "viewer" | "editor" | "admin",
      ) => {
        if (!userId || !projectId) return false;
        const rank = { viewer: 1, editor: 2, admin: 3 };
        return PROJECT_ROLES.some(
          (r) =>
            r.userId === userId &&
            r.projectId === projectId &&
            rank[r.role] >= rank[minRole],
        );
      },
    ),
  };
  const appService = new ApplicationService(
    appRepo as any,
    { get: jest.fn() } as any,
    { analyzeAppHealth: jest.fn() } as any,
    {
      deploymentRepo: { find: jest.fn(async () => []) } as any,
      bindings: {
        listBoundExecutorIds: jest.fn(
          async (userId: number) => bound[userId] ?? [],
        ),
      } as any,
      shareRepo: shareRepo as any,
    },
  );
  const module = await Test.createTestingModule({
    controllers: [ApplicationController],
    providers: [
      { provide: ApplicationService, useValue: appService },
      { provide: AppDeploymentService, useValue: {} },
      { provide: ConfigService, useValue: { get: jest.fn() } },
      {
        provide: ApplicationShareService,
        useValue: new ApplicationShareService(shareRepo as any),
      },
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();
  const app: INestApplication = module.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());
  await app.init();
  // lazy 解析替身（onModuleInit 在 app.init() 时已跑过，放其后避免被覆盖）
  (appService as any)._projectAccess = projectAccess;
  return {
    app,
    apps,
    shares,
    appService,
    callCount: () => fake.recorder.queries.length,
  };
}

const setUser = (
  req: request.Test,
  userId: number,
  role: UserRole = UserRole.USER,
) => req.set("x-test-role", role).set("x-test-user-id", String(userId));

describe("应用成员分享 API（ADR-013）", () => {
  let fixture: Fixture;
  afterEach(async () => {
    await fixture?.app?.close();
  });

  it("① ADMIN 可增改删并列出成员身份（username/displayName/role/createdAt）", async () => {
    fixture = await buildApp();
    const base = request(fixture.app.getHttpServer());
    const add = await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: EDITOR_ID, role: "editor" }),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(201);
    expect(add.body.data.item).toMatchObject({
      userId: EDITOR_ID,
      username: "bob",
      displayName: null,
      role: "editor",
    });
    expect(typeof add.body.data.item.createdAt).toBe("string");
    await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: VIEWER_ID, role: "viewer" }),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(201);
    const list = await setUser(
      base.get(`/applications/${APP1}/shares`),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(200);
    expect(list.body.data.total).toBe(2);
    expect(list.body.data.items.map((i: any) => i.userId)).toEqual([
      EDITOR_ID,
      VIEWER_ID,
    ]);
    await setUser(
      base.delete(`/applications/${APP1}/shares/${EDITOR_ID}`),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(200);
    const after = await setUser(
      base.get(`/applications/${APP1}/shares`),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(200);
    expect(after.body.data.total).toBe(1);
  });

  it("② 属主可授权；非属主（含 share editor）与不存在应用同形 404", async () => {
    fixture = await buildApp({
      shares: [
        {
          applicationId: APP1,
          userId: EDITOR_ID,
          role: "editor",
          createdBy: OWNER_ID,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
      ],
    });
    const base = request(fixture.app.getHttpServer());
    const ownerAdd = await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: VIEWER_ID, role: "viewer" }),
      OWNER_ID,
    ).expect(201);
    expect(ownerAdd.body.data.item.role).toBe("viewer");

    const byEditor = await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: STRANGER_ID, role: "viewer" }),
      EDITOR_ID,
    ).expect(404);
    const byStranger = await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: STRANGER_ID, role: "viewer" }),
      STRANGER_ID,
    ).expect(404);
    const missingApp = await setUser(
      base
        .post(`/applications/${APP_MISSING}/shares`)
        .send({ userId: VIEWER_ID, role: "viewer" }),
      OWNER_ID,
    ).expect(404);
    expect(byEditor.body.errorCode).toBe(missingApp.body.errorCode);
    expect(byStranger.body.errorCode).toBe(missingApp.body.errorCode);
    expect(byEditor.body.errorCode).toBe(ErrorCode.APPLICATION_NOT_FOUND);
  });

  it("③ 非法 role 与未知 userId 均返回 400（不是 500）", async () => {
    fixture = await buildApp();
    const base = request(fixture.app.getHttpServer());
    const badRole = await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: EDITOR_ID, role: "owner" }),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(400);
    expect(badRole.body.errorCode).toBe(ErrorCode.VALIDATION_FAILED);
    const unknown = await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: 99999, role: "viewer" }),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(400);
    expect(unknown.body).toBeDefined();
  });

  it("④ 同应用同用户 upsert 改 role，不产生重复行", async () => {
    fixture = await buildApp();
    const base = request(fixture.app.getHttpServer());
    await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: EDITOR_ID, role: "viewer" }),
      OWNER_ID,
    ).expect(201);
    await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: EDITOR_ID, role: "editor" }),
      OWNER_ID,
    ).expect(201);
    expect(fixture.shares).toHaveLength(1);
    expect(fixture.shares[0].role).toBe("editor");
  });

  it("⑤ 单应用分享上限 100 条；已有成员改 role 不受上限阻挡", async () => {
    fixture = await buildApp();
    const base = request(fixture.app.getHttpServer());
    for (let id = 1000; id < 1100; id++) {
      // 直接预置 100 条以聚焦上限分支
      fixture.shares.push({
        applicationId: APP1,
        userId: id,
        role: "viewer",
        createdBy: ADMIN_ID,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      });
    }
    const overflow = await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: EDITOR_ID, role: "viewer" }),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(400);
    expect(overflow.body.errorCode).toBe(ErrorCode.VALIDATION_FAILED);
    await setUser(
      base
        .post(`/applications/${APP1}/shares`)
        .send({ userId: 1000, role: "editor" }),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(201);
    expect(fixture.shares.find((s) => s.userId === 1000)?.role).toBe("editor");
  });

  it("⑥ DELETE 不存在的分享成员幂等返回 ok:true", async () => {
    fixture = await buildApp();
    const res = await setUser(
      request(fixture.app.getHttpServer()).delete(
        `/applications/${APP1}/shares/99999`,
      ),
      OWNER_ID,
    ).expect(200);
    expect(res.body.data).toEqual({ ok: true });
  });
});

describe("分享可见性集成", () => {
  let fixture: Fixture;
  afterEach(async () => {
    await fixture?.app?.close();
  });

  it("⑦ 被分享用户可见列表与详情、assertApplicationVisible 放行；撤销后 404", async () => {
    fixture = await buildApp({
      shares: [
        {
          applicationId: APP1,
          userId: VIEWER_ID,
          role: "viewer",
          createdBy: OWNER_ID,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
      ],
    });
    const base = request(fixture.app.getHttpServer());
    const list = await setUser(base.get("/applications"), VIEWER_ID).expect(
      200,
    );
    expect(list.body.data.map((a: any) => a.id)).toContain(APP1);
    await setUser(base.get(`/applications/${APP1}`), VIEWER_ID).expect(200);
    await expect(
      fixture.appService.assertApplicationVisible(APP1, {
        id: VIEWER_ID,
        role: UserRole.USER,
      }),
    ).resolves.toBeUndefined();

    fixture.shares.length = 0;
    await setUser(base.get(`/applications/${APP1}`), VIEWER_ID).expect(404);
    const after = await setUser(base.get("/applications"), VIEWER_ID).expect(
      200,
    );
    expect(after.body.data.map((a: any) => a.id)).not.toContain(APP1);
  });
});

describe("项目归属写入与项目角色写面（ADR-013）", () => {
  let fixture: Fixture;
  afterEach(async () => {
    await fixture?.app?.close();
  });

  it("⑧ ADMIN 可设 projectId（'default'/UUID）；非法字符串 400", async () => {
    fixture = await buildApp();
    const base = request(fixture.app.getHttpServer());
    const created = await setUser(
      base.post("/applications").send({
        name: "proj-app",
        version: "1.0.0",
        runtime: "node",
        projectId: P1,
      }),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(201);
    expect(created.body.data.projectId).toBe(P1);
    const asDefault = await setUser(
      base.put(`/applications/${APP2}`).send({ projectId: "default" }),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(200);
    expect(asDefault.body.data.projectId).toBe(DEFAULT_PROJECT_ID);
    await setUser(
      base.post("/applications").send({
        name: "bad-proj-app",
        version: "1.0.0",
        runtime: "node",
        projectId: "not-a-uuid",
      }),
      ADMIN_ID,
      UserRole.ADMIN,
    ).expect(400);
  });

  it("⑨ 项目 editor 可写本项目应用并改 projectId；非成员 403", async () => {
    fixture = await buildApp();
    const base = request(fixture.app.getHttpServer());
    const ok = await setUser(
      base
        .put(`/applications/${APP1}`)
        .send({ description: "updated by P1 editor" }),
      EDITOR_ID,
    ).expect(200);
    expect(ok.body.data.description).toBe("updated by P1 editor");
    await setUser(
      base.put(`/applications/${APP1}`).send({ projectId: P2 }),
      EDITOR_ID,
    ).expect(403);
    await setUser(
      base.put(`/applications/${APP2}`).send({ description: "not my project" }),
      EDITOR_ID,
    ).expect(403);
  });

  it("⑩ share editor 可更新应用；share viewer 不可（403）", async () => {
    fixture = await buildApp({
      shares: [
        {
          applicationId: APP1,
          userId: EDITOR_ID,
          role: "editor",
          createdBy: OWNER_ID,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
        {
          applicationId: APP1,
          userId: VIEWER_ID,
          role: "viewer",
          createdBy: OWNER_ID,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
      ],
    });
    const base = request(fixture.app.getHttpServer());
    const updated = await setUser(
      base
        .put(`/applications/${APP1}`)
        .send({ description: "share editor wrote this" }),
      EDITOR_ID,
    ).expect(200);
    expect(updated.body.data.description).toBe("share editor wrote this");
    await setUser(base.get(`/applications/${APP1}`), VIEWER_ID).expect(200);
    await setUser(
      base
        .put(`/applications/${APP1}`)
        .send({ description: "share viewer should not" }),
      VIEWER_ID,
    ).expect(403);
  });
});
