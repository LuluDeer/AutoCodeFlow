import { Logger } from "@nestjs/common";
import type { Repository } from "typeorm";
import {
  AppDeploymentRollout,
  type AppDeploymentRolloutDeps,
} from "../app-deployment-rollout.collaborator";
import { DeploymentRolloutPersist } from "../deployment-rollout-persist";
import {
  AppDeployment,
  DeploymentStatus,
  RolloutState as State,
} from "../entities/app-deployment.entity";
import { Application } from "../entities/application.entity";
import { DeploymentRollout } from "../entities/deployment-rollout.entity";

jest.mock("../../../common/utils/safe-http.util", () => ({
  assertAndPinExecutorUrl: jest.fn().mockResolvedValue({}),
  pinnedAxiosConfig: jest.fn().mockReturnValue({}),
}));

const appId = "app";
const tick = () => jest.advanceTimersByTimeAsync(5000);

type Conditions = {
  id?: string;
  ids?: string[];
  batchId?: string;
  from?: string[];
  fromStates?: string[];
  inFlightStates?: string[];
};

function setup(count = 3) {
  const rows: AppDeployment[] = ["a", "b", "c"].slice(0, count).map((id) =>
    Object.assign(new AppDeployment(), {
      id,
      applicationId: appId,
      status: DeploymentStatus.RUNNING,
      executorAddress: "executor.test:8080",
      rolloutState: null,
      rolloutBatchClaimId: null,
      rolloutMeta: null,
    }),
  );
  // 仅读写单个应用；模拟条件更新命中数，让后续 tick 读到真正写入的行。
  const execute = jest.fn(
    async (where: Conditions, patch: Partial<AppDeployment>) => {
      const from = where.from ?? where.fromStates;
      const targets = rows.filter(
        (r) =>
          (!where.id || where.id === r.id) &&
          (!where.ids || where.ids.includes(r.id)) &&
          (!where.batchId || where.batchId === r.rolloutBatchClaimId) &&
          (!from || (r.rolloutState && from.includes(r.rolloutState))) &&
          !(r.rolloutState && where.inFlightStates?.includes(r.rolloutState)),
      );
      targets.forEach((r) => Object.assign(r, patch));
      return { affected: targets.length };
    },
  );
  const find = jest.fn(
    async (opts: { where: { id?: { value: string[] } } }) => {
      const selected = opts.where.id?.value;
      return rows.filter((r) => !selected || selected.includes(r.id));
    },
  );
  const repo = {
    find,
    findOne: async ({ where }: { where: { id: string } }) =>
      rows.find((r) => r.id === where.id) ?? null,
    update: execute,
    createQueryBuilder() {
      let patch: Partial<AppDeployment>;
      const conditions: Conditions = {};
      return {
        update() {
          return this;
        },
        set(values: Partial<AppDeployment>) {
          patch = values;
          return this;
        },
        where(_: string, params: Conditions) {
          Object.assign(conditions, params);
          return this;
        },
        andWhere(sql: string, params: Conditions) {
          return this.where(sql, params);
        },
        execute: () => execute(conditions, patch),
      };
    },
  };
  const logger = Object.assign(new Logger(), {
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  });
  const ledger = new DeploymentRollout();
  const persist = new DeploymentRolloutPersist(
    {
      find: async () => [ledger],
      findOne: async () => (ledger.batchId ? { ...ledger } : null),
      create: (values: Partial<DeploymentRollout>) =>
        Object.assign(new DeploymentRollout(), values),
      save: async (row: DeploymentRollout) => Object.assign(ledger, row),
      manager: { getRepository: () => repo },
    } as unknown as Repository<DeploymentRollout>,
    logger,
  );
  const app = new Application();
  const upgrade = jest.fn(async (_id: string) => undefined);
  const rollback = jest.fn(async (_id: string) => undefined);
  const probe = jest.fn(async () => true);
  const claimConflict = new Error("claim already taken");
  function instance(): AppDeploymentRollout {
    const deps: AppDeploymentRolloutDeps = {
      repo: repo as unknown as Repository<AppDeployment>,
      versionRepo: {} as AppDeploymentRolloutDeps["versionRepo"],
      appService: { findByIdRaw: async () => app, update: jest.fn() },
      logger,
      persist,
      upgrade,
      rollbackDeploymentToPrevious: rollback,
      findByIdRaw: async (id) => rows.find((r) => r.id === id)!,
      buildVersionRestoreDto: jest.fn(),
      probeOnce: probe,
      isRolloutClaimUniqueViolation: (err) => err === claimConflict,
      rolloutTickInner: (id, batch) => engine.rolloutTickInner(id, batch),
    };
    const engine = new AppDeploymentRollout(deps);
    return engine;
  }
  const engine = instance();
  const start = (percentage?: number) =>
    engine.upgradeAllWithRollout(appId, { strategy: "canary", percentage });
  return {
    engine,
    instance,
    rows,
    app,
    start,
    execute,
    claimConflict,
    find,
    ledger,
    upgrade,
    rollback,
    probe,
  };
}

describe("灰度批次故障与恢复", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("tick 读失败后保留批次，下一拍恢复续租，首批全部确认才收口", async () => {
    const { engine, start, rows, find, ledger, upgrade } = setup(2);
    await start(100);
    const lease = rows[0].rolloutMeta?.leasedAt;
    await engine.notifyHeartbeatToRollout(rows[0]);
    find.mockRejectedValueOnce(new Error("read timeout"));
    await tick();
    expect(rows[0].rolloutMeta?.leasedAt).toBe(lease);
    expect(ledger.state).toBe(State.PENDING);
    expect(engine.timerCount).toBe(1);
    await tick();
    expect(rows[0].rolloutMeta?.leasedAt).toBe(new Date().toISOString());
    expect(ledger.state).toBe(State.PROBING);
    await engine.notifyHeartbeatToRollout(rows[1]);
    await tick();
    expect(rows.map((r) => r.rolloutState)).toEqual([
      State.PROMOTED,
      State.PROMOTED,
    ]);
    expect(rows[0].rolloutBatchClaimId).toBeNull();
    expect(ledger).toMatchObject({
      state: State.PROMOTED,
      cursor: 2,
      finishedAt: expect.any(Date),
    });
    expect(engine.timerCount).toBe(0);
    expect(upgrade).toHaveBeenCalledTimes(2);
  });

  it("首批只确认一台，超过两分钟时只回滚确认者，超时行保留原因", async () => {
    const { engine, start, rows, rollback, ledger } = setup(2);
    await start(100);
    await engine.notifyHeartbeatToRollout(rows[0]);
    await jest.advanceTimersByTimeAsync(120000);
    expect(rollback).not.toHaveBeenCalled();
    await tick();
    expect(rollback.mock.calls.map(([id]) => id)).toEqual(["a"]);
    expect(rows[0].rolloutState).toBe(State.ROLLED_BACK);
    expect(rows[1].rolloutState).toBe(State.FAILED);
    expect(rows[1].rolloutMeta?.failureReason).toContain(
      "heartbeat confirmation window",
    );
    expect(ledger).toMatchObject({ state: State.FAILED, cursor: 2 });
    expect(engine.timerCount).toBe(0);
  });

  it("其他实例已终结批次时放弃本地推进，不触发提升或重复回滚", async () => {
    const { engine, start, rows, instance, upgrade, rollback, ledger } =
      setup();
    await start();
    rows[1].status = DeploymentStatus.STOPPED;
    await instance().notifyHeartbeatToRollout(rows[1]);
    await tick();
    expect(rows[0].rolloutState).toBe(State.ROLLED_BACK);
    expect(rows[1].rolloutState).toBe(State.FAILED);
    expect(rollback).toHaveBeenCalledTimes(1);
    expect(upgrade).toHaveBeenCalledTimes(2);
    expect(ledger.state).toBe(State.FAILED);
    expect(engine.hasRolloutBatch(appId)).toBe(false);
    expect(engine.timerCount).toBe(0);
  });

  it("提升轮下发失败，已成功升级的首批与提升台一并回滚", async () => {
    const { engine, start, rows, upgrade, rollback, ledger } = setup();
    await start(30);
    upgrade
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("offline"));
    await engine.notifyHeartbeatToRollout(rows[0]);
    await tick();
    expect(rollback.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
    expect(rows.map((r) => r.rolloutState)).toEqual([
      State.ROLLED_BACK,
      State.ROLLED_BACK,
      State.FAILED,
    ]);
    expect(rows[2].rolloutMeta?.failureReason).toContain(
      "promotion upgrade failed: offline",
    );
    expect(ledger.state).toBe(State.FAILED);
    expect(engine.timerCount).toBe(0);
  });

  it("提升轮中断后从台账接管，忽略升级中的心跳，最后一台确认才结束", async () => {
    const { engine, start, rows, instance, ledger, upgrade } = setup();
    await start(30);
    await engine.notifyHeartbeatToRollout(rows[0]);
    await tick();
    expect(rows.map((r) => r.rolloutState)).toEqual([
      State.PROBING,
      State.PENDING,
      State.PENDING,
    ]);
    expect(engine.timerCount).toBe(1);
    engine.clearBatchTimers(engine.batches.get(appId)!);
    const recovered = instance();
    await recovered.resumePersistedBatchesBody();
    await recovered.notifyHeartbeatToRollout(rows[1]);
    rows[2].status = DeploymentStatus.UPGRADING;
    await recovered.notifyHeartbeatToRollout(rows[2]);
    expect(rows[1].rolloutState).toBe(State.PROMOTED);
    expect(rows[2].rolloutState).toBe(State.PENDING);
    expect(recovered.timerCount).toBe(1);
    rows[2].status = DeploymentStatus.RUNNING;
    await recovered.notifyHeartbeatToRollout(rows[2]);
    expect(rows.every((r) => r.rolloutState === State.PROMOTED)).toBe(true);
    expect(ledger.state).toBe(State.PROMOTED);
    expect(upgrade).toHaveBeenCalledTimes(3);
    expect(recovered.timerCount).toBe(0);
  });

  it("心跳落到其他实例，由持有者补探一次；重复心跳和 tick 不并发探测", async () => {
    const { engine, start, rows, instance, app, probe, ledger } = setup(1);
    app.manifest = { healthCheck: { path: "/ready", interval: 12000 } };
    probe.mockResolvedValueOnce(false);
    await start();
    await instance().notifyHeartbeatToRollout(rows[0]);
    expect(probe).not.toHaveBeenCalled();
    await tick();
    await engine.notifyHeartbeatToRollout(rows[0]);
    await tick();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(ledger.state).toBe(State.PROBING);
    await jest.advanceTimersByTimeAsync(7000);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(ledger.state).toBe(State.PROMOTED);
    expect(engine.timerCount).toBe(0);
  });

  it("抢占后行守卫未命中，释放本批 claim，不下发升级", async () => {
    const { engine, start, rows, find, upgrade } = setup(1);
    rows[0].rolloutState = State.PROBING;
    rows[0].rolloutMeta = { batchId: "other" };
    // 在途行预查读到过期快照，条件更新才能发现冲突。
    find.mockResolvedValueOnce(rows).mockResolvedValueOnce([]);
    const result = await start();
    expect(result.rollout?.blockedReason).toContain("1 row(s)");
    expect(rows[0].rolloutBatchClaimId).toBeNull();
    expect(rows[0].rolloutMeta?.batchId).toBe("other");
    expect(upgrade).not.toHaveBeenCalled();
    expect(engine.hasRolloutBatch(appId)).toBe(false);
  });

  it("区分 claim 唯一约束冲突和其他数据库异常，均不触发升级", async () => {
    const { start, claimConflict, execute, upgrade } = setup(1);
    execute.mockRejectedValueOnce(claimConflict);
    await expect(start()).resolves.toMatchObject({
      ok: false,
      rollout: { canaryIds: [] },
    });
    execute.mockRejectedValueOnce(new Error("write failed"));
    await expect(start()).rejects.toThrow("write failed");
    expect(upgrade).not.toHaveBeenCalled();
  });
});
