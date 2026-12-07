import axios from 'axios';
import { HttpClient } from '../http-client';

jest.mock('axios');

const mockedAxios = axios as jest.Mocked<typeof axios>;

// ---------------------------------------------------------------------------
// P3：退避等待可被 AbortSignal 打断
// ---------------------------------------------------------------------------
// 反证：把 send() 里的 `await sleep(waitMs, config?.signal)` 换回
// `await sleep(waitMs)`（旧实现），下面「abort 后立即 reject」用例会挂到
// 30s 退避上，不可能在 100ms 内返回。
// 独立 spec：http-client.test.ts 已在 size-caps 基线里，新用例另起文件。
describe('退避等待响应 AbortSignal（P3）', () => {
  const BASE_URL = 'http://api.example.com';
  const TOKEN = 'test-token';

  let mockInstance: {
    get: jest.Mock;
    post: jest.Mock;
    put: jest.Mock;
    delete: jest.Mock;
    interceptors: {
      request: { use: jest.Mock };
      response: { use: jest.Mock };
    };
  };

  beforeEach(() => {
    mockInstance = {
      get: jest.fn(),
      post: jest.fn(),
      put: jest.fn(),
      delete: jest.fn(),
      interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } },
    };
    mockedAxios.create.mockReturnValue(mockInstance as never);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const retryable503 = (): Error =>
    Object.assign(new Error('Request failed with status code 503'), {
      response: { status: 503 },
    });

  it('abort 后 100ms 内 reject AbortError，不再等待 30s 退避', async () => {
    mockInstance.get
      .mockRejectedValueOnce(retryable503())
      .mockResolvedValueOnce({ data: { ok: true } });
    const client = new HttpClient(BASE_URL, TOKEN, undefined, undefined, {
      retry: { maxRetries: 1, minWaitMs: 30_000, maxWaitMs: 30_000 },
    });
    const controller = new AbortController();
    const removeSpy = jest.spyOn(controller.signal, 'removeEventListener');
    const clearSpy = jest.spyOn(global, 'clearTimeout');
    try {
      const pending = client.get('/items', { signal: controller.signal });
      // 先挂 rejection handler，避免 abort 后出现未处理的 rejection。
      const rejection = expect(pending).rejects.toMatchObject({
        name: 'AbortError',
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      const abortedAt = Date.now();
      controller.abort();
      await rejection;
      expect(Date.now() - abortedAt).toBeLessThan(100);
      // 在退避中途被打断 ⇒ 不会有第二次尝试；timer 与监听器一并清理。
      expect(mockInstance.get).toHaveBeenCalledTimes(1);
      expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
      expect(clearSpy).toHaveBeenCalled();
    } finally {
      removeSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  // P3-2：自定义 abort(reason) 语义。约定写在 http-client.ts 的 abortError
  // 注释里：Error reason 原样抛出（引用不变）；非 Error reason 包成
  // name='AbortError' 的 Error，并把原 reason 挂到 cause 上——绝不吞掉原因。
  // 反证：旧实现只处理 `reason instanceof Error`，字符串/对象 reason 一律变成
  // 通用 'Request aborted'，cause 为 undefined，下面的 cause/引用断言会红。
  it('abort(customReason: Error)：退避中立即以同一引用 reject', async () => {
    mockInstance.get.mockRejectedValueOnce(retryable503());
    const client = new HttpClient(BASE_URL, TOKEN, undefined, undefined, {
      retry: { maxRetries: 1, minWaitMs: 30_000, maxWaitMs: 30_000 },
    });
    const controller = new AbortController();
    const reason = new Error('user-cancelled');
    const pending = client.get('/items', { signal: controller.signal });
    const rejection = expect(pending).rejects.toBe(reason);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const abortedAt = Date.now();
    controller.abort(reason);
    await rejection;

    expect(Date.now() - abortedAt).toBeLessThan(100);
    expect(mockInstance.get).toHaveBeenCalledTimes(1);
  });

  it('abort(customReason: string)：包装为 AbortError 并保留 cause，不吞原因', async () => {
    mockInstance.get.mockRejectedValueOnce(retryable503());
    const client = new HttpClient(BASE_URL, TOKEN, undefined, undefined, {
      retry: { maxRetries: 1, minWaitMs: 30_000, maxWaitMs: 30_000 },
    });
    const controller = new AbortController();
    const pending = client.get('/items', { signal: controller.signal });
    const settled = pending.catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const abortedAt = Date.now();
    controller.abort('user-cancelled');
    const error = (await settled) as Error & { cause?: unknown };

    expect(Date.now() - abortedAt).toBeLessThan(100);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AbortError');
    expect(error.message).toContain('user-cancelled');
    expect(error.cause).toBe('user-cancelled');
    expect(mockInstance.get).toHaveBeenCalledTimes(1);
  });

  it('abort(customReason: object)：cause 保留原对象引用', async () => {
    mockInstance.get.mockRejectedValueOnce(retryable503());
    const client = new HttpClient(BASE_URL, TOKEN, undefined, undefined, {
      retry: { maxRetries: 1, minWaitMs: 30_000, maxWaitMs: 30_000 },
    });
    const controller = new AbortController();
    const reason = { code: 'USER_CANCELLED', source: 'test' };
    const pending = client.get('/items', { signal: controller.signal });
    const settled = pending.catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const abortedAt = Date.now();
    controller.abort(reason);
    const error = (await settled) as Error & { cause?: unknown };

    expect(Date.now() - abortedAt).toBeLessThan(100);
    expect(error.name).toBe('AbortError');
    expect(error.cause).toBe(reason);
    expect(mockInstance.get).toHaveBeenCalledTimes(1);
  });

  it('abort(customReason: 不可字符串化对象)：String(reason) 抛错也不崩溃，cause 仍保留', async () => {
    mockInstance.get.mockRejectedValueOnce(retryable503());
    const client = new HttpClient(BASE_URL, TOKEN, undefined, undefined, {
      retry: { maxRetries: 1, minWaitMs: 30_000, maxWaitMs: 30_000 },
    });
    const controller = new AbortController();
    const reason = {
      toString(): never {
        throw new Error('cannot stringify');
      },
    };
    const pending = client.get('/items', { signal: controller.signal });
    const settled = pending.catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const abortedAt = Date.now();
    controller.abort(reason);
    const error = (await settled) as Error & { cause?: unknown };

    expect(Date.now() - abortedAt).toBeLessThan(100);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AbortError');
    expect(error.message).toBe('Request aborted');
    expect(error.cause).toBe(reason);
    expect(mockInstance.get).toHaveBeenCalledTimes(1);
  });

  it('half-open 探测在途 abort 会释放探测槽（否则客户端永久砖死）', async () => {
    jest.useFakeTimers();
    try {
      const client = new HttpClient(BASE_URL, TOKEN, undefined, undefined, {
        retry: { maxRetries: 0 }, // 每次请求只尝试一次，失败计数可控
      });
      // 5 次可熔断失败 → open。
      mockInstance.get.mockRejectedValue(retryable503());
      for (let i = 0; i < 5; i++) {
        await expect(client.get('/items')).rejects.toBeTruthy();
      }
      // 复位时间过后，下一次 tryAcquire 惰性转 half-open 并放行探测请求。
      jest.advanceTimersByTime(61_000);

      const controller = new AbortController();
      mockInstance.get.mockImplementationOnce(
        (_url: string, config: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            config.signal.addEventListener(
              'abort',
              () =>
                reject(
                  Object.assign(new Error('canceled'), {
                    code: 'ERR_CANCELED',
                    name: 'CanceledError',
                  }),
                ),
              { once: true },
            );
          }),
      );
      const pending = client.get('/items', { signal: controller.signal });
      const settled = pending.catch((error: unknown) => error);
      controller.abort();

      const error = (await settled) as Error;
      expect(error.name).toBe('AbortError');
      expect(mockInstance.get).toHaveBeenCalledTimes(6);

      // 修复前 probeInFlight 未释放：下一次 tryAcquire 返回 false，直接抛
      // CircuitBreakerOpenError，且不会触达 axios 实例。
      mockInstance.get.mockResolvedValueOnce({ data: { recovered: true } });
      await expect(client.get('/items')).resolves.toEqual({ recovered: true });
      expect(mockInstance.get).toHaveBeenCalledTimes(7);
    } finally {
      jest.useRealTimers();
    }
  });

  it('signal 已预先 abort：进入退避分支立即 reject，不发起重试', async () => {
    mockInstance.get
      .mockRejectedValueOnce(retryable503())
      .mockResolvedValueOnce({ data: { ok: true } });
    const client = new HttpClient(BASE_URL, TOKEN, undefined, undefined, {
      retry: { maxRetries: 1, minWaitMs: 30_000, maxWaitMs: 30_000 },
    });
    const controller = new AbortController();
    controller.abort();
    const started = Date.now();
    await expect(
      client.get('/items', { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - started).toBeLessThan(100);
    expect(mockInstance.get).toHaveBeenCalledTimes(1);
  });

  it('signal === undefined：不注册 abort 监听，退避后正常 resolve（旧行为）', async () => {
    mockInstance.get
      .mockRejectedValueOnce(retryable503())
      .mockResolvedValueOnce({ data: { ok: true } });
    const client = new HttpClient(BASE_URL, TOKEN, undefined, undefined, {
      retry: { maxRetries: 1, minWaitMs: 60, maxWaitMs: 1_000 },
    });
    const addSpy = jest.spyOn(AbortSignal.prototype, 'addEventListener');
    try {
      const started = Date.now();
      await expect(client.get('/items')).resolves.toEqual({ ok: true });
      expect(Date.now() - started).toBeGreaterThanOrEqual(40);
      expect(mockInstance.get).toHaveBeenCalledTimes(2);
      expect(addSpy).not.toHaveBeenCalled();
    } finally {
      addSpy.mockRestore();
    }
  });

  it('signal 存在但未 abort：正常等待后 resolve 并移除 abort 监听器', async () => {
    mockInstance.get
      .mockRejectedValueOnce(retryable503())
      .mockResolvedValueOnce({ data: { ok: true } });
    const client = new HttpClient(BASE_URL, TOKEN, undefined, undefined, {
      retry: { maxRetries: 1, minWaitMs: 60, maxWaitMs: 1_000 },
    });
    const controller = new AbortController();
    const removeSpy = jest.spyOn(controller.signal, 'removeEventListener');
    try {
      await expect(
        client.get('/items', { signal: controller.signal }),
      ).resolves.toEqual({ ok: true });
      expect(mockInstance.get).toHaveBeenCalledTimes(2);
      expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    } finally {
      removeSpy.mockRestore();
    }
  });
});
