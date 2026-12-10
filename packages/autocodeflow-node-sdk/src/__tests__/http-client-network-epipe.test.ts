import { Agent } from 'http';
import { createServer } from 'net';
import type { AddressInfo, Server, Socket } from 'net';
import axios from 'axios';
import {
  HttpClient,
  isNetworkLevelError,
  isRetryableError,
} from '../http-client';

/**
 * R254：EPIPE 网络错误分类 + 真实 TCP 半开连接观测。
 *
 * 背景：`isNetworkLevelError` 的白名单漏了 `EPIPE`，而 executor-node 的
 * `download.ts` 早已把 EPIPE 视为可重试的网络错误（对端静默关闭半开连接）。
 * 本文件**不 mock axios**：
 * - 用真实 `net.createServer` 接受连接后销毁 socket（请求已到达、响应永远不来），
 *   观察 axios 在真 socket 上抛出的 code；
 * - 同时验证 `HttpClient` 对「回调 POST」这类豁免 safeMethodsOnly 的通道会按
 *   网络错误做有界重试（maxRetries+1 次真实连接）。
 *
 * 说明：真实半开连接在 Node/OS 上可能表现为 EPIPE，也可能表现为 ECONNRESET
 * （本机实测两者都出现过，不能稳定制造 EPIPE）。因此确定性 EPIPE 分类由下面
 * 第一条「code 替身」用例锁定；真实 socket 用例只断言实际观察到的 code 落在
 * {EPIPE, ECONNRESET} 且同样被判为网络层错误。
 */
const BODY = 'x'.repeat(8_000_000);

interface HalfOpenServer {
  url: string;
  connectionCount: () => number;
  close: () => Promise<void>;
}

function startHalfOpenServer(): Promise<HalfOpenServer> {
  const sockets = new Set<Socket>();
  let connections = 0;

  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('error', () => {
      // 半开连接测试里客户端/服务端任一端的 ECONNRESET/EPIPE 都是预期现象。
    });
    socket.on('close', () => sockets.delete(socket));
    // 读到第一个数据块（请求行/头已到达）后立即销毁：响应永远不会返回，
    // 客户端在写剩余 body 或读响应时观察到 EPIPE/ECONNRESET。
    socket.once('data', () => socket.destroy());
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        connectionCount: () => connections,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

const errorCode = (error: unknown): string | undefined =>
  (error as { code?: string } | null)?.code;

describe('isNetworkLevelError: EPIPE（R254）', () => {
  it('EPIPE 是网络层错误，且进入可重试判定（确定性 code 替身）', () => {
    const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    expect(isNetworkLevelError(epipe)).toBe(true);
    expect(isRetryableError(epipe)).toBe(true);
  });

  it('EPIPE 与已有白名单成员并列，不误伤普通 Error', () => {
    expect(isNetworkLevelError(Object.assign(new Error(''), { code: 'EPIPE' }))).toBe(
      true,
    );
    expect(isNetworkLevelError(new Error('plain error'))).toBe(false);
  });
});

describe('真实 TCP 半开连接（R254）', () => {
  it('axios 实际观察到 EPIPE/ECONNRESET，isNetworkLevelError 判为 true', async () => {
    const server = await startHalfOpenServer();
    try {
      const error = await axios
        .post(`${server.url}/probe`, BODY, {
          // 避免 CI 环境 HTTP(S)_PROXY 把 127.0.0.1 请求劫走。
          proxy: false,
          timeout: 5_000,
          maxBodyLength: Infinity,
          maxContentLength: Infinity,
          // 每次重新建连，排除 keep-alive 复用旧连接的干扰。
          httpAgent: new Agent({ keepAlive: false }),
        })
        .then(
          () => null,
          (rejected: unknown) => rejected,
        );

      expect(error).toBeInstanceOf(Error);
      const code = errorCode(error);
      // 本机实测：EPIPE（write EPIPE）与 ECONNRESET（socket hang up /
      // write ECONNRESET）都会出现；不同 Node/OS 下可能是任一者。
      expect(['EPIPE', 'ECONNRESET']).toContain(code);
      expect(isNetworkLevelError(error)).toBe(true);
      expect(isRetryableError(error)).toBe(true);
    } finally {
      await server.close();
    }
  });

  it('回调 POST 在真实半开连接上按网络错误有界重试：maxRetries=1 ⇒ 2 次连接', async () => {
    const server = await startHalfOpenServer();
    try {
      const client = new HttpClient(server.url, 'token', undefined, undefined, {
        retry: { maxRetries: 1, minWaitMs: 1, maxWaitMs: 5 },
      });

      const error = await client
        .post('/api/executions/callback', BODY, {
          proxy: false,
          timeout: 5_000,
          maxBodyLength: Infinity,
        })
        .then(
          () => null,
          (rejected: unknown) => rejected,
        );

      expect(error).toBeInstanceOf(Error);
      expect(['EPIPE', 'ECONNRESET']).toContain(errorCode(error));
      expect(isNetworkLevelError(error)).toBe(true);
      // 若 EPIPE 漏出白名单：breakable=false ⇒ 只发 1 次，这里会红。
      expect(server.connectionCount()).toBe(2);
    } finally {
      await server.close();
    }
  });
});
