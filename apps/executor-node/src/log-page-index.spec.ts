/**
 * Round 4 task-21：日志分页**字节索引**（`log-page-index.ts`）。
 *
 * 两类断言：
 *   ① 语义等价——与旧实现 `pageLogLinesViaReadline`（readline 全文件扫描）在
 *      随机语料上逐页逐字节对拍，行切分边界（\n / \r\n / 孤立 \r / 空行 /
 *      末行无换行 / 空文件 / 超长行 / 多字节字符跨块）全覆盖；
 *   ② 读放大有界——**实测**从文件读到的字节数：首次建索引 ≈ 文件大小，之后
 *      每次翻页 ≤ 一个检查点窗口（500 行）+ 尾部未提交行，与文件大小无关。
 *      旧实现在同一场景下每页都是 O(文件)。
 *
 * ②的度量方式：monkeypatch `fs.createReadStream` 记录每次读取的
 * `(start, end)` 区间与收到的 chunk 字节数——比「看起来更快了」硬。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ByteLineSplitter,
  LOG_PAGE_CHECKPOINT_LINES,
  pageLogLines,
  pageLogLinesViaReadline,
  resetLogPageIndexForTest,
} from './log-page-index';

/**
 * Node ≥20 的核心 `fs` 属性不可重定义（`jest.spyOn` 报 "Cannot redefine
 * property"），与 `callback.atomic-persist.spec.ts` 同一手法：用 Proxy 包住
 * requireActual 的 fs，按测试覆写 `createReadStream`（计量读取字节）与
 * `statSync`（模拟 stat 不可用）。变量名以 `mock` 开头，babel-plugin-jest-hoist
 * 才允许在工厂里引用。
 */
let mockCreateReadStream: typeof fs.createReadStream | null = null;
let mockStatSync: typeof fs.statSync | null = null;

jest.mock('fs', () => {
  const actual = jest.requireActual('fs') as typeof fs;
  return new Proxy(actual, {
    get(target, prop) {
      if (prop === 'createReadStream' && mockCreateReadStream) return mockCreateReadStream;
      if (prop === 'statSync' && mockStatSync) return mockStatSync;
      return Reflect.get(target, prop);
    },
  });
});

const realFs = jest.requireActual('fs') as typeof fs;

let dir: string;

beforeEach(() => {
  resetLogPageIndexForTest();
  mockCreateReadStream = null;
  mockStatSync = null;
  dir = realFs.mkdtempSync(path.join(os.tmpdir(), 'acf-log-index-'));
});

afterEach(() => {
  mockCreateReadStream = null;
  mockStatSync = null;
  realFs.rmSync(dir, { recursive: true, force: true });
});

function writeLog(name: string, content: string | Buffer): string {
  const file = path.join(dir, name);
  realFs.writeFileSync(file, content);
  return file;
}

/** 让 pageLogLines 走整文件 readline 降级路径（模拟 stat 不可用）。 */
function forceReadlineFallback(): void {
  mockStatSync = (() => {
    throw new Error('stat unavailable');
  }) as unknown as typeof fs.statSync;
}

async function both(file: string, fromLine: number, limit: number) {
  const indexed = await pageLogLines(file, fromLine, limit);
  // 同一文件走旧路径对拍（索引缓存不影响 readline 实现）。
  const legacy = await pageLogLinesViaReadline(file, fromLine, limit);
  return { indexed, legacy };
}

// ---------------------------------------------------------------------------
// ① 语义等价
// ---------------------------------------------------------------------------

describe('pageLogLines 与 readline 全文件扫描逐字节等价', () => {
  const vectors: Array<{ name: string; content: string | Buffer }> = [
    { name: 'lf', content: 'a\nb\nc\n' },
    { name: 'crlf', content: 'a\r\nb\r\nc\r\n' },
    { name: 'crlf-empty-lines', content: 'a\r\n\r\nb\r\n' },
    { name: 'lone-cr', content: 'a\rb\rc' },
    { name: 'final-line-no-newline', content: 'a\nb' },
    { name: 'empty-file', content: '' },
    { name: 'single-newline', content: '\n' },
    { name: 'unicode', content: '中文\r\nlog-αβγ\n' },
    { name: 'trailing-cr', content: 'a\nb\r' },
    { name: 'cr-crlf-adjacent', content: 'abc\r\r\n' },
    { name: 'blank-tail', content: 'a\n\n' },
  ];

  for (const vec of vectors) {
    it(`vector ${vec.name}`, async () => {
      const file = writeLog(`${vec.name}.log`, vec.content);
      const legacyTotal = (await pageLogLinesViaReadline(file, 0, 2000)).totalLines;
      // 逐页翻完，每页都与旧实现对齐。
      for (const limit of [1, 2, 3, 2000]) {
        for (let from = 0; from <= legacyTotal + 1; from += 1) {
          const { indexed, legacy } = await both(file, from, limit);
          expect({ from, limit, page: indexed }).toEqual({ from, limit, page: legacy });
        }
      }
    });
  }

  it('随机语料 × 随机分页：索引路径与 readline 完全一致', async () => {
    // 确定性 PRNG：失败可复现（不用 Math.random）。
    let seed = 0x5eed;
    const rand = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const alphabet = ['a', 'b', '\n', '\r', '\r\n', '中', ' ', ''];
    for (let round = 0; round < 25; round += 1) {
      let content = '';
      const pieces = 1 + Math.floor(rand() * 400);
      for (let i = 0; i < pieces; i += 1) {
        content += alphabet[Math.floor(rand() * alphabet.length)];
      }
      const file = writeLog(`random-${round}.log`, content);
      const total = (await pageLogLinesViaReadline(file, 0, 2000)).totalLines;
      for (let from = 0; from <= total + 1; from += 1) {
        const limit = 1 + Math.floor(rand() * 5);
        const { indexed, legacy } = await both(file, from, limit);
        expect({ round, from, limit, page: indexed }).toEqual({ round, from, limit, page: legacy });
      }
    }
  });

  it('多字节字符与 CRLF 跨 64KB 读块边界时不被截断', async () => {
    // 64KB 读块边界正好落在「中」的三字节中间 / CRLF 的 CR 与 LF 之间。
    const chunk = 64 * 1024;
    const padding = 'x'.repeat(chunk - 1);
    const content = `${padding}中\r\nnext\n`;
    const file = writeLog('boundary.log', content);
    const { indexed, legacy } = await both(file, 0, 10);
    expect(indexed).toEqual(legacy);
    expect(indexed.lines[0]).toBe(`${padding}中`);
    expect(indexed.lines[1]).toBe('next');
  });

  it('超长单行（跨多个读块）仍成一行且内容完整', async () => {
    const long = 'y'.repeat(300 * 1024);
    const file = writeLog('long-line.log', `head\n${long}\ntail\n`);
    const page = await pageLogLines(file, 1, 1);
    expect(page.lines).toEqual([long]);
    expect(page.totalLines).toBe(3);
    expect(page.hasMore).toBe(true);
  });

  it('stat 不可用时降级到 readline 路径，结果不变', async () => {
    const file = writeLog('fallback.log', 'a\nb\nc\n');
    const expected = await pageLogLinesViaReadline(file, 1, 1);
    forceReadlineFallback();
    await expect(pageLogLines(file, 1, 1)).resolves.toEqual(expected);
  });

  it('文件追加后（长任务继续写）totalLines 增长且旧页仍稳定', async () => {
    const file = writeLog('growing.log', 'l0\nl1\nl2\n');
    expect((await pageLogLines(file, 0, 100)).totalLines).toBe(3);

    fs.appendFileSync(file, 'l3\nl4\n');
    const second = await pageLogLines(file, 0, 100);
    expect(second.totalLines).toBe(5);
    expect(second.lines).toEqual(['l0', 'l1', 'l2', 'l3', 'l4']);

    // 追加一个**未写完**的行：算进 totalLines（与 readline 对未终止末行同判）。
    fs.appendFileSync(file, 'l5-partial');
    const third = await pageLogLines(file, 0, 100);
    expect(third.totalLines).toBe(6);
    expect(third.lines[5]).toBe('l5-partial');
  });

  it('文件被截断/重建后索引失效，结果按新内容算', async () => {
    const file = writeLog('truncated.log', 'a\nb\nc\nd\n');
    expect((await pageLogLines(file, 0, 100)).totalLines).toBe(4);

    fs.writeFileSync(file, 'x\n');
    const after = await pageLogLines(file, 0, 100);
    expect(after.totalLines).toBe(1);
    expect(after.lines).toEqual(['x']);
  });

  it('ByteLineSplitter：EOF 时悬挂的孤立 CR 收成一行', () => {
    const splitter = new ByteLineSplitter(true);
    const lines: string[] = [];
    splitter.push(Buffer.from('a\rb\r'), false, (l) => lines.push(l));
    splitter.push(Buffer.alloc(0), true, (l) => lines.push(l));
    expect(lines).toEqual(['a', 'b']);
    expect(splitter.lines).toBe(2);
    expect(splitter.consumed).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// ② 读放大：实测读到的字节数
// ---------------------------------------------------------------------------

interface ReadStats {
  bytes: number;
  ranges: Array<{ start: number; end: number }>;
}

/** 包一层 createReadStream，累计**真实读到的字节数**与读取区间。 */
function instrumentReads(): ReadStats {
  const stats: ReadStats = { bytes: 0, ranges: [] };
  mockCreateReadStream = ((file: fs.PathLike, opts?: any) => {
    const start = typeof opts?.start === 'number' ? opts.start : 0;
    const end = typeof opts?.end === 'number' ? opts.end : Number.POSITIVE_INFINITY;
    stats.ranges.push({ start, end });
    const stream = realFs.createReadStream(file as any, opts as any);
    stream.on('data', (chunk: Buffer | string) => {
      stats.bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
    });
    return stream;
  }) as typeof fs.createReadStream;
  return stats;
}

/** 构造一个「大文件」：每行 ~64 字节 × 行数。 */
function writeBigLog(name: string, lineCount: number): { file: string; size: number } {
  const line = 'x'.repeat(56) + ' padding line content\n';
  const content = line.repeat(lineCount);
  const file = writeLog(name, content);
  return { file, size: Buffer.byteLength(content) };
}

describe('读放大：翻页不再整文件扫描（实测字节数）', () => {
  it('64MB 级日志：首建索引 O(文件)，之后每页 ≤ 检查点窗口（与文件大小无关）', async () => {
    // ~16MB（测试时长可控；放大关系与 64MB 同形——断言的是「不随文件线性」）。
    const { file, size } = writeBigLog('big.log', 240_000);
    expect(size).toBeGreaterThan(15 * 1024 * 1024);

    const stats = instrumentReads();

    // 第 1 页：建索引 + 读窗口，允许 ≈ 文件大小（一次顺序扫描）。
    const first = await pageLogLines(file, 0, 2000);
    expect(first.totalLines).toBe(240_000);
    const firstBytes = stats.bytes;
    expect(firstBytes).toBeGreaterThanOrEqual(size);
    expect(firstBytes).toBeLessThan(size * 1.2);

    // 之后翻到文件末尾的每一页：只读检查点窗口 + 尾部未提交行。
    stats.bytes = 0;
    stats.ranges.length = 0;
    for (const fromLine of [100_000, 200_000, 238_000]) {
      const page = await pageLogLines(file, fromLine, 2000);
      expect(page.lines).toHaveLength(2000);
    }
    const perPage = stats.bytes / 3;
    // 一个检查点窗口 = 500 行 × 64B ≈ 32KB，外加页内 2000 行 ≈ 128KB。
    // 上界取 256KB：远小于文件（16MB），也不随文件增长。
    expect(perPage).toBeLessThan(256 * 1024);
    expect(perPage).toBeLessThan(size / 50);

    // 读取区间必须**不是**从 0 开始（证明没有整文件重扫）。
    expect(stats.ranges.some((r) => r.start > 0)).toBe(true);
  });

  it('反证：旧实现（readline 全文件）在同一场景下每页都读整个文件', async () => {
    const { file, size } = writeBigLog('big-legacy.log', 60_000);
    const stats = instrumentReads();
    for (const fromLine of [10_000, 40_000, 58_000]) {
      await pageLogLinesViaReadline(file, fromLine, 2000);
    }
    expect(stats.bytes / 3).toBeGreaterThanOrEqual(size * 0.99);
  });

  it('并发翻页同一文件：索引只建一次（不重复整文件扫描）', async () => {
    const { file, size } = writeBigLog('concurrent.log', 40_000);
    const stats = instrumentReads();
    await Promise.all([
      pageLogLines(file, 0, 2000),
      pageLogLines(file, 1000, 2000),
      pageLogLines(file, 5000, 2000),
    ]);
    // 若三个请求各自扫全文件，读数会 ≥ 3×size。
    expect(stats.bytes).toBeLessThan(size * 2);
  });

  it('检查点粒度是行数上界：单页最多多读一个窗口', async () => {
    expect(LOG_PAGE_CHECKPOINT_LINES).toBeGreaterThan(0);
    const { file, size } = writeBigLog('window.log', 5_000);
    const stats = instrumentReads();
    await pageLogLines(file, 0, 1); // 建索引
    stats.bytes = 0;
    stats.ranges.length = 0;
    // 翻到第 4000 行：起点落在最近检查点（≤500 行之前），所以最多多读
    // 500 行 ≈ 32KB；加上一次读块（highWaterMark 64KB）的粒度。
    await pageLogLines(file, 4_000, 1);
    expect(stats.bytes).toBeLessThanOrEqual(LOG_PAGE_CHECKPOINT_LINES * 64 + 64 * 1024);
    // 关键：与文件大小无关——文件本身是 ~390KB，而不是这里读到的量级。
    expect(stats.bytes).toBeLessThan(size);
    expect(stats.ranges.every((r) => r.start > 0)).toBe(true);
  });
  it('索引缓存有上限：超过 64 个文件时淘汰最久未用的，结果仍正确', async () => {
    // 建 70 个小日志文件并各翻一页——不设上限的 Map 会一路增长（长期运行的
    // 执行器上就是慢泄漏）。淘汰只丢加速层，结果不变。
    const files: string[] = [];
    for (let i = 0; i < 70; i += 1) {
      const file = writeLog(`lru-${i}.log`, `a${i}\nb${i}\n`);
      files.push(file);
      const page = await pageLogLines(file, 0, 10);
      expect(page.lines).toEqual([`a${i}`, `b${i}`]);
    }
    // 最早那条被淘汰后重新建索引，结果依旧（不是「读不到」，只是慢一次）。
    const again = await pageLogLines(files[0], 0, 10);
    expect(again.lines).toEqual(['a0', 'b0']);
    expect(again.totalLines).toBe(2);
  });
});

describe('ByteLineSplitter 与 readline 的流式等价（属性测试）', () => {
  it('任意切块方式下切出的行序列一致', () => {
    const samples = [
      'a\nb\nc\n',
      'a\r\nb\r\n',
      'a\rb\r',
      'x\r\r\ny',
      '中\r\nα\n',
      '\n\n\n',
      '',
      'no-terminator',
    ];
    for (const sample of samples) {
      const buf = Buffer.from(sample, 'utf8');
      for (const chunkSize of [1, 2, 3, 5, 7, 64]) {
        const splitter = new ByteLineSplitter(true);
        const lines: string[] = [];
        for (let i = 0; i < buf.length; i += chunkSize) {
          splitter.push(buf.subarray(i, Math.min(i + chunkSize, buf.length)), false, (l) =>
            lines.push(l),
          );
        }
        splitter.push(Buffer.alloc(0), true, (l) => lines.push(l));
        // readline 对同一内容的分行（用 Readable 分块喂给同一个切分器等价物）。
        const expected = referenceLines(sample);
        expect({ sample, chunkSize, lines }).toEqual({ sample, chunkSize, lines: expected });
      }
    }
  });
});

/** 参考实现：按「\n、\r\n、孤立 \r 都是终止符」直接切（与 readline 实测一致）。 */
function referenceLines(text: string): string[] {
  const out: string[] = [];
  let current = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\r') {
      out.push(current);
      current = '';
      if (text[i + 1] === '\n') i += 2;
      else i += 1;
    } else if (ch === '\n') {
      out.push(current);
      current = '';
      i += 1;
    } else {
      current += ch;
      i += 1;
    }
  }
  if (current.length > 0) out.push(current);
  return out;
}

// Readable 只为类型引用（避免 noUnusedLocals 报警）。

