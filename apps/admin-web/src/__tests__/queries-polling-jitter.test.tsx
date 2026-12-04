// @vitest-environment jsdom
/**
 * R7（web-runtime-round2，P2）：30s 轮询锁定相位（lockstep）→ 确定性抖动工厂。
 *
 * 缺陷：Dashboard 一次挂载 6 路 30s 轮询，全部在 mount 那一刻起跳，之后相位
 * 永久对齐——SSE 断流态每 30s 在同一 50ms 窗口打出 6 发，多标签页 ×N。
 *
 * 本套件覆盖任务书 a) 与「抖动后不得再回到固定值」的结构守卫：
 *  a) `jittered(30000,'x')` ∈ [24000,36000]，两次调用相同，不同 key 不同相位；
 *  b) 相位表（Dashboard 6 路）锁定为具体毫秒值——确定性回归；且 6 路摊开窗口
 *     ≥ 4000ms（审计目标「分散到 ≥4s 窗口」）；
 *  c) `sseFallbackRefetchInterval` 的兜底值同样走工厂（含按各自 queryKey 散相）；
 *  d) 实地跑一次 hook：轮询在 **jittered 值**触发（< 30s），不是固定 30s；
 *  e) 源级守卫：`queries.ts` 里不再有 `refetchInterval: 30_000`。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, act } from '@testing-library/react';
import {
  jittered,
  queryKeys,
  sseFallbackRefetchInterval,
  useMetricsTrend,
  POLLING_JITTER_RATIO,
} from '../api/queries';
import { metricsApi } from '../api/metrics';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../api/metrics', () => ({
  metricsApi: { getDailyTrend: vi.fn() },
}));

const mockedMetrics = vi.mocked(metricsApi, true);

const IN_RANGE = (v: number) => v >= 24_000 && v <= 36_000;

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('R7 a) jittered 范围 / 确定性 / 异相', () => {
  it('jittered(30000, "x") ∈ [24000, 36000]', () => {
    const v = jittered(30_000, 'x');
    expect(v, `实际 ${v}`).toBeGreaterThanOrEqual(24_000);
    expect(v).toBeLessThanOrEqual(36_000);
  });

  it('同一 key 两次调用完全相同（确定性，不含 Math.random）', () => {
    expect(jittered(30_000, 'x')).toBe(jittered(30_000, 'x'));
    expect(jittered(30_000, ['metrics', 'summary'])).toBe(jittered(30_000, ['metrics', 'summary']));
    // 数组 key 与它的 JSON 字符串写法等价（同一份材料，不是两条规则）
    expect(jittered(30_000, ['metrics', 'summary'])).toBe(
      jittered(30_000, JSON.stringify(['metrics', 'summary'])),
    );
  });

  it('不同 key 相位不同（数组 key / 字符串 key 都成立）', () => {
    expect(jittered(30_000, 'x')).not.toBe(jittered(30_000, 'y'));
    expect(jittered(30_000, queryKeys.metrics.summary())).not.toBe(
      jittered(30_000, queryKeys.metrics.summary('11111111-1111-1111-1111-111111111111')),
    );
    expect(jittered(30_000, queryKeys.executors.detail('e1'))).not.toBe(
      jittered(30_000, queryKeys.executors.detail('e2')),
    );
  });

  it('全部采样都落在 ±20% 内（200 个 key，含短 key 与相邻 key）', () => {
    const span = 30_000 * POLLING_JITTER_RATIO;
    for (let i = 0; i < 200; i++) {
      const v = jittered(30_000, ['probe', i]);
      expect(v).toBeGreaterThanOrEqual(30_000 - span);
      expect(v).toBeLessThanOrEqual(30_000 + span);
      expect(Number.isInteger(v), '必须是整毫秒（避免浮点相位漂移）').toBe(true);
    }
  });

  it('抖动比例可复用到其它基准（60s 轮询同样 ±20%，不是写死 6000）', () => {
    const v = jittered(60_000, ['tasks', 'stats', 't1']);
    expect(v).toBeGreaterThanOrEqual(48_000);
    expect(v).toBeLessThanOrEqual(72_000);
  });
});

describe('R7 b) Dashboard 相位表（确定性回归 + ≥4s 摊开窗口）', () => {
  /**
   * 锁定值＝当前实现（FNV-1a ×2 + fmix32，盐 `acf-jitter`）的确定输出。
   * 为什么要把具体毫秒钉死：抖动必须是**纯函数**，否则 TanStack 每次渲染重估
   * `refetchInterval` 都会重排周期；钉死后任何人改动散列/盐都会立刻红，
   * 从而被迫当作行为变更来评估（而不是悄悄改掉所有人的轮询相位）。
   */
  const dashboardPhases: Array<[string, number]> = [
    ['metrics.trend(7)', jittered(30_000, queryKeys.metrics.trend(7))],
    ['metrics.summary()', jittered(30_000, queryKeys.metrics.summary())],
    ['metrics.executorStats', jittered(30_000, queryKeys.metrics.executorStats)],
    ['metrics.recentFailures()', jittered(30_000, queryKeys.metrics.recentFailures())],
    ['metrics.scheduler', jittered(30_000, queryKeys.metrics.scheduler)],
    ['scheduler.stats', jittered(30_000, queryKeys.scheduler.stats)],
  ];

  it('数值表（改散列/盐即红）', () => {
    expect(dashboardPhases.map(([name, ms]) => [name, ms])).toEqual([
      ['metrics.trend(7)', 25_317],
      ['metrics.summary()', 29_981],
      ['metrics.executorStats', 30_286],
      ['metrics.recentFailures()', 30_789],
      ['metrics.scheduler', 31_087],
      ['scheduler.stats', 34_655],
    ]);
  });

  it('6 路摊开 ≥ 4s 窗口，且没有两个 key 落在同一毫秒', () => {
    const sorted = dashboardPhases.map(([, ms]) => ms).sort((a, b) => a - b);
    expect(sorted[sorted.length - 1] - sorted[0]).toBeGreaterThanOrEqual(4_000);
    expect(new Set(sorted).size).toBe(sorted.length);
  });
});

describe('R7 c) sseFallbackRefetchInterval 的 30s 兜底也走工厂', () => {
  it('未登记 key：兜底值在 [24000,36000] 且反复调用恒定（不再恒为 30_000）', () => {
    const factory = sseFallbackRefetchInterval('never/registered');
    const v = factory();
    expect(typeof v).toBe('number');
    expect(IN_RANGE(v as number)).toBe(true);
    expect(factory()).toBe(v);
    expect(factory()).toBe(v);
  });

  it('同一 sseKey 下按各自 queryKey 散相（否则 metrics 三路仍锁步）', () => {
    const summary = sseFallbackRefetchInterval('metrics/stream', queryKeys.metrics.summary())();
    const executors = sseFallbackRefetchInterval('metrics/stream', queryKeys.metrics.executorStats)();
    const scheduler = sseFallbackRefetchInterval('metrics/stream', queryKeys.metrics.scheduler)();
    expect(new Set([summary, executors, scheduler]).size).toBe(3);
    for (const v of [summary, executors, scheduler]) expect(IN_RANGE(v as number)).toBe(true);
  });
});

describe('R7 d) 实地轮询：在 jittered 值触发（不是固定 30s）', () => {
  it('useMetricsTrend 的第一次重取发生在 jittered(30000, trend(7)) 毫秒', async () => {
    vi.useFakeTimers();
    mockedMetrics.getDailyTrend.mockResolvedValue([] as never);
    const interval = jittered(30_000, queryKeys.metrics.trend(7));
    // 该值必须**小于** 30s，否则本用例无法区分「抖动」与「固定 30s」。
    expect(interval).toBeLessThan(30_000);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    renderHook(() => useMetricsTrend(7), { wrapper });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mockedMetrics.getDailyTrend).toHaveBeenCalledTimes(1);

    // 差 1ms：还没到
    await act(async () => {
      await vi.advanceTimersByTimeAsync(interval - 1);
    });
    expect(mockedMetrics.getDailyTrend).toHaveBeenCalledTimes(1);

    // 到点即取——固定 30_000 的旧实现此刻仍是 1 发
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mockedMetrics.getDailyTrend).toHaveBeenCalledTimes(2);
  });
});

describe('R7 e) 源级守卫：不再有固定 30s 轮询', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/api/queries.ts'), 'utf8');

  it('没有 `refetchInterval: 30_000`', () => {
    expect(src).not.toMatch(/refetchInterval:\s*30_000/);
  });

  it('jittered(30_000, …) 至少 7 处（审计 6 处 + SSE 兜底 1 处）', () => {
    const hits = src.match(/jittered\(30_000/g) ?? [];
    expect(hits.length).toBeGreaterThanOrEqual(7);
  });
});