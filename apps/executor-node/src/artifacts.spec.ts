/**
 * FEAT-05: executor-node artifacts collection & upload (src/artifacts.ts).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  ARTIFACT_RETRY_BASE_DELAY_MS,
  ARTIFACT_RETRY_DELAYS_MS,
  ARTIFACT_RETRY_JITTER_RATIO,
  ARTIFACT_RETRY_MAX_ATTEMPTS,
  ARTIFACT_UPLOAD_CONCURRENCY,
  ARTIFACT_UPLOAD_TIMEOUT_MS,
  ArtifactGatherAbortedError,
  artifactRetryDelayMs,
  artifactRetryHooks,
  artifactsDirFor,
  collectArtifacts,
  gatherArtifacts,
  isRetryableArtifactStatus,
  maskExecutorAddress,
  MAX_ARTIFACT_COUNT,
  MAX_ARTIFACT_SIZE,
  parseRetryAfterMs,
} from './artifacts';
import { Readable } from 'stream';
import { executorAddressHeaderFor } from './callback';
import { config } from './config';
import { logger } from './logger';

/**
 * ARTIFACT-RETRY 的假时钟 / 假休眠：整套重试用例**不真等**。
 *
 * - `sleep` 只把延迟记进 `sleeps`（外加推进假时钟），断言「退避被调用几次、每次
 *   多少 ms」；
 * - `now` 是假单调时钟，总预算的判定完全可控（还能模拟「请求本身耗时」）；
 * - `random` 固定 0.5 ⇒ jitter factor = 1 ⇒ 延迟正好是 200 / 600。
 *
 * 与仓内既有写法一致（`global.fetch = fetchMock`、`jest.spyOn(AbortSignal,'timeout')`）：
 * 替换的是**模块级可注入钩子**，生产默认值（setTimeout/Math.random/Date.now）不变。
 */
function freezeRetryClock(): () => void {
  const origSleep = artifactRetryHooks.sleep;
  const origNow = artifactRetryHooks.now;
  const origRandom = artifactRetryHooks.random;
  const clock = retryClock;
  // 每个用例从确定的原点开始（同一 describe 内多个用例共享这个模块级时钟）。
  clock.sleeps.length = 0;
  clock.now = RETRY_CLOCK_ORIGIN;
  artifactRetryHooks.sleep = async (ms: number) => {
    clock.sleeps.push(ms);
    clock.now += ms;
  };
  artifactRetryHooks.now = () => clock.now;
  artifactRetryHooks.random = () => 0.5;
  return () => {
    artifactRetryHooks.sleep = origSleep;
    artifactRetryHooks.now = origNow;
    artifactRetryHooks.random = origRandom;
  };
}

const RETRY_CLOCK_ORIGIN = 1_700_000_000_000;
const retryClock = { now: RETRY_CLOCK_ORIGIN, sleeps: [] as number[] };

function writeArt(dir: string, name: string, data: Buffer): string {
  const a = artifactsDirFor(dir);
  fs.mkdirSync(a, { recursive: true });
  const p = path.join(a, name);
  fs.writeFileSync(p, data);
  return p;
}

function shaOf(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 等某个同步谓词成立（用于等 fetch 真正进入在飞状态，避免用 sleep 猜时序）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 1));
  }
}

describe('artifacts.collectArtifacts', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-art-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('无 artifacts 目录返回空', async () => {
    expect(await collectArtifacts(tmp)).toEqual([]);
  });

  it('收集顶层文件，name 排序、size/sha 正确', async () => {
    writeArt(tmp, 'shot.png', Buffer.from('png-data'));
    writeArt(tmp, 'report.csv', Buffer.from('a,b,c\n'));
    const items = await collectArtifacts(tmp);
    expect(items.map((i) => i.name)).toEqual(['report.csv', 'shot.png']);
    for (const it of items) {
      expect(it.sha256).toBe(shaOf(fs.readFileSync(it.absPath)));
      expect(it.size).toBe(fs.statSync(it.absPath).size);
    }
  });

  it('跳过子目录与非法名（前导点）文件', async () => {
    writeArt(tmp, 'keep.txt', Buffer.from('x'));
    fs.mkdirSync(path.join(artifactsDirFor(tmp), 'nested'));
    writeArt(tmp, '.hidden.txt', Buffer.from('y'));
    const names = (await collectArtifacts(tmp)).map((i) => i.name);
    expect(names).toEqual(['keep.txt']);
  });

  it('数量上限 ≤ MAX_ARTIFACT_COUNT', async () => {
    for (let i = 0; i < MAX_ARTIFACT_COUNT + 6; i++) {
      writeArt(tmp, `f${String(i).padStart(3, '0')}.bin`, Buffer.from('z'));
    }
    expect((await collectArtifacts(tmp)).length).toBe(MAX_ARTIFACT_COUNT);
  });

  // LOG-INJ 反证：文件名来自目录项，POSIX 下可含 \n/\r/\x1b。
  // 超限分支与 stat 失败分支都必须把它们转义成可见文本。
  // Windows 文件系统不允许文件名含 \n/\r 等控制字符（create 直接 ENOENT），
  // 该形态在 win32 上无法构造；净化逻辑由 POSIX CI 与单测覆盖。
  (process.platform === 'win32' ? it.skip : it)('LOG-INJ 反证：超限文件名不伪造日志行、不残留控制字符', async () => {
    const warn = jest.spyOn(logger, 'warn').mockReturnValue(logger);
    try {
      const evilName = 'big\nFAKE forged warn\r\x1b[2J.bin';
      const a = artifactsDirFor(tmp);
      fs.mkdirSync(a, { recursive: true });
      const p = path.join(a, evilName);
      fs.writeFileSync(p, '');
      // 稀疏文件：逻辑大小 > 100MB，但不实际占盘。
      fs.truncateSync(p, MAX_ARTIFACT_SIZE + 1);

      expect(await collectArtifacts(tmp)).toEqual([]);
      const msgs = warn.mock.calls.map((c) => String(c[0]));
      const skipped = msgs.find((m) => m.includes('跳过超限文件'));
      expect(skipped).toBeDefined();
      expect(skipped).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect(skipped).toContain('big\\nFAKE forged warn\\r\\x1b[2J.bin');
      expect(msgs.some((m) => m.startsWith('FAKE forged warn'))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  (process.platform === 'win32' ? it.skip : it)('LOG-INJ 反证：lstat 失败分支的文件名不伪造日志行、不残留控制字符', async () => {
    const warn = jest.spyOn(logger, 'warn').mockReturnValue(logger);
    const realLstat = fs.promises.lstat.bind(fs.promises);
    const lstatSpy = jest.spyOn(fs.promises, 'lstat').mockImplementation((async (p: fs.PathLike) => {
      if (String(p).includes('broken\nFAKE forged')) {
        throw Object.assign(new Error('EACCES: denied\nFAKE-ERR\r\x1b[31m'), {
          code: 'EACCES',
        });
      }
      return realLstat(p);
    }) as typeof fs.promises.lstat);
    try {
      const evilName = 'broken\nFAKE forged\r\x1b[31m.link';
      const a = artifactsDirFor(tmp);
      fs.mkdirSync(a, { recursive: true });
      // RT-01 后条目走 lstat；这里让 lstat 对该恶意名字抛错，继续覆盖 catch 分支日志转义。
      fs.writeFileSync(path.join(a, evilName), 'x');

      expect(await collectArtifacts(tmp)).toEqual([]);
      const msgs = warn.mock.calls.map((c) => String(c[0]));
      const failed = msgs.find((m) => m.includes('处理'));
      expect(failed).toBeDefined();
      expect(failed).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect(failed).toContain('broken\\nFAKE forged\\r\\x1b[31m.link');
      expect(msgs.some((m) => m.startsWith('FAKE forged'))).toBe(false);
    } finally {
      lstatSpy.mockRestore();
      warn.mockRestore();
    }
  });

  // LOG-INJ 反证（collectArtifacts 的「无法读取」分支）：workDir 与 stat 错误
  // 文本都可能带控制字符，两者进单行日志前必须转义。
  it('LOG-INJ 反证：目录读取失败日志不伪造日志行、不残留控制字符', async () => {
    const warn = jest.spyOn(logger, 'warn').mockReturnValue(logger);
    const statSpy = jest.spyOn(fs.promises, 'lstat').mockRejectedValue(
      Object.assign(new Error('EACCES: denied\nFAKE-ERR\r\x1b[31m'), {
        code: 'EACCES',
      }),
    );
    try {
      const evilWorkDir = path.join(tmp, 'work\nFAKE\r\x1b[2J');
      expect(await collectArtifacts(evilWorkDir)).toEqual([]);
      const msgs = warn.mock.calls.map((c) => String(c[0]));
      const failed = msgs.find((m) => m.includes('无法读取'));
      expect(failed).toBeDefined();
      expect(failed).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      // Windows 的 path.join 用反斜杠；只归一化 artifacts 前的路径分隔符，
      // 不碰 sanitize 产物里的字面 `\\n`/`\\r`/`\\x1b`（它们是转义后的文本）。
      expect(String(failed).replace(/\\artifacts/g, '/artifacts')).toContain('work\\nFAKE\\r\\x1b[2J/artifacts');
      expect(failed).toContain('denied\\nFAKE-ERR\\r\\x1b[31m');
      expect(msgs.some((m) => m.startsWith('FAKE'))).toBe(false);
    } finally {
      statSpy.mockRestore();
      warn.mockRestore();
    }
  });

  // RT-01: artifacts 根/目录项/文件项 symlink 不得把 workDir 外文件带进产物。
  const symlinkIt = process.platform === 'win32' ? it.skip : it;

  symlinkIt('RT-01：文件 symlink 指向外部文件 → 不被收集、不泄漏', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-art-out-'));
    try {
      fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET-OUTSIDE-RT01\n');
      const a = artifactsDirFor(tmp);
      fs.mkdirSync(a, { recursive: true });
      fs.writeFileSync(path.join(a, 'normal.txt'), 'ok');
      fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(a, 'leak.txt'));

      const items = await collectArtifacts(tmp);
      expect(items.map((i) => i.name)).toEqual(['normal.txt']);
      expect(items.some((i) => i.sha256 === shaOf(Buffer.from('SECRET-OUTSIDE-RT01\n')))).toBe(false);
      expect(items[0].sha256).toBe(shaOf(Buffer.from('ok')));
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  symlinkIt('RT-01：目录 symlink → 不进入（外部目录内文件不被收集）', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-art-outdir-'));
    try {
      fs.writeFileSync(path.join(outside, 's.txt'), 'secret');
      const a = artifactsDirFor(tmp);
      fs.mkdirSync(a, { recursive: true });
      fs.writeFileSync(path.join(a, 'keep.txt'), 'keep');
      fs.symlinkSync(outside, path.join(a, 'linked'));

      expect((await collectArtifacts(tmp)).map((i) => i.name)).toEqual(['keep.txt']);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  symlinkIt('RT-01：artifacts 根目录本身是 symlink → 拒绝（空结果）', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-art-outroot-'));
    try {
      fs.writeFileSync(path.join(outside, 's.txt'), 'secret');
      fs.symlinkSync(outside, artifactsDirFor(tmp));
      expect(await collectArtifacts(tmp)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('RT-01：普通文件仍收集（size/sha256 正确），普通子目录仍按既有契约不递归', async () => {
    writeArt(tmp, 'ok.bin', Buffer.from('normal-content'));
    fs.mkdirSync(path.join(artifactsDirFor(tmp), 'nested'));
    fs.writeFileSync(path.join(artifactsDirFor(tmp), 'nested', 'n.txt'), 'nested');
    const items = await collectArtifacts(tmp);
    expect(items.map((i) => i.name)).toEqual(['ok.bin']);
    expect(items[0].size).toBe(14);
    expect(items[0].sha256).toBe(shaOf(Buffer.from('normal-content')));
  });
});

// ---------------------------------------------------------------------------
// 发现 3（executor-runtime.md 2026-12-01 第 4 节）：产物阶段同步 sha256 阻塞
// 事件循环（2GB 实测 1513ms 内定时器只跑 19 拍），20 个文件串行上传。
// 以下用例先红后绿：
//   a) 哈希期间事件循环仍能推进定时器（旧同步实现 = 0 拍，必红）；
//   b) 20 文件上传峰值并发 ≤ 4 且确实 > 1（旧串行实现 peak = 1，必红）；
//   c) 清单顺序与 readdir().sort() 排序一致（并发不得打乱清单）。
// ---------------------------------------------------------------------------
describe('artifacts 哈希异步化 + 上传有界并发（#3）', () => {
  let tmp: string;
  let fetchMock: jest.Mock;
  const origFetch = global.fetch;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-async-'));
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });
  afterEach(() => {
    (global as any).fetch = origFetch;
    jest.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function writeBig(dir: string, name: string, megabytes: number, chunk: Buffer): void {
    const a = artifactsDirFor(dir);
    fs.mkdirSync(a, { recursive: true });
    const fd = fs.openSync(path.join(a, name), 'w');
    try {
      for (let i = 0; i < megabytes; i++) fs.writeSync(fd, chunk);
    } finally {
      fs.closeSync(fd);
    }
  }

  it('a) 哈希期间事件循环仍在推进（不再同步阻塞）', async () => {
    const chunk = crypto.randomBytes(1024 * 1024);
    // 2 × 20MB：旧实现整段 readSync+update 同步跑完，期间 setInterval 一拍都没有。
    writeBig(tmp, 'big-a.bin', 20, chunk);
    writeBig(tmp, 'big-b.bin', 20, chunk);

    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 1);
    try {
      // 让 interval 先上线，避免把「定时器尚未注册」误判成「被阻塞」。
      await new Promise((r) => setTimeout(r, 5));
      const before = ticks;
      const items = await collectArtifacts(tmp);
      const elapsed = ticks - before;
      expect(items.map((i) => i.name)).toEqual(['big-a.bin', 'big-b.bin']);
      // 异步流式哈希：每个 1MB chunk 之间都会让出事件循环 → 定时器有拍数。
      expect(elapsed).toBeGreaterThan(0);
    } finally {
      clearInterval(timer);
    }
  });

  it('b) 20 个文件上传峰值并发 ≤ 4 且并发确实发生（非串行）', async () => {
    for (let i = 0; i < 20; i++) {
      writeArt(tmp, `f${String(i).padStart(2, '0')}.bin`, Buffer.from('payload'));
    }
    let inFlight = 0;
    let peak = 0;
    fetchMock.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return { ok: true, status: 200 };
    });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');
    expect(r).toHaveLength(20);
    // 峰值正好压在上限：4 个 worker 会在第一个完成前同时起来（断言 >1 是
    // 「不再是串行」，= ARTIFACT_UPLOAD_CONCURRENCY 是「并发度不被放大」）。
    expect(peak).toBe(ARTIFACT_UPLOAD_CONCURRENCY);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it('c) 清单顺序 = 文件名排序（并发完成顺序不影响清单）', async () => {
    const names = Array.from({ length: 20 }, (_, i) => `f${String(i).padStart(2, '0')}.bin`);
    for (const n of names) writeArt(tmp, n, Buffer.from('payload'));
    fetchMock.mockImplementation(async (url: string) => {
      // 让「名字越大越先完成」，制造与清单顺序相反的完成顺序。
      const idx = Number(/(\d{2})\.bin$/.exec(String(url))?.[1] ?? '0');
      await new Promise((r) => setTimeout(r, (20 - idx) * 2));
      return { ok: true, status: 200 };
    });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');
    expect(r.map((m) => m.name)).toEqual(names);
    for (const m of r) {
      expect(m.sha256).toBe(shaOf(fs.readFileSync(path.join(artifactsDirFor(tmp), m.name))));
    }
  });
});

describe('artifacts.gatherArtifacts', () => {
  let tmp: string;
  let fetchMock: jest.Mock;
  const origFetch = global.fetch;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-gather-'));
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });
  afterEach(() => {
    (global as any).fetch = origFetch;
    jest.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('adminBaseUrl 缺省返回空且不发请求', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const r = await gatherArtifacts('exec-1', tmp, undefined, 'tok');
    expect(r).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('仅收录上传成功项，URL 带 /api 与 sha256 查询', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    writeArt(tmp, 'b.csv', Buffer.from('2'));
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('a.png')) return { ok: true, status: 200 };
      return { ok: false, status: 500 };
    });
    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');
    expect(r).toHaveLength(1);
    expect(r[0].name).toBe('a.png');
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(urls.some((u) => u.startsWith('http://admin:3105/api/executions/exec-1/artifacts/a.png'))).toBe(true);
    expect(urls.some((u) => /a\.png\?sha256=[0-9a-f]{64}$/.test(u))).toBe(true);
  });

  it('上传 fetch 抛异常时 best-effort 返回空清单', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    fetchMock.mockRejectedValue(new Error('network down'));
    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');
    expect(r).toEqual([]);
  });

  it('已带 /api 的 base 不重复拼接', async () => {
    writeArt(tmp, 'x.txt', Buffer.from('1'));
    fetchMock.mockResolvedValue({ ok: true, status: 201 });
    await gatherArtifacts('e', tmp, 'http://admin:3105/api', 'tok');
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain('http://admin:3105/api/executions/e/artifacts/x.txt');
    expect(url).not.toContain('/api/api');
  });

  it('E-06: 上传 60s 超时后 best-effort 跳过，不永久挂起', async () => {
    writeArt(tmp, 'big.bin', Buffer.from('payload'));
    // fetch 永挂起——只有 AbortSignal 触发才能跳出 await
    fetchMock.mockImplementation((_url: string, opts: any) =>
      new Promise((_resolve, reject) => {
        const sig: AbortSignal | undefined = opts?.signal;
        if (!sig) return;
        if (sig.aborted) { reject(new Error('The operation was aborted')); return; }
        sig.addEventListener('abort', () => reject(new Error('The operation was aborted')), { once: true });
      }),
    );
    // 把硬编码 60s 注入成"立即中止"，避免真等 60s（测试不影响真实代码路径）
    const timeoutSpy = jest
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((_ms?: number) => AbortSignal.abort());
    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');
    expect(r).toEqual([]); // 超时 → 跳过该产物（best-effort，不阻塞主流程）
    expect(fetchMock).toHaveBeenCalledTimes(1);
    timeoutSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// R258（停机 abort）：gatherArtifacts/collectArtifacts 新增的**可选** signal。
//
// 与 R256 的差别：R256 只让终态回调不再 `await` 在途 gather（Promise.race），
// 后台的 fetch/哈希仍在跑；R258 要真正取消它——在飞 fetch 被销毁、哈希循环在
// 下一个 chunk 检查点停下、不再启动后续文件。省略 signal 的历史调用必须逐字
// 不变（第一条回归用例）。
// ---------------------------------------------------------------------------
describe('artifacts 停机 abort（R258）', () => {
  let tmp: string;
  let fetchMock: jest.Mock;
  const origFetch = global.fetch;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-abort-'));
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });
  afterEach(() => {
    (global as any).fetch = origFetch;
    jest.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('回归：传入未中止 signal 时完整上传，清单与无 signal 时一致', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    writeArt(tmp, 'b.csv', Buffer.from('2'));
    fetchMock.mockResolvedValue({ ok: true, status: 201 });
    const controller = new AbortController();

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok', controller.signal);

    expect(r.map((m) => m.name)).toEqual(['a.png', 'b.csv']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // fetch 拿到的是「调用方 signal + 超时 signal」的合并信号，未 abort。
    for (const call of fetchMock.mock.calls) {
      const sig = (call[1] as { signal?: AbortSignal }).signal;
      expect(sig).toBeInstanceOf(AbortSignal);
      expect(sig!.aborted).toBe(false);
    }
  });

  it('进入前已 abort：抛出 ArtifactGatherAbortedError，且一个 PUT 都不发', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const controller = new AbortController();
    controller.abort();

    await expect(
      gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok', controller.signal),
    ).rejects.toMatchObject({
      name: 'ArtifactGatherAbortedError',
      code: 'ARTIFACT_GATHER_ABORTED',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('R258/P3：token 获取前已 abort → 不调用 getCurrentToken、不发起 fetch/PUT', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const authActual = jest.requireActual<typeof import('./middleware/auth')>('./middleware/auth');
    const tokenSpy = jest
      .spyOn(authActual, 'getCurrentToken')
      .mockReturnValue(new Promise<string | null>(() => undefined));
    const controller = new AbortController();
    controller.abort();

    await expect(
      gatherArtifacts('exec-1', tmp, 'http://admin:3105', null, controller.signal),
    ).rejects.toBeInstanceOf(ArtifactGatherAbortedError);
    expect(tokenSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('R259：getCurrentToken 刷新等待挂起时 abort → gather 立即 reject、signal 已传入、不发起 fetch/PUT', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const authActual = jest.requireActual<typeof import('./middleware/auth')>('./middleware/auth');
    const tokenSpy = jest
      .spyOn(authActual, 'getCurrentToken')
      .mockImplementation((signal?: AbortSignal) => {
        return new Promise<string | null>((_resolve, reject) => {
          if (!signal) return; // 无 signal 的调用保持挂起（本用例只驱动 signal 分支）
          const rejectAbort = (): void => {
            const err = new Error('token refresh wait aborted');
            err.name = 'AbortError';
            reject(err);
          };
          if (signal.aborted) rejectAbort();
          else signal.addEventListener('abort', rejectAbort, { once: true });
        });
      });
    const controller = new AbortController();

    const promise = gatherArtifacts(
      'exec-1',
      tmp,
      'http://admin:3105',
      null,
      controller.signal,
    );
    await waitFor(() => tokenSpy.mock.calls.length === 1);
    const startedAt = Date.now();
    controller.abort();

    // 1s 兜底：若 gather 仍 await 底层 token 刷新（未使用 signal 等待层），
    // 这里会拿到 'timeout' 而不是 ArtifactGatherAbortedError。
    let timer!: NodeJS.Timeout;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), 1000);
    });
    const outcome = await Promise.race([
      promise.then(
        () => 'resolved' as const,
        (err: unknown) => err,
      ),
      timeout,
    ]);
    clearTimeout(timer);
    expect(outcome).toBeInstanceOf(ArtifactGatherAbortedError);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(tokenSpy).toHaveBeenCalledWith(controller.signal);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('R259：forceTokenRefresh 等待挂起时 abort → gather 立即 reject，401 自愈不再发第二个 PUT', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const authActual = jest.requireActual<typeof import('./middleware/auth')>('./middleware/auth');
    const refreshSpy = jest
      .spyOn(authActual, 'forceTokenRefresh')
      .mockImplementation((signal?: AbortSignal) => {
        return new Promise<string | null>((_resolve, reject) => {
          if (!signal) return;
          const rejectAbort = (): void => {
            const err = new Error('token refresh wait aborted');
            err.name = 'AbortError';
            reject(err);
          };
          if (signal.aborted) rejectAbort();
          else signal.addEventListener('abort', rejectAbort, { once: true });
        });
      });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 });
    const controller = new AbortController();

    const promise = gatherArtifacts(
      'exec-1',
      tmp,
      'http://admin:3105',
      'tok',
      controller.signal,
    );
    await waitFor(() => refreshSpy.mock.calls.length === 1);
    expect(fetchMock).toHaveBeenCalledTimes(1); // 首发 PUT 已收到 401
    const startedAt = Date.now();
    controller.abort();

    let timer!: NodeJS.Timeout;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), 1000);
    });
    const outcome = await Promise.race([
      promise.then(
        () => 'resolved' as const,
        (err: unknown) => err,
      ),
      timeout,
    ]);
    clearTimeout(timer);
    expect(outcome).toBeInstanceOf(ArtifactGatherAbortedError);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(refreshSpy).toHaveBeenCalledWith(controller.signal);
    // 401 自愈的第二个 PUT 不得在 abort 后发出。
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fetch 在途时 abort：在飞 fetch 的 signal 全部 abort、不再启动后续文件、明确 reject', async () => {
    for (let i = 0; i < 8; i++) {
      writeArt(tmp, `f${String(i).padStart(2, '0')}.bin`, Buffer.from('payload'));
    }
    const seenSignals: AbortSignal[] = [];
    fetchMock.mockImplementation((_url: string, opts: { signal?: AbortSignal }) => {
      const sig = opts.signal!;
      seenSignals.push(sig);
      return new Promise((_resolve, reject) => {
        const fail = (): void =>
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        if (sig.aborted) fail();
        else sig.addEventListener('abort', fail, { once: true });
      });
    });
    const controller = new AbortController();

    const promise = gatherArtifacts(
      'exec-1',
      tmp,
      'http://admin:3105',
      'tok',
      controller.signal,
    );
    // 等 4 个 worker 都真的进了 fetch（并发上限 = 4），而不是只起来一两个。
    await waitFor(() => seenSignals.length === ARTIFACT_UPLOAD_CONCURRENCY);
    controller.abort();

    await expect(promise).rejects.toBeInstanceOf(ArtifactGatherAbortedError);
    // abort 后不得再为剩余 4 个文件发 PUT。
    expect(seenSignals).toHaveLength(ARTIFACT_UPLOAD_CONCURRENCY);
    // 每个在飞 fetch 的 signal 都被销毁。
    expect(seenSignals.every((s) => s.aborted)).toBe(true);
  });

  it('哈希循环中途 abort：明确 reject 并销毁当前文件流（无 tmp 残留路径）', async () => {
    writeArt(tmp, 'big.bin', Buffer.alloc(4 * 1024 * 1024, 7));
    const controller = new AbortController();
    const slow = new Readable({ read() {} });
    const destroySpy = jest.spyOn(slow, 'destroy');
    // `import * as fs` 在 CommonJS 下是只读 namespace 包装；要替换运行时函数
    // 必须拿真的 fs 模块对象（artifacts.ts 的 getter 代理会读到同一处）。
    const fsActual = jest.requireActual<typeof import('fs')>('fs');
    const createSpy = jest.spyOn(fsActual, 'createReadStream').mockReturnValue(slow as any);
    try {
      const promise = collectArtifacts(tmp, controller.signal);
      // 等哈希真的开始（createReadStream 已被调用），再推第一个 chunk。
      await waitFor(() => createSpy.mock.calls.length > 0);
      slow.push(Buffer.alloc(1024 * 1024, 1));
      await new Promise((r) => setImmediate(r));

      controller.abort();
      // 再推一个 chunk 证明「abort 后不会继续消费」；读取流应已被 destroy。
      slow.push(Buffer.alloc(1024 * 1024, 2));

      await expect(promise).rejects.toBeInstanceOf(ArtifactGatherAbortedError);
      expect(destroySpy).toHaveBeenCalled();
    } finally {
      createSpy.mockRestore();
      slow.destroy();
    }
  });
});

// ---------------------------------------------------------------------------
// ARTIFACT-THROTTLE（2026-12-02，executor-runtime 审计）：产物上传请求必须带
// `x-executor-address`，否则 admin 侧 `ExecutorAwareThrottlerGuard` 把这条机器面
// 请求退回**出口 IP** 桶 —— 同 NAT 后 3 台执行器同时收尾（3×20 个产物）即打满
// 全局 60/min，429 又落在「确定性 4xx ⇒ 跳过」分支 ⇒ 产物静默丢弃。
//
//   a) 请求头含 x-executor-address，且值与 `callback.ts` 的
//      `executorAddressHeaderFor()` **同一个出处**（executorAddressPublic ||
//      executorAddress），不是另写一份；
//   b) 源码级：本文件不得自己拼这个头（回归到「每处各写一份」即红）；
//   c) 429/4xx 不再静默：warn 一条含 execId、产物名、状态码、脱敏地址，
//      且**不抛**、不 failover（跳过语义不变）。
// ---------------------------------------------------------------------------
describe('artifacts 上传头 + 429 告警（ARTIFACT-THROTTLE）', () => {
  let tmp: string;
  let fetchMock: jest.Mock;
  const origFetch = global.fetch;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-throttle-'));
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });
  afterEach(() => {
    (global as any).fetch = origFetch;
    jest.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const headersOf = (call: unknown[]): Record<string, string> =>
    ((call[1] as { headers?: Record<string, string> })?.headers ??
      {}) as Record<string, string>;

  it('a) 上传请求带 x-executor-address，值与 callback.executorAddressHeaderFor() 同源', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    fetchMock.mockResolvedValue({ ok: true, status: 201 });

    await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    const headers = headersOf(fetchMock.mock.calls[0]);
    // 单一出处：不是另拼一份「config.executorAddress」之类。
    expect(headers['x-executor-address']).toBe(
      executorAddressHeaderFor()['x-executor-address'],
    );
    // 非空：空值等于不带（会静默退回 IP 桶），必须能被断言抓到。
    expect(headers['x-executor-address']).toBeTruthy();
    // 与注册地址同源（executorAddressPublic 优先）。
    expect(headers['x-executor-address']).toBe(
      config.executorAddressPublic || config.executorAddress,
    );
    // 既有头不受影响。
    expect(headers['Authorization']).toBe('Bearer tok');
    expect(headers['Content-Type']).toContain('multipart/form-data');
  });

  it('a-反证) 源码里不另写一份头构造（只允许从 callback 取）', () => {
    const src = fs.readFileSync(path.join(__dirname, 'artifacts.ts'), 'utf8');
    // 只对**代码**断言，注释里解释出处是允许的（剥注释，避免把文档判成实现）。
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((line) => line.replace(/\/\/.*$/, ''))
      .join('\n');
    expect(code).toContain("from './callback'");
    expect(code).toContain('executorAddressHeaderFor()');
    // 出现字段名说明有人在本文件里重新拼了一遍（config.executorAddressPublic /
    // process.env.EXECUTOR_ADDRESS 都不该出现在 artifacts.ts 的代码里）。
    expect(code).not.toContain('executorAddressPublic');
    expect(code).not.toContain('EXECUTOR_ADDRESS');
  });

  it('c) 429 ⇒ 有界退避后 warn（含 execId/产物名/状态码/脱敏地址），不抛、不 failover', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const warn = jest.spyOn(logger, 'warn').mockReturnValue(logger);
    fetchMock.mockResolvedValue({ ok: false, status: 429 });
    // ARTIFACT-RETRY：429 现在会重试到上限（3 次尝试），用假时钟避开真实等待。
    const restore = freezeRetryClock();

    try {
      const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

      // 跳过语义不变（尽力而为）：不抛、清单为空、该产物不入库。
      expect(r).toEqual([]);
      // 有界：1 次首发 + 2 次重试，不做 failover（不换 admin 地址）。
      expect(fetchMock).toHaveBeenCalledTimes(ARTIFACT_RETRY_MAX_ATTEMPTS);
      const urls = fetchMock.mock.calls.map((c) => c[0] as string);
      expect(new Set(urls).size).toBe(1);
      const msg = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(msg).toContain('429');
      expect(msg).toContain('exec-1'); // execId
      expect(msg).toContain('a.png'); // 产物名
      expect(msg).toContain('x-executor-address=');
      expect(msg).toContain('ARTIFACT_UPLOAD_THROTTLE_LIMIT'); // 可执行的下一步
      // 脱敏：完整地址不得进日志。
      const full = executorAddressHeaderFor()['x-executor-address'];
      expect(msg).not.toContain(full);
      expect(msg).toContain(maskExecutorAddress(full));
    } finally {
      restore();
    }
  });

  it('c-2) 其它确定性 4xx 同样 warn 且带 execId/产物名/状态码', async () => {
    writeArt(tmp, 'b.csv', Buffer.from('2'));
    const warn = jest.spyOn(logger, 'warn').mockReturnValue(logger);
    fetchMock.mockResolvedValue({ ok: false, status: 400 });

    const r = await gatherArtifacts('exec-9', tmp, 'http://admin:3105', 'tok');

    expect(r).toEqual([]);
    const msg = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(msg).toContain('HTTP 400');
    expect(msg).toContain('exec-9');
    expect(msg).toContain('b.csv');
    expect(msg).not.toContain('ARTIFACT_UPLOAD_THROTTLE_LIMIT'); // 非 429 不误导
  });
});

// ---------------------------------------------------------------------------
// ARTIFACT-RETRY（2026-12-02）：产物上传对 **429 / 503** 做有界退避重试。
//
// 先红后绿：把 src/artifacts.ts 的 `uploadOne` 重试分支删掉（或把
// ARTIFACT_RETRY_MAX_ATTEMPTS 临时改成 1）后，用例 a) 会在
// `expect(fetchMock).toHaveBeenCalledTimes(2)` 处转红（实测 1 次）—— 反证 f)。
//
//   a) 429 → 成功：恰好 2 次请求，退避 1 次且 = 200ms（指数起点 × jitter=1）；
//   a-2) 两次失败后成功：退避序列 [200, 600]（真指数，不是等间隔）；
//   b) `Retry-After: 2` ⇒ 用 2s（秒形式 / HTTP-date 两种编码）；
//   c) 连续 429 ⇒ 3 次尝试后放弃、**只 warn 一次**、不抛、不 failover；
//   d) 400/401/500 ⇒ 不重试（确定性错误 / 非 429-503）；
//   e) 总预算超限（Retry-After 过大 / 请求本身吃掉预算）⇒ 不再尝试。
// ---------------------------------------------------------------------------
describe('artifacts 429/503 有界退避重试（ARTIFACT-RETRY）', () => {
  let tmp: string;
  let fetchMock: jest.Mock;
  const origFetch = global.fetch;
  let restoreClock: () => void = () => {};

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-retry-'));
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    restoreClock = freezeRetryClock();
  });
  afterEach(() => {
    restoreClock();
    (global as any).fetch = origFetch;
    jest.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('a) 429 → 成功：恰好 2 次请求，退避被调用 1 次且为 200ms（指数起点）', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 429 })
      .mockResolvedValueOnce({ ok: true, status: 201 });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    // 重试成功后产物入库（不再是「一次 429 就丢」）。
    expect(r.map((m) => m.name)).toEqual(['a.png']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // 退避：调用 1 次、值 = base × 2^(1-1) × (1 + (0.5*2-1)*0.2) = 200。
    expect(retryClock.sleeps).toEqual([ARTIFACT_RETRY_BASE_DELAY_MS]);
    // 两次请求打的是同一个地址（429 的桶是按执行器/地址分的，换地址无益）。
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(new Set(urls).size).toBe(1);
  });

  it('a-2) 两次 429 后成功：退避序列 [200, 600]，真指数不是等间隔', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 429 })
      .mockResolvedValueOnce({ ok: false, status: 429 })
      .mockResolvedValueOnce({ ok: true, status: 201 });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    expect(r.map((m) => m.name)).toEqual(['a.png']);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(retryClock.sleeps).toEqual([200, 600]);
    // 退避表 200 → 600（×3，与产品口径「200ms / 600ms ±20%」一致）；
    // jitter 固定 0.5 ⇒ factor=1 ⇒ 逐字等于基准值。
    expect(retryClock.sleeps[1]).toBe(ARTIFACT_RETRY_DELAYS_MS[1]);
    expect(ARTIFACT_RETRY_DELAYS_MS[1]).toBe(ARTIFACT_RETRY_DELAYS_MS[0] * 3);
  });

  it('a-3) 503 同样重试（唯一另一档「等一会儿可能就好」）', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, status: 200 });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    expect(r).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(retryClock.sleeps).toEqual([200]);
  });

  it('b) Retry-After: 2 ⇒ 用服务端的 2s（不是本地 200ms）', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers({ 'retry-after': '2' }),
      })
      .mockResolvedValueOnce({ ok: true, status: 201 });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    expect(r).toHaveLength(1);
    expect(retryClock.sleeps).toEqual([2000]);
  });

  it('b-2) Retry-After 用 HTTP-date 编码时同样生效', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const when = new Date(RETRY_CLOCK_ORIGIN + 2000).toUTCString();
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers({ 'retry-after': when }),
      })
      .mockResolvedValueOnce({ ok: true, status: 201 });

    await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    expect(retryClock.sleeps).toEqual([2000]);
  });

  it('b-3) Retry-After 解析失败 ⇒ 忽略并退回本地指数退避', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers({ 'retry-after': 'not-a-delay' }),
      })
      .mockResolvedValueOnce({ ok: true, status: 201 });

    await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    expect(retryClock.sleeps).toEqual([ARTIFACT_RETRY_BASE_DELAY_MS]);
  });

  it('c) 连续 429 ⇒ 3 次尝试后放弃，warn 恰好一次、不抛、不 failover', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const warn = jest.spyOn(logger, 'warn').mockReturnValue(logger);
    const debug = jest.spyOn(logger, 'debug').mockReturnValue(logger);
    fetchMock.mockResolvedValue({ ok: false, status: 429 });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    expect(r).toEqual([]); // 不抛、不入库（跳过语义不变）
    expect(fetchMock).toHaveBeenCalledTimes(ARTIFACT_RETRY_MAX_ATTEMPTS); // = 3
    expect(retryClock.sleeps).toEqual([200, 600]); // 2 次重试，共 2 段退避
    // 不刷屏：中间重试只 debug，最终失败才 warn（且只有一条）。
    const artifactWarns = warn.mock.calls
      .map((c) => String(c[0]))
      .filter((m) => m.includes('artifacts: 上传 a.png'));
    expect(artifactWarns).toHaveLength(1);
    expect(artifactWarns[0]).toContain('HTTP 429');
    expect(artifactWarns[0]).toContain(`attempt=${ARTIFACT_RETRY_MAX_ATTEMPTS}/${ARTIFACT_RETRY_MAX_ATTEMPTS}`);
    const debugMsgs = debug.mock.calls.map((c) => String(c[0])).join('\n');
    expect(debugMsgs).toContain('200ms 后重试');
    expect(debugMsgs).toContain('600ms 后重试');
    // 不 failover：三次请求都打同一个地址。
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(new Set(urls).size).toBe(1);
  });

  it('d) 400 是确定性错误 ⇒ 只发 1 次、不睡', async () => {
    writeArt(tmp, 'b.csv', Buffer.from('2'));
    const warn = jest.spyOn(logger, 'warn').mockReturnValue(logger);
    fetchMock.mockResolvedValue({ ok: false, status: 400 });

    const r = await gatherArtifacts('exec-9', tmp, 'http://admin:3105', 'tok');

    expect(r).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(retryClock.sleeps).toEqual([]);
    const msg = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(msg).toContain('HTTP 400');
    expect(msg).toContain(`attempt=1/${ARTIFACT_RETRY_MAX_ATTEMPTS}`);
  });

  it('d-2) 500（非 429/503）不重试，走既有 failover 语义', async () => {
    writeArt(tmp, 'c.txt', Buffer.from('3'));
    fetchMock.mockResolvedValue({ ok: false, status: 500 });

    await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    // 关键：一次 500 不产生任何退避等待（更不会睡满 10s 预算）。
    expect(retryClock.sleeps).toEqual([]);
    // 尝试总数仍被 ARTIFACT_RETRY_MAX_ATTEMPTS 夹住（换地址不算新预算）。
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(ARTIFACT_RETRY_MAX_ATTEMPTS);
  });

  it('e) Retry-After 超出剩余预算 ⇒ 不再尝试（只发 1 次）', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const warn = jest.spyOn(logger, 'warn').mockReturnValue(logger);
    fetchMock.mockResolvedValue({
      ok: false,
      status: 429,
      headers: new Headers({ 'retry-after': '30' }), // 30s ≫ 10s 预算
    });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    expect(r).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(retryClock.sleeps).toEqual([]); // 明知越界就不睡
    const msg = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(msg).toContain('HTTP 429'); // 仍然留一条可诊断的 warn
  });

  it('e-2) 重试阶段的请求吃掉预算 ⇒ 放弃（首请求不计入预算）', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    // 每次请求耗时 9.9s：首请求用完整 60s 超时（不受预算约束），它在 t≈9.9s 返回
    // 429 ⇒ 重试预算从这一刻起算 10s（到 t≈19.9s）；第 2 次尝试再耗 9.9s 就顶到
    // 预算边界，此时 600ms 退避已经越界 ⇒ 不再发第 3 个请求。
    fetchMock.mockImplementation(async () => {
      retryClock.now += 9900;
      return { ok: false, status: 429 };
    });

    await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(retryClock.sleeps).toEqual([200]);
    // 重试阶段开销 ≤ 预算（首发那 9.9s 不算在里面）。
    expect(retryClock.now - RETRY_CLOCK_ORIGIN).toBeLessThan(40_000);
  });

  it('f-1) 首请求用完整 60s 超时：40s 的大产物上传不被 10s 预算打断', async () => {
    writeArt(tmp, 'big.bin', Buffer.from('payload'));
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    fetchMock.mockImplementation(async () => {
      retryClock.now += 40_000; // 100MB @ 20Mbps ≈ 40s 的慢上传
      return { ok: true, status: 201 };
    });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    // 回归护栏：改前这条 40s 的上传能成功；若首请求被 10s 预算夹断就会 abort ⇒ 此处红。
    expect(r.map((m) => m.name)).toEqual(['big.bin']);
    expect(retryClock.sleeps).toEqual([]); // 一次都没重试
    expect(timeoutSpy.mock.calls[0][0]).toBe(ARTIFACT_UPLOAD_TIMEOUT_MS); // = 60000
  });

  it('f-2) 40s 慢请求之后才 429：重试预算从「决定重试」时刻起算', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    let n = 0;
    fetchMock.mockImplementation(async () => {
      n += 1;
      if (n === 1) {
        retryClock.now += 40_000; // 首请求慢（但仍在上限内）
        return { ok: false, status: 429 };
      }
      return { ok: true, status: 201 };
    });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    expect(r).toHaveLength(1); // 慢请求没吃掉重试额度：仍然重试成功
    expect(retryClock.sleeps).toEqual([200]);
    // 首请求 60s；重试请求被「剩余重试预算」夹到 9.8s（10s - 200ms 退避）。
    expect(timeoutSpy.mock.calls.map((c) => c[0])).toEqual([
      ARTIFACT_UPLOAD_TIMEOUT_MS,
      9800,
    ]);
  });
});

// 纯函数层：状态码白名单、Retry-After 解析、指数 + jitter 数值边界。
describe('artifacts 重试纯函数（ARTIFACT-RETRY）', () => {
  it('只有 429/503 可重试', () => {
    expect(isRetryableArtifactStatus(429)).toBe(true);
    expect(isRetryableArtifactStatus(503)).toBe(true);
    for (const s of [200, 201, 400, 401, 403, 404, 409, 413, 422, 500, 502, 504]) {
      expect(isRetryableArtifactStatus(s)).toBe(false);
    }
  });

  it('Retry-After：秒 / HTTP-date / 过去时间 / 垃圾值', () => {
    expect(parseRetryAfterMs('2', 0)).toBe(2000);
    expect(parseRetryAfterMs(' 0 ', 0)).toBe(0);
    expect(parseRetryAfterMs(new Date(5000).toUTCString(), 3000)).toBe(2000);
    expect(parseRetryAfterMs(new Date(1000).toUTCString(), 9000)).toBe(0); // 过去 ⇒ 立即
    // 解析失败一律 null ⇒ 调用方退回本地退避（不是「立即重试」）。
    for (const bad of ['', '   ', 'abc', '-1', '1.5', '2s', undefined, null]) {
      expect(parseRetryAfterMs(bad as any, 0)).toBeNull();
    }
  });

  it('指数退避 ±20% jitter：200/600 的闭区间边界', () => {
    // random=0 ⇒ 下界 (1-0.2)，random=1 ⇒ 上界 (1+0.2)。
    expect(artifactRetryDelayMs(1, null, () => 0)).toBe(160);
    expect(artifactRetryDelayMs(1, null, () => 0.5)).toBe(200);
    expect(artifactRetryDelayMs(1, null, () => 1)).toBe(240);
    expect(artifactRetryDelayMs(2, null, () => 0)).toBe(480);
    expect(artifactRetryDelayMs(2, null, () => 0.5)).toBe(600);
    expect(artifactRetryDelayMs(2, null, () => 1)).toBe(720);
    expect(ARTIFACT_RETRY_JITTER_RATIO).toBeCloseTo(0.2, 10);
    // Retry-After 优先于本地退避。
    expect(artifactRetryDelayMs(1, 2000, () => 1)).toBe(2000);
    // 越界随机源被夹取，不会跑出区间。
    expect(artifactRetryDelayMs(1, null, () => 5)).toBe(240);
    expect(artifactRetryDelayMs(1, null, () => -5)).toBe(160);
  });
});

// 契约回归（改写后仍成立）：重试**不放大**并发 —— 重试发生在同一个 worker 的
// 信号量槽位里，在飞请求数恒 ≤ ARTIFACT_UPLOAD_CONCURRENCY（不是「4 + 4 个重试」）。
describe('artifacts 重试不影响有界并发（ARTIFACT-RETRY）', () => {
  let tmp: string;
  let fetchMock: jest.Mock;
  const origFetch = global.fetch;
  let restoreClock: () => void = () => {};

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-retry-conc-'));
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    restoreClock = freezeRetryClock();
  });
  afterEach(() => {
    restoreClock();
    (global as any).fetch = origFetch;
    jest.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('20 个文件各 429 一次后成功：清单齐全、峰值并发仍 = 4', async () => {
    for (let i = 0; i < 20; i++) {
      writeArt(tmp, `f${String(i).padStart(2, '0')}.bin`, Buffer.from('payload'));
    }
    let inFlight = 0;
    let peak = 0;
    const seen = new Map<string, number>();
    fetchMock.mockImplementation(async (url: string) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      const n = (seen.get(url) ?? 0) + 1;
      seen.set(url, n);
      await new Promise((r) => setTimeout(r, 2));
      inFlight -= 1;
      return n === 1 ? { ok: false, status: 429 } : { ok: true, status: 201 };
    });

    const r = await gatherArtifacts('exec-1', tmp, 'http://admin:3105', 'tok');

    expect(r).toHaveLength(20); // 每个产物都靠重试救回来了
    expect(peak).toBe(ARTIFACT_UPLOAD_CONCURRENCY);
    expect(peak).toBeLessThanOrEqual(4);
    // 清单顺序仍是文件名排序（重试不改下标落位）。
    expect(r.map((m) => m.name)).toEqual(
      Array.from({ length: 20 }, (_, i) => `f${String(i).padStart(2, '0')}.bin`),
    );
    // 20 次退避，每次 200ms（假休眠，不真等）。
    expect(retryClock.sleeps).toEqual(new Array(20).fill(ARTIFACT_RETRY_BASE_DELAY_MS));
  });
});
