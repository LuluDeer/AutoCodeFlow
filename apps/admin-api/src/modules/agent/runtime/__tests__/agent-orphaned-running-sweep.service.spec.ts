import { FindOperator } from "typeorm";

import {
  AgentOrphanedRunningSweepService,
  buildOrphanedRunningMessage,
  ORPHANED_RUNNING_GRACE_MS_DEFAULT,
  resolveOrphanedRunningGraceMs,
} from "../agent-orphaned-running-sweep.service";

/**
 * R283-C：孤儿 running 清扫的命中/不命中矩阵。
 *
 * 重点不是「能扫到」，而是**不误伤**：
 *   · live job ⇒ 不动；
 *   · 宽限内（谓词层面）⇒ 查不到；
 *   · CAS 0 行 ⇒ 不计入、不通知。
 */
function makeService(opts: {
  rows?: Array<{ id: string; kind: string }>;
  live?: Record<string, boolean>;
  failed?: Record<string, boolean>;
  leader?: boolean;
  configValue?: string;
}) {
  const find = jest.fn(async () => opts.rows ?? []);
  const sessions = { find };
  const leases = {
    hasLiveJob: jest.fn(async (id: string) => opts.live?.[id] ?? false),
  };
  const markOrphanedRunningFailed = jest.fn(
    async (id: string) => opts.failed?.[id] ?? true,
  );
  const reclaim = { markOrphanedRunningFailed };
  const notify = { staleSweepConverged: jest.fn(async () => undefined) };
  const leaderGate =
    opts.leader === undefined ? null : { isLeader: opts.leader };
  const config =
    opts.configValue === undefined
      ? null
      : { get: jest.fn(() => opts.configValue) };
  const svc = new AgentOrphanedRunningSweepService(
    sessions as never,
    leases as never,
    reclaim as never,
    notify as never,
    leaderGate as never,
    config as never,
  );
  return { svc, find, leases, markOrphanedRunningFailed, notify };
}

describe("R283-C · AgentOrphanedRunningSweepService", () => {
  it("命中：旧 running + 无 live job ⇒ 条件写 failed + 指标/聚合通知", async () => {
    const { svc, markOrphanedRunningFailed, notify } = makeService({
      rows: [
        { id: "dead-1", kind: "chat" },
        { id: "alive-1", kind: "chat" },
      ],
      live: { "alive-1": true },
    });
    const now = new Date("2026-12-09T04:00:00Z");
    await expect(svc.sweepOrphanedRunning(now)).resolves.toEqual(["dead-1"]);
    expect(markOrphanedRunningFailed).toHaveBeenCalledTimes(1);
    expect(markOrphanedRunningFailed).toHaveBeenCalledWith(
      "dead-1",
      new Date(now.getTime() - ORPHANED_RUNNING_GRACE_MS_DEFAULT),
      now,
      expect.stringContaining("执行 job 已丢失或已终止"),
    );
    expect(notify.staleSweepConverged).toHaveBeenCalledWith(
      ["dead-1"],
      ORPHANED_RUNNING_GRACE_MS_DEFAULT / 60_000,
    );
  });

  it("不命中：有 live job 的 running 会话绝不误伤（不写库、不通知）", async () => {
    const { svc, markOrphanedRunningFailed, notify } = makeService({
      rows: [{ id: "alive-1", kind: "chat" }],
      live: { "alive-1": true },
    });
    await expect(svc.sweepOrphanedRunning()).resolves.toEqual([]);
    expect(markOrphanedRunningFailed).not.toHaveBeenCalled();
    expect(notify.staleSweepConverged).not.toHaveBeenCalled();
  });

  it("不命中：宽限内（谓词 cut-off 正确；find 返回空）⇒ 无写库", async () => {
    const { svc, find, markOrphanedRunningFailed } = makeService({ rows: [] });
    const now = new Date("2026-12-09T04:00:00Z");
    await expect(svc.sweepOrphanedRunning(now)).resolves.toEqual([]);
    const where = (find.mock.calls[0] as any[])[0].where;
    expect(where.status).toBe("running");
    expect(where.updatedAt).toBeInstanceOf(FindOperator);
    expect(where.updatedAt.type).toBe("lessThan");
    expect(where.updatedAt.value).toEqual(
      new Date(now.getTime() - ORPHANED_RUNNING_GRACE_MS_DEFAULT),
    );
    expect((find.mock.calls[0] as any[])[0].take).toBe(1000);
    expect(markOrphanedRunningFailed).not.toHaveBeenCalled();
  });

  it("CAS 竞态 0 行：不计入 swept、不通知", async () => {
    const { svc, notify } = makeService({
      rows: [{ id: "raced-1", kind: "chat" }],
      failed: { "raced-1": false },
    });
    await expect(svc.sweepOrphanedRunning()).resolves.toEqual([]);
    expect(notify.staleSweepConverged).not.toHaveBeenCalled();
  });

  it("非 Leader：cron 入口整段不执行", async () => {
    const { svc, find } = makeService({ rows: [], leader: false });
    await svc.handleOrphanedRunningSweep();
    expect(find).not.toHaveBeenCalled();
  });

  it("guardedCron：扫描抛错不 reject（cron 体永不 unhandledRejection）", async () => {
    const { svc, find } = makeService({ rows: [] });
    find.mockRejectedValue(new Error("db down"));
    await expect(svc.handleOrphanedRunningSweep()).resolves.toBeUndefined();
  });

  it("宽限可配：AGENT_ORPHANED_RUNNING_GRACE_MS 覆盖默认值", async () => {
    const { svc, find } = makeService({
      rows: [],
      configValue: "30000",
    });
    const now = new Date("2026-12-09T04:00:00Z");
    await svc.sweepOrphanedRunning(now);
    const where = (find.mock.calls[0] as any[])[0].where;
    expect(where.updatedAt.value).toEqual(new Date(now.getTime() - 30_000));
  });

  it("非法 env 回落默认宽限（空串/NaN/负数）", () => {
    expect(resolveOrphanedRunningGraceMs(null)).toBe(
      ORPHANED_RUNNING_GRACE_MS_DEFAULT,
    );
    for (const raw of ["", "abc", "0", "-5"]) {
      expect(resolveOrphanedRunningGraceMs({ get: () => raw } as never)).toBe(
        ORPHANED_RUNNING_GRACE_MS_DEFAULT,
      );
    }
  });

  it("errorMessage 明确「job 丢失/终止 + 可人工恢复」", () => {
    const message = buildOrphanedRunningMessage(2 * 60_000);
    expect(message).toContain("执行 job 已丢失或已终止");
    expect(message).toContain("resume");
  });
});
