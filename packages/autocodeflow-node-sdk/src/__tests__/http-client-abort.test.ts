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
