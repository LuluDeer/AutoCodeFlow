import { ServiceUnavailableException } from "@nestjs/common";

import { EmployeeDeskService } from "../../employee-desk.service";

function makeDeskService(): EmployeeDeskService {
  return new EmployeeDeskService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
}

describe("EmployeeDeskService 配额锁", () => {
  it("Redis 路径：按排序后的 lower-case key 逐个获取并全部释放", async () => {
    const locks: Array<{ key: string; release: jest.Mock }> = [];
    const redisLock = {
      acquireLock: jest.fn(async (key: string) => {
        const lock = {
          key,
          release: jest.fn(async () => true),
        };
        locks.push(lock);
        return lock;
      }),
    };
    const service = makeDeskService();
    (service as any).redisLock = redisLock;

    const employeeId = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
    const nodeId = "BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB";
    const handle = await (service as any).acquireQuotaLocks(
      7,
      employeeId,
      nodeId,
    );
    expect(redisLock.acquireLock.mock.calls.map((call) => call[0])).toEqual([
      `employee-quota:employee:${employeeId.toLowerCase()}`,
      `employee-quota:grant:${employeeId.toLowerCase()}:7`,
      `employee-quota:node:${nodeId.toLowerCase()}`,
      "employee-quota:user:7",
    ]);
    await handle.release();
    for (const lock of locks) expect(lock.release).toHaveBeenCalledTimes(1);
  });

  it("Redis 异常：释放已获取的 Redis 锁并 fail-closed 503（双并发均不放行）", async () => {
    const releases: jest.Mock[] = [];
    const redisLock = {
      acquireLock: jest
        .fn()
        .mockImplementationOnce(async (key: string) => {
          const release = jest.fn(async () => true);
          releases.push(release);
          return { key, release };
        })
        .mockRejectedValue(new Error("redis down")),
    };
    const service = makeDeskService();
    (service as any).redisLock = redisLock;

    const employeeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const results = await Promise.allSettled([
      (service as any).acquireQuotaLocks(8, employeeId, null),
      (service as any).acquireQuotaLocks(9, employeeId, null),
    ]);
    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({
          errorCode: "DEPENDENCY_UNAVAILABLE",
        });
      }
    }
    expect(releases).toHaveLength(1);
    expect(releases[0]).toHaveBeenCalledTimes(1);
  });

  it("Redis 锁等待超时（30s）：释放已获取的 Redis 锁并 fail-closed 503", async () => {
    const release = jest.fn(async () => true);
    const service = makeDeskService();
    (service as any).redisLock = {
      acquireLock: jest.fn(async (key: string) => ({ key, release })),
    };
    // 直接驱动第一个 key 超时分支，避免真实等待 30s
    (service as any).acquireRedisLockWithWait = jest
      .fn()
      .mockResolvedValueOnce({ key: "employee-quota:employee:a", release })
      .mockResolvedValueOnce(null);

    await expect(
      (service as any).acquireQuotaLocks(
        9,
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        null,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("未装配 RedisLockService（直构单测夹具）：保持进程级单通道语义", async () => {
    const service = makeDeskService();
    const handle = await (service as any).acquireQuotaLocks(
      10,
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      null,
    );
    await expect(handle.release()).resolves.toBeUndefined();
  });
});
