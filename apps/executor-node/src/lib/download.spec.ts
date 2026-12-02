import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';

jest.mock('../config', () => ({
  config: { token: 'test-shared-token', allowPrivateNetwork: true },
}));

// R63（2026-11-06）：本文件的被测对象是**下载机制**（Bearer 透传/跨主机换向时
// 剥 token/字节上限/超时/AbortSignal），不是 SSRF 闸——闸有专门的
// `ssrf-guard.spec.ts`。而本文件的夹具必须绑在 `127.0.0.1` 的本地 HTTP 服务器上，
// 契约 `networkPolicy.addresses.loopback.allowedUnderPrivateNetwork = false`
// （开关开启也不放行 loopback）落地后，真实闸会把每一个夹具 URL 都拒掉。
// 故此处把闸打桩，保持「下载机制」这一层的覆盖不受安全姿态影响。
jest.mock('./ssrf-guard', () => ({
  assertSafeHttpUrl: jest.fn(),
  assertSafeDnsResolution: jest.fn(async () => []),
}));

import { assertSafeDnsResolution } from './ssrf-guard';
import { downloadFile } from './download';

function listen(server: http.Server, host: string = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
}

/** Destroy client sockets, close idle keep-alive connections and await the
 *  close event so no server handle lingers into the next test. */
async function closeServer(server: http.Server, sockets?: Set<import('net').Socket>): Promise<void> {
  if (sockets) {
    for (const socket of sockets) socket.destroy();
  }
  server.closeAllConnections?.();
  await new Promise<void>((resolve, reject) =>
    server.close((err) =>
      err && (err as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING'
        ? reject(err)
        : resolve(),
    ),
  );
}

function tempDest(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acf-dl-')), 'pkg.bin');
}

/** downloadFile's partial-file cleanup is asynchronous (fs.unlink after
 *  stream destroy), so the rejection can surface before the unlink lands —
 *  wait for the file to actually disappear instead of racing the event loop. */
async function expectFileGone(dest: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (fs.existsSync(dest) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(fs.existsSync(dest)).toBe(false);
}

describe('downloadFile (shared Bearer downloader)', () => {
  it('routes an early stream-open failure (ENOENT parent dir) into the rejection, not an unhandled error event', async () => {
    // dest 的父目录不存在 → createWriteStream 立即以 open 错误失败，而 HTTP
    // 响应 50ms 后才到——错误事件发生时若不注册 'error' 监听器，会以 unhandled
    // 'error' 逃逸（曾把同 worker 的无关测试打挂）。修复后必须落到 reject。
    const server = http.createServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200);
        res.end('x');
      }, 50);
    });
    const port = await listen(server);
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-dl-gone-'));
    const badDest = path.join(base, 'missing-dir', 'pkg.bin');
    try {
      await expect(
        downloadFile(`http://127.0.0.1:${port}/pkg.zip`, badDest),
      ).rejects.toThrow(/ENOENT/);
    } finally {
      await closeServer(server);
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('sends the executor shared token as Bearer on the first request', async () => {
    const seen: Array<string | undefined> = [];
    const server = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(200);
      res.end('payload');
    });
    const port = await listen(server);
    const dest = tempDest();
    try {
      const bytes = await downloadFile(`http://127.0.0.1:${port}/pkg.zip`, dest);
      expect(seen).toEqual(['Bearer test-shared-token']);
      expect(bytes).toBe(7);
      expect(fs.readFileSync(dest, 'utf8')).toBe('payload');
    } finally {
      await closeServer(server);
    }
  });

  it('keeps the token for same-host redirects and strips it on cross-host redirects', async () => {
    // 确定性夹具（2026-12-03，Round 2 task-12）——旧夹具的根因与 token 逻辑无关：
    // 它把「另一台主机」写成 127.0.0.2，并假设整个 127/8 都路由到 loopback。
    // 该假设在 macOS 27 上不成立：`ifconfig lo0` 只有 127.0.0.1/32，没有 127/8
    // 别名，发往 127.0.0.2 的 SYN 被静默丢弃（不 RST、不 ICMP），于是 connect
    // 一直挂到 120s 整体 deadline，用例只能撞 jest 5s 超时。
    //
    // 跨主机判定在**生产代码里只取决于 URL 主机名**（download.ts 比
    // `nextUrl.hostname === new URL(url).hostname`），与两个名字解析到哪个 IP 无关。
    // 所以夹具改成：两个**不同主机名**经钉扎 lookup（R74-A1 的既有能力）都落到
    // 同一个 127.0.0.1 夹具端口——同主机/跨主机仍由主机名决定，连接却完全确定，
    // 零 DNS、零外网、零 127/8 依赖。
    const pinnedHosts: Record<string, string> = {
      'dl.test.invalid': '127.0.0.1',
      'cdn.test.invalid': '127.0.0.1',
    };
    (assertSafeDnsResolution as jest.Mock).mockImplementation(async (raw: string) => {
      const host = new URL(raw).hostname;
      const address = pinnedHosts[host];
      if (!address) throw new Error(`fixture: unexpected host ${host}`);
      return [{ address, family: 4 }];
    });

    const seen: Array<string | undefined> = [];
    const serverB = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(200);
      res.end('final');
    });
    const portB = await listen(serverB);
    const serverA = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      // /same → 同一主机名（仅端口不同）；/cross → 不同主机名。
      const target = req.url?.startsWith('/same')
        ? `http://dl.test.invalid:${portB}/final`
        : `http://cdn.test.invalid:${portB}/final`;
      res.writeHead(302, { location: target });
      res.end();
    });
    const portA = await listen(serverA);

    const dest1 = tempDest();
    const dest2 = tempDest();
    try {
      await downloadFile(`http://dl.test.invalid:${portA}/same`, dest1);
      expect(seen).toEqual(['Bearer test-shared-token', 'Bearer test-shared-token']);

      seen.length = 0;
      await downloadFile(`http://dl.test.invalid:${portA}/cross`, dest2);
      // 主机名不同 ⇒ Bearer 必须剥掉（共享令牌绝不发给非 admin 目标）。
      expect(seen).toEqual(['Bearer test-shared-token', undefined]);
    } finally {
      (assertSafeDnsResolution as jest.Mock).mockImplementation(async () => []);
      await closeServer(serverA);
      await closeServer(serverB);
    }
  });

  it('rejects on the overall deadline even when the server drips bytes slowly', async () => {
    const sockets = new Set<import('net').Socket>();
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-length': '1000' });
      res.write('chunk');
      // keep the socket open, drip another byte every 50ms forever
      const drip = setInterval(() => res.write('x'), 50);
      res.on('close', () => clearInterval(drip));
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    const port = await listen(server);
    const dest = tempDest();
    try {
      await expect(
        downloadFile(`http://127.0.0.1:${port}/slow.zip`, dest, { timeoutMs: 400 }),
      ).rejects.toThrow(/下载超时/);
    } finally {
      await closeServer(server, sockets);
    }
  }, 10_000);

  it('aborts when the response exceeds the byte cap', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200);
      res.end('x'.repeat(1000));
    });
    const port = await listen(server);
    const dest = tempDest();
    try {
      await expect(
        downloadFile(`http://127.0.0.1:${port}/big.zip`, dest, { maxBytes: 100 }),
      ).rejects.toThrow(/下载体积超过上限/);
      // the partial download must not linger
      await expectFileGone(dest);
    } finally {
      await closeServer(server);
    }
  }, 10_000);

  it('rejects HTTP error statuses and cleans the partial file', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end('nope');
    });
    const port = await listen(server);
    const dest = tempDest();
    try {
      await expect(downloadFile(`http://127.0.0.1:${port}/missing.zip`, dest)).rejects.toThrow(
        /下载失败，HTTP 状态码 404/,
      );
      await expectFileGone(dest);
    } finally {
      await closeServer(server);
    }
  }, 10_000);

  it('aborts an in-flight slow download via AbortSignal and removes the partial file', async () => {
    // NETOPT-F P2-2: onAbort → req.destroy() → reject('Download aborted') 这条
    // 承诺此前零单测——删掉 addEventListener('abort', onAbort) 全绿。慢滴 server
    // 保证下载挂起（整体 deadline 120s 远未到），abort 必须在对方响应当口生效。
    const sockets = new Set<import('net').Socket>();
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-length': '1000' });
      res.write('chunk');
      const drip = setInterval(() => res.write('x'), 50);
      res.on('close', () => clearInterval(drip));
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    const port = await listen(server);
    const dest = tempDest();
    try {
      const controller = new AbortController();
      const pending = downloadFile(`http://127.0.0.1:${port}/slow.zip`, dest, {
        signal: controller.signal,
      });
      // 等下载真正挂起（写流已开、响应已到），再 abort。
      await new Promise((r) => setTimeout(r, 150));
      controller.abort();
      await expect(pending).rejects.toThrow(/下载已中止/);
      await expectFileGone(dest);
    } finally {
      await closeServer(server, sockets);
    }
  }, 10_000);

  it('propagates the same AbortSignal through a redirect hop', async () => {
    // NETOPT-F P2-2: redirect 递归调用（download.ts:198）必须把 signal 透传给
    // 下一跳——漏传则 abort 只杀掉首跳、递归下载继续跑到整体 deadline。302 后
    // 第二跳挂起，abort 断言 reject 来自递归调用。
    const sockets = new Set<import('net').Socket>();
    const serverB = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-length': '1000' });
      res.write('chunk');
      const drip = setInterval(() => res.write('x'), 50);
      res.on('close', () => clearInterval(drip));
    });
    serverB.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    const portB = await listen(serverB);
    const serverA = http.createServer((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${portB}/final` });
      res.end();
    });
    const portA = await listen(serverA);
    const dest = tempDest();
    try {
      const controller = new AbortController();
      const pending = downloadFile(`http://127.0.0.1:${portA}/hop`, dest, {
        signal: controller.signal,
      });
      await new Promise((r) => setTimeout(r, 150));
      controller.abort();
      await expect(pending).rejects.toThrow(/下载已中止/);
      await expectFileGone(dest);
    } finally {
      await closeServer(serverA);
      await closeServer(serverB, sockets);
    }
  }, 10_000);

  it('rejects immediately when the signal is already aborted before the call', async () => {
    // NETOPT-F P2-2: 预检（download.ts:161-163）——abort 后再发起下载必须同步
    // reject 且不产生任何 HTTP 请求（server 请求计数保持 0）。
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests += 1;
      res.writeHead(200);
      res.end('x');
    });
    const port = await listen(server);
    const dest = tempDest();
    try {
      const controller = new AbortController();
      controller.abort();
      await expect(
        downloadFile(`http://127.0.0.1:${port}/pkg.zip`, dest, { signal: controller.signal }),
      ).rejects.toThrow(/下载已中止/);
      await new Promise((r) => setTimeout(r, 50));
      expect(requests).toBe(0);
    } finally {
      await closeServer(server);
    }
  }, 10_000);
});

// ── 2026-10-30 生产故障回归：TLS 握手中断的重试 ─────────────────────────
// 现场：`package_fetch_failed: 压缩包下载失败：Client network socket
// disconnected before secure TLS connection was established`。根因是下载路径
// 每次冷握手且零重试。以下用例钉住「连接期错误会重试、响应期错误不重试」。
describe('downloadFile retry (connection-phase failures)', () => {
  const net = require('net');
  const os = require('os');
  const path = require('path');

  let server: import('net').Server;
  let port = 0;
  let attempts = 0;
  let behaviour: 'reset-first-n' | 'reset-always' | 'ok' = 'reset-first-n';
  let resetCount = 0;

  beforeAll(async () => {
    server = net.createServer((sock: import('net').Socket) => {
      attempts += 1;
      if (behaviour === 'reset-always' || (behaviour === 'reset-first-n' && attempts <= resetCount)) {
        // 直接销毁底层连接，模拟「TLS 握手前被掐断」
        sock.destroy();
        return;
      }
      sock.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as import('net').AddressInfo).port;
  });

  afterAll(async () => {
    // keepAlive agent 的池内 socket 会让 server.close 一直等；先销毁连接再关。
    await new Promise<void>((resolve) => {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      server.close(() => resolve());
      setTimeout(resolve, 1000);
    });
  }, 10_000);

  beforeEach(() => {
    attempts = 0;
    resetCount = 0;
    behaviour = 'reset-first-n';
  });

  it('前两次连接被重置 → 第三次成功（重试生效）', async () => {
    resetCount = 2;
    const dest = path.join(os.tmpdir(), `acf-retry-${Date.now()}-${Math.random()}.txt`);
    // EXECUTOR_ALLOW_PRIVATE_NETWORK 放行 127.0.0.1，否则 SSRF 闸先拒
    process.env.EXECUTOR_ALLOW_PRIVATE_NETWORK = 'true';
    const bytes = await downloadFile(`http://127.0.0.1:${port}/pkg.zip`, dest, {
      sendAuth: false,
      timeoutMs: 10_000,
    });
    expect(bytes).toBe(2);
    expect(attempts).toBe(3);
    // removePartialFile 已在成功路径消费掉临时文件，这里容错清理
    try { fs.unlinkSync(dest); } catch { /* already gone */ }
  }, 20_000);

  it('连接持续失败 → 重试耗尽后抛错（不无限重试）', async () => {
    behaviour = 'reset-always';
    const dest = path.join(os.tmpdir(), `acf-retry-fail-${Date.now()}-${Math.random()}.txt`);
    process.env.EXECUTOR_ALLOW_PRIVATE_NETWORK = 'true';
    await expect(
      downloadFile(`http://127.0.0.1:${port}/pkg.zip`, dest, {
        sendAuth: false,
        timeoutMs: 10_000,
      }),
    ).rejects.toBeTruthy();
    // 3 次尝试（首次 + 2 次重试）
    expect(attempts).toBe(3);
  }, 20_000);
});
