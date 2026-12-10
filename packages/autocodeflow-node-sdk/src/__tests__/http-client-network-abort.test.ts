import { createServer } from 'http';
import type { Server } from 'http';
import type { AddressInfo, Socket } from 'net';
import { HttpClient } from '../http-client';

/**
 * P3-1：真实网络在途 abort。
 *
 * 本文件**不 mock axios**：起一个真实 `http.createServer`，收到请求后故意不响应，
 * 让请求真的挂在 socket 上；再用 `HttpClient` 发请求并在飞行中
 * `AbortController.abort()`。断言三件事：
 * 1. abort 后 <1s 内 reject（不能等 10s axios timeout / 30s 退避）；
 * 2. 服务端 `req.on('close')` 真的观察到 socket 关闭（证明请求确实被取消，
 *    而不是客户端单方面 reject、服务端还挂着）；
 * 3. 请求计数保持 1（证明 abort 没有被重试逻辑当成可重试抖动）。
 *
 * 反证：若 `dispatch()` 没把 `config`（含 signal）透传给 axios，请求会一直挂到
 * 10s timeout，第 1 条断言先红；若 `send()` 的 catch 把 abort 错误当可重试，
 * 第 3 条断言会在 100ms 窗口内看到第 2 次请求。
 */
interface HangingServer {
  url: string;
  requestCount: () => number;
  firstRequest: Promise<void>;
  requestClosed: Promise<void>;
  close: () => Promise<void>;
}

function startHangingServer(): Promise<HangingServer> {
  const sockets = new Set<Socket>();
  let requests = 0;
  let resolveFirst!: () => void;
  const firstRequest = new Promise<void>((resolve) => {
    resolveFirst = resolve;
  });
  let resolveClosed!: () => void;
  const requestClosed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  let closed = false;

  const server: Server = createServer((req) => {
    requests += 1;
    resolveFirst();
    req.on('close', () => {
      if (closed) return;
      closed = true;
      resolveClosed();
    });
    // 故意不 res.end()：请求在服务端挂起，直到客户端 abort 关闭 socket。
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        requestCount: () => requests,
        firstRequest,
        requestClosed,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

/** 给「服务端事件」加超时，避免实现回归时整个 Jest 用例挂到默认 5s。 */
async function within<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} did not settle within ${ms}ms`)),
      ms,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

describe('真实网络在途 abort（P3-1）', () => {
  let server: HangingServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('abort 后 <1s reject，服务端 req.on("close") 观察到断开，且不重试', async () => {
    const srv = await startHangingServer();
    server = srv;
    const client = new HttpClient(srv.url, 'token', undefined, undefined, {
      // 故意把退避压到 10ms：若 abort 后仍重试，100ms 窗口内足以看到第 2 次。
      retry: { maxRetries: 3, minWaitMs: 10, maxWaitMs: 20 },
    });
    const controller = new AbortController();
    const pending = client.get('/hang', {
      signal: controller.signal,
      // 避免 CI 环境 HTTP(S)_PROXY 把 127.0.0.1 请求劫走。
      proxy: false,
    });
    // 先挂 rejection handler，避免 abort 后出现未处理的 rejection。
    const rejection = expect(pending).rejects.toMatchObject({
      name: 'AbortError',
    });

    await within(srv.firstRequest, 2_000, 'first request');
    const abortedAt = Date.now();
    controller.abort();
    await rejection;
    expect(Date.now() - abortedAt).toBeLessThan(1_000);

    await within(srv.requestClosed, 1_000, 'server request close');
    expect(srv.requestCount()).toBe(1);

    // 若重试逻辑忽略 abort，10ms 退避下 100ms 内会出现第 2 次请求。
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(srv.requestCount()).toBe(1);
  });

  it('POST 在途 abort：带 body 的 dispatch 分支同样透传 signal，不重试', async () => {
    const srv = await startHangingServer();
    server = srv;
    const client = new HttpClient(srv.url, 'token', undefined, undefined, {
      retry: { maxRetries: 3, minWaitMs: 10, maxWaitMs: 20 },
    });
    const controller = new AbortController();
    const pending = client.post(
      '/hang',
      { hello: 'world' },
      { signal: controller.signal, proxy: false },
    );
    const rejection = expect(pending).rejects.toMatchObject({
      name: 'AbortError',
    });

    await within(srv.firstRequest, 2_000, 'first request');
    const abortedAt = Date.now();
    controller.abort();
    await rejection;
    expect(Date.now() - abortedAt).toBeLessThan(1_000);

    await within(srv.requestClosed, 1_000, 'server request close');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(srv.requestCount()).toBe(1);
  });

  it('在途 abort(customReason: Error)：reject 原 Error 引用，不是 axios CanceledError', async () => {
    const srv = await startHangingServer();
    server = srv;
    const client = new HttpClient(srv.url, 'token', undefined, undefined, {
      retry: { maxRetries: 3, minWaitMs: 10, maxWaitMs: 20 },
    });
    const controller = new AbortController();
    const reason = new Error('user-cancelled');
    const pending = client.get('/hang', {
      signal: controller.signal,
      proxy: false,
    });
    const rejection = expect(pending).rejects.toBe(reason);

    await within(srv.firstRequest, 2_000, 'first request');
    controller.abort(reason);
    await rejection;

    await within(srv.requestClosed, 1_000, 'server request close');
    expect(srv.requestCount()).toBe(1);
  });

  it('在途 abort(customReason: string)：包装为 AbortError 且 cause 保留原字符串', async () => {
    const srv = await startHangingServer();
    server = srv;
    const client = new HttpClient(srv.url, 'token', undefined, undefined, {
      retry: { maxRetries: 3, minWaitMs: 10, maxWaitMs: 20 },
    });
    const controller = new AbortController();
    const pending = client.get('/hang', {
      signal: controller.signal,
      proxy: false,
    });
    const settled = pending.catch((error: unknown) => error);

    await within(srv.firstRequest, 2_000, 'first request');
    controller.abort('user-cancelled');
    const error = (await settled) as Error & { cause?: unknown };

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AbortError');
    expect(error.message).toContain('user-cancelled');
    expect(error.cause).toBe('user-cancelled');

    await within(srv.requestClosed, 1_000, 'server request close');
    expect(srv.requestCount()).toBe(1);
  });
});
