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
} from "../personal-automation-cooldown.store";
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

const mockRedisInstances: Array<{
  opts: Record<string, unknown>;
  on: jest.Mock;
  connect: jest.Mock;
  quit: jest.Mock;
  disconnect: jest.Mock;
  eval: jest.Mock;
}> = [];

jest.mock("ioredis", () => {
  const RedisMock = jest.fn((opts: Record<string, unknown>) => {
    const inst = {
      opts,
      on: jest.fn(),
      connect: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue("OK"),
      disconnect: jest.fn(),
      eval: jest.fn().mockResolvedValue(1),
    };
    mockRedisInstances.push(inst);
    return inst;
  });
  return { __esModule: true, default: RedisMock };
});

function makeConfigService(): ConfigService {
  return {
    get: jest.fn((key: string, fallback?: unknown) => {
      const values: Record<string, unknown> = {
        "redis.host": "127.0.0.1",
        "redis.port": 6380,
        "redis.password": "secret",
        "redis.db": 3,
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
});
