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
import { downloadFile, isSameOrigin } from './download';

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

  /**
   * R35 / Q3（P2）：`downloadFile` 的 dest 落在同 UID 任务可写的共享目录
   * （deploy 的 zipPath / update-package 的 tmpFile / pkg-cache 的 dest），
   * 预置末级符号链接就能把下载内容写穿到链接目标。这里用**真实 tmp FS +
   * 真实 symlink** 断言修复点本身，而不是只 mock `createWriteStream`。
   */
  describe('R35 / Q3：拒绝跟随预置的末级符号链接', () => {
    it('预置指向外部文件的 symlink → 拒绝且外部文件逐字节未变', async () => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-dl-symlink-'));
      const victim = path.join(base, 'victim.txt');
      const dest = path.join(base, 'pkg.bin');
      fs.writeFileSync(victim, 'ORIGINAL');
      try {
        fs.symlinkSync(victim, dest);
      } catch {
        // Windows 默认权限建不了 symlink：跳过本条，POSIX CI 覆盖真实语义。
        fs.rmSync(base, { recursive: true, force: true });
        return;
      }

      let requests = 0;
      const server = http.createServer((_req, res) => {
        requests += 1;
        res.writeHead(200);
        res.end('PWNED');
      });
      const port = await listen(server);
      try {
        await expect(
          downloadFile(`http://127.0.0.1:${port}/pkg.zip`, dest),
        ).rejects.toThrow(/符号链接|ELOOP/);
        // 关键断言：链接目标没有被 createWriteStream 跟随写入。
        expect(fs.readFileSync(victim, 'utf8')).toBe('ORIGINAL');
        // 链接本身仍在（拒绝发生在打开阶段，不是先写再删）。
        expect(fs.lstatSync(dest).isSymbolicLink()).toBe(true);
        // 打开阶段就失败 ⇒ 连 HTTP 请求都不该发出去。
        expect(requests).toBe(0);
      } finally {
        await closeServer(server);
        fs.rmSync(base, { recursive: true, force: true });
      }
    });

    it('已存在的普通文件仍按覆盖语义写入（不误拒）', async () => {
      const dest = tempDest();
      fs.writeFileSync(dest, 'OLD-CONTENT');
      const server = http.createServer((_req, res) => {
        res.writeHead(200);
        res.end('payload');
      });
      const port = await listen(server);
      try {
        const bytes = await downloadFile(`http://127.0.0.1:${port}/pkg.zip`, dest);
        expect(bytes).toBe(7);
        expect(fs.readFileSync(dest, 'utf8')).toBe('payload');
        expect(fs.lstatSync(dest).isSymbolicLink()).toBe(false);
      } finally {
        await closeServer(server);
      }
    });

    it('不存在的 dest 正常创建（首次下载语义不变）', async () => {
      const dest = tempDest();
      expect(fs.existsSync(dest)).toBe(false);
      const server = http.createServer((_req, res) => {
        res.writeHead(200);
        res.end('payload');
      });
      const port = await listen(server);
      try {
        await downloadFile(`http://127.0.0.1:${port}/pkg.zip`, dest);
        expect(fs.readFileSync(dest, 'utf8')).toBe('payload');
      } finally {
        await closeServer(server);
      }
    });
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

  // ── task-18：重定向鉴权判据 = origin（scheme + host + port）─────────────
  //
  // 判据是纯函数 `isSameOrigin`，所以**矩阵主体用纯单测**覆盖（含 https→http
  // 降级与 http→https 升级——这两种形态要真跑就得起 TLS 夹具，而它们与「换
  // 端口」走的是同一条比较路径，真跑只验证「这条路径确实接在生产分支上」）。
  // 后面两条真 HTTP 用例负责证明接线正确。
  describe('task-18：同 origin 才保留 Bearer', () => {
    it.each([
      // [说明, 首跳, 目标, 期望保留]
      ['同 scheme 同 host 同 port', 'http://a.test:8080/x', 'http://a.test:8080/y', true],
      ['端口省略 == 默认端口（http:80）', 'http://a.test/x', 'http://a.test:80/y', true],
      ['端口省略 == 默认端口（https:443）', 'https://a.test/x', 'https://a.test:443/y', true],
      ['相对重定向（同 origin）', 'http://a.test:8080/x', 'http://a.test:8080/other/y', true],
      ['换端口 ⇒ 剥离', 'http://a.test:8080/x', 'http://a.test:9090/y', false],
      ['https → http 降级（同 host 同 port）⇒ 剥离', 'https://a.test:443/x', 'http://a.test:443/y', false],
      ['https → http 降级（默认端口）⇒ 剥离', 'https://a.test/x', 'http://a.test/y', false],
      ['http → https 升级 ⇒ 同样剥离（不设特例）', 'http://a.test/x', 'https://a.test/y', false],
      ['换主机 ⇒ 剥离', 'http://a.test:8080/x', 'http://b.test:8080/y', false],
      ['主机名不同但解析到同一 IP ⇒ 仍剥离（判据只看 URL）', 'http://a.test/x', 'http://127.0.0.1/x', false],
    ])('%s', (_label, from, to, expected) => {
      expect(isSameOrigin(to, from)).toBe(expected);
    });

    it('无法解析的 URL ⇒ fail-closed（按跨 origin 处理，剥 token）', () => {
      expect(isSameOrigin('not a url', 'http://a.test/x')).toBe(false);
      expect(isSameOrigin('http://a.test/x', 'not a url')).toBe(false);
    });
  });

  /** 让两个主机名都经钉扎 lookup 落到 127.0.0.1 的同一端口（确定性夹具）。 */
  function pinHostsToLocalhost(): void {
    (assertSafeDnsResolution as jest.Mock).mockImplementation(async (raw: string) => {
      const host = new URL(raw).hostname;
      if (host !== 'dl.test.invalid' && host !== 'cdn.test.invalid') {
        throw new Error(`fixture: unexpected host ${host}`);
      }
      return [{ address: '127.0.0.1', family: 4 }];
    });
  }

  it('keeps the Bearer on a same-origin redirect (absolute and relative)', async () => {
    pinHostsToLocalhost();
    const seen: Array<string | undefined> = [];
    // 同 origin 才保留：这里让 A 把 /same 重定向到同 origin 的 /final
    //（仍在 A 上），再由 A 正常回包。
    const serverA = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      if (req.url === '/same') {
        res.writeHead(302, { location: '/final' }); // 相对重定向 ⇒ 同 origin
        res.end();
        return;
      }
      res.writeHead(200);
      res.end('final');
    });
    const portA = await listen(serverA);
    const dest = tempDest();
    try {
      const bytes = await downloadFile(`http://dl.test.invalid:${portA}/same`, dest);
      expect(bytes).toBe(5);
      expect(seen).toEqual(['Bearer test-shared-token', 'Bearer test-shared-token']);
    } finally {
      (assertSafeDnsResolution as jest.Mock).mockImplementation(async () => []);
      await closeServer(serverA);
    }
  });

  it('strips the Bearer when the redirect changes the port (same host, same scheme)', async () => {
    pinHostsToLocalhost();
    const seen: Array<string | undefined> = [];
    const serverB = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(200);
      res.end('final');
    });
    const portB = await listen(serverB);
    const serverA = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      // 同主机名、同 scheme、**换端口** —— 旧判据（hostname）会保留 token。
      res.writeHead(302, { location: `http://dl.test.invalid:${portB}/final` });
      res.end();
    });
    const portA = await listen(serverA);
    const dest = tempDest();
    try {
      await downloadFile(`http://dl.test.invalid:${portA}/hop`, dest);
      expect(seen).toEqual(['Bearer test-shared-token', undefined]);
    } finally {
      (assertSafeDnsResolution as jest.Mock).mockImplementation(async () => []);
      await closeServer(serverA);
      await closeServer(serverB);
    }
  });

  it('strips the Bearer on a cross-host redirect', async () => {
    pinHostsToLocalhost();
    const seen: Array<string | undefined> = [];
    const serverB = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(200);
      res.end('final');
    });
    const portB = await listen(serverB);
    const serverA = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(302, { location: `http://cdn.test.invalid:${portB}/final` });
      res.end();
    });
    const portA = await listen(serverA);
    const dest = tempDest();
    try {
      await downloadFile(`http://dl.test.invalid:${portA}/cross`, dest);
      expect(seen).toEqual(['Bearer test-shared-token', undefined]);
    } finally {
      (assertSafeDnsResolution as jest.Mock).mockImplementation(async () => []);
      await closeServer(serverA);
      await closeServer(serverB);
    }
  });

  it('exceeding maxRedirects still fails with the original message (no auth regression)', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(302, { location: `/loop${req.url}` });
      res.end();
    });
    const port = await listen(server);
    const dest = tempDest();
    try {
      await expect(
        downloadFile(`http://127.0.0.1:${port}/loop`, dest, { maxRedirects: 2 }),
      ).rejects.toThrow(/重定向次数过多/);
      await expectFileGone(dest);
    } finally {
      await closeServer(server);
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

/**
 * R35 / Q3：Windows 没有 `fs.constants.O_NOFOLLOW`（undefined），走
 * "lstat 预检 + open 后 fstat dev/ino 比对" 的 fallback。POSIX 本机永远进不到
 * 这条分支，但**不覆盖它**就等于把 Windows 的写穿防护留成无人验证的代码。
 *
 * 这里用 `jest.isolateModules` 给 download 模块注入一份
 * `O_NOFOLLOW: undefined` 的 fs shim（其余函数/常量仍是真实 fs），在不给生产
 * 代码加测试专用参数的前提下，于真实 tmp FS 上演练该分支：
 *   · 预置末级 symlink → 仍拒绝，链接目标逐字节未变；
 *   · 已存在普通文件 → 仍覆盖（fallback 的 ftruncate 等价 O_TRUNC）；
 *   · 不存在文件 → 仍正常创建。
 */
describe('downloadFile Windows fallback（O_NOFOLLOW 缺失）', () => {
  function loadFallbackDownloader(): typeof import('./download') {
    const realFs: typeof import('fs') = jest.requireActual('fs');
    const shimmedFs = {
      ...realFs,
      constants: { ...realFs.constants, O_NOFOLLOW: undefined },
    } as unknown as typeof import('fs');
    jest.doMock('fs', () => shimmedFs);
    let isolated: typeof import('./download') | undefined;
    try {
      jest.isolateModules(() => {
        isolated = require('./download') as typeof import('./download');
      });
    } finally {
      jest.dontMock('fs');
    }
    if (!isolated) throw new Error('isolated download module missing');
    return isolated;
  }

  it('fallback 仍拒绝 symlink，且普通覆盖/新建语义不变（真实 tmp FS）', async () => {
    const fallback = loadFallbackDownloader();
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-dl-fallback-'));
    const linkedDest = path.join(base, 'linked.bin');
    const victim = path.join(base, 'victim.txt');
    fs.writeFileSync(victim, 'ORIGINAL');
    let symlinkReady = true;
    try {
      fs.symlinkSync(victim, linkedDest);
    } catch {
      // Windows 默认权限建不了 symlink：跳过链接断言，覆盖/新建仍照常跑。
      symlinkReady = false;
    }
    const existingDest = path.join(base, 'existing.bin');
    const freshDest = path.join(base, 'fresh.bin');
    fs.writeFileSync(existingDest, 'OLD-CONTENT');

    const server = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('payload');
    });
    const port = await listen(server);
    const url = `http://127.0.0.1:${port}/pkg.zip`;
    try {
      if (symlinkReady) {
        await expect(fallback.downloadFile(url, linkedDest)).rejects.toThrow(/符号链接|ELOOP/);
        expect(fs.readFileSync(victim, 'utf8')).toBe('ORIGINAL');
      }

      await fallback.downloadFile(url, existingDest);
      expect(fs.readFileSync(existingDest, 'utf8')).toBe('payload');

      await fallback.downloadFile(url, freshDest);
      expect(fs.readFileSync(freshDest, 'utf8')).toBe('payload');
    } finally {
      await closeServer(server);
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
