import "reflect-metadata";
import {
  ExecutionContext,
  NotFoundException,
  ForbiddenException,
  ConflictException,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import { validate } from "class-validator";
import { AppDeploymentController } from "../app-deployment.controller";
import { AppDeploymentService } from "../app-deployment.service";
import { ExecutorService } from "../../executor/executor.service";
import { ExecutorBindingService } from "../../executor/executor-binding.service";
import {
  ExecutorOwnershipGuard,
  EXECUTOR_OWNERSHIP_RESOURCE_KEY,
  OwnershipResource,
} from "../../executor/executor-binding.guard";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { UserRole } from "../../users/entities/user.entity";
import {
  AppDeployment,
  DeploymentStatus,
  DeploymentApprovalStatus,
  DeploymentTriggerType,
} from "../entities/app-deployment.entity";
import { ApplicationVersion } from "../entities/application-version.entity";
import { ApplicationService } from "../application.service";
import { AuditService } from "../../audit/audit.service";
import { DeployRequestDto } from "../dto/app-deployment.dto";
import { controlPlaneMocks } from "../../../common/testing/control-plane-mocks";

jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn().mockResolvedValue({ data: {} }) },
}));
import axios from "axios";
const mockAxiosPost = axios.post as jest.Mock;
jest.mock("node:dns/promises", () => ({ lookup: jest.fn() }));
import { lookup } from "node:dns/promises";
const mockedLookup = lookup as unknown as jest.Mock;

const flush = () => new Promise((r) => setTimeout(r, 0));

const requester = { id: 11, name: "requester" };
const owner = { id: 22, name: "owner" };

const makeRepo = () => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn(),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
  create: jest.fn((d: any) => ({ ...d, id: d.id ?? "deploy-r5" })),
  save: jest.fn((e: any) => Promise.resolve({ ...e, id: e.id ?? "deploy-r5" })),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  createQueryBuilder: jest.fn(() => {
    const qb: any = {
      update: jest.fn(() => qb),
      set: jest.fn(() => qb),
      where: jest.fn(() => qb),
      andWhere: jest.fn(() => qb),
      returning: jest.fn(() => qb),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    return qb;
  }),
});

const makeApp = (approvalRequired: boolean) => ({
  id: "app-1",
  name: "cross-user-app",
  gitRepo: "https://github.com/org/repo",
  gitBranch: "main",
  runtime: "node",
  entrypoint: "node dist/main.js",
  version: "1.0.0",
  env: { NODE_ENV: "test" },
  approvalRequired,
});

const makePendingRow = (overrides: Record<string, any> = {}) => ({
  id: "deploy-r5",
  applicationId: "app-1",
  executorId: "exec-owner",
  executorAddress: "owner-executor:3001",
  runMode: "once",
  status: DeploymentStatus.PENDING,
  approvalStatus: DeploymentApprovalStatus.PENDING_APPROVAL,
  approvalMeta: {
    requestedBy: requester.id,
    requestedByName: requester.name,
    requestedAt: "2026-11-29T00:00:00.000Z",
    requestedExecutorId: "exec-owner",
    authorizationRequired: true,
  },
  statusMessage: "Awaiting deployment approval",
  ...overrides,
});

/** A. 申请入口的服务层（复用 deploy 冻结分支）——7 例 */
describe("Round5 · requestDeployToExecutor（申请部署到他人设备）", () => {
  let service: AppDeploymentService;
  let repo: ReturnType<typeof makeRepo>;
  let appService: any;
  let executorService: any;

  beforeEach(async () => {
    repo = makeRepo();
    appService = {
      findById: jest.fn(),
      findByIdRaw: jest.fn().mockResolvedValue(makeApp(false)),
      update: jest.fn(),
      maskEnvForRead: jest.fn((env: any) => env),
      maskReadSurface: jest.fn((app: any) => app),
    };
    executorService = {
      findOne: jest.fn().mockResolvedValue({
        id: "exec-owner",
        address: "owner-executor:3001",
      }),
      getExecutorUrl: jest.fn(
        (addr: string, p: string) =>
          `${addr.startsWith("http") ? "" : "http://"}${addr}/${p}`,
      ),
      getSharedToken: jest.fn().mockResolvedValue(""),
      selectLeastLoaded: jest
        .fn()
        .mockResolvedValue({ id: "exec-other", address: "other:3001" }),
      ...controlPlaneMocks(),
    };
    const module = await Test.createTestingModule({
      providers: [
        AppDeploymentService,
        { provide: getRepositoryToken(AppDeployment), useValue: repo },
        {
          provide: getRepositoryToken(ApplicationVersion),
          useValue: makeRepo(),
        },
        { provide: ApplicationService, useValue: appService },
        { provide: ExecutorService, useValue: executorService },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        {
          provide: AuditService,
          useValue: { log: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();
    service = module.get(AppDeploymentService);
    mockAxiosPost.mockClear();
    mockedLookup.mockReset();
    mockedLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(async () => {
    await flush();
    await flush();
  });

  it("① 申请冻结为 pending_approval 行且不向执行器 push", async () => {
    const result = await service.requestDeployToExecutor(
      "app-1",
      { executorId: "exec-owner" },
      requester,
    );
    await flush();

    expect(result.approvalStatus).toBe(
      DeploymentApprovalStatus.PENDING_APPROVAL,
    );
    expect(result.status).toBe(DeploymentStatus.PENDING);
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it("② approvalMeta 落齐 requestedExecutorId / authorizationRequired / 申请人三项", async () => {
    const result = await service.requestDeployToExecutor(
      "app-1",
      { executorId: "exec-owner" },
      requester,
    );
    const meta = result.approvalMeta!;

    expect(meta.requestedExecutorId).toBe("exec-owner");
    expect(meta.authorizationRequired).toBe(true);
    expect(meta.requestedBy).toBe(requester.id);
    expect(meta.requestedByName).toBe(requester.name);
    expect(typeof meta.requestedAt).toBe("string");
    // 目标设备就是申请时点名的设备（未走"重新选机"兜底）
    expect(result.executorId).toBe("exec-owner");
  });

  it("③ requestedBy 不可冒充：以 JWT actor 为准，不读 body 自报字段", async () => {
    const forged = {
      executorId: "exec-owner",
      requestedBy: owner.id,
      requestedByName: owner.name,
    } as unknown as { executorId: string };
    const result = await service.requestDeployToExecutor(
      "app-1",
      forged,
      requester,
    );

    expect(result.approvalMeta!.requestedBy).toBe(requester.id);
    expect(result.approvalMeta!.requestedByName).toBe(requester.name);
  });

  it("④ 重复申请：in-flight 守卫命中 409，不新建第二行", async () => {
    repo.findOne.mockResolvedValue(makePendingRow());

    await expect(
      service.requestDeployToExecutor(
        "app-1",
        { executorId: "exec-owner" },
        requester,
      ),
    ).rejects.toThrow(ConflictException);
    expect(repo.save).not.toHaveBeenCalled();
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it("⑤ 非法 executorId（设备不存在）→ 404 且不建行、不重新选机", async () => {
    const notFound = new Error("Executor not found") as Error & {
      errorCode: string;
    };
    notFound.errorCode = "EXECUTOR_NOT_FOUND";
    executorService.findOne.mockRejectedValueOnce(notFound);

    await expect(
      service.requestDeployToExecutor(
        "app-1",
        { executorId: "exec-gone" },
        requester,
      ),
    ).rejects.toThrow();
    expect(repo.save).not.toHaveBeenCalled();
    expect(executorService.selectLeastLoaded).not.toHaveBeenCalled();
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it("⑥ 合法 executorId：findOne 校验目标设备且行落在目标设备上", async () => {
    await service.requestDeployToExecutor(
      "app-1",
      { executorId: "exec-owner", runMode: "once" as any },
      requester,
    );

    expect(executorService.findOne).toHaveBeenCalledWith("exec-owner");
    expect(repo.save.mock.calls[0][0].executorId).toBe("exec-owner");
  });

  it("⑦ 触发来源保留为 manual + 申请人（未伪造 approval 来源）", async () => {
    const result = await service.requestDeployToExecutor(
      "app-1",
      { executorId: "exec-owner" },
      requester,
    );

    expect(result.triggerType).toBe(DeploymentTriggerType.MANUAL);
    expect(result.operator).toBe(requester.name);
  });

  // R16 新增：每用户每设备 pending 去重（防审批洪水）
  it("⑯ R16：同一用户同一设备已有 pending 申请 ⇒ 409 且不新建（去重命中）", async () => {
    repo.find.mockResolvedValueOnce([
      makePendingRow({
        approvalMeta: {
          requestedBy: requester.id,
          requestedByName: requester.name,
          requestedAt: "2026-11-29T00:00:00.000Z",
        },
      }),
    ]);

    await expect(
      service.requestDeployToExecutor(
        "app-1",
        { executorId: "exec-owner" },
        requester,
      ),
    ).rejects.toThrow(ConflictException);
    expect(repo.find).toHaveBeenCalledWith({
      where: {
        executorId: "exec-owner",
        approvalStatus: DeploymentApprovalStatus.PENDING_APPROVAL,
        status: DeploymentStatus.PENDING,
      },
    });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("⑰ R16：他人在同一设备上的 pending 申请不影响本用户首次申请（不误杀）", async () => {
    repo.find.mockResolvedValueOnce([
      makePendingRow({
        approvalMeta: {
          requestedBy: 999,
          requestedByName: "other-user",
          requestedAt: "2026-11-29T00:00:00.000Z",
        },
      }),
    ]);

    const result = await service.requestDeployToExecutor(
      "app-1",
      { executorId: "exec-owner" },
      requester,
    );

    expect(result.approvalStatus).toBe(
      DeploymentApprovalStatus.PENDING_APPROVAL,
    );
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it("⑱ R16：合法首次申请成功（无重复 pending ⇒ 201 语义，落冻结行）", async () => {
    const result = await service.requestDeployToExecutor(
      "app-1",
      { executorId: "exec-owner" },
      requester,
    );

    expect(result.approvalStatus).toBe(
      DeploymentApprovalStatus.PENDING_APPROVAL,
    );
    expect(result.approvalMeta!.requestedBy).toBe(requester.id);
    expect(repo.find).toHaveBeenCalled();
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it("⑲ R16：无 actor（API-key/机器路径）跳过去重查询，不误伤", async () => {
    await service.requestDeployToExecutor(
      "app-1",
      { executorId: "exec-owner" },
      undefined,
    );

    expect(repo.find).not.toHaveBeenCalled();
    expect(repo.save).toHaveBeenCalledTimes(1);
  });
});

/** B. DTO 校验——2 例 */
describe("Round5 · DeployRequestDto 校验", () => {
  const valid = { executorId: "3f2504e0-4f89-11d3-9a0c-0305e82c3301" };
  const make = (extra: Record<string, unknown>) =>
    Object.assign(new DeployRequestDto(), valid, extra);

  it("⑧ 缺 executorId / 非 UUID / 非法 runMode 一律 400", async () => {
    const missing = Object.assign(new DeployRequestDto(), {});
    const badId = Object.assign(new DeployRequestDto(), {
      executorId: "not-a-uuid",
    });

    expect((await validate(missing)).length).toBeGreaterThan(0);
    expect((await validate(badId)).length).toBeGreaterThan(0);
    expect(
      (await validate(make({ runMode: "nonsense" }))).length,
    ).toBeGreaterThan(0);
  });

  it("⑨ 合法 DTO 通过；env 超键数 / startCommand 超长仍被拒", async () => {
    expect(await validate(make({}))).toHaveLength(0);
    const tooManyEnv = make({
      env: Object.fromEntries(
        Array.from({ length: 51 }, (_, i) => [`K${i}`, "v"]),
      ),
    });
    expect((await validate(tooManyEnv)).length).toBeGreaterThan(0);
    expect(
      (await validate(make({ startCommand: "x".repeat(2001) }))).length,
    ).toBeGreaterThan(0);
  });
});

/** C. Controller 路由元数据——3 例 */
describe("Round5 · 审批放宽后的路由鉴权元数据", () => {
  const C = AppDeploymentController.prototype;
  const H = Reflect.getMetadata;

  it("⑩ deploy-request：@Roles(USER, ADMIN) 且无方法级 ownership guard", () => {
    expect(H(ROLES_KEY, C.requestDeploy)).toEqual([
      UserRole.USER,
      UserRole.ADMIN,
    ]);
    expect(H("__guards__", C.requestDeploy)).toBeUndefined();
  });

  it("⑪ approve/reject：USER+ADMIN + ExecutorOwnershipGuard + deployment 场景", () => {
    for (const handler of [C.approve, C.reject]) {
      expect(H(ROLES_KEY, handler)).toEqual([UserRole.USER, UserRole.ADMIN]);
      const guards = H("__guards__", handler) as any[];
      expect(guards).toBeDefined();
      expect(
        guards.some(
          (g) =>
            g?.name === "ExecutorOwnershipGuard" ||
            g?.prototype instanceof ExecutorOwnershipGuard,
        ),
      ).toBe(true);
      expect(H(EXECUTOR_OWNERSHIP_RESOURCE_KEY, handler)).toBe("deployment");
    }
  });

  it("⑫ cancel：USER+ADMIN 且不挂 ownership guard（申请人可撤回）", () => {
    expect(H(ROLES_KEY, C.cancel)).toEqual([UserRole.USER, UserRole.ADMIN]);
    expect(H("__guards__", C.cancel)).toBeUndefined();
  });
});

/** D. ownership guard 行为——3 例 */
class GuardFixture {
  @OwnershipResource("deployment")
  deploymentHandler() {}
}

describe("Round5 · ExecutorOwnershipGuard（deployment 场景）", () => {
  let bindings: any;
  let executors: any;
  let deployments: any;
  let guard: ExecutorOwnershipGuard;

  const ctx = (user: any, params: Record<string, string>) =>
    ({
      getHandler: () => GuardFixture.prototype.deploymentHandler,
      getClass: () => GuardFixture,
      switchToHttp: () => ({ getRequest: () => ({ user, params, body: {} }) }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    bindings = {
      isBound: jest.fn().mockResolvedValue(true),
      listUserExecutors: jest.fn(),
    };
    executors = { findByAddress: jest.fn() };
    deployments = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: "deploy-r5", executorId: "exec-owner" }),
    };
    guard = new ExecutorOwnershipGuard(bindings, executors, deployments);
  });

  it("⑬ 属主（USER）由 deploymentId 反查 executorId 后放行", async () => {
    await expect(
      guard.canActivate(
        ctx({ id: owner.id, role: UserRole.USER }, { id: "deploy-r5" }),
      ),
    ).resolves.toBe(true);
    expect(deployments.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "deploy-r5" } }),
    );
    expect(bindings.isBound).toHaveBeenCalledWith(owner.id, "exec-owner");
  });

  it("⑭ 非属主统一 404（NotFoundException），不泄漏资源存在性", async () => {
    bindings.isBound.mockResolvedValue(false);
    await expect(
      guard.canActivate(
        ctx({ id: 999, role: UserRole.USER }, { id: "deploy-r5" }),
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it("⑮ ADMIN 短路：零绑定查询、零部署查询", async () => {
    await expect(
      guard.canActivate(
        ctx({ id: 1, role: UserRole.ADMIN }, { id: "deploy-r5" }),
      ),
    ).resolves.toBe(true);
    expect(deployments.findOne).not.toHaveBeenCalled();
    expect(bindings.isBound).not.toHaveBeenCalled();
  });
});

/** E. 审批服务：approverKind + 第二人规则 + cancel——4 例 */
describe("Round5 · 审批服务（属主可审批 / approverKind / 第二人规则）", () => {
  let service: AppDeploymentService;
  let repo: ReturnType<typeof makeRepo>;

  beforeEach(async () => {
    repo = makeRepo();
    const appService = {
      findById: jest.fn(),
      findByIdRaw: jest.fn().mockResolvedValue(makeApp(false)),
      update: jest.fn(),
      maskEnvForRead: jest.fn((env: any) => env),
      maskReadSurface: jest.fn((app: any) => app),
    };
    const executorService = {
      findOne: jest.fn(),
      getExecutorUrl: jest.fn(
        (addr: string, p: string) => `http://${addr}/${p}`,
      ),
      getSharedToken: jest.fn().mockResolvedValue(""),
      selectLeastLoaded: jest.fn(),
      ...controlPlaneMocks(),
    };
    const module = await Test.createTestingModule({
      providers: [
        AppDeploymentService,
        { provide: getRepositoryToken(AppDeployment), useValue: repo },
        {
          provide: getRepositoryToken(ApplicationVersion),
          useValue: makeRepo(),
        },
        { provide: ApplicationService, useValue: appService },
        { provide: ExecutorService, useValue: executorService },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        {
          provide: AuditService,
          useValue: { log: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();
    service = module.get(AppDeploymentService);
    mockAxiosPost.mockClear();
    mockedLookup.mockReset();
    mockedLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  it("⑯ 属主 approve：成功下发且 approvalMeta.approverKind=owner", async () => {
    repo.findOne.mockResolvedValue(makePendingRow());
    const result = await service.approveDeployment(
      "deploy-r5",
      owner,
      undefined,
      undefined,
      "owner",
    );
    await flush();

    expect(result.approvalStatus).toBe(DeploymentApprovalStatus.APPROVED);
    expect(result.approvalMeta!.approverKind).toBe("owner");
    expect(repo.save).not.toHaveBeenCalled();
    expect(mockAxiosPost).toHaveBeenCalled();
  });

  it("⑰ ADMIN approve：approverKind=admin（与属主区分）", async () => {
    repo.findOne.mockResolvedValue(makePendingRow());
    const result = await service.approveDeployment(
      "deploy-r5",
      { id: 1, name: "admin" },
      undefined,
      undefined,
      "admin",
    );
    expect(result.approvalMeta!.approverKind).toBe("admin");
  });

  it("⑱ 属主 reject：FAILED 终态 + approverKind=owner；第二人规则原样保留", async () => {
    repo.findOne.mockResolvedValue(makePendingRow());
    const result = await service.rejectDeployment(
      "deploy-r5",
      owner,
      "not authorized",
      "owner",
    );
    expect(result.approvalStatus).toBe(DeploymentApprovalStatus.REJECTED);
    expect(result.status).toBe(DeploymentStatus.FAILED);
    expect(result.approvalMeta!.approverKind).toBe("owner");

    // 属主=申请人时 approve/reject 仍走原第二人规则；只能 cancel
    repo.findOne.mockResolvedValue(
      makePendingRow({ approvalMeta: { requestedBy: owner.id } }),
    );
    await expect(
      service.approveDeployment(
        "deploy-r5",
        owner,
        undefined,
        undefined,
        "owner",
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it("⑲ cancel：申请人成功，非申请人 403（不挂 ownership guard 也可撤回）", async () => {
    repo.findOne.mockResolvedValue(makePendingRow());
    const result = await service.cancelDeployment("deploy-r5", requester);
    expect(result.approvalStatus).toBe(DeploymentApprovalStatus.CANCELLED);

    repo.findOne.mockResolvedValue(makePendingRow());
    await expect(service.cancelDeployment("deploy-r5", owner)).rejects.toThrow(
      ForbiddenException,
    );
  });
});

/** F. 读面/待办过滤——3 例 */
describe("Round5 · listPendingApprovals 与读面过滤", () => {
  const makeController = () => {
    const svc = {
      findAll: jest.fn().mockResolvedValue({ data: [], total: 0 }),
      findById: jest.fn().mockResolvedValue(makePendingRow()),
    };
    const exec = { validateExecutorToken: jest.fn() };
    const bindings = {
      listUserExecutors: jest
        .fn()
        .mockResolvedValue([{ executorId: "exec-owner" }]),
    };
    const controller = new AppDeploymentController(
      svc as unknown as AppDeploymentService,
      exec as unknown as ExecutorService,
      bindings as unknown as ExecutorBindingService,
    );
    return { controller, svc, bindings };
  };

  it("⑳ listPendingApprovals：非 ADMIN 按 listUserExecutors 过滤；ADMIN 不过滤", async () => {
    const { controller, svc, bindings } = makeController();
    await controller.listPendingApprovals({} as any, {
      id: owner.id,
      role: UserRole.USER,
    });
    expect(bindings.listUserExecutors).toHaveBeenCalledWith(owner.id);
    expect(svc.findAll.mock.calls[0][4]).toEqual(["exec-owner"]);

    await controller.listPendingApprovals({} as any, {
      id: 1,
      role: UserRole.ADMIN,
    });
    expect(svc.findAll.mock.calls[1][4]).toBeUndefined();
  });

  it("㉑ deployments list：非 ADMIN 传绑定设备集合；ADMIN 无过滤", async () => {
    const { controller, svc } = makeController();
    await controller.findAll({} as any, { id: owner.id, role: UserRole.USER });
    expect(svc.findAll.mock.calls[0][4]).toEqual(["exec-owner"]);

    await controller.findAll({} as any, { id: 1, role: UserRole.ADMIN });
    expect(svc.findAll.mock.calls[1][4]).toBeUndefined();
  });

  it("㉒ deployments get：非属主 404；ADMIN 可读", async () => {
    const { controller, svc } = makeController();
    // 行挂在别人设备上 ⇒ 该用户看不到
    svc.findById.mockResolvedValueOnce({
      ...makePendingRow(),
      executorId: "exec-foreign",
    });
    await expect(
      controller.findById("deploy-r5", { id: 999, role: UserRole.USER }),
    ).rejects.toThrow(NotFoundException);

    await expect(
      controller.findById("deploy-r5", { id: 1, role: UserRole.ADMIN }),
    ).resolves.toEqual(makePendingRow());
    expect(svc.findById).toHaveBeenCalledTimes(2);
  });
});
