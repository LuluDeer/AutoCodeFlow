import { ConfigService } from "@nestjs/config";
import {
  AiProviderHealthService,
  type ProviderHealthRecord,
} from "../ai-provider-health";

jest.mock("ioredis", () => jest.fn(() => mockConnect()));

function makeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    on: jest.fn<void, ["error", (err: Error) => void]>(),
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    set: jest.fn<Promise<string>, [string, string, "EX", number]>(
      async (key, value) => {
        store.set(key, value);
        return "OK";
      },
    ),
    del: jest.fn(async (key: string) => Number(store.delete(key))),
    quit: jest.fn(async () => "OK"),
  };
}

let redis: ReturnType<typeof makeRedis>;
const mockConnect = jest.fn(() => redis);
const start = Date.parse("2026-01-01T00:00:00Z");
const key = "ai:provider-cooldown:p1";

function service(seconds: string = "60") {
  return new AiProviderHealthService(
    new ConfigService({ AI_FALLBACK_COOLDOWN_SECONDS: seconds }),
  );
}

describe("AiProviderHealthService", () => {
  beforeEach(() => {
    jest.spyOn(Date, "now").mockReturnValue(start);
    redis = makeRedis();
    mockConnect.mockReset().mockReturnValue(redis);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each<[string, number]>([
    ["invalid", 60],
    ["-1", 10],
    ["22.9", 22],
    ["601", 600],
  ])("配置 %s 时 Redis TTL 和冷却窗口均为 %i 秒", async (raw, ttl) => {
    const health = service(raw);
    await health.recordFailure("p1", "timeout");
    const until = start + ttl * 1000;
    const expected: ProviderHealthRecord = {
      consecutiveFailures: 1,
      cooldownUntilMs: until,
      lastErrorKind: "timeout",
      updatedAt: new Date(start).toISOString(),
    };
    expect(redis.set).toHaveBeenCalledWith(key, expect.any(String), "EX", ttl);
    expect(JSON.parse(redis.store.get(key) ?? "null")).toEqual(expected);
    expect(await health.isInCooldown("p1", until - 1)).toBe(true);
    expect(await health.isInCooldown("p1", until)).toBe(false);
  });

  it("跨实例累计失败并延长窗口，成功后清除共享记录及旧实例镜像", async () => {
    const first = service();
    const second = service();
    await first.recordFailure("p1", "timeout");
    expect(await second.cooledDownIds(["p1", "p2"])).toEqual(new Set(["p1"]));
    expect(await second.snapshot()).toEqual([]);

    jest.mocked(Date.now).mockReturnValue(start + 5000);
    await second.recordFailure("p1", "quota");
    expect(await second.snapshot()).toEqual([
      {
        providerId: "p1",
        inCooldown: true,
        cooldownUntil: "2026-01-01T00:01:05.000Z",
        lastErrorKind: "quota",
        consecutiveFailures: 2,
        updatedAt: "2026-01-01T00:00:05.000Z",
      },
    ]);
    jest.mocked(Date.now).mockReturnValue(start + 60_000);
    expect(await first.isInCooldown("p1")).toBe(true);
    await second.recordSuccess("p1");
    expect(redis.del).toHaveBeenCalledWith(key);
    expect(await second.snapshot()).toEqual([]);
    expect(await first.isInCooldown("p1")).toBe(false);
    expect(await first.snapshot()).toEqual([]);
  });

  it("Redis 无法初始化时隔离各实例的冷却，按 id 排序并保留过期历史", async () => {
    mockConnect.mockImplementation(() => {
      throw new Error("offline");
    });
    const health = service("10");
    await health.recordFailure("p2", "quota");
    jest.mocked(Date.now).mockReturnValue(start + 1000);
    await health.recordFailure("p1", "timeout");
    expect(await service().isInCooldown("p1")).toBe(false);
    jest.mocked(Date.now).mockReturnValue(start + 10_000);
    expect(await health.snapshot()).toMatchObject([
      { providerId: "p1", inCooldown: true },
      { providerId: "p2", inCooldown: false },
    ]);
    expect(await health.cooledDownIds(["p1", "p2"])).toEqual(new Set(["p1"]));
    await health.recordSuccess("p1");
    expect(await health.isInCooldown("p1")).toBe(false);
  });

  it("Redis 命令失败或缓存损坏时使用本地镜像，删除失败也不阻塞恢复", async () => {
    const health = service();
    const offline = new Error("offline");
    redis.set.mockRejectedValue(offline);
    await health.recordFailure("p1", "timeout");
    redis.store.set(key, "not-json");
    expect(await health.isInCooldown("p1")).toBe(true);
    redis.get.mockRejectedValue(offline);
    await health.recordFailure("p1", "quota");
    expect(await health.snapshot()).toMatchObject([{ consecutiveFailures: 2 }]);
    redis.del.mockRejectedValue(offline);
    await health.recordSuccess("p1");
    expect(await health.isInCooldown("p1")).toBe(false);
  });

  it("复用连接并只释放一次，即使 quit 失败", async () => {
    const health = service();
    await health.recordFailure("p1", "timeout");
    await health.recordSuccess("p1");
    expect(mockConnect).toHaveBeenCalledTimes(1);
    redis.quit.mockRejectedValueOnce(new Error("closed"));
    health.onModuleDestroy();
    health.onModuleDestroy();
    expect(redis.quit).toHaveBeenCalledTimes(1);
  });

  it("显式 ttlSecondsOverride（如手动熔断 1800s）写入 Redis 精确 EX 且常规失败不会缩短既有长冷却", async () => {
    const health = service("60");
    await health.recordFailure("p1", "manual_circuit_trip", 1800);

    expect(redis.set).toHaveBeenCalledWith(key, expect.any(String), "EX", 1800);
    expect(await health.isInCooldown("p1", start + 600_000)).toBe(true);
    expect(await health.isInCooldown("p1", start + 1_799_999)).toBe(true);
    expect(await health.isInCooldown("p1", start + 1_800_000)).toBe(false);

    // 10s 后发生普通失败（无 override，默认 60s），不得将 1800s 窗口缩回 70s
    jest.mocked(Date.now).mockReturnValue(start + 10_000);
    await health.recordFailure("p1", "timeout");
    expect(redis.set).toHaveBeenLastCalledWith(
      key,
      expect.any(String),
      "EX",
      1790,
    );
    expect(await health.isInCooldown("p1", start + 600_000)).toBe(true);
  });
});
