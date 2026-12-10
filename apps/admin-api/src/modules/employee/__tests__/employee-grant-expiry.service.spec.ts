import { EmployeeGrantExpiryService } from "../employee-grant-expiry.service";

/**
 * EmployeeGrantExpiryService 单测（假 grantService / 假 leaderGate）。
 *
 * 覆盖：
 *  - 非 leader 跳过：零 DB 调用；
 *  - leader 执行：委托 expireOverdue 并 warn 数量；
 *  - 0 行不 warn（避免每 5 分钟刷日志）；
 *  - cron 体异常经 guardedCron 吞掉、不 reject（不触发进程级 fatal）；
 *  - 可注入时钟直接测 expireOverdueGrants。
 */
function makeHarness() {
  const grantService = {
    expireOverdue: jest.fn(async (_now?: Date) => [] as any[]),
  };
  const warn = jest.fn();
  const debug = jest.fn();
  return {
    grantService,
    warn,
    debug,
    makeService: (isLeader: boolean | null) =>
      new EmployeeGrantExpiryService(
        grantService as any,
        isLeader === null ? null : ({ isLeader } as any),
      ),
  };
}

describe("EmployeeGrantExpiryService（leader cron + guardedCron）", () => {
  it("非 leader：跳过，零 DB 查询", async () => {
    const h = makeHarness();
    const service = h.makeService(false);
    Object.defineProperty(service, "logger", {
      value: { warn: h.warn, debug: h.debug },
    });

    await service.handleExpireOverdueGrants();

    expect(h.grantService.expireOverdue).not.toHaveBeenCalled();
    expect(h.debug).toHaveBeenCalledWith(
      "employee grant expiry sweep skipped: not the cron leader",
    );
  });

  it("leader：调用 expireOverdue；失效 > 0 时 warn 数量", async () => {
    const h = makeHarness();
    h.grantService.expireOverdue.mockResolvedValue([
      { id: "g1" },
      { id: "g2" },
      { id: "g3" },
    ] as any);
    const service = h.makeService(true);
    Object.defineProperty(service, "logger", {
      value: { warn: h.warn, debug: h.debug },
    });

    await expect(service.handleExpireOverdueGrants()).resolves.toBeUndefined();

    expect(h.grantService.expireOverdue).toHaveBeenCalledTimes(1);
    expect(h.warn).toHaveBeenCalledWith(
      expect.stringContaining("3 active grant(s) → expired"),
    );
  });

  it("0 行：不 warn（debug 即可）", async () => {
    const h = makeHarness();
    const service = h.makeService(true);
    Object.defineProperty(service, "logger", {
      value: { warn: h.warn, debug: h.debug },
    });

    await service.handleExpireOverdueGrants();

    expect(h.warn).not.toHaveBeenCalled();
    expect(h.debug).toHaveBeenCalledWith(
      "Employee grant sweep: no overdue active grant",
    );
  });

  it("DB 异常：guardedCron 吞掉，cron 体不 reject（不触发进程级 fatal）", async () => {
    const h = makeHarness();
    h.grantService.expireOverdue.mockRejectedValue(
      new Error("connection lost"),
    );
    const service = h.makeService(true);
    Object.defineProperty(service, "logger", {
      value: { warn: h.warn, debug: h.debug },
    });

    await expect(service.handleExpireOverdueGrants()).resolves.toBeUndefined();
    expect(h.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'CRON-GUARD: cron "employee.expireOverdueGrants" failed',
      ),
    );
  });

  it("expireOverdueGrants：可注入固定时钟并透传", async () => {
    const h = makeHarness();
    const fixedNow = new Date("2026-12-10T00:00:00.000Z");
    h.grantService.expireOverdue.mockResolvedValue([] as any);

    const count = await h.makeService(true).expireOverdueGrants(fixedNow);

    expect(count).toBe(0);
    expect(h.grantService.expireOverdue).toHaveBeenCalledWith(fixedNow);
  });
});
