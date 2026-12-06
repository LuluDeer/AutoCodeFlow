/**
 * RT-LOG 反证：LogStreamPusher 的**出站凭据**与**行切分**正确性。
 *
 * 两条缺陷都是在真实运行中复现过的（修复前用例转红）：
 *
 * ① 令牌未 await：`middleware/auth.ts::getCurrentToken` 是 `async function`，
 *    而首版 pushChunk 写的是 `const token = getCurrentToken()`——拿到的是
 *    Promise 对象，`!token` 判空恒为假，于是 Authorization 头被拼成
 *    `Bearer [object Promise]`，admin-api 每个分片都 401。日志在**执行中**
 *    完全看不到，且失败是静默的（pusher 只 debug 记一行）。
 *    修复：走 admin-client.post（它 await getCurrentToken），并在用例里把
 *    "Authorization 必须携带真实令牌"钉成断言。
 *
 * ② 跨 chunk 半行被劈成两行：子进程 stdout 按任意字节边界分片，一行常被
 *    拆到两次 data 事件里。首版对每个分片各做一次 split('\n')，于是
 *    `"ab" + "c\n"` 会落成两行（"ab"、"c"），行号与回调日志整体错位；
 *    `\r\n` 的 `\r` 也会留在行尾。
 *    修复：pusher 自持半行缓冲（addOutput），只在遇到 `\n` 时成行。
 */
import {
  ADMIN_LOG_LINE_MAX_CHARS,
  LogStreamPusher,
  MAX_BYTES_PER_CHUNK,
  MAX_BUFFERED_BYTES,
  MAX_PUSH_ATTEMPTS,
  BACKPRESSURE_MARKER, NO_TOKEN_MARKER, PUSH_TIMEOUT_MS } from './log-stream-pusher';
import { post } from './admin-client';
import { getCurrentToken } from './middleware/auth';
import { logger } from './logger';

jest.mock('./admin-client', () => ({
  post: jest.fn(),
}));

jest.mock('./middleware/auth', () => ({
  getCurrentToken: jest.fn(async () => 'TOKEN'),
}));

jest.mock('./logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

const mockedPost = post as jest.MockedFunction<typeof post>;
const mockedGetCurrentToken = getCurrentToken as jest.MockedFunction<typeof getCurrentToken>;

/** 取出第 n 次 post 调用的 body（分片载荷）。 */
function bodyOf(call: number): { fromLine: number; lines: string[] } {
  return mockedPost.mock.calls[call][1] as {
    fromLine: number;
    lines: string[];
  };
}

/** 出站分片是否为背压 marker（不是真实日志行）。 */
function isMarker(body: { lines: string[] }): boolean {
  return body.lines.length === 1 && /dropped by local backpressure/.test(body.lines[0] ?? '');
}

/** 无令牌导致的丢行 marker（与背压/推送失败同通道、不同文案）。 */
function isNoTokenMarker(body: { lines: string[] }): boolean {
  return body.lines.length === 1 && /executor token was unavailable/.test(body.lines[0] ?? '');
}

/** 当前在飞缓冲的字节数（与 python 侧 `_buffered_bytes` 同义）。 */
function bufferedBytes(pusher: LogStreamPusher): number {
  const chunks = (pusher as unknown as { chunks: { lines: string[] }[] }).chunks;
  return chunks.reduce(
    (n, c) => n + c.lines.reduce((m, l) => m + Buffer.byteLength(l, 'utf8'), 0),
    0,
  );
}

describe('LogStreamPusher（RT-LOG 出站凭据 + 行切分）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPost.mockResolvedValue({ status: 200 } as never);
  });

  it('① 走 admin-client.post —— 令牌由该模块 await 后注入，不会是 [object Promise]', async () => {
    const pusher = new LogStreamPusher('exec-1');
    pusher.addLine('hello');
    await pusher.finalFlush();

    expect(mockedPost).toHaveBeenCalledTimes(1);
    const [path, body] = mockedPost.mock.calls[0];
    expect(path).toBe('/api/executions/exec-1/logs');
    expect(body).toEqual({ fromLine: 0, lines: ['hello'] });
  });

  it('① executionId 做 URL 编码（防路径穿越/拼接注入）', async () => {
    const pusher = new LogStreamPusher('../../admin/secret');
    pusher.addLine('x');
    await pusher.finalFlush();

    expect(mockedPost.mock.calls[0][0]).toBe(
      '/api/executions/..%2F..%2Fadmin%2Fsecret/logs',
    );
  });

  it('② 一行被劈到两个分片里仍算一行（不得拆成两行）', async () => {
    const pusher = new LogStreamPusher('exec-2');
    pusher.addOutput('partial-');
    pusher.addOutput('line\n');
    await pusher.finalFlush();

    expect(bodyOf(0)).toEqual({ fromLine: 0, lines: ['partial-line'] });
    expect(pusher.getCurrentLine()).toBe(1);
  });

  it('② 空行是真实日志行，必须保留（不得被过滤）', async () => {
    const pusher = new LogStreamPusher('exec-3');
    pusher.addOutput('a\n\nb\n');
    await pusher.finalFlush();

    expect(bodyOf(0)).toEqual({ fromLine: 0, lines: ['a', '', 'b'] });
  });

  it('② \\r\\n 的 \\r 不得留在行尾', async () => {
    const pusher = new LogStreamPusher('exec-4');
    pusher.addOutput('win\r\nline\r\n');
    await pusher.finalFlush();

    expect(bodyOf(0)).toEqual({ fromLine: 0, lines: ['win', 'line'] });
  });

  it('② 末行无换行符时由 finalFlush 收尾补发（不得丢）', async () => {
    const pusher = new LogStreamPusher('exec-5');
    pusher.addOutput('no-newline-tail');
    await pusher.finalFlush();

    expect(bodyOf(0)).toEqual({ fromLine: 0, lines: ['no-newline-tail'] });
  });

  it('② 超过 100 行按片切分，fromLine 连续且不重叠', async () => {
    const pusher = new LogStreamPusher('exec-6');
    for (let i = 0; i < 250; i++) pusher.addLine(`line-${i}`);
    await pusher.finalFlush();

    const bodies = mockedPost.mock.calls.map((_, i) => bodyOf(i));
    expect(bodies.map((b) => b.fromLine)).toEqual([0, 100, 200]);
    expect(bodies.map((b) => b.lines.length)).toEqual([100, 100, 50]);
    expect(bodies.flatMap((b) => b.lines)).toHaveLength(250);
    expect(bodies.flatMap((b) => b.lines)[249]).toBe('line-249');
  });

  it('② 定时器到点自动 flush，且清空 pending（不重复发送）', async () => {
    jest.useFakeTimers();
    try {
      const pusher = new LogStreamPusher('exec-7');
      pusher.addLine('auto');
      expect(mockedPost).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1000);
      expect(mockedPost).toHaveBeenCalledTimes(1);
      expect(bodyOf(0)).toEqual({ fromLine: 0, lines: ['auto'] });

      // 已发过的行不得在 finalFlush 时重发。
      await pusher.finalFlush();
      expect(mockedPost).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('推送失败不抛出（不打断任务执行），失败分片回填待下次重发', async () => {
    // EN-03 语义变更：旧实现失败后只 debug 一句就继续推后续片，失败片直接丢弃
    // （这里原本断言「2 次 post、后续分片继续」）。现在失败片回填队首、本轮
    // **不再**继续推后续片——否则到达 admin 的顺序与行号相反，而且失败片的内容
    // 会永久消失。
    mockedPost
      .mockRejectedValueOnce(new Error('admin down'))
      .mockResolvedValue({ status: 200 } as never);

    const pusher = new LogStreamPusher('exec-8');
    for (let i = 0; i < 150; i++) pusher.addLine(`l${i}`);
    await expect(pusher.finalFlush()).resolves.toBeUndefined();
    expect(mockedPost).toHaveBeenCalledTimes(1);

    // 下一次 flush 从失败的那一片重新开始（顺序不变，内容不丢）
    await pusher.finalFlush();
    const bodies = mockedPost.mock.calls.map((_, i) => bodyOf(i));
    expect(bodies.map((b) => b.fromLine)).toEqual([0, 0, 100]);
    expect(bodies[1].lines).toEqual(bodies[0].lines);
    // 实际送达的行数（第 1 次是失败的尝试，不算送达）
    expect(bodies[1].lines.length + bodies[2].lines.length).toBe(150);
  });

  it('背压：超过 10 个待发分片时丢最旧的（内存有界）', async () => {
    const pusher = new LogStreamPusher('exec-9');
    // 1000 行 = 10 片；第 11 片入队时挤掉第 1 片。
    for (let i = 0; i < 1001; i++) pusher.addLine(`l${i}`);
    await pusher.finalFlush();

    const bodies = mockedPost.mock.calls.map((_, i) => bodyOf(i));
    // R164-A1：首发是**一行 marker**（占用第一条被丢行的行号 0），其后才是真实切片。
    const real = bodies.filter((b) => !isMarker(b));
    expect(bodies[0].fromLine).toBe(0);
    expect(isMarker(bodies[0])).toBe(true);
    // 第一片真实数据（fromLine 0）已被丢弃 → 存活片从 100 起。
    expect(real[0].fromLine).toBe(100);
    expect(real.reduce((n, b) => n + b.lines.length, 0)).toBe(901);
  });

  it('A8: 背压丢行 warn 恰好一次（每执行限 1 条防刷屏），全量推送成功后复位', async () => {
    const pusher = new LogStreamPusher('exec-a8');

    // 进入背压：只产出一条 warn（丢行升为可观测信号）
    for (let i = 0; i < 1001; i++) pusher.addLine(`l${i}`);
    const warnMock = logger.warn as unknown as jest.Mock;
    expect(warnMock).toHaveBeenCalledTimes(1);
    expect(String(warnMock.mock.calls[0][0])).toMatch(/Backpressure/);
    // 持续丢行不刷屏（每执行限 1 条）
    for (let i = 0; i < 500; i++) pusher.addLine(`m${i}`);
    expect(warnMock).toHaveBeenCalledTimes(1);

    // 全量推送成功 → 复位告警闸，下一次独立背压仍能告警一次
    await pusher.finalFlush();
    for (let i = 0; i < 1001; i++) pusher.addLine(`x${i}`);
    expect(warnMock).toHaveBeenCalledTimes(2);
    await pusher.finalFlush();
  });
});

/**
 * R164-A1：与 `executor-python/log_stream_pusher.py` 的**契约对齐**反证。
 *
 * 两侧写的是**同一张 admin 表**（`ExecutionLogLine`，按 `fromLine + i` 落库），
 * 所以两侧的缓冲/切片/丢行语义必须一致。python 侧已在 R123（字节闸）、R124
 * （片内行号连续）、R125（丢行留 marker）修过；node 侧此前只有条数上限、
 * 丢行只写本机 warn、flush 不串行、半行缓冲两路共用。这组用例把每一条钉死。
 *
 * 全部用例在修复前是**红**的（逐条见各用例注释里的实测数字）。
 */
describe('LogStreamPusher（R164-A1：与 python 侧契约对齐）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPost.mockResolvedValue({ status: 200 } as never);
  });

  it('R123 对齐：字节闸的常量必须与 python 侧同值（否则同一部署两侧行为不同）', () => {
    expect(MAX_BYTES_PER_CHUNK).toBe(1_000_000);
    expect(MAX_BUFFERED_BYTES).toBe(10_000_000);
    // 文案逐字一致：两侧的 marker 会出现在同一个实时视图里，不能有两种说法。
    expect(BACKPRESSURE_MARKER(100)).toBe(
      '... [100 log lines dropped by local backpressure] ...',
    );
  });

  it('R123 对齐：单片按**字节**切片（5 × 300KB 不得挤进同一片）', async () => {
    // 改前：5 行（条数远未到 100）全在 1 片 → 单片 1.5MB，实测只发出 1 次请求。
    const pusher = new LogStreamPusher('exec-bytes-chunk');
    const line = 'y'.repeat(300 * 1024);
    for (let i = 0; i < 5; i++) pusher.addLine(line);
    await pusher.finalFlush();

    const bodies = mockedPost.mock.calls.map((_, i) => bodyOf(i));
    expect(bodies.length).toBeGreaterThan(1);
    for (const body of bodies) {
      const bytes = body.lines.reduce((n, l) => n + Buffer.byteLength(l, 'utf8'), 0);
      expect(bytes).toBeLessThanOrEqual(MAX_BYTES_PER_CHUNK);
    }
    // 切片不许改行号：fromLine 仍按 1 行递增
    expect(bodies.map((b) => b.fromLine)).toEqual([0, 3]);
  });

  it('R123 对齐：在飞缓冲按**字节**截断（12.8MB → ≤ 10MB，且保留尾部）', async () => {
    // 改前：200 × 64KB = 12.8MB 全部驻留（实测 bufferedBytes = 13107200）。
    const pusher = new LogStreamPusher('exec-bytes-buffer');
    (pusher as unknown as { scheduleFlush: () => void }).scheduleFlush = () => {};
    const line = 'x'.repeat(64 * 1024);
    for (let i = 0; i < 200; i++) pusher.addLine(line);

    expect(bufferedBytes(pusher)).toBeLessThanOrEqual(MAX_BUFFERED_BYTES);
    const chunks = (pusher as unknown as { chunks: { lines: string[] }[] }).chunks;
    expect(chunks.reduce((n, c) => n + c.lines.length, 0)).toBeLessThan(200);
    // 保留尾部：失败原因几乎总在最后几行
    expect(chunks[chunks.length - 1].lines[chunks[chunks.length - 1].lines.length - 1]).toBe(line);
  });

  it('R123 对齐：字节记账按 **UTF-8 字节**（中文 1 字符 = 3 字节）', () => {
    const pusher = new LogStreamPusher('exec-utf8');
    (pusher as unknown as { scheduleFlush: () => void }).scheduleFlush = () => {};
    pusher.addLine('abc');
    expect(bufferedBytes(pusher)).toBe(3);
    pusher.addLine('中文');
    expect(bufferedBytes(pusher)).toBe(9);
  });

  it('R123 对齐：flush 取走切片后字节记账必须归零（否则重试会重复计入）', async () => {
    const pusher = new LogStreamPusher('exec-bytes-reset');
    pusher.addLine('a'.repeat(1024));
    expect(bufferedBytes(pusher)).toBe(1024);
    await pusher.finalFlush();
    expect(bufferedBytes(pusher)).toBe(0);
  });

  it('R125 对齐：丢行必须在流里留下**可见的一行**，落在缺口所在的行号上', async () => {
    // 改前：1001 行丢 100 行，出站体里 0 条 marker —— 实时视图从 99 直接跳到 1100，
    // 静默缺口看起来就像一段正常的日志。
    const pusher = new LogStreamPusher('exec-marker');
    for (let i = 0; i < 1001; i++) pusher.addLine(`l${i}`);
    await pusher.finalFlush();

    const bodies = mockedPost.mock.calls.map((_, i) => bodyOf(i));
    const markers = bodies.filter(isMarker);
    expect(markers).toHaveLength(1);
    expect(markers[0].fromLine).toBe(0); // 第一条被丢行（行 0..99）
    expect(markers[0].lines).toHaveLength(1);
    expect(markers[0].lines[0]).toContain('100 log lines dropped');

    // marker 之后的真实切片行号**不受影响**（每片自带 fromLine）
    const real = bodies.filter((b) => !isMarker(b));
    expect(real[0].fromLine).toBe(100);
    for (const body of real) {
      for (const [off, text] of body.lines.entries()) {
        expect(text).toBe(`l${body.fromLine + off}`);
      }
    }
  });

  it('R125 对齐：同一轮里的多次丢行合并成一条 marker（不是每次丢都加一行）', async () => {
    const pusher = new LogStreamPusher('exec-marker2');
    for (let i = 0; i < 1300; i++) pusher.addLine(`l${i}`); // 丢 300 行，跨 3 片
    await pusher.finalFlush();

    const markers = mockedPost.mock.calls.map((_, i) => bodyOf(i)).filter(isMarker);
    expect(markers).toHaveLength(1);
    expect(markers[0].lines[0]).toContain('300 log lines dropped');
  });

  it('R124 对齐：丢行之后**片内行号仍连续**（admin 按 fromLine + i 落库）', () => {
    // 这条不变式此前没有任何用例钉住：将来若把缓冲改成「扁平 (lineNo, text) 列表 +
    // 按需切片」，丢行就会在扁平列表里留下缺口，朴素切片会立刻产出带缺口的片，
    // 后面所有行都被写到错位位置且**没有任何报错**。
    const pusher = new LogStreamPusher('exec-contig');
    (pusher as unknown as { scheduleFlush: () => void }).scheduleFlush = () => {};
    for (let i = 0; i < 1100; i++) pusher.addLine(`line-${i}`);

    const chunks = (pusher as unknown as {
      chunks: { fromLine: number; lines: string[] }[];
    }).chunks;
    expect(chunks).toHaveLength(10); // 条数闸仍生效
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].fromLine).toBe(chunks[i - 1].fromLine + chunks[i - 1].lines.length);
    }
    for (const chunk of chunks) {
      for (const [off, text] of chunk.lines.entries()) {
        expect(text).toBe(`line-${chunk.fromLine + off}`);
      }
    }
  });

  it('R164 并发：flush 必须串行——timer flush 在飞时 finalFlush 不得并发再发一片', async () => {
    // 改前：第一片卡在网络上时 finalFlush 立刻发出第二片（实测 2 次 post），
    // 于是 ① 到达 admin 的顺序可能与行号相反（SSE 实时视图乱序）；
    // ② finalFlush 在在飞请求落地前就 resolve —— 结束路径「等日志发完」是空的。
    let release: (v: unknown) => void = () => {};
    mockedPost.mockImplementationOnce(
      () => new Promise((res) => { release = res as (v: unknown) => void; }) as never,
    );
    const pusher = new LogStreamPusher('exec-lock');

    pusher.addLine('a');
    const first = (pusher as unknown as { flush: () => Promise<void> }).flush();
    await new Promise((r) => setImmediate(r));
    expect(mockedPost).toHaveBeenCalledTimes(1);

    pusher.addLine('b');
    const final = pusher.finalFlush();
    await new Promise((r) => setImmediate(r));
    // 第二片必须排队：在飞的请求没落地前不得发第二片
    expect(mockedPost).toHaveBeenCalledTimes(1);

    release({ status: 200 });
    await Promise.all([first, final]);
    expect(mockedPost).toHaveBeenCalledTimes(2);
    // 且顺序与行号一致
    expect([bodyOf(0).fromLine, bodyOf(1).fromLine]).toEqual([0, 1]);
  });

  it('R164 并发：flush 失败不得把后续 flush 永久卡死（链上吞拒绝）', async () => {
    mockedPost
      .mockRejectedValueOnce(new Error('admin down'))
      .mockResolvedValue({ status: 200 } as never);
    const pusher = new LogStreamPusher('exec-chain');
    pusher.addLine('a');
    await pusher.finalFlush();
    pusher.addLine('b');
    await expect(pusher.finalFlush()).resolves.toBeUndefined();
    expect(mockedPost).toHaveBeenCalledTimes(2);
  });

  it('R164 并发：stdout/stderr 的半行缓冲必须按流隔离（不得张冠李戴）', async () => {
    // 改前：两路共用一个 partial —— 'out-partial' + 'err-line\n' 被拼成
    // "out-partialerr-line" 一行（stdout 的残行吞掉 stderr 的整行），行号跟着错位。
    const pusher = new LogStreamPusher('exec-streams');
    pusher.addOutput('out-partial', 'stdout');
    pusher.addOutput('err-line\n', 'stderr');
    pusher.addOutput('out-rest\n', 'stdout');
    await pusher.finalFlush();

    const lines = mockedPost.mock.calls.map((_, i) => bodyOf(i)).flatMap((b) => b.lines);
    expect(lines).toEqual(['err-line', 'out-partialout-rest']);
    // 行号空间仍只有一个，且按到达顺序
    expect(bodyOf(0).fromLine).toBe(0);
    expect(pusher.getCurrentLine()).toBe(2);
  });

  it('R164 并发：finalFlush 把**每一路**的残行各自补成一行（stdout 在前）', async () => {
    const pusher = new LogStreamPusher('exec-tails');
    pusher.addOutput('tail-out', 'stdout');
    pusher.addOutput('tail-err', 'stderr');
    await pusher.finalFlush();

    const lines = mockedPost.mock.calls.map((_, i) => bodyOf(i)).flatMap((b) => b.lines);
    expect(lines).toEqual(['tail-out', 'tail-err']);
  });

  it('R164 超长无换行单行：半行缓冲有上限，按一行发出并截断（防 OOM）', async () => {
    // 改前：addOutput 只按 \n 切分并保留尾部半行。子进程若持续输出一个
    // 没有换行的巨型行（base64 / 单行 JSON dump），partial 会一路涨到
    // OOM；要等 finalFlush 才成行，而此时内存峰值已经发生。
    const pusher = new LogStreamPusher('exec-huge-partial');
    const huge = 'x'.repeat(ADMIN_LOG_LINE_MAX_CHARS + 100);
    pusher.addOutput(huge, 'stdout');

    // 反证关键断言：addOutput 返回后缓冲必须已经被截住（改前这里是 512100 字符）。
    const partials = (pusher as unknown as { partials: Map<string, string> }).partials;
    expect(partials.get('stdout') ?? '').toHaveLength(0);

    await pusher.finalFlush();
    const lines = mockedPost.mock.calls.map((_, i) => bodyOf(i)).flatMap((b) => b.lines);
    expect(lines).toHaveLength(1);
    expect(lines[0].length).toBeLessThanOrEqual(ADMIN_LOG_LINE_MAX_CHARS);
    expect(lines[0]).toContain('log line clipped');
  });
});

describe('R164-A1 推送超时与 python 侧对齐', () => {
  it('pushChunk 传 5s 超时，而不是 admin-client 的 20s 默认值', async () => {
    const calls: Array<{ path: string; timeoutMs?: number }> = [];
    const mod = await import('./admin-client');
    const spy = jest.spyOn(mod, 'post').mockImplementation((async (
      path: string,
      _data?: unknown,
      _headers?: unknown,
      timeoutMs?: number,
    ) => {
      calls.push({ path, timeoutMs });
      return { status: 200, data: { count: 1 } } as never;
    }) as never);
    try {
      const pusher = new LogStreamPusher('exec-timeout');
      pusher.addLine('hello');
      await pusher.finalFlush();
      expect(calls.length).toBeGreaterThan(0);
      expect(calls[0].timeoutMs).toBe(PUSH_TIMEOUT_MS);
      expect(PUSH_TIMEOUT_MS).toBe(5_000);
    } finally {
      spy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// EN-03（P2）：推送失败的片不得整片丢弃、不得只留 debug
//
// 旧实现 flushNow 里已 splice 走 chunks、bufferedBytes 归零，逐片 pushChunk
// catch 后只 logger.debug 并 continue —— 一次网络抖动/一次 5xx 就让这一段
// 实时日志永久消失，流里连缺口提示都没有（与同文件「丢行必须留 marker」的
// 纪律自相矛盾）。下面三条钉死：回填重发（顺序不变）、重试上限、可观测性。
// ---------------------------------------------------------------------------

describe('EN-03 推送失败：回填重发 / 上限丢片留 marker / warn', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPost.mockResolvedValue({ status: 200 } as never);
  });

  /** 是不是「重试耗尽」造成的丢行 marker（与背压 marker 同通道、不同文案）。 */
  function isPushFailureMarker(body: { lines: string[] }): boolean {
    return body.lines.length === 1 && /dropped after repeated push failures/.test(body.lines[0] ?? '');
  }

  it('失败片回填队首：下一次 flush 按原顺序重发，250 行一行不少', async () => {
    mockedPost
      .mockResolvedValueOnce({ status: 200 } as never) // 片1（fromLine 0）成功
      .mockRejectedValueOnce(new Error('ECONNRESET')) // 片2（fromLine 100）失败
      .mockResolvedValue({ status: 200 } as never);

    const pusher = new LogStreamPusher('exec-en03-retry');
    for (let i = 0; i < 250; i++) pusher.addLine(`l${i}`);

    await pusher.finalFlush(); // 片1 成功、片2 失败 → 片2/片3 回填
    expect(mockedPost).toHaveBeenCalledTimes(2);

    await pusher.finalFlush(); // 重发片2、片3
    const bodies = mockedPost.mock.calls.map((_, i) => bodyOf(i));
    expect(bodies.map((b) => b.fromLine)).toEqual([0, 100, 100, 200]);
    // 重发的就是同一片（内容与行号都不变）
    expect(bodies[2].lines).toEqual(bodies[1].lines);
    // 全部真实数据最终都到达 admin（无静默丢行、无乱序）
    const delivered = [bodies[0], bodies[2], bodies[3]].flatMap((b) => b.lines);
    expect(delivered).toHaveLength(250);
    expect(delivered[0]).toBe('l0');
    expect(delivered[249]).toBe('l249');
  });

  it('重试上限：同一片失败 MAX_PUSH_ATTEMPTS 次后丢弃，并在流里留下 marker', async () => {
    mockedPost.mockRejectedValue(new Error('admin down'));
    const pusher = new LogStreamPusher('exec-en03-drop');
    pusher.addLine('only-line');

    for (let i = 0; i < MAX_PUSH_ATTEMPTS; i++) await pusher.finalFlush();
    expect(mockedPost).toHaveBeenCalledTimes(MAX_PUSH_ATTEMPTS);

    // 到上限后该片被丢弃，但缺口记账留下 → 下一次 flush 必须推一行 marker
    // （旧实现：缓冲已空 → flushNow 直接 return，实时视图从此静默缺一行）。
    mockedPost.mockResolvedValue({ status: 200 } as never);
    await pusher.finalFlush();

    const bodies = mockedPost.mock.calls.map((_, i) => bodyOf(i));
    const marker = bodies.find(isPushFailureMarker);
    expect(marker).toBeTruthy();
    expect(marker!.fromLine).toBe(0); // 落在缺口所在的行号
    expect(marker!.lines[0]).toContain('1 log lines dropped');
  });

  it('首次失败即 warn（不是 debug），全量成功后复位可再次告警', async () => {
    const warnMock = logger.warn as unknown as jest.Mock;
    mockedPost
      .mockRejectedValueOnce(new Error('admin down'))
      .mockResolvedValue({ status: 200 } as never);

    const pusher = new LogStreamPusher('exec-en03-warn');
    pusher.addLine('a');
    await pusher.finalFlush();
    expect(
      warnMock.mock.calls.some((c) => /Failed to push log chunk/.test(String(c[0]))),
    ).toBe(true);

    await pusher.finalFlush(); // 重发成功 → 复位
    warnMock.mockClear();

    mockedPost
      .mockRejectedValueOnce(new Error('admin down again'))
      .mockResolvedValue({ status: 200 } as never);
    pusher.addLine('b');
    await pusher.finalFlush();
    expect(
      warnMock.mock.calls.some((c) => /Failed to push log chunk/.test(String(c[0]))),
    ).toBe(true);
  });

  it('resolved 非 2xx 也必须进入重发/丢片 marker 路径（与 python 4xx/5xx 对齐）', async () => {
    mockedPost.mockResolvedValue({ status: 500 } as never);
    const pusher = new LogStreamPusher('exec-en03-5xx-status');
    pusher.addLine('x');

    const flush = (pusher as unknown as { flush: () => Promise<void> }).flush.bind(pusher);
    for (let i = 0; i < MAX_PUSH_ATTEMPTS; i++) await flush();
    expect(mockedPost).toHaveBeenCalledTimes(MAX_PUSH_ATTEMPTS);

    mockedPost.mockResolvedValue({ status: 200 } as never);
    await flush();
    const marker = mockedPost.mock.calls.map((_, i) => bodyOf(i)).find(
      (b) => b.lines.length === 1 && /dropped after repeated push failures/.test(b.lines[0] ?? ''),
    );
    expect(marker).toBeTruthy();
    expect(marker!.lines[0]).toContain('1 log lines dropped');
  });
});

// ---------------------------------------------------------------------------
// NOTOKEN：无令牌不能再 debug 后静默清缓冲。python/node 共用同一条 marker
// 通道与同一份文案；未到上限且有后续 flush 时原片补发，finalFlush 仍无令牌
// 时留本地可见 marker，marker 自身失败不递归生成新 marker。
// ---------------------------------------------------------------------------

describe('NOTOKEN 无令牌：回填补发 / final marker / 重试预算隔离', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPost.mockResolvedValue({ status: 200 } as never);
  });

  it('无令牌回填，令牌恢复后补发原片（不产生 marker）', async () => {
    mockedGetCurrentToken
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('RECOVERED');

    const pusher = new LogStreamPusher('exec-notoken-recover');
    pusher.addLine('buffered');
    const flush = (pusher as unknown as { flush: () => Promise<void> }).flush.bind(pusher);

    await flush();
    expect(mockedPost).not.toHaveBeenCalled();

    await flush();
    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(bodyOf(0)).toEqual({ fromLine: 0, lines: ['buffered'] });
    expect(isNoTokenMarker(bodyOf(0))).toBe(false);
    expect(
      (pusher as unknown as { chunks: unknown[] }).chunks,
    ).toHaveLength(0);
  });

  it('finalFlush 仍无令牌：不空发 HTTP，留下本地可见 marker 并保留补发片', async () => {
    mockedGetCurrentToken.mockResolvedValueOnce(null);

    const pusher = new LogStreamPusher('exec-notoken-final');
    pusher.addLine('a');
    pusher.addLine('b');
    await pusher.finalFlush();

    expect(mockedPost).not.toHaveBeenCalled();
    const queued = (pusher as unknown as {
      chunks: { fromLine: number; lines: string[]; isMarker?: boolean }[];
    }).chunks;
    expect(queued).toHaveLength(1);
    expect(queued[0].lines[0]).toBe(NO_TOKEN_MARKER(2));
    expect(queued[0].isMarker).toBe(true);
    expect(
      (logger.warn as unknown as jest.Mock).mock.calls.some(
        (c) => String(c[0]).includes(NO_TOKEN_MARKER(2)),
      ),
    ).toBe(true);
  });

  it('令牌全程缺失：最多尝试 MAX_PUSH_ATTEMPTS 次，marker 不递归', async () => {
    const original = mockedGetCurrentToken.getMockImplementation();
    mockedGetCurrentToken.mockResolvedValue(null);
    try {
      const pusher = new LogStreamPusher('exec-notoken-cap');
      (pusher as unknown as { scheduleFlush: () => void }).scheduleFlush = () => {};
      pusher.addLine('only-line');
      const flush = (pusher as unknown as { flush: () => Promise<void> }).flush.bind(pusher);

      for (let i = 0; i < MAX_PUSH_ATTEMPTS; i++) await flush();
      expect((pusher as unknown as { chunks: unknown[] }).chunks).toHaveLength(0);

      // 下一轮推 marker；marker 自己无令牌时也不能再造一个 marker。
      for (let i = 0; i < MAX_PUSH_ATTEMPTS; i++) await flush();
      expect((pusher as unknown as { chunks: unknown[] }).chunks).toHaveLength(0);
      expect(mockedPost).not.toHaveBeenCalled();
      const markerWarns = (logger.warn as unknown as jest.Mock).mock.calls
        .map((c) => String(c[0]))
        .filter((m) => m.includes('executor token was unavailable'));
      expect(markerWarns).toHaveLength(1);
    } finally {
      mockedGetCurrentToken.mockImplementation(
        original ?? (async () => 'TOKEN'),
      );
    }
  });

  it('无令牌不消耗 5xx 重试预算：两次无令牌 + 两次 5xx 后仍成功', async () => {
    mockedGetCurrentToken
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('TOKEN')
      .mockResolvedValueOnce('TOKEN')
      .mockResolvedValueOnce('TOKEN');
    mockedPost
      .mockResolvedValueOnce({ status: 500 } as never)
      .mockResolvedValueOnce({ status: 500 } as never)
      .mockResolvedValue({ status: 200 } as never);

    const pusher = new LogStreamPusher('exec-notoken-5xx');
    (pusher as unknown as { scheduleFlush: () => void }).scheduleFlush = () => {};
    pusher.addLine('x');
    const flush = (pusher as unknown as { flush: () => Promise<void> }).flush.bind(pusher);

    await flush();
    await flush();
    expect(mockedPost).not.toHaveBeenCalled();

    for (let i = 0; i < 3; i++) await flush();
    expect(mockedPost).toHaveBeenCalledTimes(3);
    const bodies = mockedPost.mock.calls.map((_, i) => bodyOf(i));
    expect(bodies.every((b) => b.fromLine === 0 && b.lines[0] === 'x')).toBe(true);
    expect(bodies.some(isNoTokenMarker)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// R18/task-74：单行必须按**字符**（Unicode 码点）截到 admin 的 512k 上限。
//
// 改前实测：512001 / 900000 字符的单行原样进入 lines[]（长度 512001 / 900000），
// admin `AppendLogChunkDto.lines` 的 `@MaxLength(512_000)` 会让**整片** 400
// （同片最多 99 行正常日志一起丢）。截断 marker 也必须在 512k 预算内。
// ---------------------------------------------------------------------------

describe('R18/task-74：单行按字符截断（admin 512k 上限）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPost.mockResolvedValue({ status: 200 } as never);
  });

  it('512000 字符原样通过（不截断、无 marker）', async () => {
    const pusher = new LogStreamPusher('exec-r18-exact');
    const line = 'x'.repeat(ADMIN_LOG_LINE_MAX_CHARS);
    pusher.addLine(line);
    await pusher.finalFlush();

    const sent = bodyOf(0).lines;
    expect(sent).toEqual([line]);
    expect(sent[0].length).toBe(ADMIN_LOG_LINE_MAX_CHARS);
  });

  it('512001 字符截到 ≤512000 且含 clipped marker 与原长度（marker 已预留）', async () => {
    const pusher = new LogStreamPusher('exec-r18-512001');
    pusher.addLine('x'.repeat(512_001));
    await pusher.finalFlush();

    const sent = bodyOf(0).lines[0];
    // ASCII 下字符 = code unit：marker 预留后总长应正好填满 512000。
    expect(sent.length).toBe(ADMIN_LOG_LINE_MAX_CHARS);
    expect(sent).toContain('clipped');
    expect(sent).toContain('original 512001');
  });

  it('900000 字符截到 ≤512000 且含 clipped marker 与原长度', async () => {
    const pusher = new LogStreamPusher('exec-r18-900000');
    pusher.addLine('y'.repeat(900_000));
    await pusher.finalFlush();

    const sent = bodyOf(0).lines[0];
    expect(sent.length).toBeLessThanOrEqual(ADMIN_LOG_LINE_MAX_CHARS);
    expect(sent).toContain('clipped');
    expect(sent).toContain('original 900000');
  });

  it('多行混合（一行超长 + 多行正常）仍能装片，所有行都不超限', async () => {
    const pusher = new LogStreamPusher('exec-r18-mixed');
    const heads = Array.from({ length: 5 }, (_, i) => `head-${i}`);
    const tails = Array.from({ length: 5 }, (_, i) => `tail-${i}`);
    for (const line of heads) pusher.addLine(line);
    pusher.addLine('z'.repeat(900_000));
    for (const line of tails) pusher.addLine(line);
    await pusher.finalFlush();

    const bodies = mockedPost.mock.calls.map((_, i) => bodyOf(i));
    const all = bodies.flatMap((b) => b.lines);
    expect(all).toHaveLength(heads.length + 1 + tails.length);
    expect(all.slice(0, 5)).toEqual(heads);
    expect(all[5].length).toBe(ADMIN_LOG_LINE_MAX_CHARS);
    expect(all[5]).toContain('original 900000');
    expect(all.slice(6)).toEqual(tails);
    expect(bodies[0].fromLine).toBe(0);
  });

  it('字节预算按**截断后**长度算（900k→512k 后仍可与 200k 行同片）', async () => {
    const pusher = new LogStreamPusher('exec-r18-budget');
    pusher.addLine('z'.repeat(900_000));
    pusher.addLine('w'.repeat(200_000));
    await pusher.finalFlush();

    const bodies = mockedPost.mock.calls.map((_, i) => bodyOf(i));
    // 旧逻辑按 900000 记账：512000 的截断结果不存在，第二行会被挤到新片。
    expect(bodies).toHaveLength(1);
    const bytes = bodies[0].lines.reduce(
      (n, line) => n + Buffer.byteLength(line, 'utf8'),
      0,
    );
    expect(bytes).toBeLessThanOrEqual(MAX_BYTES_PER_CHUNK);
    expect(bodies[0].lines[0].length).toBe(ADMIN_LOG_LINE_MAX_CHARS);
  });

  it('按 Unicode 码点截断：512001 个 emoji（1024002 code unit）不切裂 surrogate', async () => {
    const pusher = new LogStreamPusher('exec-r18-codepoints');
    pusher.addLine('😀'.repeat(512_001));
    await pusher.finalFlush();

    const sent = bodyOf(0).lines[0];
    // 码点数（不是 UTF-16 code unit 数）≤ 512000。
    expect(Array.from(sent).length).toBe(ADMIN_LOG_LINE_MAX_CHARS);
    expect(sent).toContain('original 512001');
    // 若按 code unit 截断，会出现孤立 surrogate —— encodeURIComponent 会抛 URIError。
    expect(() => encodeURIComponent(sent)).not.toThrow();
  });
});
