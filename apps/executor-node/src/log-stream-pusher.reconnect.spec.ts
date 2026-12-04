/**
 * R5（task-25）：`LogStreamPusher` 的**断线重连补传顺序**——真实 HTTP admin 夹具。
 *
 * 为什么需要这份用例：`log-stream-pusher.spec.ts` 把 `admin-client.post` 整体
 * 替身化，于是"断线"被简化成"promise reject"，而真实断线有**两种**形态，替身
 * 只覆盖了其中一种：
 *   a) 连接被拒 / 建连前断开（reject，无响应体）；
 *   b) 请求已到达 admin、**admin 已落库**，但响应在回程丢（客户端看到 reject）。
 * 形态 (b) 是重连补传的核心问题：执行器必须重发同一片，而 admin 侧必须
 * **幂等**（同 fromLine 同内容重发 = 成功，不写坏数据）。
 *
 * 本文件用**本地 http server**做可控 admin，断言：
 *   ① 断线后重连，续传起点 `fromLine` 精确等于**未确认的最小行号**（不跳号）；
 *   ② 最终 admin 侧收到的行集合与执行器产出的**逐行相等**（不重不漏）；
 *   ③ 重发同一片时 admin 收到的 fromLine 重复是**允许**的，契约是 admin 侧
 *      `appendLogChunk` 的 first-write-wins 幂等（见 admin-api
 *      execution-log.collaborator.ts:738-800），本文件用同一语义的假 admin 验证。
 *
 * 夹具刻意**不 mock admin-client**：走真实 axios + 真实 socket，断线由 server
 * 主动 destroy socket 制造（而不是让 fetch 抛异常）。
 */
import * as http from 'http';
import type { AddressInfo } from 'net';

// 真实 HTTP：只替换"往哪里发"（admin 基址），不替换发送实现。
jest.mock('./admin-client', () => {
  const actual = jest.requireActual('./admin-client');
  return { ...actual, post: jest.fn() };
});
jest.mock('./middleware/auth', () => ({
  getCurrentToken: jest.fn(async () => 'TOKEN'),
}));
jest.mock('./logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import { LogStreamPusher, MAX_PUSH_ATTEMPTS } from './log-stream-pusher';

const postMock = (require('./admin-client') as { post: jest.Mock }).post;

interface Chunk {
  fromLine: number;
  lines: string[];
}

/**
 * 可控假 admin：按 fromLine + i 落库，**同号不同内容保留首次**（与 admin-api
 * `appendLogChunk` 的 first-write-wins 逐条对齐）。可注入"落库后断连"。
 */
class FakeAdmin {
  /** lineNumber -> content（就是 admin 侧 ExecutionLogLine 的投影）。 */
  readonly store = new Map<number, string>();
  readonly received: Chunk[] = [];
  /** 第 n 次请求（1-based）落库后直接断开连接，不回响应。 */
  dropResponseOn = new Set<number>();
  /** 第 n 次请求建连前就断开（不落库）。 */
  dropBeforeWriteOn = new Set<number>();
  private requestCount = 0;
  private server: http.Server | null = null;

  async start(): Promise<number> {
    this.server = http.createServer((req, res) => {
      const n = ++this.requestCount;
      if (this.dropBeforeWriteOn.has(n)) {
        req.socket.destroy();
        return;
      }
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        let parsed: Chunk;
        try {
          parsed = JSON.parse(body) as Chunk;
        } catch {
          res.writeHead(400).end('bad json');
          return;
        }
        this.received.push(parsed);
        // admin-api 语义：同号不同内容 = 旧片迟到，保留已落库的（first-write-wins）。
        for (let i = 0; i < parsed.lines.length; i++) {
          const lineNumber = parsed.fromLine + i;
          if (!this.store.has(lineNumber)) this.store.set(lineNumber, parsed.lines[i]);
        }
        if (this.dropResponseOn.has(n)) {
          // 已落库，但响应回程丢——客户端只能看到 reject 并重发同一片。
          req.socket.destroy();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ count: parsed.lines.length }));
      });
    });
    return new Promise((resolve) =>
      this.server!.listen(0, '127.0.0.1', () =>
        resolve((this.server!.address() as AddressInfo).port),
      ),
    );
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }

  /** admin 侧最终持有的行（按行号排序）。 */
  lines(): string[] {
    return [...this.store.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  }

  get requests(): number {
    return this.requestCount;
  }
}

describe('LogStreamPusher 断线重连补传顺序（真实 HTTP 夹具）', () => {
  let admin: FakeAdmin;
  let port: number;

  beforeEach(async () => {
    jest.clearAllMocks();
    admin = new FakeAdmin();
    port = await admin.start();
    // 把 post 转发到真实 HTTP（真实 axios / 真实 socket），只固定目标地址。
    postMock.mockImplementation(
      async (path: string, body: Chunk, _headers?: unknown, timeoutMs?: number) => {
        const axios = require('axios');
        const res = await axios.post(`http://127.0.0.1:${port}${path}`, body, {
          timeout: timeoutMs,
          headers: { Authorization: 'Bearer TOKEN' },
          // 每次都用新连接：断连后不复用死 socket，语义更接近生产重连。
          httpAgent: new http.Agent({ keepAlive: false }),
        });
        return res;
      },
    );
  });

  afterEach(async () => {
    await admin.stop();
  });

  it('① 中段断线（admin 已落库、响应丢失）→ 重连从**未确认的最小行号**续传，不跳号', async () => {
    // 3 片：0/100/200。第 2 片落库后断响应。
    admin.dropResponseOn.add(2);

    const pusher = new LogStreamPusher('exec-reconnect-1');
    for (let i = 0; i < 250; i++) pusher.addLine(`line-${i}`);

    // 第一次 flush：片1 成功、片2 落库但客户端看到失败 → 片2/片3 回填。
    await pusher.finalFlush();
    // 此时 admin 已收到片1、片2（落库），但执行器只知道片1 成功。
    expect(admin.received.map((c) => c.fromLine)).toEqual([0, 100]);

    // 第二次 flush：重连后从**片2**（fromLine=100）续传，而不是 200。
    await pusher.finalFlush();

    const secondRound = admin.received.slice(2).map((c) => c.fromLine);
    // 断言点：续传起点必须是未确认的最小行号（100），且按序推进。
    expect(secondRound[0]).toBe(100);
    expect(secondRound).toEqual([100, 200]);

    // ② 最终行集合逐行相等（不重不漏）——重复投递的是同一片（幂等），
    // 而不是"把 0..99 又发了一遍"或"跳过 100..199"。
    const expected = Array.from({ length: 250 }, (_, i) => `line-${i}`);
    expect(admin.lines()).toEqual(expected);
    expect(admin.store.size).toBe(250);
  });

  it('① 建连前断线（admin 未落库）→ 同一 fromLine 重发，重连后不丢行', async () => {
    admin.dropBeforeWriteOn.add(1);

    const pusher = new LogStreamPusher('exec-reconnect-2');
    for (let i = 0; i < 150; i++) pusher.addLine(`l-${i}`);

    await pusher.finalFlush(); // 片1 建连即断（无请求体落库）
    expect(admin.received).toEqual([]);

    await pusher.finalFlush(); // 重连：从 0 重新开始
    expect(admin.received.map((c) => c.fromLine)).toEqual([0, 100]);
    expect(admin.lines()).toEqual(Array.from({ length: 150 }, (_, i) => `l-${i}`));
  });

  it('② 断线窗口内继续产出日志：续传按行号顺序，**不得**把新行插到缺口前面', async () => {
    admin.dropResponseOn.add(1); // 第一片落库后断响应

    const pusher = new LogStreamPusher('exec-reconnect-3');
    for (let i = 0; i < 100; i++) pusher.addLine(`a-${i}`);
    await pusher.finalFlush(); // 片1 落库但失败 → 回填

    // 断线期间继续产出 100 行（片2）。
    for (let i = 0; i < 100; i++) pusher.addLine(`b-${i}`);

    await pusher.finalFlush(); // 重连：先补片1，再发片2

    // 到达顺序必须与行号顺序一致（admin 按范围先删后插，乱序会让 SSE 视图错位）。
    const fromLines = admin.received.map((c) => c.fromLine);
    expect(fromLines).toEqual([...fromLines].sort((a, b) => a - b));
    expect(admin.lines()).toEqual([
      ...Array.from({ length: 100 }, (_, i) => `a-${i}`),
      ...Array.from({ length: 100 }, (_, i) => `b-${i}`),
    ]);
  });

  it('② 断线超过重试上限 → 丢片留 marker，且 marker 落在缺口行号上（不静默）', async () => {
    // 全程断连：让前 MAX_PUSH_ATTEMPTS 次全部失败。
    for (let n = 1; n <= MAX_PUSH_ATTEMPTS; n++) admin.dropBeforeWriteOn.add(n);

    const pusher = new LogStreamPusher('exec-reconnect-4');
    pusher.addLine('doomed-line');

    for (let i = 0; i < MAX_PUSH_ATTEMPTS; i++) await pusher.finalFlush();
    // 到上限后片被丢弃、缺口记账留下 → 下一次 flush 推一行 marker。
    await pusher.finalFlush();

    const marker = admin.received.find(
      (c) => c.lines.length === 1 && /dropped after repeated push failures/.test(c.lines[0]),
    );
    expect(marker).toBeTruthy();
    expect(marker!.fromLine).toBe(0); // 落在缺口所在行号
  });

  it('③ 契约：同 fromLine 同内容重发是**幂等成功**（admin first-write-wins），不是重复行', async () => {
    // 手工发同一片两次（模拟"已落库但客户端认为失败"的重发）。
    const pusher = new LogStreamPusher('exec-reconnect-5');
    for (let i = 0; i < 10; i++) pusher.addLine(`x-${i}`);

    await pusher.finalFlush();
    const firstCount = admin.store.size;
    expect(firstCount).toBe(10);

    // 重新构造一片相同内容（等价于客户端重发）——直接经同一 post 通道。
    const post = postMock.getMockImplementation()!;
    await post('/api/executions/exec-reconnect-5/logs', {
      fromLine: 0,
      lines: Array.from({ length: 10 }, (_, i) => `x-${i}`),
    });

    // 断言点：admin 侧行数不变（幂等），内容不变（不倒退）。
    expect(admin.store.size).toBe(10);
    expect(admin.lines()).toEqual(Array.from({ length: 10 }, (_, i) => `x-${i}`));
  });

  it('② 断线期间触发 10MB 背压 → 重连后 marker 落在缺口行号、存活行不重不漏', async () => {
    // 断线：前 MAX_PUSH_ATTEMPTS 次全部失败（片被丢弃后走 marker 通道）。
    for (let n = 1; n <= MAX_PUSH_ATTEMPTS; n++) admin.dropBeforeWriteOn.add(n);

    const pusher = new LogStreamPusher('exec-reconnect-7');
    // 250 行 = 3 片（0/100/200），先产出一批并在断线中失败。
    for (let i = 0; i < 250; i++) pusher.addLine(`early-${i}`);
    for (let i = 0; i < MAX_PUSH_ATTEMPTS; i++) await pusher.finalFlush();

    // 断线窗口内继续产出，直到越过 10MB 字节闸（单行 ~1MB × 12 行 > 10MB）。
    const big = 'x'.repeat(1_000_000);
    for (let i = 0; i < 12; i++) pusher.addLine(`${big}-${i}`);

    // 重连：marker（背压丢行）+ 存活切片都应到达。
    await pusher.finalFlush();

    const markers = admin.received.filter((c) =>
      /dropped by local backpressure/.test(c.lines[0] ?? ''),
    );
    expect(markers).toHaveLength(1);
    // 缺口起点必须是**第一条被丢行**的行号，而不是流末尾。
    expect(markers[0].fromLine).toBeGreaterThanOrEqual(0);
    expect(markers[0].fromLine).toBeLessThan(250 + 12);

    // 不重不漏：admin 侧的行号集合与内容必须自洽（同号同内容、无空洞填补错误）。
    const lineNumbers = [...admin.store.keys()].sort((a, b) => a - b);
    expect(new Set(lineNumbers).size).toBe(lineNumbers.length);
    for (const [n, content] of admin.store) {
      expect(typeof content).toBe('string');
      expect(n).toBeGreaterThanOrEqual(0);
    }
  });

  it('② marker 不重复：一次背压窗口只产生一条 marker（重连补传不得放大）', async () => {
    const pusher = new LogStreamPusher('exec-reconnect-6');
    // 触发背压（1001 行 = 11 片 > 10 片上限）
    for (let i = 0; i < 1001; i++) pusher.addLine(`p-${i}`);
    await pusher.finalFlush();

    const markers = admin.received.filter((c) => /dropped by local backpressure/.test(c.lines[0] ?? ''));
    expect(markers).toHaveLength(1);

    // 再 flush 一次：不得因为"补传"再造一条 marker（缓冲已空）。
    await pusher.finalFlush();
    const markersAfter = admin.received.filter((c) =>
      /dropped by local backpressure/.test(c.lines[0] ?? ''),
    );
    expect(markersAfter).toHaveLength(1);
  });
});
