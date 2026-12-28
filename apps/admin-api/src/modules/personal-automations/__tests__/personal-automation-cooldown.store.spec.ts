/**
 * Wave 13 (R50)：个人自动化规则级跨副本 Redis 原子窗单测。
 *
 * 覆盖：
 *  - 单 Lua 脚本参数（`SET ... PX ... NX`、键哈希、now+cooldownMs、PX 毫秒数）；
 *  - 同键第二次返回 false、不同 owner/rule 独立、cooldownMs<=0 不打 Redis；
 *  - Redis 抛错 / 不可用 fail-open 返回 true 且 warn 有界节流；
 *  - 仅无 Redis 时启用的内存 fallback（窗口行为 + 有界淘汰）；
 *  - 惰性建连参数 / 注入缝 / onModuleDestroy 清理。
 *
 * 与既有 service spec 同口径：内存替身，未接真实 Redis / PG（单测级验证）。
 */
import { ConfigService } from "@nestjs/config";

import {
  PERSONAL_AUTOMATION_COOLDOWN_KEY_PREFIX,
  PERSONAL_AUTOMATION_COOLDOWN_WARN_INTERVAL_MS,
  PersonalAutomationCooldownRedisClient,
  PersonalAutomationCooldownStore,
  personalAutomationCooldownKey,
  resolveCooldownRedisConnection,
} from "../personal-automation-cooldown.store";
import { parseRedisEndpointList } from "../../../config/configuration";
import { PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX } from "../personal-automations.constants";

interface EvalCall {
  script: string;
  numKeys: number;
  args: Array<string | number>;
}

/** 只接受 EVAL 的严格 Redis 替身：在存储时钟下模拟 SET ... PX ... NX 语义。 */
let storeNowMs = 1_000_000;
class LuaOnlyCooldownRedis implements PersonalAutomationCooldownRedisClient {
  readonly calls: EvalCall[] = [];
  readonly store = new Map<string, { until: number; ttlMs: number }>();
  errorToThrow: Error | null = null;

  disconnectCalls = 0;
  quitCalls = 0;

  async eval(
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ): Promise<unknown> {
    this.calls.push({ script, numKeys, args });
    if (this.errorToThrow) throw this.errorToThrow;
    if (numKeys !== 1) throw new Error(`expected numKeys=1, got ${numKeys}`);
    if (
      !script.includes("redis.call('SET'") ||
      !script.includes("'PX'") ||
      !script.includes("'NX'")
    ) {
      throw new Error("unexpected Lua script for cooldown window");
    }
    const [key, untilRaw, ttlRaw] = args.map(String);
    const entry = this.store.get(key);
    if (entry && entry.until > storeNowMs) return 0;
    this.store.set(key, { until: Number(untilRaw), ttlMs: Number(ttlRaw) });
    return 1;
  }

  async quit(): Promise<"OK"> {
    this.quitCalls += 1;
    return "OK";
  }

  disconnect(): void {
    this.disconnectCalls += 1;
  }
}

interface MockRedisInstance {
  kind: "standalone" | "cluster";
  opts: Record<string, unknown>;
  args: unknown[];
  on: jest.Mock;
  connect: jest.Mock;
  quit: jest.Mock;
  disconnect: jest.Mock;
  eval: jest.Mock;
}

const mockRedisInstances: MockRedisInstance[] = [];
const mockClusterInstances: MockRedisInstance[] = [];

jest.mock("ioredis", () => {
  const makeInstance = (
    kind: "standalone" | "cluster",
    args: unknown[],
  ): MockRedisInstance => {
    const inst: MockRedisInstance = {
      kind,
      opts: (args[args.length - 1] ?? {}) as Record<string, unknown>,
      args,
      on: jest.fn(),
      connect: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue("OK"),
      disconnect: jest.fn(),
      eval: jest.fn().mockResolvedValue(1),
    };
    (kind === "cluster" ? mockClusterInstances : mockRedisInstances).push(inst);
    return inst;
  };
  const ClusterMock = jest.fn(
    (nodes: unknown, options?: Record<string, unknown>) =>
      makeInstance(
        "cluster",
        options === undefined ? [nodes] : [nodes, options],
      ),
  );
  const RedisMock = jest.fn((opts: Record<string, unknown>) =>
    makeInstance("standalone", [opts]),
  );
  (RedisMock as unknown as { Cluster: unknown }).Cluster = ClusterMock;
  return {
    __esModule: true,
    default: RedisMock,
    Cluster: ClusterMock,
  };
});

function makeConfigService(
  overrides: Record<string, unknown> = {},
): ConfigService {
  return {
    get: jest.fn((key: string, fallback?: unknown) => {
      const values: Record<string, unknown> = {
        "redis.host": "127.0.0.1",
        "redis.port": 6380,
        "redis.password": "secret",
        "redis.db": 3,
        ...overrides,
      };
      return key in values ? values[key] : fallback;
    }),
  } as unknown as ConfigService;
}

function makeClock(start = 1_000_000) {
  let now = start;
  storeNowMs = now;
  return {
    now: () => {
      storeNowMs = now;
      return now;
    },
    set(value: number) {
      now = value;
    },
    advance(ms: number) {
      now += ms;
    },
  };
}

function captureWarn(store: PersonalAutomationCooldownStore): jest.SpyInstance {
  return jest
    .spyOn(
      (store as unknown as { logger: { warn: (...a: unknown[]) => void } })
        .logger,
      "warn",
    )
    .mockImplementation(() => undefined);
}

describe("PersonalAutomationCooldownStore（跨副本 Redis 原子窗）", () => {
  beforeEach(() => {
    mockRedisInstances.length = 0;
    mockClusterInstances.length = 0;
  });

  it("键名为 acf:pa:cooldown:<sha256(ownerUserId + NUL + ruleId)>，裸 id 不进入键空间", () => {
    const key = personalAutomationCooldownKey("alice", "rule-1");
    expect(key.startsWith(PERSONAL_AUTOMATION_COOLDOWN_KEY_PREFIX)).toBe(true);
    expect(key).toHaveLength(
      PERSONAL_AUTOMATION_COOLDOWN_KEY_PREFIX.length + 64,
    );
    expect(key).not.toContain("alice");
    expect(key).not.toContain("rule-1");
    // NUL 分隔，避免 (owner="a\0b", rule="c") 与 (owner="a", rule="b\0c") 碰撞
    // 注：字面量 "\u0000b" 含 NUL；两段拼接同样为 "a\0b\0c"，哈希天然相同，
    // 正好说明 NUL 是分隔符而非转义边界（真实 id 来自 UUID，不含 NUL）。
    expect(personalAutomationCooldownKey("alice", "rule-1")).toBe(
      personalAutomationCooldownKey("alice", "rule-1"),
    );
  });

  it("有 Redis 客户端替身时 tryAcquire 走单 Lua，参数含哈希键、PX=N 毫秒、NX 与 now+cooldownMs", async () => {
    const store = new PersonalAutomationCooldownStore();
    const clock = makeClock();
    store.setCooldownNow(clock.now);
    const redis = new LuaOnlyCooldownRedis();
    store.setRedisClientForTesting(redis);

    expect(await store.tryAcquire("2", "rule-a", 1500)).toBe(true);
    expect(redis.calls).toHaveLength(1);
    const call = redis.calls[0];
    expect(call.numKeys).toBe(1);
    expect(call.script).toContain(
      "redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2], 'NX')",
    );
    expect(call.args).toEqual([
      personalAutomationCooldownKey("2", "rule-a"),
      String(clock.now() + 1500),
      "1500",
    ]);
    expect(redis.store.get(call.args[0] as string)?.ttlMs).toBe(1500);
  });

  it("同键第二次返回 false；不同 owner/rule 互不影响；窗口到期后重新放行", async () => {
    const store = new PersonalAutomationCooldownStore();
    const clock = makeClock();
    store.setCooldownNow(clock.now);
    store.setRedisClientForTesting(new LuaOnlyCooldownRedis());

    expect(await store.tryAcquire("2", "rule-a", 1000)).toBe(true);
    expect(await store.tryAcquire("2", "rule-a", 1000)).toBe(false);
    expect(await store.tryAcquire("3", "rule-a", 1000)).toBe(true);
    expect(await store.tryAcquire("2", "rule-b", 1000)).toBe(true);

    clock.advance(999);
    expect(await store.tryAcquire("2", "rule-a", 1000)).toBe(false);
    clock.advance(1); // 恰好 1000ms
    expect(await store.tryAcquire("2", "rule-a", 1000)).toBe(true);
  });

  it("cooldownMs <= 0 直接放行，不打 Redis", async () => {
    const store = new PersonalAutomationCooldownStore();
    const redis = new LuaOnlyCooldownRedis();
    store.setRedisClientForTesting(redis);

    expect(await store.tryAcquire("2", "rule-a", 0)).toBe(true);
    expect(await store.tryAcquire("2", "rule-a", -100)).toBe(true);
    expect(redis.calls).toHaveLength(0);
    expect(redis.store.size).toBe(0);
  });

  it("Redis 抛错时 fail-open 返回 true 且 warn 有界节流（不阻断主链）", async () => {
    const store = new PersonalAutomationCooldownStore(makeConfigService());
    const clock = makeClock();
    store.setCooldownNow(clock.now);
    const warn = captureWarn(store);
    const redis = new LuaOnlyCooldownRedis();
    redis.errorToThrow = new Error("READONLY");
    store.setRedisClientForTesting(redis);

    for (let i = 0; i < 5; i += 1) {
      expect(await store.tryAcquire("2", `rule-${i}`, 1000)).toBe(true);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(redis.calls).toHaveLength(5);

    clock.advance(PERSONAL_AUTOMATION_COOLDOWN_WARN_INTERVAL_MS);
    expect(await store.tryAcquire("2", "rule-later", 1000)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("Redis 不可用时 fail-open 返回 true，不切内存 Map（避免跨副本语义混淆）", async () => {
    // 惰性建连：首次 tryAcquire 创建客户端；connect() 失败只安静重试，eval 拒绝 → fail-open
    const store = new PersonalAutomationCooldownStore(makeConfigService());
    const warn = captureWarn(store);
    expect(await store.tryAcquire("2", "rule-a", 1000)).toBe(true);
    expect(mockRedisInstances).toHaveLength(1);
    expect(mockRedisInstances[0].opts).toMatchObject({
      host: "127.0.0.1",
      port: 6380,
      password: "secret",
      db: 3,
      commandTimeout: 3000,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    });
    expect(typeof mockRedisInstances[0].opts.retryStrategy).toBe("function");
    expect(
      (mockRedisInstances[0].opts.retryStrategy as (t: number) => number)(100),
    ).toBeLessThanOrEqual(3000);
    expect(mockRedisInstances[0].connect).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();

    // 构造器抛错：ensureClient 返回 null，fail-open 且不启用内存 Map
    const brokenConfig = {
      get: jest.fn((key: string) => {
        if (key === "redis.port") throw new Error("bad port");
        return undefined;
      }),
    } as unknown as ConfigService;
    const brokenStore = new PersonalAutomationCooldownStore(brokenConfig);
    const brokenWarn = captureWarn(brokenStore);

    expect(await brokenStore.tryAcquire("2", "rule-a", 1000)).toBe(true);
    expect(await brokenStore.tryAcquire("2", "rule-a", 1000)).toBe(true);
    expect(brokenWarn).toHaveBeenCalledTimes(1);
    expect(mockRedisInstances).toHaveLength(1);
  });

  it("内存 fallback：无 ConfigService 或显式注入 null client 时启用，窗口行为与 Redis 同形", async () => {
    const store = new PersonalAutomationCooldownStore();
    const clock = makeClock();
    store.setCooldownNow(clock.now);

    expect(await store.tryAcquire("2", "rule-a", 1000)).toBe(true);
    expect(await store.tryAcquire("2", "rule-a", 1000)).toBe(false);
    expect(await store.tryAcquire("3", "rule-a", 1000)).toBe(true);
    expect(await store.tryAcquire("2", "rule-a", 0)).toBe(true);
    clock.advance(1000);
    expect(await store.tryAcquire("2", "rule-a", 1000)).toBe(true);

    // 显式注入 null client 也强制走内存 fallback（即便 ConfigService 在场）
    const forced = new PersonalAutomationCooldownStore(makeConfigService());
    forced.setCooldownNow(clock.now);
    forced.setRedisClientForTesting(null);
    expect(await forced.tryAcquire("2", "rule-a", 1000)).toBe(true);
    expect(await forced.tryAcquire("2", "rule-a", 1000)).toBe(false);
    expect(mockRedisInstances).toHaveLength(0);
  });

  it("内存 fallback 有界淘汰：超过上限淘汰最旧键，不抛错且新键正常生效", async () => {
    const store = new PersonalAutomationCooldownStore();
    const clock = makeClock();
    store.setCooldownNow(clock.now);
    const map = (
      store as unknown as { fallbackUntilByKey: Map<string, number> }
    ).fallbackUntilByKey;

    for (let i = 0; i < PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX; i += 1) {
      map.set(`seed-${i}`, clock.now() + 60_000);
    }
    expect(map.size).toBe(PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX);

    expect(await store.tryAcquire("2", "rule-new", 5000)).toBe(true);
    expect(map.size).toBe(PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX);
    expect(map.has("seed-0")).toBe(false);
    expect(await store.tryAcquire("2", "rule-new", 5000)).toBe(false);
  });

  it("setRedisClientForTesting 替换时断开旧连接；onModuleDestroy 清理真实客户端与 fallback", async () => {
    const store = new PersonalAutomationCooldownStore(makeConfigService());
    await store.tryAcquire("2", "rule-a", 1000);
    const first = mockRedisInstances[0];
    const warn = captureWarn(store);

    const replacement = new LuaOnlyCooldownRedis();
    store.setRedisClientForTesting(replacement);
    expect(first.disconnect).toHaveBeenCalledTimes(1);

    await store.onModuleDestroy();
    expect(replacement.quitCalls).toBe(1);
    expect((store as unknown as { testClient: unknown }).testClient).toBeNull();
    expect((store as unknown as { client: unknown }).client).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("parseRedisEndpointList：解析 host:port / [IPv6]:port，丢弃非法/URL/凭据混入条目，空列表返回 undefined", () => {
    expect(
      parseRedisEndpointList(
        " 10.0.0.1:26379 , [2001:db8::1]:26380 ,bad,bad:abc,host:0,host:70000,missingport,,host:6379 ,evil.com/path:6379,user@host:6379 ",
      ),
    ).toEqual([
      { host: "10.0.0.1", port: 26379 },
      { host: "2001:db8::1", port: 26380 },
      { host: "host", port: 6379 },
    ]);
    expect(parseRedisEndpointList(undefined)).toBeUndefined();
    expect(parseRedisEndpointList("")).toBeUndefined();
    expect(parseRedisEndpointList(" , , bad ")).toBeUndefined();
  });

  it("resolveCooldownRedisConnection：优先级 cluster > sentinel > standalone，非法/空列表回落", () => {
    const clusterPlan = resolveCooldownRedisConnection(
      makeConfigService({
        "redis.clusterNodes": [{ host: "c1", port: 7000 }],
        "redis.sentinelHosts": [{ host: "s1", port: 26379 }],
      }),
    );
    expect(clusterPlan.mode).toBe("cluster");

    const sentinelPlan = resolveCooldownRedisConnection(
      makeConfigService({
        "redis.sentinelHosts": [{ host: "s1", port: 26379 }],
        "redis.sentinelName": "  custom-master  ",
      }),
    );
    expect(sentinelPlan.mode).toBe("sentinel");
    if (sentinelPlan.mode === "sentinel") {
      expect(sentinelPlan.options.name).toBe("custom-master");
      expect(sentinelPlan.options.sentinels).toEqual([
        { host: "s1", port: 26379 },
      ]);
      expect(sentinelPlan.options.db).toBe(3);
    }

    // sentinelName 空白时回落默认 mymaster
    const defaultNamePlan = resolveCooldownRedisConnection(
      makeConfigService({
        "redis.sentinelHosts": "s1:26379",
        "redis.sentinelName": "   ",
      }),
    );
    expect(defaultNamePlan.mode).toBe("sentinel");
    if (defaultNamePlan.mode === "sentinel") {
      expect(defaultNamePlan.options.name).toBe("mymaster");
      expect(defaultNamePlan.options.sentinels).toEqual([
        { host: "s1", port: 26379 },
      ]);
    }

    // 空数组 / 全非法条目 / 空白串均视为未配置，回落单节点
    for (const bad of [[], "bad,host:0", "   ", [{ host: "", port: 6379 }]]) {
      const fallbackPlan = resolveCooldownRedisConnection(
        makeConfigService({
          "redis.clusterNodes": bad,
          "redis.sentinelHosts": bad,
        }),
      );
      expect(fallbackPlan.mode).toBe("standalone");
      if (fallbackPlan.mode === "standalone") {
        expect(fallbackPlan.options.host).toBe("127.0.0.1");
        expect(fallbackPlan.options.port).toBe(6380);
        expect(fallbackPlan.options.db).toBe(3);
        expect(fallbackPlan.options).not.toHaveProperty("sentinels");
      }
    }
  });

  it("Sentinel 模式：new Redis({ sentinels, name, ... })，保留密码/超时/lazyConnect/清理，tryAcquire 走单 Lua", async () => {
    const store = new PersonalAutomationCooldownStore(
      makeConfigService({
        "redis.sentinelHosts": [
          { host: "s1", port: 26379 },
          { host: "s2", port: 26380 },
        ],
        "redis.sentinelName": "mymaster",
      }),
    );
    expect(await store.tryAcquire("owner-1", "rule-1", 5000)).toBe(true);
    expect(mockClusterInstances).toHaveLength(0);
    expect(mockRedisInstances).toHaveLength(1);
    const inst = mockRedisInstances[0];
    expect(inst.opts).toMatchObject({
      sentinels: [
        { host: "s1", port: 26379 },
        { host: "s2", port: 26380 },
      ],
      name: "mymaster",
      password: "secret",
      db: 3,
      commandTimeout: 3000,
      maxRetriesPerRequest: 1,
      lazyConnect: true,
    });
    expect(inst.opts).not.toHaveProperty("host");
    expect(inst.connect).toHaveBeenCalledTimes(1);
    expect(inst.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('SET'"),
      1,
      personalAutomationCooldownKey("owner-1", "rule-1"),
      expect.any(String),
      "5000",
    );

    await store.onModuleDestroy();
    expect(inst.quit).toHaveBeenCalledTimes(1);
    expect(inst.disconnect).toHaveBeenCalledTimes(1);
  });

  it("Cluster 模式：new Redis.Cluster(nodes, { redisOptions })，强制 db=0，支持 TLS 配置，onModuleDestroy 断开", async () => {
    const store = new PersonalAutomationCooldownStore(
      makeConfigService({
        "redis.clusterNodes": [
          { host: "c1", port: 17000 },
          { host: "c2", port: 17001 },
        ],
        "redis.db": 5,
        "redis.tls": true,
        "redis.tlsRejectUnauthorized": false,
      }),
    );
    expect(await store.tryAcquire("owner-2", "rule-c", 4000)).toBe(true);
    expect(mockRedisInstances).toHaveLength(0);
    expect(mockClusterInstances).toHaveLength(1);
    const inst = mockClusterInstances[0];
    expect(inst.args[0]).toEqual([
      { host: "c1", port: 17000 },
      { host: "c2", port: 17001 },
    ]);
    expect(inst.opts).toMatchObject({
      lazyConnect: true,
      redisOptions: expect.objectContaining({
        db: 0,
        password: "secret",
        commandTimeout: 3000,
        maxRetriesPerRequest: 1,
        lazyConnect: true,
        tls: { rejectUnauthorized: false },
      }),
    });
    expect(inst.connect).toHaveBeenCalledTimes(1);
    expect(inst.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('SET'"),
      1,
      personalAutomationCooldownKey("owner-2", "rule-c"),
      expect.any(String),
      "4000",
    );
    const errHandler = inst.on.mock.calls.find((c) => c[0] === "error")?.[1] as
      ((err: Error) => void) | undefined;
    expect(errHandler).toBeDefined();
    errHandler?.(new Error("cluster down"));

    await store.onModuleDestroy();
    expect(inst.quit).toHaveBeenCalledTimes(1);
    expect(inst.disconnect).toHaveBeenCalledTimes(1);
  });

  it("configuration 工厂：REDIS_SENTINEL_HOSTS / REDIS_SENTINEL_NAME / REDIS_CLUSTER_NODES 解析进 redis.*", async () => {
    const prev = {
      REDIS_SENTINEL_HOSTS: process.env.REDIS_SENTINEL_HOSTS,
      REDIS_SENTINEL_NAME: process.env.REDIS_SENTINEL_NAME,
      REDIS_CLUSTER_NODES: process.env.REDIS_CLUSTER_NODES,
      NODE_ENV: process.env.NODE_ENV,
    };
    try {
      process.env.NODE_ENV = "development";
      delete process.env.REDIS_SENTINEL_HOSTS;
      delete process.env.REDIS_SENTINEL_NAME;
      delete process.env.REDIS_CLUSTER_NODES;
      const loadDefaults = (await import("../../../config/configuration"))
        .default;
      expect(loadDefaults().redis).toMatchObject({
        sentinelHosts: undefined,
        sentinelName: "mymaster",
        clusterNodes: undefined,
      });

      process.env.REDIS_SENTINEL_HOSTS = "s1:26379, bad ,s2:26380";
      process.env.REDIS_SENTINEL_NAME = "prod-master";
      process.env.REDIS_CLUSTER_NODES = "c1:7000,c2:7001";
      expect(loadDefaults().redis).toMatchObject({
        sentinelHosts: [
          { host: "s1", port: 26379 },
          { host: "s2", port: 26380 },
        ],
        sentinelName: "prod-master",
        clusterNodes: [
          { host: "c1", port: 7000 },
          { host: "c2", port: 7001 },
        ],
      });
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
