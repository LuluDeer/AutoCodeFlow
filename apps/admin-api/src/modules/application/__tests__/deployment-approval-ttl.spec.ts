import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import {
  AppDeploymentService,
  DEPLOYMENT_APPROVAL_TIMEOUT_MS,
} from "../app-deployment.service";
import {
  AppDeployment,
  DeploymentApprovalStatus,
  DeploymentStatus,
} from "../entities/app-deployment.entity";
import {
  AppDeploymentEvent,
  AppDeploymentEventType,
} from "../entities/app-deployment-event.entity";
import { ApplicationVersion } from "../entities/application-version.entity";
import { ApplicationService } from "../application.service";
import { ExecutorService } from "../../executor/executor.service";
import { AuditService } from "../../audit/audit.service";
import { controlPlaneMocks } from "../../../common/testing/control-plane-mocks";

/**
 * 缺陷 B：待审批部署的保守 TTL（7 天）回收——修前「待审批永不扫死」把
 * in-flight 唯一位永久钉死，审批人离岗/漏批后该应用再也无法部署。
 *
 * 本 spec 用内存替身验证：7 天边界、条件写并发安全、槽位释放与审计/事件留痕。
 */

jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn().mockResolvedValue({ data: {} }) },
}));
jest.mock("node:dns/promises", () => ({ lookup: jest.fn() }));

const APPROVAL_TTL_MSG =
  "[System] 部署审批超时（7 天未处置），已关闭并释放部署槽位";

const makeApprovalRow = (ageMs: number, over: Record<string, any> = {}) => ({
  id: "dep-approval",
  applicationId: "app-1",
  executorId: "exec-1",
  executorAddress: "10.0.0.1",
  status: DeploymentStatus.PENDING,
  approvalStatus: DeploymentApprovalStatus.PENDING_APPROVAL,
  approvalMeta: { requestedBy: null, requestedByName: "agent" },
  statusMessage: "Awaiting deployment approval",
  updatedAt: new Date(Date.now() - ageMs),
  deployedVersion: null,
  deployedCommit: null,
  ...over,
});

function makeQbMock(executeResult: { affected: number; raw?: unknown[] }) {
  const qb: any = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    returning: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue(executeResult),
  };
  return qb;
}

describe("deployment-approval-ttl — 待审批部署 7 天超时释放", () => {
  let service: AppDeploymentService;
  let repo: ReturnType<typeof makeRepo>;
  let eventRepo: { insert: jest.Mock };
  let audit: { log: jest.Mock };
  let recallCommands: jest.Mock;

  function makeRepo() {
    return {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      findAndCount: jest.fn().mockResolvedValue([[], 0]),
      create: jest.fn((d: any) => ({ ...d, id: "deploy-new" })),
      save: jest.fn(async (e: any) => e),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: jest.fn(() =>
        makeQbMock({ affected: 1, raw: [{ id: "dep-approval" }] }),
      ),
    };
  }

  beforeEach(async () => {
    repo = makeRepo();
    eventRepo = { insert: jest.fn().mockResolvedValue(undefined) };
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    recallCommands = jest.fn().mockResolvedValue(0);
    const appService = {
      findById: jest.fn().mockResolvedValue({ id: "app-1", name: "my-app" }),
      findByIdRaw: jest.fn().mockResolvedValue({
        id: "app-1",
        name: "my-app",
        version: "1.0.0",
        approvalRequired: false,
      }),
      update: jest.fn(),
      maskEnvForRead: jest.fn((env: any) => env),
      maskReadSurface: jest.fn((app: any) => app),
    };
    const executorService = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: "exec-1", address: "10.0.0.1" }),
      getExecutorUrl: jest.fn((addr: string, p: string) => `${addr}/${p}`),
      getSharedToken: jest.fn().mockResolvedValue(""),
      selectLeastLoaded: jest
        .fn()
        .mockResolvedValue({ id: "exec-1", address: "10.0.0.1" }),
      ...controlPlaneMocks(),
      recallDeploymentCommands: recallCommands,
    };

    const module = await Test.createTestingModule({
      providers: [
        AppDeploymentService,
        { provide: getRepositoryToken(AppDeployment), useValue: repo },
        {
          provide: getRepositoryToken(ApplicationVersion),
          useValue: makeRepo(),
        },
        {
          provide: getRepositoryToken(AppDeploymentEvent),
          useValue: eventRepo,
        },
        { provide: ApplicationService, useValue: appService },
        { provide: ExecutorService, useValue: executorService },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(undefined) },
        },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    service = module.get(AppDeploymentService);
  });

  it("超 7 天未处置的 pending_approval 行 → FAILED+CANCELLED，条件写带 system:approval-ttl 留痕并释放槽位", async () => {
    const row = makeApprovalRow(DEPLOYMENT_APPROVAL_TIMEOUT_MS + 60_000);
    repo.find.mockResolvedValue([row]);

    await service.detectStuckDeployments();

    // 查询侧：新增 7 天阈值分支且 take 受既有上限 1000 约束
    const findArg = repo.find.mock.calls[0][0];
    expect(findArg.take).toBe(1000);
    const approvalBranch = (findArg.where as any[]).find(
      (w) =>
        w.status === DeploymentStatus.PENDING &&
        w.approvalStatus === DeploymentApprovalStatus.PENDING_APPROVAL,
    );
    expect(approvalBranch).toBeDefined();
    expect(approvalBranch.updatedAt.type).toBe("lessThan");
    expect(
      Date.now() - approvalBranch.updatedAt.value.getTime(),
    ).toBeGreaterThanOrEqual(DEPLOYMENT_APPROVAL_TIMEOUT_MS - 1000);

    // 条件写：WHERE id=$1 AND status=PENDING AND approvalStatus=pending_approval
    const qb = repo.createQueryBuilder.mock.results[0].value;
    expect(qb.where).toHaveBeenCalledWith("id = :id", { id: "dep-approval" });
    expect(qb.andWhere).toHaveBeenCalledWith("status = :expectedStatus", {
      expectedStatus: DeploymentStatus.PENDING,
    });
    expect(qb.andWhere).toHaveBeenCalledWith(
      "approvalStatus = :pendingApproval",
      { pendingApproval: DeploymentApprovalStatus.PENDING_APPROVAL },
    );
    expect(qb.returning).toHaveBeenCalledWith("id");
    const setArg = qb.set.mock.calls[0][0];
    expect(setArg.status).toBe(DeploymentStatus.FAILED);
    expect(setArg.approvalStatus).toBe(DeploymentApprovalStatus.CANCELLED);
    expect(setArg.statusMessage).toBe(APPROVAL_TTL_MSG);
    expect(setArg.approvalMeta).toEqual(
      expect.objectContaining({
        requestedByName: "agent",
        actedBy: "system:approval-ttl",
        actedAt: expect.any(String),
      }),
    );

    // 事件与审计留痕（按既有 stuck sweep 风格：机器路径 operator=null）
    expect(eventRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        deploymentId: "dep-approval",
        eventType: AppDeploymentEventType.APPROVAL_CANCELLED,
        operator: null,
        detail: expect.objectContaining({ reason: "system:approval-ttl" }),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deployment.approval_timeout",
        resource: "app_deployment",
        resourceId: "dep-approval",
      }),
    );
    expect(recallCommands).toHaveBeenCalledWith("dep-approval");

    // 槽位释放：行已终态 FAILED，deploy() 的 in-flight 守卫（只查
    // PENDING/DEPLOYING/UPGRADING）不再命中
    expect(row.status).toBe(DeploymentStatus.FAILED);
    repo.findOne.mockImplementation(async ({ where }: any) => {
      const clauses = Array.isArray(where) ? where : [where];
      return clauses.some((w) => w?.status === row.status) ? row : null;
    });
    const deployed = await service.deploy("app-1", {});
    expect(deployed.id).toBe("deploy-new");
  });

  it("7 天内（含 6 天 23 小时）的 pending_approval 行不被扫，零 UPDATE/事件", async () => {
    repo.find.mockResolvedValue([
      makeApprovalRow(DEPLOYMENT_APPROVAL_TIMEOUT_MS - 60_000),
    ]);

    await service.detectStuckDeployments();

    expect(repo.createQueryBuilder).not.toHaveBeenCalled();
    expect(eventRepo.insert).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
    expect(recallCommands).not.toHaveBeenCalled();
  });

  it("条件写并发安全：SELECT 后被管理员认领（affected=0/raw=[]）⇒ 不落事件、不撤令、不标记", async () => {
    const row = makeApprovalRow(DEPLOYMENT_APPROVAL_TIMEOUT_MS + 60_000);
    repo.find.mockResolvedValue([row]);
    repo.createQueryBuilder.mockReturnValue(
      makeQbMock({ affected: 0, raw: [] }),
    );

    await service.detectStuckDeployments();

    expect(repo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(eventRepo.insert).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
    expect(recallCommands).not.toHaveBeenCalled();
    expect(row.status).toBe(DeploymentStatus.PENDING);
    expect(row.approvalStatus).toBe(DeploymentApprovalStatus.PENDING_APPROVAL);
  });
});
