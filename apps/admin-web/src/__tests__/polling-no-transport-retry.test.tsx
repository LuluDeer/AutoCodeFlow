// @vitest-environment jsdom
/**
 * R8（web-runtime-round2，P3）：轮询请求跳过传输层重试。
 *
 * 缺陷：`client.ts` 的响应拦截器对安全方法（GET/HEAD/OPTIONS）的暂时性故障
 * （网络失败 / 502 / 503 / 504）有 1 次 1s 退避重试——对**用户动作**值得，
 * 对**轮询**是纯翻倍：这一拍本来就是失败语义，1s 后重放几乎注定再失败，
 * 而 30s 后下一拍还会来。502 期间 Dashboard 6 路轮询 ⇒ 12 发/30s（正常 6 发）。
 *
 * 本套件按任务书 b/c/d：
 *  b) 轮询失败 1 次即停（无重试）——登记过 signal 的 GET 遇 502 只发 1 次；
 *  c) 一次性请求（表单提交、登录、手动刷新）仍重试 1 次（共 2 发）；
 *  d) **反证**：同一请求去掉标记 ⇒ 2 发（即 b 立刻变红）。另加「标记绑 signal」
 *     用例，证明登记是逐次 fetch 的，不会误伤其它并发请求；
 *  并校验 Query 层不叠加：轮询 query 显式 `retry: false` + `meta.polling`，
 *  全局默认 retry 仍是 false（单层重试，不存在 3×2 叠加）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type AxiosAdapter } from 'axios';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { client, __resetToastDedupe } from '../api/client';
import {
  createQueryClient,
  isNoTransportRetrySignal,
  markNoTransportRetry,
  pollingQueryOptions,
} from '../api/queryClient';
import { queryKeys, useExecutorsList, useMetricsSummary } from '../api/queries';
import { metricsApi } from '../api/metrics';
import { executorsApi } from '../api/executors';
import { useAuthStore } from '../store/auth';

vi.mock('antd', () => ({ message: { error: vi.fn() } }));

/** 捕获轮询 queryFn 实际拿到的 signal（证明 hook 侧真的登记了）。 */
let capturedSummarySignal: unknown;

vi.mock('../api/metrics', () => ({
  metricsApi: {
    getSummary: vi.fn((_params: unknown, signal?: AbortSignal) => {
      capturedSummarySignal = signal;
      return Promise.resolve({ totalTasks: 1 });
    }),
  },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(() => Promise.resolve([])) },
}));

const adapter = vi.fn<AxiosAdapter>();
const success: AxiosAdapter = async (config) => ({
  config,
  status: 200,
  statusText: 'OK',
  headers: new AxiosHeaders(),
  data: { code: 0, data: { ok: true } },
});
const gatewayError = (status: number): AxiosAdapter => async (config) => {
  throw new AxiosError('Request failed', undefined, config, undefined, {
    config,
    status,
    statusText: 'Error',
    headers: new AxiosHeaders(),
    data: { message: `HTTP ${status}` },
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  capturedSummarySignal = undefined;
  useAuthStore.getState().setAuth('access', 'refresh', { id: 1, username: 'alice' });
  adapter.mockReset().mockImplementation(success);
  // TOAST-DEDUPE 是模块级状态且本套件用假时钟（Date.now 冻结）——不清会跨用例抑制。
  __resetToastDedupe();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useAuthStore.getState().logout();
});

describe('R8 b) 轮询请求：暂时性故障只发 1 次', () => {
  it('登记过免重试 signal 的 GET 遇 502 → adapter 只被调用 1 次且不排重放定时器', async () => {
    adapter.mockImplementation(gatewayError(502));
    const controller = new AbortController();
    markNoTransportRetry(controller.signal);
    expect(isNoTransportRetrySignal(controller.signal)).toBe(true);

    const request = client.get('/metrics/summary', { adapter, signal: controller.signal });
    // 不推进任何定时器：重试实现里 1s 的 sleep 根本没被执行 ⇒ 已 reject 即证明未重放。
    await expect(request).rejects.toMatchObject({ message: 'HTTP 502' });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount(), '不得残留 1s 退避定时器').toBe(0);
  });

  it('config 级 skipRetry: true 与 signal 登记等价（1 发）', async () => {
    adapter.mockImplementation(gatewayError(503));
    await expect(client.get('/tasks', { adapter, skipRetry: true })).rejects.toMatchObject({
      message: 'HTTP 503',
    });
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('网络层失败（无响应）同样不重放', async () => {
    const networkError: AxiosAdapter = async (config) => {
      throw new AxiosError('Network Error', 'ERR_NETWORK', config);
    };
    adapter.mockImplementation(networkError);
    const controller = new AbortController();
    markNoTransportRetry(controller.signal);
    await expect(
      client.get('/metrics/scheduler', { adapter, signal: controller.signal }),
    ).rejects.toBeDefined();
    expect(adapter).toHaveBeenCalledTimes(1);
  });
});

describe('R8 c) 一次性请求仍重试（1 次退避 → 共 2 发）', () => {
  it('未标记的 GET 502：1s 后重放一次并成功', async () => {
    adapter.mockImplementationOnce(gatewayError(502)).mockImplementation(success);
    const request = client.get('/tasks', { adapter });
    await vi.advanceTimersByTimeAsync(0);
    expect(adapter).toHaveBeenCalledTimes(1);
    // R101-O1：5xx 退避引入 ±25% 有界抖动（首次 750–1250ms），推进超过抖动上界。
    await vi.advanceTimersByTimeAsync(1_300);
    await expect(request).resolves.toEqual({ ok: true });
    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it('POST（表单提交 / 登录）本来就不重试，标记不改变该语义', async () => {
    adapter.mockImplementation(gatewayError(502));
    await expect(
      client.post('/auth/login', { username: 'alice' }, { adapter }),
    ).rejects.toBeDefined();
    expect(adapter).toHaveBeenCalledTimes(1);
  });
});

describe('R8 d) 反证：去掉标记 ⇒ b 变红', () => {
  it('同一 URL、同一 502、只是**没有**调用 markNoTransportRetry → 2 发', async () => {
    // 这就是「把 queries.ts 的 pollingQueryFn 里那行 markNoTransportRetry 删掉」
    // 之后的真实行为：b) 的 1 发断言会立刻失败。
    adapter.mockImplementationOnce(gatewayError(502)).mockImplementation(success);
    const controller = new AbortController();
    expect(isNoTransportRetrySignal(controller.signal)).toBe(false);
    const request = client.get('/metrics/summary', { adapter, signal: controller.signal });
    // R101-O1：5xx 退避引入 ±25% 有界抖动（首次 750–1250ms），推进超过抖动上界。
    await vi.advanceTimersByTimeAsync(1_300);
    await expect(request).resolves.toEqual({ ok: true });
    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it('标记绑定在「这一次 fetch」的 signal 上：登记 A 不影响 B', async () => {
    const marked = new AbortController();
    markNoTransportRetry(marked.signal);
    const oneShot = new AbortController();
    adapter.mockImplementationOnce(gatewayError(504)).mockImplementation(success);
    const request = client.get('/tasks/new?ref=1', { adapter, signal: oneShot.signal });
    // R101-O1：5xx 退避引入 ±25% 有界抖动（首次 750–1250ms），推进超过抖动上界。
    await vi.advanceTimersByTimeAsync(1_300);
    await expect(request).resolves.toEqual({ ok: true });
    expect(adapter, '一次性请求不得因别的轮询登记过而被免重试').toHaveBeenCalledTimes(2);
  });
});

describe('R8 集成：轮询 hook 真的登记，非轮询不登记', () => {
  it('useMetricsSummary：queryFn 的 signal 已登记，且 query 带 meta.polling / retry:false', async () => {
    // 集成段用真实定时器：RTL 的 waitFor 在 vi 假时钟下不会自推（本文件其余用例
    // 需要假时钟驱动 1s 退避），这里切换回来即可，afterEach 统一复位。
    vi.useRealTimers();
    const qc = createQueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    renderHook(() => useMetricsSummary(), { wrapper });
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => expect(capturedSummarySignal).toBeDefined());

    expect(vi.mocked(metricsApi.getSummary)).toHaveBeenCalledTimes(1);
    expect(isNoTransportRetrySignal(capturedSummarySignal)).toBe(true);

    const query = qc.getQueryCache().find({ queryKey: queryKeys.metrics.summary() });
    expect(query?.meta).toEqual({ polling: true });
    expect(query?.options.retry).toBe(false);
  });

  it('useExecutorsList({ refetchInterval: false })（任务表单的一次性参照数据）不登记', async () => {
    vi.useRealTimers();
    const qc = createQueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    renderHook(() => useExecutorsList({ refetchInterval: false }), { wrapper });
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => expect(vi.mocked(executorsApi.list)).toHaveBeenCalled());

    const signal = vi.mocked(executorsApi.list).mock.calls[0]?.[0];
    expect(isNoTransportRetrySignal(signal), '一次性参照数据必须保留重试').toBe(false);
    const query = qc.getQueryCache().find({ queryKey: queryKeys.executors.list });
    expect(query?.meta).toBeUndefined();
  });

  it('Query 层不叠加：pollingQueryOptions 恒 retry:false，全局默认 retry 仍为 false', () => {
    expect(pollingQueryOptions()).toEqual({ retry: false, meta: { polling: true } });
    expect(createQueryClient().getDefaultOptions().queries?.retry).toBe(false);
  });
});