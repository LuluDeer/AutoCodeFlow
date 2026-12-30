// @vitest-environment jsdom
/**
 * R4 / task-22：`useExecutionsList` 的「是否轮询」判定不能寄生在调用方的书写习惯上。
 *
 * ## 缺陷（隐式契约）
 *
 * 旧判据是 `options?.refetchInterval !== undefined && !== false` —— 只有调用方
 * **显式**传了周期才登记「免传输层重试」。于是任何人给 QueryClient 配上
 * `defaultOptions.queries.refetchInterval`（或 `setQueryDefaults(['executions'], …)`）
 * 让本 hook 走**全局默认轮询**时：
 *   · TanStack 照常每拍发起请求（它读的是合并后的生效值）；
 *   · 本 hook 却判成「一次性读面」⇒ 不登记 ⇒ 传输层按「安全方法 1 次、1s 退避」重放；
 *   · 后果与 R8 修过的 11 个轮询 hook 完全同形：502/断流期间**每拍 2 发**。
 * 代码里没有任何地方会报错，也没有任何测试会红 —— 这正是「隐式契约」的定义。
 *
 * ## 本文件钉住的契约
 *
 * a) 不传 `refetchInterval`、但 QueryClient 全局默认给了周期 ⇒ 视为轮询，502 后 1 发/拍；
 * b) 不传、但 `setQueryDefaults(['executions'], { refetchInterval })` 命中 ⇒ 同上；
 * c) 显式 `refetchInterval: false` ⇒ **仍是一次性读面**，保留传输层 1 次重试（控制组，
 *    防止修法把 R2 的「一次性参照数据」语义一起砍掉）；
 * d) 三处都没给 ⇒ 一次性读面（控制组，与改动前行为逐字一致）。
 *
 * 断言口径与 `polling-no-retry-c2-c3.test.tsx` 同款：真实 client + 假 adapter。
 * 反证：把 `queries.ts` 的判据还原成 `options?.refetchInterval !== undefined && !== false`，
 * 用例 a/b 红（各 2 发），c/d 仍绿 —— 说明本文件鉴别的是「生效值 vs 书写习惯」，
 * 不是「有没有轮询」本身。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type AxiosAdapter } from 'axios';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { client, __resetToastDedupe } from '../api/client';
import { useExecutionsList } from '../api/queries';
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

const PARAMS = { page: 1, pageSize: 20 } as const;

/** 502 后越过 1s 退避窗口仍只 1 发；下一拍照常来。 */
async function expectOneShotPerTick(intervalMs: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(adapter, '挂载首拍：1 发').toHaveBeenCalledTimes(1);

  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(adapter, '502 后不得重放（1 发/拍）').toHaveBeenCalledTimes(1);

  await act(async () => { await vi.advanceTimersByTimeAsync(intervalMs); });
  expect(adapter, '下一拍照常来 1 发').toHaveBeenCalledTimes(2);
}

describe('R4 useExecutionsList：轮询判定按「生效值」，不按调用方是否显式传参', () => {
  it('a) 不传 refetchInterval + QueryClient 全局默认轮询 ⇒ 502 后 1 发/拍', async () => {
    adapter.mockImplementation(badGateway);
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchInterval: 30_000 } },
    });
    renderHook(() => useExecutionsList(PARAMS), { wrapper: wrapperFor(qc) });
    await expectOneShotPerTick(30_000);
  });

  it('b) 不传 refetchInterval + setQueryDefaults 命中 ⇒ 502 后 1 发/拍', async () => {
    adapter.mockImplementation(badGateway);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryDefaults(['executions'], { refetchInterval: 30_000 });
    renderHook(() => useExecutionsList(PARAMS), { wrapper: wrapperFor(qc) });
    await expectOneShotPerTick(30_000);
  });

  it('c) 显式 refetchInterval:false ⇒ 仍是一次性读面，保留传输层有界瞬态重试（控制组）', async () => {
    adapter.mockImplementationOnce(badGateway).mockImplementation(success);
    // 全局默认**是**轮询，调用方显式 false 必须覆盖它（三态语义不能丢）。
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchInterval: 30_000 } },
    });
    renderHook(
      () => useExecutionsList(PARAMS, { refetchInterval: false }),
      { wrapper: wrapperFor(qc) },
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(adapter, '挂载首拍：1 发').toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(adapter, '一次性读面必须保留 1 次传输层重试（修前修后都 2 发）').toHaveBeenCalledTimes(2);

    // 且**不轮询**：再推进 30s 也只有那 2 发。
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(adapter, '显式 false ⇒ 零轮询').toHaveBeenCalledTimes(2);
  });

  it('d) 三处都没给 ⇒ 一次性读面（控制组，保留有界瞬态重试）', async () => {
    adapter.mockImplementationOnce(badGateway).mockImplementation(success);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderHook(() => useExecutionsList(PARAMS), { wrapper: wrapperFor(qc) });

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(adapter).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(adapter, '无轮询 ⇒ 保留 1 次重试').toHaveBeenCalledTimes(2);

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(adapter, '无轮询 ⇒ 不再新增').toHaveBeenCalledTimes(2);
  });
});
