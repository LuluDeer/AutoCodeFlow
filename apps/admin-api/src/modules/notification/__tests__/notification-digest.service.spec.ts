/**
 * DEEP-AUDIT B·1.6: 失败通知聚合窗（digest）三态单测。
 *
 * 覆盖：
 * - 关闭（NOTIFICATION_FAILURE_DIGEST_MINUTES=0 / 非法值）→ bypass 直发；
 * - 聚合（窗内多条失败累计，flush 发一条汇总，含原因分布）；
 * - 升级（同窗 ≥ DIGEST_ESCALATION_THRESHOLD 条 → 紧急标题与措辞）；
 * - 边界：无 taskId bypass、Redis 记录失败 bypass（fail-open）、
 *   flush 后窗删除、flush 发送失败落 NOTIFICATION_FAILED 审计。
 *
 * Redis 用内存替身（DigestRedisClient 结构化注入，见服务内注释）。
 */
import RedisMock from "ioredis";
import { NotificationDigestService } from "../notification-digest.service";
import { NotificationService } from "../notification.service";
import { AuditService } from "../../audit/audit.service";
import { ConfigService } from "@nestjs/config";
import { Logger } from "@nestjs/common";
import {
  DIGEST_ESCALATION_THRESHOLD,
  DIGEST_KEY_PREFIX,
  DigestFailureRecord,
  DigestRedisClient,
  DigestWindowState,
} from "../notification-digest.service";

/**
 * R31-A3: 惰性建连面（ensureClient）的真实路径需要「ioredis 构造器」可观测。
 * 只替换模块出口，不改服务代码——测试可直接断言构造参数、connect() 调用、
 * error 监听与 quit/disconnect 收尾。
 */
interface MockRedisInstance {
  opts: Record<string, unknown>;
  on: jest.Mock;
  connect: jest.Mock;
  quit: jest.Mock;
  disconnect: jest.Mock;
  hgetall: jest.Mock;
  del: jest.Mock;
}
const mockRedisInstances: MockRedisInstance[] = [];

jest.mock("ioredis", () => {
  const RedisMock = jest.fn((opts: Record<string, unknown>) => {
    const inst: MockRedisInstance = {
      opts,
      on: jest.fn(),
      connect: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue("OK"),
      disconnect: jest.fn(),
      hgetall: jest.fn().mockResolvedValue({}),
      del: jest.fn().mockResolvedValue(0),
    };
    mockRedisInstances.push(inst);
    return inst;
  });
  return { __esModule: true, default: RedisMock };
});

const redisCtor = RedisMock as unknown as jest.Mock;

/** DigestRedisClient 的内存实现（hash 语义 + 计数器）。 */
class FakeRedis implements DigestRedisClient {
  store = new Map<string, Map<string, string>>();
  ttlSeconds = new Map<string, number>();
  hsetnxCalls = 0;
  evalCalls = 0;
  recordEvalCalls = 0;
  takeEvalCalls = 0;

  private field(key: string): Map<string, string> {
    let f = this.store.get(key);
    if (!f) {
      f = new Map();
      this.store.set(key, f);
    }
    return f;
  }

  async hsetnx(key: string, field: string, value: string): Promise<number> {
    this.hsetnxCalls += 1;
    const f = this.field(key);
    if (f.has(field)) return 0;
    f.set(field, value);
    return 1;
  }
  async hincrby(key: string, field: string, inc: number): Promise<number> {
    const f = this.field(key);
    const next = (parseInt(f.get(field) ?? "0", 10) || 0) + inc;
    f.set(field, String(next));
    return next;
  }
  async hset(key: string, field: string, value: string): Promise<number> {
    this.field(key).set(field, value);
    return 1;
  }
  async hget(key: string, field: string): Promise<string | null> {
    return this.field(key).get(field) ?? null;
  }
  async expire(key: string, seconds: number): Promise<number> {
    this.ttlSeconds.set(key, seconds);
    return 1;
  }
  async hgetall(key: string): Promise<Record<string, string>> {
    const f = this.store.get(key);
    if (!f) return {};
    return Object.fromEntries(f);
  }
  async del(key: string): Promise<number> {
    this.ttlSeconds.delete(key);
    return this.store.delete(key) ? 1 : 0;
  }

  /**
   * R7/A-7: 与两段生产 Lua 同语义的内存执行器。record 脚本必须原子地完成
   * HSETNX/EXPIRE/HINCRBY/HSET 并返回 {opened,count}；take 脚本 HGETALL+DEL。
   */
  async eval(
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ): Promise<unknown> {
    this.evalCalls += 1;
    expect(numKeys).toBe(1);
    const key = String(args[0]);
    if (script.includes("HGETALL")) {
      this.takeEvalCalls += 1;
      const f = this.store.get(key);
      const flat: string[] = [];
      if (f) {
        for (const [k, v] of f) flat.push(k, v);
        this.store.delete(key);
      }
      this.ttlSeconds.delete(key);
      return flat;
    }
    if (script.includes("HSETNX")) {
      this.recordEvalCalls += 1;
      const [, now, ttl, reasonField, ctxJson, lastError, lastExecId] = args;
      const f = this.field(key);
      const opened = f.has("start") ? 0 : 1;
      if (opened === 1) {
        f.set("start", String(now));
        f.set("firstSeen", String(now));
      }
      f.set("lastSeen", String(now));
      this.ttlSeconds.set(key, Number(ttl));
      const count = (parseInt(f.get("count") ?? "0", 10) || 0) + 1;
      f.set("count", String(count));
      const reasonKey = String(reasonField);
      f.set(
        reasonKey,
        String((parseInt(f.get(reasonKey) ?? "0", 10) || 0) + 1),
      );
      f.set("ctx", String(ctxJson));
      f.set("lastError", String(lastError));
      f.set("lastExecutionId", String(lastExecId));
      return [opened, count];
    }
    throw new Error("unsupported Lua script in FakeRedis");
  }
}

/** A-7 时代命名保留：该替身现在同时执行 record 与 take 两段 Lua。 */
class FakeRedisWithEval extends FakeRedis {}

const rec = (
  overrides: Partial<DigestFailureRecord> = {},
): DigestFailureRecord => ({
  taskId: "t1",
  taskName: "nightly-etl",
  failureReason: "script_error",
  errorSummary: "script_error: boom",
  executionId: "e1",
  alarmEmail: "ops@example.com",
  alarmChannels: ["email"],
  runbook: null,
  applicationId: "app-1",
  ...overrides,
});

describe("NotificationDigestService (DEEP-AUDIT B·1.6)", () => {
  let redis: FakeRedis;
  let notificationService: { notifyFailureWithConfig: jest.Mock };
  let auditService: { log: jest.Mock };
  let digestMinutes: number | undefined;
  let service: NotificationDigestService;

  const makeService = () =>
    new NotificationDigestService(
      notificationService as unknown as NotificationService,
      {
        get: (key: string) =>
          key === "notification.failureDigestMinutes"
            ? digestMinutes
            : undefined,
      } as unknown as ConfigService,
      auditService as unknown as AuditService,
    );

  beforeEach(() => {
    redis = new FakeRedis();
    notificationService = {
      notifyFailureWithConfig: jest.fn().mockResolvedValue(undefined),
    };
    auditService = { log: jest.fn().mockResolvedValue(undefined) };
    digestMinutes = 10;
    service = makeService();
    service.setRedisClientForTesting(redis);
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  describe("关闭态（bypass 直发回退）", () => {
    it("window=0 → recordFailure returns bypass and touches no redis state", async () => {
      digestMinutes = 0;
      await expect(service.recordFailure(rec())).resolves.toBe("bypass");
      expect(redis.store.size).toBe(0);
      // 关闭态下通知仍由调用方（listener）逐条直发——digest 自身不发。
      expect(
        notificationService.notifyFailureWithConfig,
      ).not.toHaveBeenCalled();
    });

    it("non-numeric window config → treated as disabled", async () => {
      digestMinutes = undefined;
      await expect(service.recordFailure(rec())).resolves.toBe("bypass");
      expect(service.getDigestWindowMs()).toBe(0);
    });

    it("missing taskId → bypass (aggregation meaningless without a task key)", async () => {
      await expect(
        service.recordFailure(rec({ taskId: undefined })),
      ).resolves.toBe("bypass");
      expect(redis.store.size).toBe(0);
    });

    it("redis record failure → bypass (fail-open, caller falls back to direct send)", async () => {
      const failing = {
        eval: jest.fn().mockRejectedValue(new Error("redis down")),
      } as unknown as DigestRedisClient;
      service.setRedisClientForTesting(failing);
      await expect(service.recordFailure(rec())).resolves.toBe("bypass");
    });
  });

  describe("聚合态", () => {
    it("records accumulate in one window keyed by taskId with per-reason counters", async () => {
      await expect(service.recordFailure(rec())).resolves.toBe("aggregated");
      await expect(
        service.recordFailure(
          rec({ failureReason: "timeout", executionId: "e2" }),
        ),
      ).resolves.toBe("aggregated");
      await expect(
        service.recordFailure(
          rec({ failureReason: "script_error", executionId: "e3" }),
        ),
      ).resolves.toBe("aggregated");

      const raw = await redis.hgetall(`${DIGEST_KEY_PREFIX}t1`);
      expect(raw["count"]).toBe("3");
      expect(raw["r:script_error"]).toBe("2");
      expect(raw["r:timeout"]).toBe("1");
      // lastError/lastExecutionId 覆盖式更新为最新一条。
      expect(raw["lastExecutionId"]).toBe("e3");
    });

    it("flush sends exactly one summary via notifyFailureWithConfig with digest titleOverride", async () => {
      await service.recordFailure(rec());
      await service.recordFailure(
        rec({ failureReason: "timeout", executionId: "e2" }),
      );

      const state: DigestWindowState | null = await service.flush("t1");
      expect(state).not.toBeNull();
      expect(state!.count).toBe(2);
      expect(state!.taskName).toBe("nightly-etl");
      expect(state!.reasons).toEqual({ script_error: 1, timeout: 1 });
      expect(state!.ctx.alarmEmail).toBe("ops@example.com");
      expect(state!.ctx.alarmChannels).toEqual(["email"]);
      expect(state!.ctx.applicationId).toBe("app-1");

      expect(notificationService.notifyFailureWithConfig).toHaveBeenCalledTimes(
        1,
      );
      const [
        name,
        execId,
        summary,
        ai,
        email,
        channels,
        _wh,
        taskId,
        _runbook,
        appId,
        title,
      ] = notificationService.notifyFailureWithConfig.mock.calls[0];
      expect(name).toBe("nightly-etl");
      expect(execId).toBe("e2"); // 最近一次失败的执行
      expect(summary).toContain("窗口内共失败 2 次");
      expect(summary).toContain("script_error×1");
      expect(summary).toContain("timeout×1");
      expect(ai).toBe("");
      expect(email).toBe("ops@example.com");
      expect(channels).toEqual(["email"]);
      expect(taskId).toBe("t1");
      expect(appId).toBe("app-1");
      expect(title).toBe("任务失败汇总: nightly-etl");
    });

    it("window is deleted after flush (second flush is a no-op, no duplicate summary)", async () => {
      await service.recordFailure(rec());
      await service.flush("t1");
      await expect(service.flush("t1")).resolves.toBeNull();
      expect(notificationService.notifyFailureWithConfig).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  describe("升级态（≥阈值紧急措辞）", () => {
    it(`escalates title and body once count >= ${DIGEST_ESCALATION_THRESHOLD}`, async () => {
      for (let i = 0; i < DIGEST_ESCALATION_THRESHOLD; i += 1) {
        await service.recordFailure(rec({ executionId: `e${i}` }));
      }
      await service.flush("t1");

      expect(notificationService.notifyFailureWithConfig).toHaveBeenCalledTimes(
        1,
      );
      const [, , summary, , , , , , , , title] =
        notificationService.notifyFailureWithConfig.mock.calls[0];
      expect(title).toBe("【紧急】任务连续失败: nightly-etl");
      expect(summary).toContain("【紧急】");
      expect(summary).toContain(`失败已达 ${DIGEST_ESCALATION_THRESHOLD} 次`);
    });

    it("stays at normal wording below the threshold", async () => {
      for (let i = 0; i < DIGEST_ESCALATION_THRESHOLD - 1; i += 1) {
        await service.recordFailure(rec({ executionId: `e${i}` }));
      }
      await service.flush("t1");
      const [, , summary, , , , , , , , title] =
        notificationService.notifyFailureWithConfig.mock.calls[0];
      expect(title).toBe("任务失败汇总: nightly-etl");
      expect(summary).not.toContain("【紧急】");
    });
  });

  describe("flush 兜底与状态还原", () => {
    it("flush send failure → NOTIFICATION_FAILED audit (best-effort), no rethrow；审计自身失败 → warn 可见（巡查收口）", async () => {
      notificationService.notifyFailureWithConfig.mockRejectedValue(
        new Error("smtp down"),
      );
      await service.recordFailure(rec());
      // flush 本身不抛：发送失败被 sendDigest 内部吞掉并落审计，窗状态照常返回。
      await expect(service.flush("t1")).resolves.toEqual(
        expect.objectContaining({ taskId: "t1", count: 1 }),
      );
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "NOTIFICATION_FAILED",
          resource: "notification_digest",
          resourceId: "t1",
        }),
      );

      // 巡查·静默吞错收口：审计兜底自身失败时必须 warn（此前 bare catch
      // 完全静默——这批告警的唯一落痕也随之消失，双重丢失零痕迹）。
      const warnSpy = jest
        .spyOn((service as any).logger, "warn")
        .mockImplementation(() => undefined);
      auditService.log.mockRejectedValue(new Error("audit db down"));
      await service.recordFailure(rec());
      await expect(service.flush("t1")).resolves.toBeDefined();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("NOTIFICATION_FAILED 审计兜底写入失败"),
      );
      warnSpy.mockRestore();
    });

    it("parseWindowState: corrupted ctx falls back to taskId as taskName; r: fields become reason distribution", () => {
      const state = service.parseWindowState("t9", {
        count: "4",
        "r:timeout": "3",
        "r:boom": "x", // 非法计数被忽略
        ctx: "{not-json",
        lastError: "timeout: late",
        lastExecutionId: "e9",
      });
      expect(state.taskName).toBe("t9");
      expect(state.count).toBe(4);
      expect(state.reasons).toEqual({ timeout: 3 });
      expect(state.lastError).toBe("timeout: late");
      expect(state.lastExecutionId).toBe("e9");
    });
  });

  // ============================================================================
  // A-7 + R7: 聚合窗原子性。
  // ① flush 走 Lua 原子取窗（HGETALL+DEL 单脚本，ioredis EVAL 路径）；
  // ② record 走单 Lua 原子写窗（HSETNX+TTL+计数+上下文一次完成）——旧实现
  //    「hsetnx 落在删窗前、写入落在删窗后 → 无 start 孤儿窗」的竞态在 Lua
  //    原子单元内不可能发生；旧版本遗留的孤儿窗仍由 HSETNX 补 start 接管。
  // ============================================================================
  describe("A-7 原子取窗与孤儿窗接管", () => {
    let evalRedis: FakeRedisWithEval;
    let evalService: NotificationDigestService;

    beforeEach(() => {
      evalRedis = new FakeRedisWithEval();
      evalService = makeService();
      evalService.setRedisClientForTesting(evalRedis);
    });

    afterEach(async () => {
      await evalService.onModuleDestroy();
    });

    it("flush 走 EVAL 原子路径（不再两步 HGETALL+DEL），汇总照发、窗照删", async () => {
      await evalService.recordFailure(rec());
      const state = await evalService.flush("t1");
      // record 一次写窗 EVAL + flush 一次取窗 EVAL（两次不同的脚本）。
      expect(evalRedis.recordEvalCalls).toBe(1);
      expect(evalRedis.takeEvalCalls).toBe(1);
      expect(state).not.toBeNull();
      expect(state!.count).toBe(1);
      expect(notificationService.notifyFailureWithConfig).toHaveBeenCalledTimes(
        1,
      );
      // 窗已删：二次 flush 拿到空集 → null
      await expect(evalService.flush("t1")).resolves.toBeNull();
    });

    it("预置的孤儿存活窗（有 count/ctx、无 start）在下一次 record 时被接管", async () => {
      // 直接种一个「flush 删窗后写入重建」形态的孤儿窗
      await redis.hset(`${DIGEST_KEY_PREFIX}t1`, "count", "2");
      await redis.hset(
        `${DIGEST_KEY_PREFIX}t1`,
        "ctx",
        JSON.stringify({ taskName: "nightly-etl" }),
      );
      expect(await redis.hget(`${DIGEST_KEY_PREFIX}t1`, "start")).toBeNull();

      await expect(service.recordFailure(rec())).resolves.toBe("aggregated");
      // 接管：flush 定时器已挂
      expect(
        (service as unknown as { timers: Map<string, unknown> }).timers.has(
          "t1",
        ),
      ).toBe(true);

      // 到期 flush → 孤儿窗内容不丢
      const state = await service.flush("t1");
      expect(state).not.toBeNull();
      expect(state!.count).toBe(3);
    });

    it("正常存活窗（带 start）不重复挂 flush 定时器", async () => {
      await service.recordFailure(rec());
      await service.recordFailure(
        rec({ failureReason: "timeout", executionId: "e2" }),
      );
      const timers = (service as unknown as { timers: Map<string, unknown> })
        .timers;
      expect(timers.size).toBe(1);
      expect(timers.has("t1")).toBe(true);
      expect(await redis.hget(`${DIGEST_KEY_PREFIX}t1`, "start")).toBeDefined();
    });

    it("健康存活窗（带 start）→ 不重复挂 timer、不产生接管 warn", async () => {
      // 第一条正常开窗挂 timer
      await evalService.recordFailure(rec({ executionId: "e1" }));
      const timers = (
        evalService as unknown as { timers: Map<string, unknown> }
      ).timers;
      expect(timers.size).toBe(1);
      const firstTimer = timers.get("t1");

      // 第二条：HSETNX 返回 0（健康窗已存在）→ 不挂新 timer。
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      await expect(
        evalService.recordFailure(rec({ executionId: "e2" })),
      ).resolves.toBe("aggregated");
      const orphanWarns = warnSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((m) => m.includes("adopting flush duty"));
      warnSpy.mockRestore();

      // 未重建 timer（size 仍为 1、引用未变），且无接管 warn。
      expect(timers.size).toBe(1);
      expect(timers.get("t1")).toBe(firstTimer);
      expect(orphanWarns).toHaveLength(0);
      // 两次 record = 两次写窗 EVAL，没有额外命令往返。
      expect(evalRedis.recordEvalCalls).toBe(2);
    });
  });
});

// ============================================================================
// R31-A3: 生命周期与 fail-open 的**另一半**（此前完全未测的面）：
//  · ensureClient 惰性建连（ioredis 构造参数 / connect() / error 监听）；
//  · 建连失败 → 客户端缺席，record 回退 bypass、flush 返回 null（fail-open 第一层）；
//  · onModuleDestroy 的 quit / 清定时器表 / 丢弃替身（句柄不泄漏）；
//  · flush 的**取窗**失败（不是发送失败）→ null + NOTIFICATION_FAILED 审计；
//  · 窗到期由**定时器自己**触发 flush——这是聚合的唯一正常出口，此前只测了
//    手工调用 flush(taskId)，没钉「没人调用也会汇总」与「只汇总一次」。
// ============================================================================
describe("NotificationDigestService 生命周期与 fail-open（R31-A3）", () => {
  /** 窗口 = 10 分钟（默认值），定时器到期即汇总。 */
  const WINDOW_MINUTES = 10;

  let notificationService: { notifyFailureWithConfig: jest.Mock };
  let auditService: { log: jest.Mock };
  let redisConfig: Record<string, unknown>;

  const config = () =>
    ({
      get: (key: string) =>
        key === "notification.failureDigestMinutes"
          ? WINDOW_MINUTES
          : redisConfig[key],
    }) as unknown as ConfigService;

  const build = (audit?: { log: jest.Mock }) =>
    new NotificationDigestService(
      notificationService as unknown as NotificationService,
      config(),
      audit as unknown as AuditService,
    );

  const timersOf = (svc: NotificationDigestService) =>
    (svc as unknown as { timers: Map<string, unknown> }).timers;

  beforeEach(() => {
    mockRedisInstances.length = 0;
    redisCtor.mockClear();
    notificationService = {
      notifyFailureWithConfig: jest.fn().mockResolvedValue(undefined),
    };
    auditService = { log: jest.fn().mockResolvedValue(undefined) };
    redisConfig = {
      "redis.host": "redis-host",
      "redis.port": 6380,
      "redis.password": "pw",
      "redis.db": 3,
    };
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("惰性建连：首次用到才 new ioredis（host/port/password/db + lazyConnect + commandTimeout），注册 error 监听并 connect()；之后复用同一连接", async () => {
    const svc = build();

    await expect(svc.flush("t-live")).resolves.toBeNull();

    expect(mockRedisInstances).toHaveLength(1);
    const inst = mockRedisInstances[0];
    expect(inst.opts).toMatchObject({
      host: "redis-host",
      port: 6380,
      password: "pw",
      db: 3,
      lazyConnect: true,
      commandTimeout: 3000,
    });
    expect(inst.connect).toHaveBeenCalledTimes(1);
    expect(inst.on).toHaveBeenCalledWith("error", expect.any(Function));
    // 重连退避：线性 100ms 递增、上限 3s（安静重试，不惊动主链）
    const retry = inst.opts.retryStrategy as (times: number) => number;
    expect(retry(5)).toBe(500);
    expect(retry(100)).toBe(3000);

    // error 监听只记 warn（聚合是增强面，绝不因连接抖动打扰主链）
    const onError = inst.on.mock.calls[0][1] as (err: Error) => void;
    onError(new Error("conn reset"));
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      "digest redis error: conn reset",
    );

    // 第二次使用不重复构造（连接池复用）
    await expect(svc.flush("t-live-2")).resolves.toBeNull();
    expect(mockRedisInstances).toHaveLength(1);
    expect(inst.connect).toHaveBeenCalledTimes(1);

    await svc.onModuleDestroy();
  });

  it("建连构造失败（驱动/参数抛错）→ 客户端缺席：flush 返回 null、recordFailure 回退 bypass（fail-open 第一层）", async () => {
    redisCtor.mockImplementationOnce(() => {
      throw new Error("ECONNREFUSED 6379");
    });
    const svc = build();

    await expect(svc.flush("t1")).resolves.toBeNull();
    await expect(svc.recordFailure(rec())).resolves.toBe("bypass");

    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining("digest redis unavailable: ECONNREFUSED 6379"),
    );
    // 降级为逐条直发由调用方负责：digest 自身一条都不发
    expect(notificationService.notifyFailureWithConfig).not.toHaveBeenCalled();
  });

  it("onModuleDestroy：quit 惰性建连的存活连接（不留句柄拖住进程），二次调用幂等", async () => {
    const svc = build();
    await svc.flush("t-boot");
    const inst = mockRedisInstances[0];

    await svc.onModuleDestroy();
    expect(inst.quit).toHaveBeenCalledTimes(1);
    expect((svc as unknown as { client: unknown }).client).toBeNull();

    await expect(svc.onModuleDestroy()).resolves.toBeUndefined();
    expect(inst.quit).toHaveBeenCalledTimes(1);
  });

  it("setRedisClientForTesting 替换客户端时先断开旧连接；onModuleDestroy 清空定时器表与替身", async () => {
    const svc = build();
    await svc.flush("t-boot"); // 真实客户端先就位
    const inst = mockRedisInstances[0];

    svc.setRedisClientForTesting(new FakeRedis());
    expect(inst.disconnect).toHaveBeenCalledTimes(1);

    await svc.recordFailure(rec());
    expect(timersOf(svc).size).toBe(1);

    await svc.onModuleDestroy();
    expect(timersOf(svc).size).toBe(0);
    expect((svc as unknown as { testClient?: unknown }).testClient).toBeNull();
  });

  it("窗到期由定时器自己 flush（不依赖调用方）：只发一条汇总，定时器先摘表，窗不再重复发", async () => {
    const svc = build();
    svc.setRedisClientForTesting(new FakeRedis());

    jest.useFakeTimers();
    try {
      await svc.recordFailure(rec());
      expect(timersOf(svc).has("t1")).toBe(true);
      // 窗内不发：聚合的全部意义
      expect(
        notificationService.notifyFailureWithConfig,
      ).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(WINDOW_MINUTES * 60_000 + 1);

      expect(timersOf(svc).has("t1")).toBe(false);
      expect(notificationService.notifyFailureWithConfig).toHaveBeenCalledTimes(
        1,
      );
      const call = notificationService.notifyFailureWithConfig.mock.calls[0];
      expect(call[10]).toBe("任务失败汇总: nightly-etl");
      expect(call[2]).toContain("窗口内共失败 1 次");

      // 窗已原子取走：再等一个窗口不会复发
      await jest.advanceTimersByTimeAsync(WINDOW_MINUTES * 60_000 + 1);
      expect(notificationService.notifyFailureWithConfig).toHaveBeenCalledTimes(
        1,
      );
    } finally {
      jest.useRealTimers();
    }

    await svc.onModuleDestroy();
  });

  it("flush 取窗失败 → 返回 null + NOTIFICATION_FAILED 审计兜底（审计自身再失败也不外泄）", async () => {
    const broken = {
      hgetall: jest.fn().mockRejectedValue(new Error("redis gone")),
    } as unknown as DigestRedisClient;
    const svc = build(auditService);
    svc.setRedisClientForTesting(broken);

    await expect(svc.flush("t1")).resolves.toBeNull();

    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining("digest flush failed for task t1: redis gone"),
    );
    expect(auditService.log).toHaveBeenCalledWith({
      action: "NOTIFICATION_FAILED",
      resource: "notification_digest",
      resourceId: "t1",
      detail: { error: "redis gone" },
    });

    // 审计是 best-effort：它自己抛也不许冒泡
    auditService.log.mockRejectedValueOnce(new Error("audit down"));
    await expect(svc.flush("t1")).resolves.toBeNull();

    // 非 Error 抛出物同样收敛为字符串（String(err) 分支）
    const stringThrower = {
      hgetall: jest.fn().mockRejectedValue("plain-string-redis-error"),
    } as unknown as DigestRedisClient;
    svc.setRedisClientForTesting(stringThrower);
    await expect(svc.flush("t1")).resolves.toBeNull();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining("plain-string-redis-error"),
    );
  });

  it("审计服务缺席（@Optional）时 flush 失败只记 warn，不抛错", async () => {
    const broken = {
      hgetall: jest.fn().mockRejectedValue(new Error("redis gone")),
    } as unknown as DigestRedisClient;
    const svc = build(); // 未提供 AuditService
    svc.setRedisClientForTesting(broken);

    await expect(svc.flush("t1")).resolves.toBeNull();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining("digest flush failed for task t1"),
    );
  });
});
