// @vitest-environment jsdom
/**
 * R101-O1 · 幂等 GET 有界瞬态重试接入 api/client 的验收套件。
 * 消费 R100-N2 nextTransientRetryDelay；保护 R100-N4 顶层 reject 契约。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type AxiosAdapter } from 'axios';
import { message } from 'antd';
import { client, __resetToastDedupe } from '../api/client';
import { markNoTransportRetry } from '../api/queryClient';
import { useAuthStore } from '../store/auth';

vi.mock('antd', () => ({ message: { error: vi.fn() } }));

const adapter = vi.fn<AxiosAdapter>();
const success: AxiosAdapter = async (config) => ({
  config, status: 200, statusText: 'OK', headers: new AxiosHeaders(),
  data: { code: 0, data: { ok: true } },
});
const failure = (
  status?: number,
  headers?: Record<string, string>,
  data: unknown = { message: `HTTP ${status ?? 'network'}` },
): AxiosAdapter => async (config) => {
  throw new AxiosError('Request failed', undefined, config, undefined, status ? {
    config, status, statusText: 'Error', headers: new AxiosHeaders(headers), data,
  } : undefined);
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  useAuthStore.getState().setAuth('tok', 'refresh', { id: 1, username: 'alice' });
  adapter.mockReset().mockImplementation(success);
  vi.mocked(message.error).mockClear();
  __resetToastDedupe();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useAuthStore.getState().logout();
});

describe('R101-O1 idempotent GET bounded transient retry', () => {
  it('429 Retry-After 秒值等待后重试成功（尊重服务端限流节奏）', async () => {
    adapter.mockImplementationOnce(failure(429, { 'retry-after': '2' }));
    const req = client.get('/tasks', { adapter });
    await vi.advanceTimersByTimeAsync(1999);
    expect(adapter).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(req).resolves.toEqual({ ok: true });
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(message.error).not.toHaveBeenCalled();
  });

  it('网关暂态 502/503 指数退避 + 有界抖动重试直到成功', async () => {
    adapter.mockImplementationOnce(failure(503)).mockImplementationOnce(failure(502));
    const req = client.get('/tasks', { adapter });
    await vi.advanceTimersByTimeAsync(999);
    expect(adapter).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(adapter).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(adapter).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(req).resolves.toEqual({ ok: true });
    expect(adapter).toHaveBeenCalledTimes(3);
    expect(message.error).not.toHaveBeenCalled();
  });

  it('jitter=1 时首个 5xx 退避被上限约束到 1250ms（指数抖动有界）', async () => {
    vi.mocked(Math.random).mockReturnValue(1);
    adapter.mockImplementationOnce(failure(503));
    const req = client.get('/tasks', { adapter });
    await vi.advanceTimersByTimeAsync(1249);
    expect(adapter).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(req).resolves.toEqual({ ok: true });
    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it('总预算耗尽停止，按顶层 reject 形态抛错（不破坏 R100-N4 契约）', async () => {
    adapter.mockImplementation(failure(503, {}, {
      code: 503, errorCode: 'SERVICE_UNAVAILABLE', params: { hint: 'retry-exhausted' },
      message: 'Service unavailable',
    }));
    const req = expect(client.get('/tasks', { adapter })).rejects.toEqual({
      code: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      params: { hint: 'retry-exhausted' },
      message: 'Service unavailable',
      __toastedByClient: true,
      __status: 503,
    });
    await vi.runAllTimersAsync();
    await req;
    expect(adapter.mock.calls.length).toBeGreaterThan(2);
    expect(adapter.mock.calls.length).toBeLessThan(15);
    expect(message.error).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['post', 'put', 'patch', 'delete'].flatMap(method =>
    [429, 500, 503, undefined].map(status => ({ method, status })),
  ))('$method 绝不重试 429/5xx/网络失败 ($status)', async ({ method, status }) => {
    adapter.mockImplementation(failure(status));
    const req = expect((client as unknown as (cfg: { url: string; method: string; adapter: typeof adapter }) => Promise<unknown>)({
      url: '/tasks', method, adapter,
    })).rejects.toBeDefined();
    await vi.runAllTimersAsync();
    await req;
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  // F-41 安全不变量：500 是应用层确定性故障，501/505 等非网关暂态也不重试。
  it.each([500, 501, 505])('GET 遇 HTTP %i 不重试（F-41 保留）', async (status) => {
    adapter.mockImplementation(failure(status, {}, {
      code: status, errorCode: 'DETERMINISTIC_FAILURE', message: `HTTP ${status}`,
    }));
    await expect(client.get('/tasks', { adapter })).rejects.toEqual({
      code: status, errorCode: 'DETERMINISTIC_FAILURE', message: `HTTP ${status}`,
      __toastedByClient: true, __status: status,
    });
    expect(adapter).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([403, 404, 409])('GET 遇确定性失败 HTTP %i 不重试', async (status) => {
    adapter.mockImplementation(failure(status));
    await expect(client.get('/tasks', { adapter })).rejects.toMatchObject({ __status: status });
    expect(adapter).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('公开认证端点 GET 401 不进入瞬态重试（也不刷新会话）', async () => {
    adapter.mockImplementation(failure(401));
    await expect(client.get('/auth/login', { adapter })).rejects.toMatchObject({ __status: 401 });
    expect(adapter).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('AbortSignal 在退避等待中中止 ⇒ 以 abort reason 拒绝，不吞取消、不重试、不弹 toast', async () => {
    const controller = new AbortController();
    adapter.mockImplementationOnce(failure(503, { 'retry-after': '5' }));
    const req = client.get('/tasks', { adapter, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new DOMException('stopped', 'AbortError'));
    await expect(req).rejects.toMatchObject({ name: 'AbortError', message: 'stopped' });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(message.error).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('已中止的 AbortSignal 在派发前即拒绝（0 请求、0 重试、0 toast）', async () => {
    const controller = new AbortController();
    controller.abort();
    adapter.mockImplementation(failure(503));
    await expect(client.get('/tasks', { adapter, signal: controller.signal })).rejects.toBeDefined();
    expect(adapter).not.toHaveBeenCalled();
    expect(message.error).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('轮询登记的 signal 与 skipRetry 均不重试 429/503', async () => {
    const controller = new AbortController();
    markNoTransportRetry(controller.signal);
    adapter.mockImplementation(failure(429, { 'retry-after': '1' }));
    await expect(client.get('/tasks', { adapter, signal: controller.signal })).rejects.toBeDefined();
    await expect(client.get('/tasks', { adapter, skipRetry: true })).rejects.toBeDefined();
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('409 漂移 JSON 顶层 errorCode/params 原样 reject（R100-N4 回归）', async () => {
    adapter.mockImplementation(failure(409, {}, {
      code: 409, errorCode: 'CHANGE_LEDGER_STATE_DIVERGED',
      params: { currentAssetVersion: 3, targetAssetVersion: 1 },
    }));
    const caught = await client.get('/change-ledger/x', { adapter }).then(
      () => { throw new Error('should reject'); },
      (err: unknown) => err,
    );
    expect(caught).toMatchObject({
      code: 409, errorCode: 'CHANGE_LEDGER_STATE_DIVERGED',
      params: { currentAssetVersion: 3, targetAssetVersion: 1 }, __status: 409,
    });
    expect((caught as { response?: unknown }).response).toBeUndefined();
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});