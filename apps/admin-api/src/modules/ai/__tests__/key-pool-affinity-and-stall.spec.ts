/**
 * 多 Key 池缓存保活亲和（Affinity）+ 块间空闲看门狗（Idle-Stall Watchdog）+
 * EWMA TTFT/TPS 响应速度评分（`fastest` 策略）单元测试。
 */
import { PassThrough } from "node:stream";
import { AiKeyPoolService } from "../ai-key-pool.service";
import type { AiProviderKeyState } from "../entities/ai-provider-key-state.entity";
import { fingerprintSecret } from "../ai-quota.util";
import { describeErrorKind } from "../ai-fallback";
import { isRetryableLlmError } from "../../agent/runtime/agent-llm-retry";
import {
  consumeOpenAiSseStream,
  isStreamStallError,
  StreamStallError,
} from "../ai-stream.util";
import {
  createStreamStallWatchdog,
  LLM_STREAM_IDLE_STALL_CODE,
} from "../stream-stall-watchdog.util";
import {
  DEFAULT_KEY_AFFINITY_MAX_ENTRIES,
  DEFAULT_KEY_AFFINITY_TTL_MS,
  KeyPoolAffinityStore,
  KeyResponsivenessTracker,
  scoreKeyResponsiveness,
} from "../key-pool-affinity.util";

const frame = (payload: unknown): string =>
  `data: ${JSON.stringify(payload)}\n\n`;

function makeStateRepo() {
  const rows: AiProviderKeyState[] = [];
  const match = (where: Record<string, unknown>) =>
    rows.filter((r) =>
      Object.entries(where).every(
        ([k, v]) => r[k as keyof AiProviderKeyState] === v,
      ),
    );
  return {
    rows,
    async find({ where }: { where: Record<string, unknown> }) {
      return match(where);
    },
    async findOneBy(where: Record<string, unknown>) {
      return match(where)[0] ?? null;
    },
    async insert(row: Partial<AiProviderKeyState>) {
      rows.push({
        id: `id-${rows.length}`,
        consecutiveFailures: 0,
        totalCalls: "0",
        totalFailures: "0",
        cooldownUntil: null,
        lastFailureAt: null,
        lastSuccessAt: null,
        status: "ok",
        weight: 1,
        label: null,
        lastErrorKind: null,
        cooldownReason: null,
        ...row,
      } as AiProviderKeyState);
    },
    create(row: Partial<AiProviderKeyState>) {
      return {
        id: `id-${rows.length}`,
        consecutiveFailures: 0,
        totalCalls: "0",
        totalFailures: "0",
        cooldownUntil: null,
        lastFailureAt: null,
        lastSuccessAt: null,
        status: "ok",
        weight: 1,
        label: null,
        lastErrorKind: null,
        cooldownReason: null,
        ...row,
      } as AiProviderKeyState;
    },
    async save(row: AiProviderKeyState) {
      const i = rows.findIndex((r) => r.id === row.id);
      if (i >= 0) rows[i] = { ...rows[i], ...row };
      else rows.push(row);
      return row;
    },
    async remove(row: AiProviderKeyState) {
      const i = rows.findIndex((r) => r.id === row.id);
      if (i >= 0) rows.splice(i, 1);
    },
  };
}

function makeKeyPoolService(store: Record<string, string> = {}) {
  const stateRepo = makeStateRepo();
  const systemConfig = {
    findOne: jest.fn(async (key: string) =>
      key in store ? { value: store[key] } : null,
    ),
    upsert: jest.fn(async (dto: { key: string; value: string }) => {
      store[dto.key] = dto.value;
    }),
  };
  const config = { get: jest.fn() };
  const service = new AiKeyPoolService(
    stateRepo as never,
    systemConfig as never,
    config as never,
  );
  return { service, stateRepo, systemConfig };
}

describe("createStreamStallWatchdog — 块间空闲看门狗", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("首字节前静默超时 → 触发 StreamStallError(receivedFirstByte=false) 并中止联动 signal", () => {
    const onStall = jest.fn();
    const watchdog = createStreamStallWatchdog({
      idleTimeoutMs: 500,
      onStall,
    });

    jest.advanceTimersByTime(499);
    expect(watchdog.stalled).toBe(false);
    expect(watchdog.signal.aborted).toBe(false);

    jest.advanceTimersByTime(1);
    expect(watchdog.stalled).toBe(true);
    expect(watchdog.signal.aborted).toBe(true);
    expect(onStall).toHaveBeenCalledTimes(1);

    const err = watchdog.stallError;
    expect(err).toBeInstanceOf(StreamStallError);
    expect(err?.code).toBe(LLM_STREAM_IDLE_STALL_CODE);
    expect(err?.receivedFirstByte).toBe(false);
    expect(err?.idleMs).toBeGreaterThanOrEqual(500);
    expect(watchdog.signal.reason).toBe(err);
    // 可被上层备选链识别为首块前可重试故障且具备稳定错误归类标签
    expect(describeErrorKind(err)).toBe(LLM_STREAM_IDLE_STALL_CODE);
    expect(isRetryableLlmError(err)).toBe(true);
  });

  it("持续 touch() 重置计时器，长流不误杀；中断后静默才触发 receivedFirstByte=true", () => {
    const onStall = jest.fn();
    const watchdog = createStreamStallWatchdog({
      idleTimeoutMs: 500,
      onStall,
    });

    // 连续 4 次心跳，总耗时 1600ms > 500ms，始终健康
    for (let i = 0; i < 4; i++) {
      jest.advanceTimersByTime(400);
      watchdog.touch();
      expect(watchdog.stalled).toBe(false);
    }
    expect(watchdog.receivedFirstByte).toBe(true);

    // 此后停止发送，超过 500ms 后触发 stall
    jest.advanceTimersByTime(500);
    expect(watchdog.stalled).toBe(true);
    expect(watchdog.stallError?.receivedFirstByte).toBe(true);
    expect(onStall).toHaveBeenCalledTimes(1);
  });

  it("外部 signal 主动中止 → 透传中止且不触发 onStall；dispose() 后不再触发", () => {
    const external = new AbortController();
    const onStall = jest.fn();
    const watchdog = createStreamStallWatchdog({
      idleTimeoutMs: 300,
      signal: external.signal,
      onStall,
    });

    external.abort("user-cancelled");
    expect(watchdog.signal.aborted).toBe(true);
    expect(watchdog.signal.reason).toBe("user-cancelled");
    expect(watchdog.stalled).toBe(false);

    jest.advanceTimersByTime(1_000);
    expect(onStall).not.toHaveBeenCalled();

    // dispose 幂等且清除定时器
    const onStall2 = jest.fn();
    const w2 = createStreamStallWatchdog({
      idleTimeoutMs: 200,
      onStall: onStall2,
    });
    w2.dispose();
    w2.touch(); // dispose 后 touch 不应重新装填计时器
    jest.advanceTimersByTime(1_000);
    expect(onStall2).not.toHaveBeenCalled();
    expect(w2.signal.aborted).toBe(false);
  });
});

describe("consumeOpenAiSseStream — streamIdleTimeoutMs 集成", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("块间间隔小于阈值时，总时长远超 streamIdleTimeoutMs 仍可完整收流", async () => {
    const stream = new PassThrough();
    const pending = consumeOpenAiSseStream(stream, {
      streamIdleTimeoutMs: 200,
    });

    jest.advanceTimersByTime(150);
    stream.write(
      frame({ choices: [{ delta: { reasoning_content: "思考1" } }] }),
    );
    jest.advanceTimersByTime(150);
    stream.write(frame({ choices: [{ delta: { content: "你好" } }] }));
    jest.advanceTimersByTime(150);
    stream.write(
      frame({
        choices: [{ delta: { content: "世界" }, finish_reason: "stop" }],
      }),
    );
    stream.end();

    const result = await pending;
    expect(result.reasoning).toBe("思考1");
    expect(result.content).toBe("你好世界");
    expect(result.finishReason).toBe("stop");
  });

  it("首块前僵死 → 抛出 StreamStallError(receivedFirstByte=false) 并销毁底层流", async () => {
    const stream = new PassThrough();
    const pending = consumeOpenAiSseStream(stream, {
      streamIdleTimeoutMs: 250,
    });

    jest.advanceTimersByTime(250);

    let caught: unknown;
    try {
      await pending;
    } catch (err) {
      caught = err;
    }
    expect(isStreamStallError(caught)).toBe(true);
    expect((caught as StreamStallError).code).toBe("LLM_STREAM_IDLE_STALL");
    expect((caught as StreamStallError).receivedFirstByte).toBe(false);
    expect((caught as StreamStallError).idleMs).toBeGreaterThanOrEqual(250);
    expect(stream.destroyed).toBe(true);
  });

  it("首块后中途僵死 → 抛出 StreamStallError(receivedFirstByte=true) 并销毁流", async () => {
    const stream = new PassThrough();
    const pending = consumeOpenAiSseStream(stream, {
      streamIdleTimeoutMs: 200,
    });

    stream.write(frame({ choices: [{ delta: { content: "前半段" } }] }));
    jest.advanceTimersByTime(200);

    await expect(pending).rejects.toMatchObject({
      name: "StreamStallError",
      code: "LLM_STREAM_IDLE_STALL",
      receivedFirstByte: true,
    });
    expect(stream.destroyed).toBe(true);
  });
});

describe("KeyPoolAffinityStore — 有界 LRU + TTL", () => {
  it("支持默认 5 分钟 TTL / 5,000 上限常量、TTL 过期与 LRU 驱逐", () => {
    expect(DEFAULT_KEY_AFFINITY_TTL_MS).toBe(5 * 60 * 1_000);
    expect(DEFAULT_KEY_AFFINITY_MAX_ENTRIES).toBe(5_000);

    let now = 1_000;
    const store = new KeyPoolAffinityStore({
      ttlMs: 1_000,
      turnTtlMs: 200,
      maxEntries: 2,
      now: () => now,
    });

    store.set("p1", "sess-a", "fp-1", { mode: "cache_auto" });
    store.set("p1", "sess-b", "fp-2", { mode: "session" });
    // 访问 sess-a 将其提升为 MRU，sess-b 成为 LRU
    expect(store.getFingerprint("p1", "sess-a")).toBe("fp-1");

    // 写入 sess-c 触发容量驱逐，应淘汰最久未用的 sess-b
    store.set("p1", "sess-c", "fp-3", { mode: "turn" });
    expect(store.size()).toBe(2);
    expect(store.getFingerprint("p1", "sess-b")).toBeNull();
    expect(store.getFingerprint("p1", "sess-a")).toBe("fp-1");
    expect(store.getFingerprint("p1", "sess-c")).toBe("fp-3");
    expect(store.stats().evictions).toBe(1);

    // turn 模式短窗口（200ms）先过期，cache_auto（1000ms）仍有效
    now += 250;
    expect(store.getFingerprint("p1", "sess-c")).toBeNull();
    expect(store.getFingerprint("p1", "sess-a")).toBe("fp-1");

    // 超过 1000ms 后 cache_auto 也过期
    now += 800;
    expect(store.getFingerprint("p1", "sess-a")).toBeNull();

    // mode='off' 不写入
    store.set("p1", "sess-off", "fp-9", { mode: "off" });
    expect(store.size()).toBe(0);
  });
});

describe("KeyResponsivenessTracker & scoreKeyResponsiveness", () => {
  it("综合 EWMA TTFT 与输出吞吐 TPS 评分：快 Key > 冷启动 > 慢 Key，且支持样本陈旧过期", () => {
    let now = 10_000;
    const tracker = new KeyResponsivenessTracker({
      alpha: 0.5,
      staleTtlMs: 60_000,
      now: () => now,
    });

    tracker.record("p1", "fp-fast", {
      ttftMs: 180,
      outputTokens: 200,
      generationDurationMs: 2_000, // 100 tok/s
    });
    tracker.record("p1", "fp-slow", {
      ttftMs: 3_500,
      tps: 12,
    });

    const fastScore = scoreKeyResponsiveness(
      tracker.getSnapshot("p1", "fp-fast"),
    );
    const coldScore = scoreKeyResponsiveness(
      tracker.getSnapshot("p1", "fp-cold"),
    );
    const slowScore = scoreKeyResponsiveness(
      tracker.getSnapshot("p1", "fp-slow"),
    );

    expect(fastScore).toBeGreaterThan(coldScore);
    expect(coldScore).toBeGreaterThan(slowScore);

    // EWMA 收敛检查（alpha=0.5）
    const updated = tracker.record("p1", "fp-fast", { ttftMs: 380, tps: 60 });
    expect(updated?.ewmaTtftMs).toBeCloseTo(280, 5);
    expect(updated?.ewmaTps).toBeCloseTo(80, 5);

    // 超过 staleTtlMs 后回到冷启动状态
    now += 61_000;
    expect(tracker.getSnapshot("p1", "fp-fast")).toBeNull();
  });
});

describe("AiKeyPoolService — 缓存保活亲和 + fastest 策略", () => {
  it("stickyKey 默认启用 cache_auto：连续轮次在 round_robin 下保持命中同一热 Key", async () => {
    const { service } = makeKeyPoolService();
    await service.saveKeys("p1", ["sk-k1", "sk-k2", "sk-k3"]);

    const usedA: string[] = [];
    for (let i = 0; i < 4; i++) {
      await service.invokeWithKeys(
        "p1",
        async (key) => {
          usedA.push(key ?? "");
          return "ok";
        },
        { strategy: "round_robin", stickyKey: "session-digital-emp-1" },
      );
    }
    expect(new Set(usedA).size).toBe(1);
    expect(service.getPinnedKeyFingerprint("p1", "session-digital-emp-1")).toBe(
      fingerprintSecret(usedA[0]),
    );

    // affinityMode='off' 时不走亲和，恢复正常 round_robin 轮换
    const unpinned: string[] = [];
    for (let i = 0; i < 3; i++) {
      await service.invokeWithKeys(
        "p1",
        async (key) => {
          unpinned.push(key ?? "");
          return "ok";
        },
        {
          strategy: "round_robin",
          stickyKey: "session-digital-emp-1",
          affinityMode: "off",
        },
      );
    }
    expect(new Set(unpinned).size).toBe(3);
  });

  it("cache_auto / session：热 Key 遇 429 时无缝切到下一把健康 Key 并自动重钉", async () => {
    const { service } = makeKeyPoolService();
    await service.saveKeys("p1", ["sk-warm", "sk-backup"]);

    // 第 1 轮绑定 sk-warm
    const firstKey = await service.invokeWithKeys("p1", async (key) => key, {
      stickyKey: "sess-failover",
      affinityMode: "session",
    });
    expect(firstKey).toBe("sk-warm");

    // 第 2 轮热 Key 触发 429 → 切到 sk-backup 并重钉
    const attempts: string[] = [];
    const secondKey = await service.invokeWithKeys(
      "p1",
      async (key) => {
        attempts.push(key ?? "");
        if (key === "sk-warm") {
          throw { response: { status: 429 } };
        }
        return key;
      },
      { stickyKey: "sess-failover", affinityMode: "session" },
    );
    expect(attempts).toEqual(["sk-warm", "sk-backup"]);
    expect(secondKey).toBe("sk-backup");
    expect(service.getPinnedKeyFingerprint("p1", "sess-failover")).toBe(
      fingerprintSecret("sk-backup"),
    );

    // 第 3 轮直接命中重钉后的 sk-backup
    const thirdKey = await service.invokeWithKeys("p1", async (key) => key, {
      stickyKey: "sess-failover",
      affinityMode: "session",
    });
    expect(thirdKey).toBe("sk-backup");
  });

  it("strict 亲和模式：热 Key 失败或处于冷却时 fail-closed，绝不溢出到其他 Key", async () => {
    const { service } = makeKeyPoolService();
    await service.saveKeys("p1", ["sk-strict-a", "sk-strict-b"]);

    // 首次绑定到 sk-strict-a
    const pinned = await service.invokeWithKeys("p1", async (key) => key, {
      stickyKey: "sess-strict",
      affinityMode: "strict",
    });
    expect(pinned).toBe("sk-strict-a");

    // 热 Key 返回 429：必须直接上抛，不得调用 sk-strict-b
    const calledOn429: string[] = [];
    await expect(
      service.invokeWithKeys(
        "p1",
        async (key) => {
          calledOn429.push(key ?? "");
          throw { response: { status: 429 } };
        },
        { stickyKey: "sess-strict", affinityMode: "strict" },
      ),
    ).rejects.toEqual({ response: { status: 429 } });
    expect(calledOn429).toEqual(["sk-strict-a"]);

    // 随后热 Key 已处于 cooldown：再次 strict 调用直接 fail-closed，不触碰 sk-strict-b
    const calledWhileCooled: string[] = [];
    await expect(
      service.invokeWithKeys(
        "p1",
        async (key) => {
          calledWhileCooled.push(key ?? "");
          return key;
        },
        { stickyKey: "sess-strict", affinityMode: "strict" },
      ),
    ).rejects.toThrow(/严格亲和/);
    expect(calledWhileCooled).toEqual([]);
  });

  it("fastest 策略：按 TTFT/TPS 评分优先选择最快 Key，并自动记录成功调用延迟", async () => {
    const { service } = makeKeyPoolService();
    await service.saveKeys("p1", ["sk-slow", "sk-fast", "sk-mid"]);

    const fpSlow = fingerprintSecret("sk-slow");
    const fpFast = fingerprintSecret("sk-fast");
    const fpMid = fingerprintSecret("sk-mid");

    service.recordKeyResponsiveness("p1", fpSlow, { ttftMs: 2_800, tps: 15 });
    service.recordKeyResponsiveness("p1", fpMid, { ttftMs: 900, tps: 45 });
    service.recordKeyResponsiveness("p1", fpFast, { ttftMs: 140, tps: 130 });

    const picked: string[] = [];
    for (let i = 0; i < 3; i++) {
      await service.invokeWithKeys(
        "p1",
        async (key) => {
          picked.push(key ?? "");
          return "ok";
        },
        { strategy: "fastest" },
      );
    }
    expect(picked).toEqual(["sk-fast", "sk-fast", "sk-fast"]);
    expect(
      service.getKeyResponsiveness("p1", fpFast)?.ewmaLatencyMs,
    ).toBeGreaterThan(0);

    // 若 sk-fast 触发 429 冷却，自动回落到第二快的 sk-mid（而不是最慢的 sk-slow）
    const failoverAttempts: string[] = [];
    const winner = await service.invokeWithKeys(
      "p1",
      async (key) => {
        failoverAttempts.push(key ?? "");
        if (key === "sk-fast") throw { response: { status: 429 } };
        return key;
      },
      { strategy: "fastest" },
    );
    expect(failoverAttempts).toEqual(["sk-fast", "sk-mid"]);
    expect(winner).toBe("sk-mid");
  });
});
