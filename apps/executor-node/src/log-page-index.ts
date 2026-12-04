/**
 * Round 4 task-21：日志分页的**字节索引**——把「每翻一页都整文件扫一遍」降到
 * 「首次建索引 O(文件)，之后每页只读窗口附近」。
 *
 * ## 问题（`docs/archive/audits/2026-12-01-optimization/executor-runtime-round2.md` 后续可补）
 *
 * `routes/logs.ts` 的 `pageLogLines` 用 readline 走完**整个文件**才返回，
 * 因为 `totalLines` 必须精确（admin LOG-01 回填按 2000 行/页翻页，用 `hasMore`
 * 判断是否还有下一页）。64MB 的日志 × 每页一次 = 每次请求 64MB 读放大，而
 * 长任务日志本来就会到几十 MB。事件循环也被读盘占住（心跳/`/health` 共享）。
 *
 * ## 做法
 *
 * 为每个日志文件维护一份**行索引**（append-only 文件的天然契合）：
 *   · `checkpoints`：每 `LOG_PAGE_CHECKPOINT_LINES` 行记一次 `{offset, line}`，
 *     翻页时从「不超过 fromLine 的最近检查点」开始读，最多多读一个检查点间隔；
 *   · `scannedBytes` / `terminatedLines`：已提交的扫描进度，文件追加时**只扫
 *     新增字节**（不是重扫全文件）；
 *   · 尾部不完整行（含末尾孤立 `\r`）一律**不提交**，每次请求只重扫这一行——
 *     这样 `totalLines` 与「文件还在写」的实时语义都对，且代价有界。
 *
 * 行切分语义必须与 readline **逐字节一致**（`\n`、`\r\n`、孤立 `\r` 都是终止符；
 * 空行保留；末尾无换行的最后一行照常成行；空文件零行）。`ByteLineSplitter` 就是
 * 这个语义的流式实现，`log-page-index.spec.ts` 用随机语料对 readline 做对拍。
 *
 * ## 失效与降级
 *
 *   · inode/设备号变了，或文件比已扫描进度短（被截断/重建）⇒ 丢弃索引重扫；
 *   · `stat` 不可用（测试里的 automock、异常 FS）⇒ 回落 `pageLogLinesViaReadline`
 *     （旧的整文件路径，语义完全一致，只是慢）——索引永远只是加速层，不是正确性
 *     的唯一来源。
 */
import * as fs from 'fs';
import { createInterface } from 'readline';

export interface LogPage {
  lines: string[];
  totalLines: number;
  hasMore: boolean;
}

/** 每多少行落一个检查点。越小翻页读得越少、索引越大；500 行在 64MB/百万行级
 *  日志上约 2000 个检查点（几十 KB 内存），单页最多多读 500 行。 */
export const LOG_PAGE_CHECKPOINT_LINES = 500;

const READ_CHUNK_BYTES = 64 * 1024;

interface Checkpoint {
  /** 行首字节偏移（紧跟在上一行的终止符之后）。 */
  offset: number;
  /** 该偏移处是第几行（0 基）。 */
  line: number;
}

interface FileIndex {
  ino: number;
  dev: number;
  /** 已提交（终止符之后）的字节偏移；`[scannedBytes, size)` 是未提交尾行。 */
  scannedBytes: number;
  /** `scannedBytes` 之前已确定的完整行数。 */
  terminatedLines: number;
  checkpoints: Checkpoint[];
}

/**
 * 流式行切分器：语义与 node readline 一致。
 *
 * `keepContent=false` 时只数字节与行数（建索引用，避免把一条超长行留在内存里）；
 * `keepContent=true` 时保留行内容（翻页用）。
 *
 * 末尾孤立 `\r` 的处理：CR 可能是 CRLF 的前半，也可能是独立终止符，故**跨段
 * 悬挂**，等下一段首字节或 `eof` 再定；未定之前不计入 `consumed`。
 */
export class ByteLineSplitter {
  /** 已确定的行消耗字节数（行内容 + 终止符）。 */
  consumed = 0;
  /** 已确定的行数。 */
  lines = 0;

  private pendingLen = 0;
  private chunks: Buffer[] = [];
  private crPending = false;

  constructor(private readonly keepContent: boolean) {}

  push(chunk: Buffer, eof: boolean, onLine?: (line: string) => void): void {
    let i = 0;
    if (this.crPending) {
      this.crPending = false;
      if (chunk.length > 0 && chunk[0] === 0x0a) {
        // CRLF：上一段末尾的 CR + 本段首字节 LF 共同构成一个终止符。
        this.finishLine(onLine, 2);
        i = 1;
      } else {
        // 孤立 CR：它自己就是终止符。
        this.finishLine(onLine, 1);
      }
    }
    let segStart = i;
    while (i < chunk.length) {
      const byte = chunk[i];
      if (byte === 0x0a) {
        this.append(chunk.subarray(segStart, i));
        this.finishLine(onLine, 1);
        i += 1;
        segStart = i;
      } else if (byte === 0x0d) {
        if (i + 1 < chunk.length) {
          this.append(chunk.subarray(segStart, i));
          if (chunk[i + 1] === 0x0a) {
            this.finishLine(onLine, 2);
            i += 2;
          } else {
            this.finishLine(onLine, 1);
            i += 1;
          }
          segStart = i;
        } else {
          // 段末 CR：悬挂，等下一段/EOF。
          this.append(chunk.subarray(segStart, i));
          this.crPending = true;
          i = chunk.length;
          segStart = i;
        }
      } else {
        i += 1;
      }
    }
    if (segStart < chunk.length) this.append(chunk.subarray(segStart));
    if (eof) {
      if (this.crPending) {
        this.crPending = false;
        this.finishLine(onLine, 1);
      } else if (this.pendingLen > 0) {
        // 末尾无换行符的最后一行照常成行（contract `final-line-without-newline`）。
        this.finishLine(onLine, 0);
      }
    }
  }

  private append(buf: Buffer): void {
    if (buf.length === 0) return;
    this.pendingLen += buf.length;
    if (this.keepContent) this.chunks.push(buf);
  }

  private finishLine(onLine: ((line: string) => void) | undefined, terminatorBytes: number): void {
    // 先推进 `consumed`/`lines`，再回调——回调里读到的就是「本行结束后的位置」，
    // 建索引时据此落检查点（每行一次比较，O(行数) 的纯 CPU）。
    this.consumed += this.pendingLen + terminatorBytes;
    this.lines += 1;
    if (onLine) {
      onLine(
        this.keepContent
          ? (this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks)).toString('utf8')
          : '',
      );
    }
    this.pendingLen = 0;
    this.chunks = [];
  }
}

// ---------------------------------------------------------------------------
// 索引缓存
// ---------------------------------------------------------------------------

const indexes = new Map<string, FileIndex>();
/** 同文件的索引构建串行化：并发翻页请求不得各自把同一段字节扫两遍。 */
const inFlight = new Map<string, Promise<void>>();

/**
 * 索引缓存的**路径数上限**（LRU 淘汰）。执行器长期运行、executionId 无限增长，
 * 不设上限的 Map 就是一条慢泄漏：每个索引约「行数/500」个检查点（百万行日志
 * 约 2000 个对象）。淘汰只是丢掉加速层——下次请求重新建索引，结果不变。
 */
const MAX_CACHED_INDEXES = 64;

/** 仅供测试：清空索引（进程内缓存，跨用例互不影响）。 */
export function resetLogPageIndexForTest(): void {
  indexes.clear();
  inFlight.clear();
}

async function forEachChunk(
  file: string,
  start: number,
  end: number,
  onChunk: (chunk: Buffer) => boolean | void,
): Promise<void> {
  if (end < start) return;
  const stream = fs.createReadStream(file, {
    start,
    end,
    highWaterMark: READ_CHUNK_BYTES,
  });
  try {
    for await (const chunk of stream) {
      if (onChunk(chunk as Buffer) === false) {
        stream.destroy();
        return;
      }
    }
  } finally {
    stream.destroy();
  }
}

/** 把索引推进到当前文件末尾（只扫新增字节）。 */
async function extendIndex(file: string, idx: FileIndex, size: number): Promise<void> {
  if (size <= idx.scannedBytes) return;
  const start = idx.scannedBytes;
  const splitter = new ByteLineSplitter(false);
  let committed = start;
  let committedLines = idx.terminatedLines;
  let nextCheckpointLine = idx.checkpoints[idx.checkpoints.length - 1].line + LOG_PAGE_CHECKPOINT_LINES;
  // 每次拿到一段已确定的字节就推进检查点：`consumed` 是**本段内**的字节数，
  // 故行首偏移 = start + 段内累计。回调按行触发，天然是行边界。
  const onLine = (): void => {
    committed = start + splitter.consumed;
    committedLines = idx.terminatedLines + splitter.lines;
    while (committedLines >= nextCheckpointLine) {
      idx.checkpoints.push({ offset: committed, line: committedLines });
      nextCheckpointLine += LOG_PAGE_CHECKPOINT_LINES;
    }
  };
  await forEachChunk(file, start, size - 1, (chunk) => {
    splitter.push(chunk, false, onLine);
  });
  // 尾部未提交行（正在写的那一行）不进索引——下次请求从 `committed` 重扫它。
  idx.scannedBytes = committed;
  idx.terminatedLines = committedLines;
}

function cachedIndex(file: string, st: fs.Stats): FileIndex {
  const existing = indexes.get(file);
  if (
    existing &&
    existing.ino === st.ino &&
    existing.dev === st.dev &&
    st.size >= existing.scannedBytes
  ) {
    // 命中即刷新 LRU 位置（Map 的插入序即访问序）。
    indexes.delete(file);
    indexes.set(file, existing);
    return existing;
  }
  const fresh: FileIndex = {
    ino: st.ino,
    dev: st.dev,
    scannedBytes: 0,
    terminatedLines: 0,
    checkpoints: [{ offset: 0, line: 0 }],
  };
  indexes.set(file, fresh);
  evictOverflow();
  return fresh;
}

/** 超过 `MAX_CACHED_INDEXES` 时丢掉最久未用的一条（含其 in-flight 占位）。 */
function evictOverflow(): void {
  while (indexes.size > MAX_CACHED_INDEXES) {
    const oldest = indexes.keys().next();
    if (oldest.done) return;
    indexes.delete(oldest.value);
    inFlight.delete(oldest.value);
  }
}

/**
 * 取（必要时推进）该文件的索引；`stat` 不可用时返回 null，由调用方回落整文件
 * 扫描。返回值里的 `size` 是**本次 stat** 的大小，供 totalLines 计算尾部。
 */
async function ensureIndex(file: string): Promise<{ idx: FileIndex; size: number } | null> {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  // automock/异常 FS 的 statSync 可能返回 undefined —— 索引只是加速层，宁可回落。
  if (!st || typeof st.size !== 'number' || typeof st.ino !== 'number') return null;

  const previous = inFlight.get(file) ?? Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(async () => {
      const idx = cachedIndex(file, st);
      await extendIndex(file, idx, st.size);
    });
  inFlight.set(file, run.catch(() => undefined));
  await run.catch(() => undefined);
  const idx = indexes.get(file);
  if (!idx) return null;
  return { idx, size: st.size };
}

function totalLinesOf(idx: FileIndex, size: number): number {
  // 尾部未提交字节 = 正在写的那一行（含末尾孤立 \r），算一行。
  return idx.terminatedLines + (size > idx.scannedBytes ? 1 : 0);
}

function checkpointFor(idx: FileIndex, fromLine: number): Checkpoint {
  let chosen = idx.checkpoints[0];
  for (const cp of idx.checkpoints) {
    if (cp.line > fromLine) break;
    chosen = cp;
  }
  return chosen;
}

// ---------------------------------------------------------------------------
// 对外：分页
// ---------------------------------------------------------------------------

/**
 * 读一页日志。语义与旧实现（readline 全文件扫描）逐字节一致：
 * 按 `\n`/`\r\n`/孤立 `\r` 切行、空行保留、末尾无换行的最后一行成行、
 * `totalLines` 计全部行、`hasMore` 表示后面还有页。
 */
export async function pageLogLines(
  logFile: string,
  fromLine: number,
  limit: number,
): Promise<LogPage> {
  const ensured = await ensureIndex(logFile);
  if (!ensured) {
    // 降级：没有 stat 就没有索引，退回整文件 readline 扫描（语义相同，只是慢）。
    return pageLogLinesViaReadline(logFile, fromLine, limit);
  }
  const { idx, size } = ensured;
  const totalLines = totalLinesOf(idx, size);
  if (fromLine >= totalLines) {
    return { lines: [], totalLines, hasMore: false };
  }

  const start = checkpointFor(idx, fromLine);
  const lines: string[] = [];
  let lineNo = start.line;
  const wantEnd = fromLine + limit;
  const splitter = new ByteLineSplitter(true);
  await forEachChunk(logFile, start.offset, size - 1, (chunk) => {
    splitter.push(chunk, false, (line) => {
      if (lineNo >= fromLine && lineNo < wantEnd) lines.push(line);
      lineNo += 1;
    });
    return lines.length < limit;
  });
  // 收尾：尾部未提交行（含末尾孤立 \r 与无换行末行）在 EOF 语义下成行。
  splitter.push(Buffer.alloc(0), true, (line) => {
    if (lineNo >= fromLine && lineNo < wantEnd) lines.push(line);
    lineNo += 1;
  });

  return {
    lines: lines.slice(0, limit),
    totalLines,
    hasMore: fromLine + Math.min(lines.length, limit) < totalLines,
  };
}

/**
 * 旧实现（保留为**降级路径与对拍基准**）：readline 走完整文件。
 * 只在 `stat` 不可用时被 `pageLogLines` 调用。
 */
export async function pageLogLinesViaReadline(
  logFile: string,
  fromLine: number,
  limit: number,
): Promise<LogPage> {
  return new Promise((resolve, reject) => {
    const input = fs.createReadStream(logFile, { encoding: 'utf-8' });
    const rl = createInterface({ input });
    const lines: string[] = [];
    let index = 0;
    rl.on('line', (line: string) => {
      if (index >= fromLine && lines.length < limit) {
        lines.push(line);
      }
      index++;
    });
    rl.on('close', () => {
      resolve({
        lines,
        totalLines: index,
        hasMore: fromLine + lines.length < index,
      });
    });
    rl.on('error', reject);
    input.on('error', reject);
  });
}
