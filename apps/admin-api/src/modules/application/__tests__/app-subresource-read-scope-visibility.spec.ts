import "reflect-metadata";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { ApplicationController } from "../application.controller";
import { ApplicationService } from "../application.service";
import { AppDeploymentController } from "../app-deployment.controller";
import { AppDeploymentService } from "../app-deployment.service";
import { ExecutorService } from "../../executor/executor.service";
import { ExecutorBindingService } from "../../executor/executor-binding.service";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";
import { ErrorCode } from "../../../common/errors/error-codes";
import { UserRole } from "../../users/entities/user.entity";
import { appDeploymentRepositoryProvider } from "../../../../test/helpers/executor-binding.mock";
import {
  AppRow,
  DeploymentRow,
  appEntityMetadata,
  makeQueryBuilderFake,
  newRecorder,
} from "./list-query-fixture";

/**
 * 子资源读面可见性回归（与 GET /applications、GET /applications/:id 同口径）：
 *   可见 ⇔ 自己绑定设备上有部署，或该应用完全没有部署（scopeToBoundDevice）。
 *
 * 修前：versions/releases/events/stats 绕过该判据，普通用户可通过深链读到
 * 自己不可见应用的版本历史、发布追溯、部署事件流与全平台统计。
 * 本 spec 用真 Nest 路由 + 真 ApplicationService（QB 替身校验可见性 SQL 形态）
 * 驱动 HTTP GET，判据一旦被绕过即红。
 */
const USER = { id: 7, role: UserRole.USER };
const ADMIN = { id: 1, role: UserRole.ADMIN };

const APPS: AppRow[] = [
  { id: "own-app", name: "own-app" },
  { id: "foreign-app", name: "foreign-app" },
  { id: "public-app", name: "public-app" },
];
const DEPLOYMENTS: DeploymentRow[] = [
  { applicationId: "own-app", executorId: "dev-me" },
  { applicationId: "foreign-app", executorId: "dev-other" },
];

const STATS = [
  {
    applicationId: "own-app",
    total: 1,
    running: 1,
    failed: 0,
    lastDeployedAt: "2026-10-13T06:26:51.000Z",
  },
  {
    applicationId: "foreign-app",
    total: 9,
    running: 8,
    failed: 1,
    lastDeployedAt: "2026-10-14T06:26:51.000Z",
  },
];

/** 测试用 JWT 守卫：x-test-role / x-test-user-id 模拟 JWT 主体。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const role = req.headers["x-test-role"];
    if (!role) throw new UnauthorizedException();
    req.user = {
      id: Number(
        req.headers["x-test-user-id"] ?? (role === UserRole.ADMIN ? 1 : 7),
      ),
      role,
    };
    return true;
  },
};

type DeploymentSvcStub = {
  getVersionHistory: jest.Mock;
  getReleases: jest.Mock;
  getEventsByApp: jest.Mock;
  findStats: jest.Mock;
};

async function buildApp(opts?: { bound?: string[] }) {
  const bound = opts?.bound ?? ["dev-me"];
  const fake = makeQueryBuilderFake({
    apps: APPS,
    deployments: DEPLOYMENTS,
    recorder: newRecorder(),
  });
  const appRepo = {
    metadata: appEntityMetadata,
    createQueryBuilder: jest.fn(() => fake.createQueryBuilder()),
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      return APPS.find((a) => a.id === where.id) ?? null;
    }),
  };
  const bindings = {
    listUserExecutors: jest.fn(async () =>
      bound.map((executorId) => ({
        executorId,
        userId: USER.id,
        source: "auto",
      })),
    ),
    listBoundExecutorIds: jest.fn(async () => bound),
  };
  const appService = new ApplicationService(
    appRepo as any,
    { get: jest.fn() } as any,
    { analyzeAppHealth: jest.fn() } as any,
    {
      deploymentRepo: { find: jest.fn() } as any,
      bindings: bindings as any,
    },
  );
  const deploymentSvc = {
    getVersionHistory: jest.fn().mockResolvedValue([{ version: "v1" }]),
    getReleases: jest.fn().mockResolvedValue({
      data: [{ version: "v1" }],
      total: 1,
      page: 1,
      pageSize: 50,
    }),
    getEventsByApp: jest.fn().mockResolvedValue({
      data: [{ eventType: "deploy" }],
      total: 1,
      page: 1,
      pageSize: 50,
    }),
    findStats: jest.fn().mockResolvedValue(STATS),
  };
  const module = await Test.createTestingModule({
    controllers: [ApplicationController, AppDeploymentController],
    providers: [
      { provide: ApplicationService, useValue: appService },
      { provide: AppDeploymentService, useValue: deploymentSvc },
      {
        provide: ExecutorService,
        useValue: { validateExecutorToken: jest.fn() },
      },
      { provide: ExecutorBindingService, useValue: bindings },
      { provide: ConfigService, useValue: { get: jest.fn() } },
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
      appDeploymentRepositoryProvider(),
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();
  const app: INestApplication = module.createNestApplication();
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();
  return { app, deploymentSvc, bindings, fake };
}

const setUser = (req: request.Test, user: { id: number; role: UserRole }) =>
  req.set("x-test-role", user.role).set("x-test-user-id", String(user.id));

describe("应用子资源读面与列表/详情统一可见性判据", () => {
  let app: INestApplication;
  let deploymentSvc: DeploymentSvcStub;

  afterEach(async () => {
    await app?.close();
  });

  it("① 普通用户（无绑定设备）读不可见应用的 versions/releases/events → 404 APPLICATION_NOT_FOUND，且不触达下游", async () => {
    ({ app, deploymentSvc } = await buildApp({ bound: [] }));
    for (const url of [
      "/applications/foreign-app/versions",
      "/applications/foreign-app/releases",
      "/app-deployments/applications/foreign-app/events",
    ]) {
      const res = await setUser(
        request(app.getHttpServer()).get(url),
        USER,
      ).expect(404);
      expect(res.body.errorCode).toBe(ErrorCode.APPLICATION_NOT_FOUND);
    }
    expect(deploymentSvc.getVersionHistory).not.toHaveBeenCalled();
    expect(deploymentSvc.getReleases).not.toHaveBeenCalled();
    expect(deploymentSvc.getEventsByApp).not.toHaveBeenCalled();
  });

  it("② 有绑定设备用户：自己设备上的应用仍 200，他人设备上应用仍 404", async () => {
    ({ app, deploymentSvc } = await buildApp());
    for (const url of [
      "/applications/own-app/versions",
      "/applications/own-app/releases",
      "/app-deployments/applications/own-app/events",
    ]) {
      await setUser(request(app.getHttpServer()).get(url), USER).expect(200);
    }
    expect(deploymentSvc.getVersionHistory).toHaveBeenCalledWith("own-app");
    expect(deploymentSvc.getReleases).toHaveBeenCalledWith("own-app", 1, 50);
    expect(deploymentSvc.getEventsByApp).toHaveBeenCalledWith(
      "own-app",
      1,
      50,
      expect.any(Object),
    );
    // 无部署公共应用仍可见（任务表单下拉依赖）
    await setUser(
      request(app.getHttpServer()).get("/applications/public-app/versions"),
      USER,
    ).expect(200);
    await setUser(
      request(app.getHttpServer()).get("/applications/foreign-app/releases"),
      USER,
    ).expect(404);
  });

  it("③ ADMIN 仍可 200 读任意应用子资源", async () => {
    ({ app } = await buildApp({ bound: [] }));
    for (const url of [
      "/applications/foreign-app/versions",
      "/applications/foreign-app/releases",
      "/app-deployments/applications/foreign-app/events",
    ]) {
      await setUser(request(app.getHttpServer()).get(url), ADMIN).expect(200);
    }
  });

  it("④ 404 与不存在应用同形（不泄露存在性）", async () => {
    ({ app } = await buildApp({ bound: [] }));
    const forbidden = await setUser(
      request(app.getHttpServer()).get("/applications/foreign-app/versions"),
      USER,
    ).expect(404);
    const missing = await setUser(
      request(app.getHttpServer()).get("/applications/no-such-app/versions"),
      USER,
    ).expect(404);
    expect(forbidden.body.errorCode).toBe(missing.body.errorCode);
  });

  it("⑤ stats 对非 ADMIN 不泄露全平台数据：只返回可见应用行，ADMIN 保持全量", async () => {
    ({ app } = await buildApp());
    const own = await setUser(
      request(app.getHttpServer()).get("/app-deployments/stats"),
      USER,
    ).expect(200);
    expect(own.body).toEqual([STATS[0]]);

    const admin = await setUser(
      request(app.getHttpServer()).get("/app-deployments/stats"),
      ADMIN,
    ).expect(200);
    expect(admin.body).toEqual(STATS);
  });

  it("⑥ stats 对无绑定设备用户返回空数组（不回落到全平台聚合）", async () => {
    ({ app } = await buildApp({ bound: [] }));
    const res = await setUser(
      request(app.getHttpServer()).get("/app-deployments/stats"),
      USER,
    ).expect(200);
    expect(res.body).toEqual([]);
  });
});
