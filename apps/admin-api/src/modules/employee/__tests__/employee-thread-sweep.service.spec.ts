import {
  getRuntimeCountersSnapshot,
  resetRuntimeMetrics,
} from "../../metrics/runtime-metrics-entry";
import { EmployeeThreadSweepService } from "../employee-thread-sweep.service";

/**
 * EmployeeThreadSweepService 单测（假 threadService / 假 leaderGate）。
 *
 * 覆盖：
 *  - 非 leader 跳过：不产生任何 DB 调用；
 *  - leader 执行：委托 closeStaleThreads 并 warn 数量；
 *  - cron 体不抛错（guardedCron）：threadService 抛错时吞掉并 warn；
 *  - 0 行不 warn（避免每 10 分钟刷日志）。
 */
function makeHarness() {
  const threadService = {
    closeStaleThreads: jest.fn(async () => 0),
  };
  const warn = jest.fn();
  const debug = jest.fn();
  const loggerFactory = () => ({ warn, debug }) as any;
  return {
    threadService,
    warn,
    debug,
    makeService: (isLeader: boolean | null) =>
      new EmployeeThreadSweepService(
        threadService as any,
        isLeader === null ? null : ({ isLeader } as any),
      ),
    loggerFactory,
  };
}

describe("EmployeeThreadSweepService（leader cron + guardedCron）", () => {
  beforeEach(() => resetRuntimeMetrics());

  /** R288: 读进程内快照里该 outcome 的精确值（未记录 = 0）。 */
  const sweepCount = (outcome: string): number =>
    getRuntimeCountersSnapshot()
      .get("autoflow_employee_thread_sweep_total")
      ?.get(JSON.stringify({ outcome })) ?? 0;

  it("非 leader：跳过，零 DB 调用", async () => {
    const h = makeHarness();
    const service = h.makeService(false);
    // logger 是实例字段，用 Object.defineProperty 换成假体以断言 warn。
    Object.defineProperty(service, "logger", {
      value: { warn: h.warn, debug: h.debug },
    });

    await service.handleCloseStaleThreads();

    expect(h.threadService.closeStaleThreads).not.toHaveBeenCalled();
    expect(h.debug).toHaveBeenCalledWith(
      "employee thread sweep skipped: not the cron leader",
    );
  });

  it("leader：调用 closeStaleThreads；关闭 > 0 时 warn 数量", async () => {
    const h = makeHarness();
    h.threadService.closeStaleThreads.mockResolvedValue(3);
    const service = h.makeService(true);
    Object.defineProperty(service, "logger", {
      value: { warn: h.warn, debug: h.debug },
    });

    expect(await service.handleCloseStaleThreads()).toBeUndefined();
    expect(h.threadService.closeStaleThreads).toHaveBeenCalledTimes(1);
    expect(h.warn).toHaveBeenCalledWith(
      expect.stringContaining("3 agent_thread(s) active → closed"),
    );
  });

  it("0 行：不 warn（debug 即可）", async () => {
    const h = makeHarness();
    const service = h.makeService(true);
    Object.defineProperty(service, "logger", {
      value: { warn: h.warn, debug: h.debug },
    });

    await service.handleCloseStaleThreads();

    expect(h.warn).not.toHaveBeenCalled();
    expect(h.debug).toHaveBeenCalledWith(
      "Employee thread sweep: no stale active thread",
    );
  });

  it("DB 异常：guardedCron 吞掉，cron 体不 reject（不触发进程级 fatal）", async () => {
    const h = makeHarness();
    h.threadService.closeStaleThreads.mockRejectedValue(
      new Error("connection lost"),
    );
    const service = h.makeService(true);
    Object.defineProperty(service, "logger", {
      value: { warn: h.warn, debug: h.debug },
    });

    await expect(service.handleCloseStaleThreads()).resolves.toBeUndefined();
    expect(h.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'CRON-GUARD: cron "employee.closeStaleThreads" failed',
      ),
    );
  });

  // ── R288：每 tick 一次 outcome 计数（label=outcome）────────────────
  it("counter: 非 leader 跳过记 leader_skipped=1 且零 DB 调用", async () => {
    const h = makeHarness();
    const service = h.makeService(false);
    await service.handleCloseStaleThreads();
    expect(sweepCount("leader_skipped")).toBe(1);
    expect(h.threadService.closeStaleThreads).not.toHaveBeenCalled();
  });

  it("counter: 0 行记 no_candidate=1（只加一次）", async () => {
    const h = makeHarness();
    await h.makeService(true).handleCloseStaleThreads();
    expect(sweepCount("no_candidate")).toBe(1);
    expect(sweepCount("closed")).toBe(0);
    expect(h.threadService.closeStaleThreads).toHaveBeenCalledTimes(1);
  });

  it("counter: 关闭 N 行仍只记 closed=1（不是每行 +1）", async () => {
    const h = makeHarness();
    h.threadService.closeStaleThreads.mockResolvedValue(5);
    await h.makeService(true).handleCloseStaleThreads();
    expect(sweepCount("closed")).toBe(1);
    expect(sweepCount("no_candidate")).toBe(0);
  });

  it("counter: DB 异常记 error=1，原有 CRON-GUARD warn 语义不丢", async () => {
    const h = makeHarness();
    h.threadService.closeStaleThreads.mockRejectedValue(new Error("lost"));
    const service = h.makeService(true);
    Object.defineProperty(service, "logger", {
      value: { warn: h.warn, debug: h.debug },
    });
    await expect(service.handleCloseStaleThreads()).resolves.toBeUndefined();
    expect(sweepCount("error")).toBe(1);
    expect(h.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'CRON-GUARD: cron "employee.closeStaleThreads" failed',
      ),
    );
  });
});
