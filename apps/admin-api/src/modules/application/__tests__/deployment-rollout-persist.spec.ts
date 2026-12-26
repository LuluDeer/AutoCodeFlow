import type { Logger } from "@nestjs/common";
import type { Repository } from "typeorm";
import { DeploymentRolloutPersist } from "../deployment-rollout-persist";
import { AppDeployment, RolloutState } from "../entities/app-deployment.entity";
import type { DeploymentRollout } from "../entities/deployment-rollout.entity";
import type { RolloutBatch } from "../app-deployment-rollout.collaborator";

const makeLogger = () => ({
  warn: jest.fn(),
  log: jest.fn(),
  error: jest.fn(),
});

const makeRolloutRepo = () => {
  const innerRepo = { find: jest.fn() };
  return {
    find: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(
      (d: Partial<DeploymentRollout>) => ({ ...d }) as DeploymentRollout,
    ),
    save: jest.fn((e: DeploymentRollout) => Promise.resolve(e)),
    manager: { getRepository: jest.fn(() => innerRepo) },
  };
};

const makeBatch = (overrides: Partial<RolloutBatch> = {}): RolloutBatch =>
  ({
    batchId: "batch-1",
    applicationId: "app-1",
    strategy: "canary",
    percentage: 50,
    healthCheck: null,
    upgradedIds: ["d1"],
    promotedIds: ["d2"],
    startedAt: Date.now(),
    timer: null,
    tickTimer: null,
    hydrated: false,
    probedIds: new Set<string>(),
    ...overrides,
  }) as RolloutBatch;

const row = (
  id: string,
  rolloutState: RolloutState | null,
  overrides: Partial<Record<string, unknown>> = {},
): AppDeployment =>
  ({
    id,
    applicationId: "app-1",
    rolloutState,
    rolloutMeta: null,
    ...overrides,
  }) as AppDeployment;

describe("DeploymentRolloutPersist（X-10 批次台账持久化）", () => {
  let logger: ReturnType<typeof makeLogger>;
  let repo: ReturnType<typeof makeRolloutRepo>;
  let persist: DeploymentRolloutPersist;

  beforeEach(() => {
    logger = makeLogger();
    repo = makeRolloutRepo();
    persist = new DeploymentRolloutPersist(
      repo as unknown as Repository<DeploymentRollout>,
      logger as unknown as Logger,
    );
  });

  it("批次落表：新建行写入 batchId/strategy/percentage/两轮拆分/targetIds/state/pending", async () => {
    repo.findOne.mockResolvedValue(null);
    await persist.upsert(makeBatch(), RolloutState.PENDING);

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ batchId: "batch-1", applicationId: "app-1" }),
    );
    const saved = repo.save.mock.calls[0][0];
    expect(saved).toMatchObject({
      batchId: "batch-1",
      applicationId: "app-1",
      strategy: "canary",
      percentage: 50,
      targetIds: ["d1", "d2"],
      upgradedIds: ["d1"],
      promotedIds: ["d2"],
      state: RolloutState.PENDING,
      cursor: 0,
    });
    expect(saved.startedAt).toBeInstanceOf(Date);
    expect(saved.finishedAt).toBeNull();
  });

  it("syncFromRows：存在 probing 行推 probing，否则 pending；cursor 统计终态目标", async () => {
    const terminalRepo = repo.manager.getRepository();
    terminalRepo.find.mockResolvedValue([
      row("d1", RolloutState.PROMOTED),
      row("d2", RolloutState.PENDING),
    ]);
    repo.findOne.mockResolvedValue(null);

    await persist.syncFromRows(makeBatch(), [
      row("d1", RolloutState.PROBING),
      row("d2", RolloutState.PENDING),
    ]);

    let saved = repo.save.mock.calls[0][0];
    expect(saved.state).toBe(RolloutState.PROBING);

    await persist.syncFromRows(makeBatch(), [
      row("d1", RolloutState.PENDING),
      row("d2", RolloutState.PENDING),
    ]);
    saved = repo.save.mock.calls[1][0];
    expect(saved.state).toBe(RolloutState.PENDING);
    // 1 台已 promoted（终态）→ cursor=1
    expect(saved.cursor).toBe(1);
  });

  it("终态收口：markTerminal 写 state 与 finishedAt", async () => {
    repo.findOne.mockResolvedValue({ batchId: "batch-1" });
    await persist.markTerminal(makeBatch(), RolloutState.PROMOTED);

    const saved = repo.save.mock.calls[0][0];
    expect(saved.state).toBe(RolloutState.PROMOTED);
    expect(saved.finishedAt).toBeInstanceOf(Date);
  });

  it("重启续推：在途行重建批次并注册、排首个 tick；本地已持有则跳过", async () => {
    const helpers = {
      hasRolloutBatch: jest.fn(),
      registerRolloutBatch: jest.fn(),
      scheduleRolloutTick: jest.fn(),
      findInFlightRolloutRows: jest.fn(),
      resolveHealthCheck: jest.fn().mockResolvedValue(null),
    };
    repo.find.mockResolvedValue([
      {
        batchId: "batch-1",
        applicationId: "app-1",
        strategy: "canary",
        percentage: 50,
        targetIds: ["d1", "d2"],
        upgradedIds: ["d1"],
        promotedIds: ["d2"],
        state: RolloutState.PROBING,
        cursor: 1,
        startedAt: new Date(),
        finishedAt: null,
      },
    ]);

    // 场景 1：本地未持有 → 重建 + 注册 + 排 tick
    helpers.hasRolloutBatch.mockReturnValue(false);
    helpers.findInFlightRolloutRows.mockResolvedValue([
      row("d1", RolloutState.PROBING),
      row("d2", RolloutState.PENDING),
    ]);
    await persist.resumeActive(helpers);

    expect(helpers.registerRolloutBatch).toHaveBeenCalledTimes(1);
    expect(helpers.scheduleRolloutTick).toHaveBeenCalledWith("app-1", 5_000);
    const registered = helpers.registerRolloutBatch.mock.calls[0][1];
    expect(registered.batchId).toBe("batch-1");
    expect(registered.hydrated).toBe(false);

    // 场景 2：本地已持有 → 不重复注册 / 不重复排 tick
    helpers.hasRolloutBatch.mockReturnValue(true);
    helpers.registerRolloutBatch.mockClear();
    helpers.scheduleRolloutTick.mockClear();
    await persist.resumeActive(helpers);
    expect(helpers.registerRolloutBatch).not.toHaveBeenCalled();
    expect(helpers.scheduleRolloutTick).not.toHaveBeenCalled();
  });

  it("残留行（已无在途部署行）收口为 failed，下一轮不再拾取", async () => {
    const helpers = {
      hasRolloutBatch: jest.fn().mockReturnValue(false),
      registerRolloutBatch: jest.fn(),
      scheduleRolloutTick: jest.fn(),
      findInFlightRolloutRows: jest.fn().mockResolvedValue([]),
      resolveHealthCheck: jest.fn().mockResolvedValue(null),
    };
    repo.find.mockResolvedValue([
      {
        batchId: "batch-1",
        applicationId: "app-1",
        strategy: "canary",
        percentage: 50,
        targetIds: ["d1"],
        upgradedIds: ["d1"],
        promotedIds: [],
        state: RolloutState.PENDING,
        cursor: 0,
        startedAt: new Date(),
        finishedAt: null,
      },
    ]);
    repo.findOne.mockResolvedValue({ batchId: "batch-1" });

    await persist.resumeActive(helpers);

    expect(helpers.registerRolloutBatch).not.toHaveBeenCalled();
    const saved = repo.save.mock.calls[0][0];
    expect(saved.state).toBe(RolloutState.FAILED);
    expect(saved.finishedAt).toBeInstanceOf(Date);
  });

  it("仓储缺席 fail-open：upsert / markTerminal / resumeActive 均不抛错", async () => {
    const broken = new DeploymentRolloutPersist(
      null,
      logger as unknown as Logger,
    );
    await expect(
      broken.upsert(makeBatch(), RolloutState.PENDING),
    ).resolves.toBeUndefined();
    await expect(
      broken.markTerminal(makeBatch(), RolloutState.FAILED),
    ).resolves.toBeUndefined();
    await expect(
      broken.resumeActive({
        hasRolloutBatch: jest.fn(),
        registerRolloutBatch: jest.fn(),
        scheduleRolloutTick: jest.fn(),
        findInFlightRolloutRows: jest.fn(),
        resolveHealthCheck: jest.fn(),
      }),
    ).resolves.toBeUndefined();
  });
});
