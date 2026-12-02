// @vitest-environment jsdom
/**
 * C2（Round 3 收口）：三个**轮询** hook 漏了 R8 的免重试通道。
 *
 * ## 缺陷
 *
 * R8 给 11 个轮询 hook 都加了 `...pollingQueryOptions()` + `pollingQueryFn`，
 * 唯独这三个漏网：
 *
 * | hook | 位置 | 周期 |
 * |---|---|---|
 * | `useNorthStarReport` | `api/queries.ts` | 5min |
 * | `useExecutionsList`   | `api/queries.ts` | 由调用方传（ExecutionsPage = 断流 30s 兜底） |
 * | `useTaskStats`        | `api/queries.ts` | 60s |
 *
 * 它们直接 `queryFn: ({ signal }) => api.x(signal)`，signal **没有**登记进
 * `queryClient.ts` 的免重试表 ⇒ 传输层仍按「安全方法 1 次、1s 退避」重放。
 * 后果与 R8 修过的 11 个完全同形：502/断流期间每拍 2 发（1 次尝试 + 1 次
 * 注定再失败的 1s 重放），失败率越高放大越明显。
 *
 * ## 断言口径（与 `polling-no-retry-e2e.test.tsx` 同款，真实 client + 假 adapter）
 *
 *  - 502 后越过 1s 退避窗口：仍只 1 发（修前 2 发）；
 *  - 下一拍照常来（失败不改变节奏）。
 *
 * 反证：把三个 hook 的 `pollingQueryFn`/`pollingQueryOptions` 还原成裸写法，
 * 本文件三个用例全红（各 2 发）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type AxiosAdapter } from 'axios';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { client, __resetToastDedupe } from '../api/client';
import { jittered, useExecutionsList, useNorthStarReport, useTaskStats } from '../api/queries';
import { useAuthStore } from '../store/auth';

vi.mock('antd', () => ({ message: { error: vi.fn() } }));

const adapter = vi.fn<AxiosAdapter>();
const originalAdapter = client.defaults.adapter;

const success: AxiosAdapter = async (config) => ({
  config,
  status: 200,
  statusText: 'OK',
  headers: new AxiosHeaders(),
  data: { code: 0, data: {} },
});
const badGateway: AxiosAdapter = async (config) => {
  throw new AxiosError('Request failed', undefined, config, undefined, {
    config,
    status: 502,
    statusText: 'Bad Gateway',
    headers: new AxiosHeaders(),
    data: { message: 'HTTP 502' },
  });
};

function wrapperFor(qc: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

function freshClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  useAuthStore.getState().setAuth('access', 'refresh', { id: 1, username: 'alice' });
  adapter.mockReset().mockImplementation(success);
  client.defaults.adapter = adapter;
  __resetToastDedupe();
});

afterEach(() => {
  client.defaults.adapter = originalAdapter;
  vi.useRealTimers();
  vi.restoreAllMocks();
  useAuthStore.getState().logout();
});

describe('C2 三个漏网轮询 hook：502 时每拍只 1 发', () => {
  it('useTaskStats（60s 轮询）不重放', async () => {
    adapter.mockImplementation(badGateway);
    renderHook(() => useTaskStats('t-1'), { wrapper: wrapperFor(freshClient()) });

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(adapter, '挂载首拍：1 发').toHaveBeenCalledTimes(1);

    // 越过传输层 1s 退避窗口：修前这里变 2 发。
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(adapter, '502 后不得重放（1 发/拍）').toHaveBeenCalledTimes(1);

    // 下一拍（固定 60s）：失败不改变节奏。
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(adapter, '下一拍照常来 1 发').toHaveBeenCalledTimes(2);
  });

  it('useExecutionsList（调用方传轮询周期）不重放', async () => {
    adapter.mockImplementation(badGateway);
    renderHook(
      () => useExecutionsList({ page: 1, pageSize: 20 }, { refetchInterval: 30_000 }),
      { wrapper: wrapperFor(freshClient()) },
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(adapter, '挂载首拍：1 发').toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(adapter, '502 后不得重放（1 发/拍）').toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(adapter, '下一拍照常来 1 发').toHaveBeenCalledTimes(2);
  });

  it('useNorthStarReport（5min 轮询）不重放', async () => {
    adapter.mockImplementation(badGateway);
    renderHook(() => useNorthStarReport(), { wrapper: wrapperFor(freshClient()) });

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(adapter, '挂载首拍：1 发').toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(adapter, '502 后不得重放（1 发/拍）').toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    expect(adapter, '下一拍照常来 1 发').toHaveBeenCalledTimes(2);
  });
});

/**
 * C3：backlog 探针周期改为 R7 的确定性抖动。
 *
 * 旧实现用本地常量 `BACKLOG_PROBE_INTERVAL_MS = 60_000`，注释自承「该工厂本轮
 * 尚未落盘，合并后应改为 jittered(60_000, 'backlog-probe')」。工厂早已落盘，
 * 注释失效而代码没跟 —— 多标签页/多页面的探针相位与挂载时刻对齐，会锁步。
 */
describe('C3 backlog 探针周期抖动', () => {
  it('落在 base ±20% 区间且同一 key 稳定（确定性，非 Math.random）', async () => {
    const { BACKLOG_PROBE_INTERVAL_MS, backlogProbeIntervalMs } = await import('../api/backlog');
    const v = backlogProbeIntervalMs();
    expect(v).toBeGreaterThanOrEqual(48_000);
    expect(v).toBeLessThanOrEqual(72_000);
    // 确定性：同一 key 永远同值（否则 TanStack 每次渲染都重排节奏）。
    expect(backlogProbeIntervalMs()).toBe(v);
    expect(v).toBe(jittered(60_000, 'backlog-probe'));
    // 基准值语义不变。
    expect(BACKLOG_PROBE_INTERVAL_MS).toBe(60_000);
  });

  /**
   * 行为层断言（这才是反证能变红的那条）：`startBacklogProbe` 交给
   * `setInterval` 的**实际延迟**必须是抖动值，而不是裸的 60_000。
   *
   * 只断言 `backlogProbeIntervalMs()` 本身是不够的——把 `setInterval` 改回
   * `BACKLOG_PROBE_INTERVAL_MS`，辅助函数仍然返回抖动值，测试照绿（假绿）。
   */
  it('startBacklogProbe 实际排程用抖动值（不是裸 60_000）', async () => {
    const { startBacklogProbe, backlogProbeIntervalMs } = await import('../api/backlog');
    const delay = backlogProbeIntervalMs();
    // 前提：抖动值确实不等于基准值，否则下面的断言无鉴别力。
    expect(delay).not.toBe(60_000);

    const spy = vi.spyOn(globalThis, 'setInterval');
    const stop = startBacklogProbe({
      read: async () => ({ sessionIds: [], count: 0, probed: 0, truncated: false }),
      currentCount: () => 0,
      isHidden: () => false,
      onCountChanged: () => {},
    });
    expect(spy, '必须交给 setInterval 排程').toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1], '排程延迟 = 抖动值，不是裸基准').toBe(delay);
    stop();
    spy.mockRestore();
  });
});
