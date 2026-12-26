import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import { AppDeploymentService } from "../app-deployment.service";
import {
  AppDeployment,
  DeploymentStatus,
  RolloutState,
  RunMode,
} from "../entities/app-deployment.entity";
import { ApplicationVersion } from "../entities/application-version.entity";
import { ApplicationService } from "../application.service";
import { ExecutorService } from "../../executor/executor.service";
import { DeploymentRollout } from "../entities/deployment-rollout.entity";
import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
// ARCH-33（ADR-016）：控制面 pull 通道的测试替身（默认 push）
import { controlPlaneMocks } from "../../../common/testing/control-plane-mocks";

jest.mock("axios", () => ({
  __esModule: true,
  default: {
    post: jest.fn().mockResolvedValue({ data: {} }),
    get: jest.fn().mockResolvedValue({ status: 200 }),
  },
}));
jest.mock("node:dns/promises", () => ({ lookup: jest.fn() }));

const makeRepo = () => ({
  find: jest.fn(),
  findOne: jest.fn(),
  findAndCount: jest.fn(),
  create: jest.fn((d: any) => ({ ...d, id: d.id ?? "deploy-1" })),
  save: jest.fn((e: any) => Promise.resolve(e)),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  createQueryBuilder: jest.fn(() => ({
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    returning: jest.fn().mockReturnThis(),
    execute: jest
      .fn()
      .mockResolvedValue({ affected: 1, raw: [{ id: "d1" }, { id: "d2" }] }),
  })),
});

const row = (
  id: string,
  overrides: Partial<Record<string, any>> = {},
): AppDeployment =>
  ({
    id,
    applicationId: "app-1",
    executorAddress: "http://executor-1:3001",
    executorId: "exec-1",
    status: DeploymentStatus.RUNNING,
    runMode: RunMode.DAEMON,
    deployedVersion: "1.0.0",
    deployedCommit: null,
    env: null,
    rolloutState: null,
    rolloutMeta: null,
    ...overrides,
  }) as AppDeployment;

const mockApp = {
  id: "app-1",
  name: "my-app",
  gitRepo: "https://github.com/org/repo",
  gitBranch: "main",
  gitCommit: "new-commit",
  runtime: "node",
  entrypoint: "node dist/main.js",
  version: "2.0.0",
  env: { NODE_ENV: "production" },
  manifest: undefined as Record<string, any> | undefined,
};

describe("X-10：批次台账持久化（deployment_rollouts）与 10s 推进器", () => {
  let service: AppDeploymentService;
  let repo: ReturnType<typeof makeRepo>;
  let versionRepo: ReturnType<typeof makeRepo>;
  let rolloutRepo: ReturnType<typeof makeRepo>;
  let leaderGateStub: { isLeader: boolean };

  beforeEach(async () => {
    repo = makeRepo();
    versionRepo = makeRepo();
    rolloutRepo = makeRepo();
    leaderGateStub = { isLeader: true };
    const appService = {
      findById: jest.fn().mockResolvedValue(mockApp),
      findByIdRaw: jest.fn().mockResolvedValue(mockApp),
      update: jest.fn(),
      maskEnvForRead: jest.fn((env: any) => env),
      maskReadSurface: jest.fn((app: any) => app),
    };
    const executorService = {
      findOne: jest.fn(),
      getExecutorUrl: jest.fn(
        (addr: string, p: string) =>
          `${addr.startsWith("http://") || addr.startsWith("https://") ? "" : "http://"}${addr}/${p}`,
      ),
      getSharedToken: jest.fn().mockResolvedValue("tok"),
      selectLeastLoaded: jest.fn(),
      ...controlPlaneMocks(),
    } as unknown as ExecutorService;

    const module = await Test.createTestingModule({
      providers: [
        AppDeploymentService,
        { provide: getRepositoryToken(AppDeployment), useValue: repo },
        {
          provide: getRepositoryToken(ApplicationVersion),
          useValue: versionRepo,
        },
        { provide: ApplicationService, useValue: appService },
        { provide: ExecutorService, useValue: executorService },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(undefined) },
        },
        {
          provide: getRepositoryToken(DeploymentRollout),
          useValue: rolloutRepo,
        },
        { provide: LeaderGateService, useValue: leaderGateStub },
      ],
    }).compile();

    service = module.get(AppDeploymentService);
  });

  afterEach(async () => {
    service.onModuleDestroy();
  });

  it("canary 建批即落台账行：batchId/strategy/percentage/targetIds/state=pending", async () => {
    const deployments = [row("d1"), row("d2"), row("d3")];
    repo.find.mockResolvedValue(deployments);
    repo.findOne.mockImplementation(
      async ({ where }: any) =>
        deployments.find((d) => d.id === where.id) ?? null,
    );
    const upSpy = jest
      .spyOn(service, "upgrade")
      .mockResolvedValue(deployments[0]);

    const result = await service.upgradeAllWithRollout("app-1", {
      strategy: "canary",
      percentage: 34,
    });

    expect(result.ok).toBe(true);
    const persistedRows = rolloutRepo.save.mock.calls.map(([e]: any[]) => e);
    const batchRow = persistedRows.find(
      (e: any) => e.state === RolloutState.PENDING,
    );
    expect(batchRow).toMatchObject({
      applicationId: "app-1",
      strategy: "canary",
      percentage: 34,
      targetIds: ["d1", "d2", "d3"],
      upgradedIds: ["d1", "d2"],
      promotedIds: ["d3"],
      state: RolloutState.PENDING,
    });
    expect(batchRow.batchId).toMatch(/^rollout-/);
    expect(batchRow.startedAt).toBeInstanceOf(Date);
    expect(upSpy).toHaveBeenCalledTimes(2);
  });

  it("leader 门禁：非 Leader 不拾取台账在途行（rolloutRepo.find 不被调用）", async () => {
    leaderGateStub.isLeader = false;
    await service.resumePersistedRollouts();
    expect(rolloutRepo.find).not.toHaveBeenCalled();
  });

  it("leader 通过：推进器拾取台账在途行（rolloutRepo.find 被调用）", async () => {
    leaderGateStub.isLeader = true;
    rolloutRepo.find.mockResolvedValue([]);
    await service.resumePersistedRollouts();
    expect(rolloutRepo.find).toHaveBeenCalledTimes(1);
  });
});
