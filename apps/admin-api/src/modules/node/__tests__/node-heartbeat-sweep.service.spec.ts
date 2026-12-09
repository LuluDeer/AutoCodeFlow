import { FindOperator } from "typeorm";

import {
  getRuntimeCountersSnapshot,
  resetRuntimeMetrics,
} from "../../metrics/runtime-metrics-entry";
import {
  NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT,
  NODE_HEARTBEAT_TIMEOUT_MS_MAX,
  NODE_HEARTBEAT_TIMEOUT_MS_MIN,
  NodeHeartbeatSweepService,
  resolveNodeHeartbeatTimeoutMs,
} from "../node-heartbeat-sweep.service";

/**
 * Phase 1 4b：心跳超时 sweep 的命中/不命中矩阵。
 *
 * 重点与 `AgentOrphanedRunningSweepService` 的单测同款——不是「能扫到」，
 * 而是**不误伤**：
 *   · 只在 `status='online'` 上写（offline 幂等、orphaned/revoked 不碰）；
 *   · cut-off 精确等于 `now - timeout`（时钟基准只算一次）；
 *   · 非 Leader 连 DB 都不查；扫描抛错不 reject（cron 体永不 unhandledRejection）。
 */
function makeService(opts: {
  affected?: number;
  leader?: boolean;
  configValue?: string | null;
  reject?: boolean;
}) {
  const update = jest.fn(async () => {
    if (opts.reject) throw new Error("db down");
    return { affected: opts.affected ?? 0 };
  });
  const nodes = { update };
  const leaderGate =
    opts.leader === undefined ? null : { isLeader: opts.leader };
  const config =
    opts.configValue === undefined
      ? null
      : { get: jest.fn(() => opts.configValue) };
  const svc = new NodeHeartbeatSweepService(
    nodes as never,
    leaderGate as never,
    config as never,
  );
  return { svc, update };
}

describe("Phase 1 4b · NodeHeartbeatSweepService", () => {
  beforeEach(() => resetRuntimeMetrics());

  /** R288: 读进程内快照里该 outcome 的精确值（未记录 = 0）。 */
  const sweepCount = (outcome: string): number =>
    getRuntimeCountersSnapshot()
      .get("autoflow_node_heartbeat_sweep_total")
      ?.get(JSON.stringify({ outcome })) ?? 0;
  it("超时 → offline：单条条件 UPDATE（status=online + last_heartbeat_at < cutoff），返回 affected", async () => {
    const { svc, update } = makeService({ affected: 3 });
    const now = new Date("2026-12-09T04:00:00Z");

    await expect(svc.sweepHeartbeatTimeouts(now)).resolves.toBe(3);

    expect(update).toHaveBeenCalledTimes(1);
    const [where, patch] = update.mock.calls[0] as any[];
    expect(where.status).toBe("online");
    expect(where.lastHeartbeatAt).toBeInstanceOf(FindOperator);
    expect(where.lastHeartbeatAt.type).toBe("lessThan");
    expect(where.lastHeartbeatAt.value).toEqual(
      new Date(now.getTime() - NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT),
    );
    expect(patch).toEqual({ status: "offline", updatedAt: now });
    // 不改归属：patch 里绝不出现 ownerUserId。
    expect(patch).not.toHaveProperty("ownerUserId");
  });

  it("未超时不动：cut-off 精确（默认 180s），affected=0 时返回 0", async () => {
    const { svc, update } = makeService({ affected: 0 });
    const now = new Date("2026-12-09T04:00:00Z");

    await expect(svc.sweepHeartbeatTimeouts(now)).resolves.toBe(0);

    const [where] = update.mock.calls[0] as any[];
    expect(where.lastHeartbeatAt.value).toEqual(
      new Date("2026-12-09T03:57:00Z"),
    );
  });

  it("orphaned/revoked/offline 不动：谓词只认 status='online'（不是 IN 宽口径）", async () => {
    const { svc, update } = makeService({ affected: 0 });

    await svc.sweepHeartbeatTimeouts();

    const [where] = update.mock.calls[0] as any[];
    // 不带 capabilityProfile / ownerUserId 等其它条件，也绝不写成 IN(...)。
    expect(Object.keys(where).sort()).toEqual(["lastHeartbeatAt", "status"]);
    expect(where.status).toBe("online");
    expect(where.status).not.toBeInstanceOf(FindOperator);
  });

  it("非 Leader：cron 入口整段不执行（连 update 都不调用）", async () => {
    const { svc, update } = makeService({ leader: false });

    await expect(svc.handleHeartbeatTimeoutSweep()).resolves.toBeUndefined();

    expect(update).not.toHaveBeenCalled();
  });

  it("guardedCron：扫描抛错不 reject（cron 体永不 unhandledRejection）", async () => {
    const { svc, update } = makeService({ reject: true });

    await expect(svc.handleHeartbeatTimeoutSweep()).resolves.toBeUndefined();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("Leader：cron 入口走真实扫描并返回 affected", async () => {
    const { svc, update } = makeService({ leader: true, affected: 2 });

    await svc.handleHeartbeatTimeoutSweep();

    expect(update).toHaveBeenCalledTimes(1);
  });

  it("超时可配：NODE_HEARTBEAT_TIMEOUT_MS 覆盖默认值", async () => {
    const { svc, update } = makeService({ configValue: "45000" });
    const now = new Date("2026-12-09T04:00:00Z");

    await svc.sweepHeartbeatTimeouts(now);

    const [where] = update.mock.calls[0] as any[];
    expect(where.lastHeartbeatAt.value).toEqual(
      new Date(now.getTime() - 45_000),
    );
  });

  it("env 解析：非法/缺省回落默认，合法数字钳制到 [30s, 1h]", () => {
    expect(resolveNodeHeartbeatTimeoutMs(null)).toBe(
      NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT,
    );
    for (const raw of [undefined, null, "", "   ", "abc", Number.NaN]) {
      expect(resolveNodeHeartbeatTimeoutMs({ get: () => raw } as never)).toBe(
        NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT,
      );
    }
    // 合法数字：范围内原样、越界钳制（0/负数按最小值处理）。
    expect(resolveNodeHeartbeatTimeoutMs({ get: () => "45000" } as never)).toBe(
      45_000,
    );
    expect(resolveNodeHeartbeatTimeoutMs({ get: () => 120_000 } as never)).toBe(
      120_000,
    );
    expect(resolveNodeHeartbeatTimeoutMs({ get: () => "1000" } as never)).toBe(
      NODE_HEARTBEAT_TIMEOUT_MS_MIN,
    );
    expect(resolveNodeHeartbeatTimeoutMs({ get: () => "0" } as never)).toBe(
      NODE_HEARTBEAT_TIMEOUT_MS_MIN,
    );
    expect(
      resolveNodeHeartbeatTimeoutMs({ get: () => "99999999" } as never),
    ).toBe(NODE_HEARTBEAT_TIMEOUT_MS_MAX);
  });

  // ── R288：每 tick 一次 outcome 计数（label=outcome）────────────────
  it("counter: 非 leader 跳过记 leader_skipped=1 且零 DB 查询", async () => {
    const { svc, update } = makeService({ leader: false });
    await svc.handleHeartbeatTimeoutSweep();
    expect(sweepCount("leader_skipped")).toBe(1);
    expect(sweepCount("no_candidate")).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });

  it("counter: affected=0 记 no_candidate=1（只加一次）", async () => {
    const { svc, update } = makeService({ leader: true, affected: 0 });
    await svc.handleHeartbeatTimeoutSweep();
    expect(sweepCount("no_candidate")).toBe(1);
    expect(sweepCount("offline")).toBe(0);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("counter: 命中 N 行仍只记 offline=1（不是每行 +1）", async () => {
    const { svc } = makeService({ leader: true, affected: 7 });
    await svc.handleHeartbeatTimeoutSweep();
    expect(sweepCount("offline")).toBe(1);
    expect(sweepCount("no_candidate")).toBe(0);
  });

  it("counter: 扫描抛错记 error=1，guardedCron 仍吞掉 reject", async () => {
    const { svc } = makeService({ leader: true, reject: true });
    await expect(svc.handleHeartbeatTimeoutSweep()).resolves.toBeUndefined();
    expect(sweepCount("error")).toBe(1);
    expect(sweepCount("offline")).toBe(0);
  });
});
