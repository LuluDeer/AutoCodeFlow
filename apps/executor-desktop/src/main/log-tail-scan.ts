import * as fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

/**
 * F-22（UIUX 审计 2026-10-25）：日志查看器首读的尾窗扫描。
 *
 * ## 为什么需要它
 *
 * `readLogIncremental`（ipc-handlers.ts）在「fromLine=0 且游标新建」（首次打开
 * 查看器 / 用户点刷新）分支原实现是 readFileSync 整个文件 + 全量 split：10MB+
 * 的任务日志一次 IPC 全量过桥，渲染层拿到后只留最后 1500/2400 行，其余全部
 * 丢弃——打开即主进程内存尖峰 + 序列化卡顿（主进程同时承载 UI/托盘/心跳）。
 * 同族问题在 `logs:getToday` 已用 readLastLines 尾窗修过一次（NETOPT-2⑥），
 * 本模块把同样的处置带给 `log:read` / `apps:log:read`。
 *
 * 纯 Node 模块（fs + string_decoder，零 electron 依赖）⇒ log-tail.selftest
 * 直接驱动**真实现**做行为断言，不需要 SYNC 副本（与 path-domain / notifier-rules
 * 的纯模块抽取先例同型；ipc-handlers 本体仍因 import electron 无法被 selftest
 * 加载，其接线由 selftest 的源码 SYNC GUARD 钉住）。
 *
 * ## 有界尾读（executor-runtime 审计 2026-12-01 发现 8 / P2-2）
 *
 * F-22 只截断了**返回行数**，扫描本身仍是「从 0 顺序扫到 EOF」：`app.log` 只在
 * daemon 启动时轮转（deploy.ts rotateAppLogIfNeeded），常驻应用**永不轮转**，
 * 文件可以长到 GB 级——实测 1GB ≈ 2.7s **同步**阻塞主进程（handler 是同步
 * 返回值，`ipcMain.handle` 无法让出事件循环：期间 UI、托盘、本地 agent 心跳、
 * 全部 IPC 一起停）。任务日志侧有 MAX_LOG_FILE_BYTES=64MB 兜底，app.log 是唯一
 * 没有上界的日志面。
 *
 * 因此首读改为**只看文件末尾 LOG_TAIL_SCAN_MAX_BYTES（默认 8MB）**：
 *  - 起点贴住 `size - maxBytes`，若落在行中则向后跳到第一个 '\n' 之后（窗口
 *    第一行可能是被切掉前半的行尾巴——整段丢弃，不当行交付）；
 *  - 返回值带 `truncated: true` 与 `scannedFromBytes`（实际扫描起点，绝对字节
 *    偏移），UI 据此明确「看到只是尾部」（渲染层既有 truncatedNote 文案）；
 *  - 窗口内行数仍是**精确**值；`totalLines` 在尾读时按窗口平均行长**推算**
 *    （`totalLinesEstimated: true`）——它只用于 UI 的「文件共 M 行」水位与全局
 *    行号换算，不是行数断言的真值；未截断（文件 ≤ 窗口）时仍是精确的全文件
 *    行数，与改前逐字一致。
 *
 * 为什么不"先读尾窗再补一次全文件计数"：两次读取之间并发追加会让 totalLines
 * 与尾窗内容错位，渲染层的行号/「共 M 行」随之永久漂移；而有界尾读的目的就是
 * **不再为计数付全文件扫描**。
 *
 * ## 语义（必须与 readLogIncremental 的游标口径逐字一致）
 *
 *  - 行定义与游标路径相同：按 '\n' 切分、**丢弃空行**（游标路径是
 *    `split('\n').filter(l => l.length > 0)`）、**不剥 '\r'**（CRLF 文件的行尾
 *    \r 与增量路径行为一致——剥离是 readLastLines/logs:getToday 的刻意偏离，
 *    那里有渲染层 normalizeLogLine 的配套；本路径沿用游标口径）；
 *  - totalLines = 全文件**非空完整行**数（未截断时精确；尾读时为推算值，见上）；
 *  - 文件尾没有换行符的最后一行视为「未完整落盘」——不计行数、不返回，
 *    consumedBytes 停在最后一个 '\n' 之后（与增量路径「半行留到下次」同口径；
 *    已占用的字节下次增量读会从 consumedBytes 起重新读到，不丢不重）。
 *    DL-11 的「稳定后交付」由增量读的 peekedBytes 短路分支负责，不在首读扫描
 *    阶段提前发半行（避免打断正在写入的行）。
 *  - lines 只保留尾部 maxLines 行（默认 LOG_TAIL_MAX_LINES，覆盖渲染层
 *    1500（历史）/2400（应用）两个缓冲消费口径并留余量）。
 *
 * 实现：单遍顺序扫描（1MB 读块 + StringDecoder 处理跨块多字节字符），用固定
 * 长度的「尾部滚动窗口」留住最后 maxLines 行——内存有界（与文件大小无关，
 * 扫描字节数也被 maxBytes 钉住）。
 */

/** 尾窗行数上限：渲染层两个查看器的缓冲消费口径为 1500/2400 行，留余量。 */
export const LOG_TAIL_MAX_LINES = 3000;

/**
 * 首读（尾窗扫描）的单次扫描字节上限：只读文件末尾这么多字节。
 * 8MB ≈ 6.5 万行（行长 120B），足以覆盖渲染层 1500/2400 行的消费口径，
 * 同时把同步阻塞控制在十几毫秒量级（1GB 文件不再全量扫描）。
 */
export const LOG_TAIL_SCAN_MAX_BYTES = 8 * 1024 * 1024;

/**
 * 增量读（readLogIncremental）单次读取字节上限：一次轮询最多读这么多新字节，
 * 其余留给下一次轮询逐窗口消费（行仍逐行完整交付，不丢行）。防的是
 * 「一次分配/解码几十 MB」的瞬时堆尖峰，而不是行内容本身。
 */
export const LOG_INCREMENTAL_MAX_BYTES = 4 * 1024 * 1024;

/**
 * DL-14：增量读的字节游标推进——纯函数，只用**原始 Buffer** 的字节下标，
 * 不把解码后的字符串重新编码成字节数（多字节边界 / 坏字节会让两种口径漂移，
 * 造成行重复或漏读）。语义：
 *
 * - 在 `buf.subarray(0, readBytes)` 内找最后一个 `'\n'` 的**字节**下标；
 * - 找不到 ⇒ `{ byteCount: 0, text: '' }`（半行 withhold，游标不前进）；
 * - 找到 ⇒ `byteCount = nl + 1`（含换行符，绝对字节偏移精确推进），
 *   `text` 为这段原始字节按 UTF-8 解码的结果（残缺多字节按 U+FFFD，
 *   与 readFileSync(errors='replace') 同口径）。
 *
 * 调用方用 `byteCount` 推进 offset，用 `text` split('\n') 交付完整行。
 */
export function splitConsumableBytes(
  buf: Buffer,
  readBytes: number,
): { byteCount: number; text: string } {
  const view = buf.subarray(0, Math.max(0, Math.min(readBytes, buf.length)));
  const nl = view.lastIndexOf(0x0a);
  if (nl === -1) return { byteCount: 0, text: '' };
  return { byteCount: nl + 1, text: view.subarray(0, nl).toString('utf-8') };
}

/**
 * DL-11：稳定末行的候选记录 / 提交，纯函数（不碰 fs、不碰游标对象以外的状态）。
 *
 * - `recordStableTailCandidate(cursor, buf, size, mtimeMs)`：首读尾窗/增量探测
 *   到无换行末行时调用，把候选文本与采样时的 size/mtime 存进游标。
 * - `commitStableTail(cursor, size, mtimeMs)`：下一轮文件 size/mtime 未变时
 *   交付候选并返回 `{ lines, totalLines }`（游标由调用方同步），否则返回 null。
 *
 * 游标字段用接口外的可选属性承载（避免把纯函数绑到 ipc-handlers 的 LogCursor）。
 */
export interface StableTailCursor {
  offset: number;
  totalLines: number;
  peekedBytes?: number;
  peekedText?: string;
  peekedSize?: number;
  peekedMtimeMs?: number;
}

export function recordStableTailCandidate(
  cursor: StableTailCursor,
  tailBytes: Buffer,
  size: number,
  mtimeMs: number,
): void {
  cursor.peekedBytes = size;
  cursor.peekedText = tailBytes.toString('utf-8');
  cursor.peekedSize = size;
  cursor.peekedMtimeMs = mtimeMs;
}

/** 读 `[from, size)` 的尾段（有界，纯 fs；首读尾窗扣下半行时用）。 */
export function readTailBytes(filePath: string, from: number, size: number): Buffer {
  if (from >= size) return Buffer.alloc(0);
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const length = Math.min(size - from, LOG_INCREMENTAL_MAX_BYTES);
    const buf = Buffer.allocUnsafe(length);
    const n = fs.readSync(fd, buf, 0, length, from);
    return buf.subarray(0, n);
  } catch {
    return Buffer.alloc(0);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function commitStableTail(
  cursor: StableTailCursor,
  size: number,
  mtimeMs: number,
): { lines: string[]; deltaLines: number } | null {
  if (cursor.peekedSize !== size || cursor.peekedMtimeMs !== mtimeMs) return null;
  if (typeof cursor.peekedText !== 'string') return null;
  let tail = cursor.peekedText;
  cursor.peekedText = undefined;
  cursor.peekedSize = undefined;
  cursor.peekedMtimeMs = undefined;
  cursor.offset = size;
  cursor.peekedBytes = size;
  if (tail.endsWith('\r')) tail = tail.slice(0, -1);
  return tail.length === 0 ? { lines: [], deltaLines: 0 } : { lines: [tail], deltaLines: 1 };
}

/** 顺序扫描的读块大小（扫描期内存上界的决定项之一，与文件大小无关）。 */
const SCAN_CHUNK_BYTES = 1024 * 1024;

/**
 * 尾读起点落在一行中间时，向后找首个 '\n' 的读块大小。刻意比 SCAN_CHUNK_BYTES
 * 小两个数量级：这一步只为对齐一个换行符，用 1MB 块会在只看几十字节的情况下
 * 多读近 1MB（尾读的总读取量就不再严格等于窗口大小）。
 */
const ALIGN_CHUNK_BYTES = 64 * 1024;

export interface LogTailScan {
  /** 尾部至多 maxLines 个非空完整行（不剥 \r，语义同游标路径）。 */
  lines: string[];
  /** 非空完整行数：未截断时为全文件精确值；尾读时为按平均行长推算的估算值。 */
  totalLines: number;
  /** 最后一个完整行（含换行符）之后的字节偏移（绝对）——游标 offset 的新建值。 */
  consumedBytes: number;
  /** 尾窗截断了更早的行（行数上限截断，或按字节有界尾读）。 */
  truncated: boolean;
  /** 本次扫描的起点（绝对字节偏移）：0 = 从头扫；>0 = 只读了该处之后的内容。 */
  scannedFromBytes: number;
  /** totalLines 是否为推算值（按字节有界尾读时为 true）。 */
  totalLinesEstimated: boolean;
}

/**
 * 扫描日志文件的尾窗。文件不存在/打开失败等 I/O 异常返回 null——调用方
 * （readLogIncremental）落回既有路径由其 catch 兜底，行为不劣化。
 *
 * @param maxBytes 只扫描文件末尾这么多字节（默认 LOG_TAIL_SCAN_MAX_BYTES）。
 *   传 Infinity 等价于「整文件扫描」（改前的行为，仅在需要精确 totalLines 时用）。
 */
export function scanLogTail(
  filePath: string,
  maxLines: number = LOG_TAIL_MAX_LINES,
  maxBytes: number = LOG_TAIL_SCAN_MAX_BYTES,
): LogTailScan | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    if (size === 0) {
      return {
        lines: [],
        totalLines: 0,
        consumedBytes: 0,
        truncated: false, // mutation-residue-ok: 空文件/不可读时的确定性初值，非变异体
        scannedFromBytes: 0,
        totalLinesEstimated: false,
      };
    }
    const windowStart = size > maxBytes && maxBytes > 0 ? size - maxBytes : 0;
    let lineStart = windowStart;
    let pos = windowStart;
    if (windowStart > 0) {
      // 尾读起点几乎必然落在行中：读起点前一个字节判行边界；不是 '\n' 就向后
      // 跳到第一个 '\n' 之后——窗口首段是「上一行的尾巴」，本就不完整，丢弃。
      const boundary = Buffer.allocUnsafe(1);
      fs.readSync(fd, boundary, 0, 1, windowStart - 1);
      if (boundary[0] !== 0x0a) {
        const skip = Buffer.allocUnsafe(ALIGN_CHUNK_BYTES);
        let at = windowStart;
        pos = size;
        while (at < size) {
          const n = fs.readSync(fd, skip, 0, Math.min(skip.length, size - at), at);
          if (n <= 0) break;
          const nl = skip.subarray(0, n).indexOf(0x0a);
          if (nl !== -1) {
            pos = at + nl + 1;
            break;
          }
          at += n;
        }
        lineStart = pos;
      }
      if (pos >= size) {
        // 整个窗口没有换行 ⇒ 文件尾是一个超过 maxBytes 的未终结单行：无法从
        // 无完整行的窗口给出任何东西。如实上报「读到了 0 行、已按字节截断」，
        // 游标归零让增量路径用有界窗口（LOG_INCREMENTAL_MAX_BYTES）自己推进，
        // 而不是在这里等它写完（否则就是一次新的无上限等待）。
        return {
          lines: [],
          totalLines: 0,
          consumedBytes: 0,
          truncated: true, // mutation-residue-ok: 零字节窗口的确定性返回值，非变异残留
          scannedFromBytes: windowStart,
          totalLinesEstimated: false,
        };
      }
    }
    const decoder = new StringDecoder('utf8');
    const buf = Buffer.allocUnsafe(SCAN_CHUNK_BYTES);
    const tail: string[] = [];
    let carry = '';
    let totalLines = 0;
    // 游标偏移从**扫描起点**开始记账（绝对偏移）：窗口内每个完整行按「行内容
    // 字节 + 1 个 \n」推进，得到的值仍是全文件绝对偏移。
    let consumedBytes = lineStart;
    while (pos < size) {
      const read = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
      // read <= 0：并发截断等异常——带着已扫描的部分收尾，绝不让首读挂死。
      if (read <= 0) break;
      pos += read;
      const text = carry + decoder.write(buf.subarray(0, read));
      const parts = text.split('\n');
      carry = parts.pop() ?? '';
      for (const part of parts) {
        // 游标偏移与增量路径同口径：每个完整行按「行内容字节 + 1 个 \n」记账
        //（空行也占字节，只是不计行数）。
        consumedBytes += Buffer.byteLength(part, 'utf8') + 1;
        if (part.length > 0) {
          totalLines += 1;
          tail.push(part);
          if (tail.length > maxLines) tail.shift();
        }
      }
    }
    // 冲出解码器内的残留字节（残缺的多字节序列 → U+FFFD，与 readFileSync 同
    // 行为；返回的残串连同 carry 一并丢弃——见下）。
    decoder.end();
    let totalLinesOut = totalLines;
    let estimated = false;
    if (windowStart > 0) {
      const windowBytes = consumedBytes - lineStart;
      if (totalLines > 0 && windowBytes > 0) {
        // 窗口内的行数与字节都是精确值 ⇒ 用平均行长把「窗口前未读的字节」
        // 折算成行数。行长分布不均时是近似值，故标记 totalLinesEstimated。
        const avgBytesPerLine = windowBytes / totalLines;
        totalLinesOut = Math.max(totalLines, Math.round(consumedBytes / avgBytesPerLine));
        estimated = true;
      }
    }
    return {
      lines: tail,
      totalLines: totalLinesOut,
      consumedBytes,
      // 行数上限截断 或 按字节有界尾读，两者之一成立即「没有完整展示全文件」。
      truncated: windowStart > 0 || totalLinesOut > tail.length, // mutation-residue-ok: 截断判据本体，边界语义在此处定义
      scannedFromBytes: lineStart,
      totalLinesEstimated: estimated,
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}
