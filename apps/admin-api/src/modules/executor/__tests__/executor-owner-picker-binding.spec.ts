/**
 * executor-owner-picker-*：执行器 picker 归属收口 + 自助绑定申请读面。
 *
 * 钉住两条新契约：
 *   ① GET /executors/picker/mine —— 仅当前用户绑定设备（ADMIN 全量，ApiKey fail-closed）；
 *      保持 GET /executors/picker 原语义（applyMode 跨设备申请仍可列全机队）。
 *   ② GET /executors/bindable —— 仅返回 4 个非敏感字段（id/appName/address/status）
 *      + 当前用户本人的 pending 标记，排除已被任意用户绑定的设备。
 */
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import {
  INestApplication,
  ExecutionContext,
  Provider,
  UnauthorizedException,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import request from "supertest";
import { ExecutorService, EXECUTOR_PICKER_LIMIT } from "../executor.service";
import { ExecutorController } from "../executor.controller";
import { ExecutorStatus } from "../entities/executor.entity";
import { ExecutorUserBinding } from "../entities/executor-user-binding.entity";
import { AgentApproval } from "../../agent/entities/agent-approval.entity";
import { SystemConfigService } from "../../config/config.service";
import { ProjectAccessService } from "../../project/project-access.service";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  executorBindingServiceProvider,
  appDeploymentRepositoryProvider,
} from "../../../../test/helpers/executor-binding.mock";

const makeSvc = () => ({
  findPickerOptions: jest.fn().mockResolvedValue({
    items: [],
    total: 0,
    truncated: false,
    limit: EXECUTOR_PICKER_LIMIT,
  }),
  findBindableOptions: jest.fn().mockResolvedValue({
    items: [],
    total: 0,
    truncated: false,
    limit: 50,
  }),
});

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const role = req.headers["x-test-role"];
    if (!role) throw new UnauthorizedException();
    req.user =
      role === "apikey"
        ? {
            type: "apiKey",
            userId: 7,
            keyPrefix: "acf_",
            apiKeyId: 1,
            scope: {},
          }
        : { id: 7, username: "alice", role };
    return true;
  },
};

describe("executor-owner-picker-* — picker 归属过滤 + bindable 读面", () => {
  let app: INestApplication;
  let svc: ReturnType<typeof makeSvc>;
  let boundIds: jest.Mock;
  let bindingRepo: { find: jest.Mock };
  let approvalRepo: { find: jest.Mock };

  const boot = async (withBindingRepo = true) => {
    svc = makeSvc();
    boundIds = jest.fn().mockResolvedValue(["bound-1"]);
    bindingRepo = {
      find: jest.fn().mockResolvedValue([{ executorId: "bound-1" }]),
    };
    approvalRepo = { find: jest.fn().mockResolvedValue([]) };
    const providers: Provider[] = [
      { provide: ExecutorService, useValue: svc },
      { provide: ConfigService, useValue: {} },
      { provide: SystemConfigService, useValue: {} },
      {
        provide: ProjectAccessService,
        useValue: { hasProjectRole: jest.fn() },
      },
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
      executorBindingServiceProvider({
        listBoundExecutorIds: (id: number) => boundIds(id),
      }),
      appDeploymentRepositoryProvider(),
    ];
    if (withBindingRepo) {
      providers.push({
        provide: getRepositoryToken(ExecutorUserBinding),
        useValue: bindingRepo,
      });
      providers.push({
        provide: getRepositoryToken(AgentApproval),
        useValue: approvalRepo,
      });
    }
    const module = await Test.createTestingModule({
      controllers: [ExecutorController],
      providers,
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(jwtGuard)
      .compile();
    app = module.createNestApplication();
    await app.init();
  };

  afterEach(async () => {
    await app?.close();
  });

  it("executor-owner-picker-mine: 普通用户只按绑定 id 取 picker，不返回未绑定设备", async () => {
    await boot();
    const res = await request(app.getHttpServer())
      .get("/executors/picker/mine")
      .set("x-test-role", UserRole.USER)
      .expect(200);
    expect(boundIds).toHaveBeenCalledWith(7);
    expect(svc.findPickerOptions).toHaveBeenCalledWith(["bound-1"]);
    expect(res.body).toMatchObject({ truncated: false });
  });

  it("executor-owner-picker-mine: ADMIN 仍不过滤（visibleIds=null），原 picker 语义不变", async () => {
    await boot();
    await request(app.getHttpServer())
      .get("/executors/picker/mine")
      .set("x-test-role", UserRole.ADMIN)
      .expect(200);
    expect(svc.findPickerOptions).toHaveBeenCalledWith(null);
    expect(boundIds).not.toHaveBeenCalled();

    await request(app.getHttpServer())
      .get("/executors/picker")
      .set("x-test-role", UserRole.USER)
      .expect(200);
    expect(svc.findPickerOptions).toHaveBeenLastCalledWith();
  });

  it("executor-owner-picker-mine: ApiKey 机器凭据 fail-closed → 空数组", async () => {
    await boot();
    await request(app.getHttpServer())
      .get("/executors/picker/mine")
      .set("x-test-role", "apikey")
      .expect(200);
    expect(svc.findPickerOptions).toHaveBeenCalledWith([]);
    expect(boundIds).not.toHaveBeenCalled();
  });

  it("executor-owner-picker-bindable: 仅投影 4 列 + 本人 pending 标记，排除已绑定设备", async () => {
    await boot();
    svc.findBindableOptions.mockResolvedValue({
      items: [
        {
          id: "free-1",
          appName: "空闲机",
          address: "10.0.0.9:8001",
          status: ExecutorStatus.ONLINE,
        },
      ],
      total: 1,
      truncated: false,
      limit: 50,
    });
    approvalRepo.find.mockResolvedValue([
      { approvalKey: "executor-binding:free-1:7", status: "pending" },
    ]);

    const res = await request(app.getHttpServer())
      .get("/executors/bindable")
      .set("x-test-role", UserRole.USER)
      .expect(200);

    expect(bindingRepo.find).toHaveBeenCalled();
    expect(svc.findBindableOptions).toHaveBeenCalledWith(["bound-1"], 50);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toEqual({
      id: "free-1",
      appName: "空闲机",
      address: "10.0.0.9:8001",
      status: "online",
      pending: true,
    });
    expect(JSON.stringify(res.body)).not.toContain("token");
  });

  it("executor-owner-picker-bindable: 绑定仓储缺席时 fail-closed 空列表", async () => {
    await boot(false);
    const res = await request(app.getHttpServer())
      .get("/executors/bindable")
      .set("x-test-role", UserRole.USER)
      .expect(200);
    expect(res.body).toEqual({
      items: [],
      total: 0,
      truncated: false,
      limit: 50,
    });
    expect(svc.findBindableOptions).not.toHaveBeenCalled();
  });
});

describe("executor-owner-picker-service — findPickerOptions/findBindableOptions SQL 投影", () => {
  const makeLocalService = (repo: { find: jest.Mock; count: jest.Mock }) => {
    const local = Object.create(ExecutorService.prototype) as ExecutorService;
    (local as any).repo = repo;
    return local;
  };

  it("executor-owner-picker-service: 空 visibleIds 早退，不查库", async () => {
    const repo = {
      find: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    };
    const res = await makeLocalService(repo).findPickerOptions([]);
    expect(res).toEqual({
      items: [],
      total: 0,
      truncated: false,
      limit: EXECUTOR_PICKER_LIMIT,
    });
    expect(repo.find).not.toHaveBeenCalled();
    expect(repo.count).not.toHaveBeenCalled();
  });

  it("executor-owner-picker-service: visibleIds 下推 where id In 且保持 6 列 read面", async () => {
    const repo = {
      find: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    };
    const local = makeLocalService(repo);
    repo.count.mockResolvedValue(1);
    repo.find.mockResolvedValue([
      {
        id: "bound-1",
        appName: "我的机",
        address: "10.0.0.1:8001",
        status: ExecutorStatus.ONLINE,
        runningTaskCount: 0,
        maxConcurrentTasks: 8,
        interpreters: ["x"],
      },
    ]);
    const res = await local.findPickerOptions(["bound-1"]);
    expect(res.total).toBe(1);
    expect(Object.keys(res.items[0]).sort()).toEqual(
      [
        "address",
        "appName",
        "id",
        "maxConcurrentTasks",
        "runningTaskCount",
        "status",
      ].sort(),
    );
    expect(repo.count).toHaveBeenCalledWith({
      where: { id: expect.anything() },
    });
    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: expect.anything() },
        select: {
          id: true,
          appName: true,
          address: true,
          status: true,
          runningTaskCount: true,
          maxConcurrentTasks: true,
        },
      }),
    );
  });

  it("executor-owner-picker-service: findBindableOptions 排除已绑定且仅 4 列", async () => {
    const repo = {
      find: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    };
    const local = makeLocalService(repo);
    repo.count.mockResolvedValue(1);
    repo.find.mockResolvedValue([
      {
        id: "free-1",
        appName: "空闲机",
        address: "10.0.0.9:8001",
        status: ExecutorStatus.ONLINE,
        tokenHash: "secret",
      },
    ]);
    const res = await local.findBindableOptions(["bound-1"], 50);
    expect(res.total).toBe(1);
    expect(res.items[0]).toEqual({
      id: "free-1",
      appName: "空闲机",
      address: "10.0.0.9:8001",
      status: "online",
    });
    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        select: { id: true, appName: true, address: true, status: true },
        take: 50,
      }),
    );
  });
});
