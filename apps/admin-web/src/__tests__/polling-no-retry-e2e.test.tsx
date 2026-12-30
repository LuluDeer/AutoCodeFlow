// @vitest-environment jsdom
/**
 * R8（web-runtime-round2，P3）：端到端版——**真实 api 模块 + 真实 client + 假 adapter**。
 *
 * `polling-no-transport-retry.test.tsx` 用「手工登记 signal」验证拦截器分支；
 * 本文件补的是**信号身份是否真的穿过了整条链**：
 *   hook(queryFn) → markNoTransportRetry(signal) → api/metrics.ts 的 { signal }
 *   → axios 合并 config（signal 按引用保留）→ 响应拦截器 err.config.signal 命中登记表
 * 这条链断在任意一环（api 层不传 signal、axios 克隆 config 时丢了 signal、
 * 拦截器读的是另一个对象），单测会绿而生产仍在重放——所以必须真跑一遍。
 *
 * 断言口径（审计 R8 的目标）：
 *  - 轮询遇 502：**1 发/拍**（修前 2 发：1 次尝试 + 1 次 1s 重放）；
 *  - 下一拍照常到来（失败不改变轮询节奏，只是不再翻倍）；
 *  - 一次性查询（无轮询标记）仍保留 1 次重试 ⇒ 2 发。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type AxiosAdapter } from 'axios';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { client, __resetToastDedupe } from '../api/client';
import { jittered, queryKeys, useApplicationsList, useMetricsSummary } from '../api/queries';
import { useAuthStore } from '../store/auth';

vi.mock('antd', () => ({ message: { error: vi.fn() } }));

const adapter = vi.fn<AxiosAdapter>();
const originalAdapter = client.defaults.adapter;

const success: AxiosAdapter = async (config) => ({
  config,
  status: 200,
  statusText: 'OK',
  headers: new AxiosHeaders(),
  data: { code: 0, data: [] },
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

describe('R8 端到端：轮询 502 不重放', () => {
  it('useMetricsSummary 遇 502：每拍只 1 发（修前 2 发），下一拍照常来', async () => {
    adapter.mockImplementation(badGateway);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderHook(() => useMetricsSummary(), { wrapper: wrapperFor(qc) });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(adapter, '挂载首拍：1 发').toHaveBeenCalledTimes(1);

    // 越过传输层 1s 退避窗口：修前这里会变成 2 发（重放）；修后仍然 1 发。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(adapter, '502 后不得重放（1 发/拍）').toHaveBeenCalledTimes(1);

    // 下一拍：断流兜底周期 = jittered(30_000, ['metrics','summary']) ≤ 36_000
    expect(jittered(30_000, queryKeys.metrics.summary())).toBeLessThanOrEqual(36_000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(36_000);
    });
    expect(adapter, '失败不改变轮询节奏：下一拍再来 1 发').toHaveBeenCalledTimes(2);
  });

  it('对照：一次性查询（useApplicationsList，无轮询标记）仍重试 1 次 → 2 发', async () => {
    adapter.mockImplementationOnce(badGateway).mockImplementation(success);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useApplicationsList(), { wrapper: wrapperFor(qc) });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(adapter).toHaveBeenCalledTimes(1);
    await act(async () => {
      // R101-O1：5xx 退避引入 ±25% 有界抖动（首次 750–1250ms），推进超过抖动上界。
      await vi.advanceTimersByTimeAsync(1_300);
    });
    expect(adapter, '一次性请求的有界瞬态重试必须保留').toHaveBeenCalledTimes(2);
    // 重放成功后的落地：TanStack 的 notifyManager 用 setTimeout 批量通知，
    // 假时钟下必须再推进一个宏任务才会刷新 observer 状态（advance(0) 不够）。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data).toEqual([]);
  });
});