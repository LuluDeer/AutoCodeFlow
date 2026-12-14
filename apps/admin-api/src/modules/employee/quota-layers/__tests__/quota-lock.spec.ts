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

  it("Redis 获取失败：释放已获取的 Redis 锁并回退到进程级单通道", async () => {
    const releases: jest.Mock[] = [];
    const redisLock = {
      acquireLock: jest
        .fn()
        .mockImplementationOnce(async (key: string) => {
          const release = jest.fn(async () => true);
          releases.push(release);
          return { key, release };
        })
        .mockRejectedValueOnce(new Error("redis down")),
    };
    const service = makeDeskService();
    (service as any).redisLock = redisLock;

    const handle = await (service as any).acquireQuotaLocks(
      8,
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      null,
    );
    expect(releases).toHaveLength(1);
    expect(releases[0]).toHaveBeenCalledTimes(1);
    await expect(handle.release()).resolves.toBeUndefined();
  });
});
