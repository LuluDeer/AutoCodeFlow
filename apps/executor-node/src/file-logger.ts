import * as fs from 'fs';
import * as path from 'path';
import { config } from './config';
import { logger } from './logger';
import { invalidateOldestLogAtCache } from './oplog';
// A6: 死信侧车后缀（死信计数与保留扫描都要排除它，见 getDeadLetterCount）
import {
  deadLetterPayloadName,
  DEAD_LETTER_SIDECAR_EXCLUDE_RE,
} from './dead-letter-sidecar';
// NFR-15/D12：解释器池体积红线治理。挂在同一轮磁盘清扫里（一次定时任务同时管
// "过期"与"过大"，与 python maintenance.cleanup_work_dir 同构）。方向单向：
// interpreters.ts 不 import 本模块，无循环依赖。
import { enforceInterpreterPoolLimits } from './interpreters';

// E10: logsDir 惰性解析（与 callback.ts 的 getCallbackDir 同构）——每次访问
// 经 config.workDir（读 process.env 的 getter）重算，/config/reload 热更
// workDir 后写路径与 routes/logs.ts 的读路径同步切换，不再于模块加载期固化
// 导致写旧目录、读新目录的分裂。
/** 2026-12-03（第十一轮⑤）：日志目录（含按日期子目录）的创建权限。 */
export const LOG_DIR_MODE = 0o700;
/** 2026-12-03（Round 2 task-12）：日志**文件**的创建权限。
 *
 *  第十一轮⑤ 的提交说明写的是「目录 0700、文件 0600」，但代码里只有目录那一半：
 *  三处写盘都没传 mode，实测（umask 022）日志文件落成 **0644**。目录 0700 挡住了
 *  「遍历进来」，但同 UID 的另一进程（另一个执行器实例 / 同机运维脚本）与任何
 *  被复制出去的备份仍可读任务日志——而任务日志正是最可能含业务数据与凭据输出的
 *  文件。这里补齐文件侧，语义与 python 侧 `os.chmod(..., 0o600)` 同款。 */
export const LOG_FILE_MODE = 0o600;

/** 已在本进程内加固过的目录（避免每次 append 都 chmod；热更 workDir 后新目录
 *  自然不在集合里，会重新加固）。 */
const hardenedLogDirs = new Set<string>();

/**
 * 创建日志目录并确保 0700（仅属主可读写/进入）。
 *
 * 安全动机：任务日志可能含业务数据/凭据输出；旧实现 `mkdirSync(..., {recursive:
 * true})` 落成 0755（受 umask 影响），同机其他用户可读。对**已存在**的旧目录也
 * 做一次 best-effort chmod（升级前的 0755 目录同样收紧）。
 *
 * 平台差异：win32 的 chmod 只映射只读位，不存在 POSIX 0700 ACL 语义——显式
 * 跳过 chmod（`mkdir` 本身仍创建目录），与仓库既有「win32 无 ulimit 原语则
 * 跳过」的守卫风格一致。失败只 warn 一次（目录仍可用，不阻断任务日志）。
 */
function ensureLogDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: LOG_DIR_MODE });
  if (process.platform === 'win32' || hardenedLogDirs.has(dir)) return;
  hardenedLogDirs.add(dir);
  try {
    fs.chmodSync(dir, LOG_DIR_MODE);
  } catch (error: unknown) {
    logger.warn(
      `Failed to set 0700 on log directory ${dir}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function getLogsDir(): string {
  const dir = path.join(config.workDir, 'logs');
  ensureLogDir(dir);
  return dir;
}

/**
 * 已加固为 0600 的日志文件（进程内集合，避免每次 append 都 chmod）。
 * 与 `hardenedLogDirs` 同构：热更 workDir 后的新文件自然不在集合里。
 */
const hardenedLogFiles = new Set<string>();

/**
 * 把一个**已存在**的日志文件收紧到 0600（仅属主可读写）。
 *
 * 为什么需要单独一步：`appendFile`/`appendFileSync` 的 `mode` 只在**文件被创建**
 * 时生效（POSIX open(2) 语义），对升级前已落盘的 0644 旧文件完全无效。故首次
 * 写入每个文件时补一次 chmod——与目录侧「旧 0755 目录同样收紧」的承诺对齐。
 *
 * 平台差异与失败姿态同 `ensureLogDir`：win32 跳过（chmod 只映射只读位），
 * 失败只 warn 一次且不阻断写入（日志可写性优先于权限收紧）。
 */
function ensureLogFileMode(filePath: string): void {
  if (process.platform === 'win32' || hardenedLogFiles.has(filePath)) return;
  hardenedLogFiles.add(filePath);
  try {
    fs.chmodSync(filePath, LOG_FILE_MODE);
  } catch (error: unknown) {
    // 文件尚未创建（首次写入前）：不 warn——创建时的 mode 会生效。
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    logger.warn(
      `Failed to set 0600 on log file ${filePath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/**
 * 日键（日志分片目录名 `YYYY-MM-DD`）——**显式 UTC 存储口径**。
 *
 * 为什么是 UTC（审计 `dead-code.md` C-12-D4 / `executor-runtime.md` 发现 9）：
 * admin 侧 `modules/task/log-retention/log-partition.util.ts::partitionDayLiteral`
 * 是 `execution_log_lines` 日分区的唯一日键来源，取的是 `toISOString().slice(0,10)`
 * ＝ **UTC 日历日**；本文件此前用 `getFullYear/getMonth/getDate`＝**本机时区**。
 * 于是东八区 00:30 的同一瞬间：node 日志分片落在 D+1、admin 的日分区与保留清理
 * 落在 D —— 两侧的保留边界与分片切换整整差一天。
 *
 * 统一到 UTC 后：同一瞬间两侧日键恒等，且与进程 TZ 无关（改 TZ 不会把新日志写进
 * 另一个目录）。**展示层不动**——给人看的日期（admin-web / CLI）仍按本地时区
 * 渲染；本函数只服务「落盘目录名」这一个用途。
 *
 * ## 历史分区/分片名兼容（只改「今天起」的生成，旧目录按原名清理）
 * 已落盘的 `logs/<YYYY-MM-DD>/` 目录名由旧实现按**本机时区**生成（东八区下与本机
 * 日历日一致）。这些目录**不重命名、不迁移、不回填**——改名会让读路径与保留清理
 * 同时错过旧目录（等于丢历史日志）：
 *  - 读：`routes/logs.ts` 把 `logs/` 下全部条目按名字倒序扫描后逐个找目标文件，
 *    不依赖「当前日键」（两种命名都在扫描面内，天然兼容）；
 *  - 清理：`deleteOldLogs` 按目录名解析日期——已同步改成 `Date.UTC` 解析
 *    （见该函数），使「UTC 键目录」的年龄按 UTC 零点计（此前用
 *    `new Date(y, m-1, d)`＝本机零点，东八区会把 UTC 键目录算老 8h、提前一天删）；
 *    旧的本机键目录在 UTC 口径下最多偏一天，仍按保留期正常回收，不会漏删也不会
 *    越界早删。
 * 即：**命名口径只向前生效**，历史目录沿用原名被读、被清理。
 */
export function logDateKey(date: Date = new Date()): string {
  // C-12-D4：非法 Date 直接拒绝——旧实现会让 `NaN-NaN-NaN` 变成一个真实的目录名，
  // 清理侧 /^(\d{4})-(\d{2})-(\d{2})$/ 不匹配 ⇒ 该目录永远不被回收。
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`日志日键：无效日期（${String(date)}）`);
  }
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getLogFilePath(executionId: string, date?: Date): string {
  const dateStr = logDateKey(date ?? new Date());
  const dateDir = path.join(getLogsDir(), dateStr);
  ensureLogDir(dateDir);
  return path.join(dateDir, `${executionId}.log`);
}

// NETOPT-9-4: pin an execution's log file to the date shard it STARTED in.
// getLogFilePath() resolves "today" at call time, so a task running across
// midnight used to split its log across two date shards — routes/logs.ts
// scans newest-first and breaks on the first hit, so the pre-midnight half
// became unreachable and totalLines reset mid-run. The execution pins its
// path once at accept (createExecutionEntry); appendLog/appendLogSync use the
// pinned path while it lives, and release() unpins at the terminal transition.
const pinnedLogPaths = new Map<string, string>();

export function pinLogFilePath(executionId: string, date?: Date): string {
  const filePath = getLogFilePath(executionId, date);
  pinnedLogPaths.set(executionId, filePath);
  return filePath;
}

export function unpinLogFilePath(executionId: string): void {
  pinnedLogPaths.delete(executionId);
}

export function getPinnedLogFilePath(executionId: string): string | undefined {
  return pinnedLogPaths.get(executionId);
}

// --- Buffered async log writer -------------------------------------------------
// appendFileSync per stdout chunk blocked the event loop (heartbeats, /health)
// under high-output tasks. Writes now buffer in memory and flush to disk every
// FLUSH_INTERVAL_MS via fs.promises (libuv threadpool), keeping the event loop
// free; an explicit flush covers shutdown, read-back and tests.
const FLUSH_INTERVAL_MS = 200;
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
/** 第十一轮④：单次 flush 的默认轮次/时间预算（config 可覆盖）。 */
const DEFAULT_FLUSH_MAX_ROUNDS = 8;
const DEFAULT_FLUSH_TIME_BUDGET_MS = 2_000;
/** 停机 flush 的兜底超时（config.logFlushShutdownTimeoutMs 缺省时使用）。 */
const DEFAULT_FLUSH_SHUTDOWN_TIMEOUT_MS = 5_000;

const pendingWrites = new Map<string, string>();
let flushTimer: NodeJS.Timeout | null = null;
let flushing: Promise<void> = Promise.resolve();

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    void flushLogs();
  }, FLUSH_INTERVAL_MS);
  flushTimer.unref?.();
}

export interface FlushLogsOptions {
  /**
   * 单次 flush 最多处理几「轮」快照（每轮 = 当前 pendingWrites 的全量快照）。
   * 生产者持续 append 时，旧实现的 `while (pendingWrites.size > 0)` 可能永不返回
   * ——固定 200ms 定时器被单次调用永久占住，后续 flush 全部排队。现在到轮次
   * 上限即返回；未写入的内容仍留在 pendingWrites，由下个周期继续（不丢数据）。
   */
  maxRounds?: number;
  /** 单次 flush 的时间预算（毫秒）；每轮开始前检查，至少保证跑完第一轮。 */
  timeBudgetMs?: number;
  /** 墙钟注入（测试用；默认 Date.now）。 */
  now?: () => number;
}

function positiveIntOr(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

/**
 * 把 pendingWrites 刷到磁盘（有界版）。
 *
 * 返回时**不保证** pendingWrites 为空：达到 maxRounds/timeBudget 即返回，剩余
 * 内容等下一次调用。每轮的「取快照 → 清空 → 写入」顺序保证本轮新增的 append
 * 落在下一轮，不会因为 clear 覆盖而丢数据。
 */
export async function flushLogs(options: FlushLogsOptions = {}): Promise<void> {
  const maxRounds = positiveIntOr(
    options.maxRounds ?? config.logFlushMaxRounds,
    DEFAULT_FLUSH_MAX_ROUNDS,
  );
  const timeBudgetMs = positiveIntOr(
    options.timeBudgetMs ?? config.logFlushTimeBudgetMs,
    DEFAULT_FLUSH_TIME_BUDGET_MS,
  );
  const now = options.now ?? Date.now;
  // 第十一轮④：即便上一轮 run 意外 reject（当前实现逐文件 catch，理论不抛），
  // 也必须把 `flushing` 链恢复成 resolved，否则后续 flushLogs 会在 .then 入口
  // 直接继承 rejected 状态而永远不写盘。
  const previous = flushing.catch(() => undefined);
  const run = previous.then(async () => {
    const startedAt = now();
    let rounds = 0;
    while (pendingWrites.size > 0) {
      if (rounds >= maxRounds) break;
      // 至少跑完第一轮：即使预算极小也让本周期有进展，避免「预算=0 时永不写」。
      if (rounds > 0 && now() - startedAt >= timeBudgetMs) break;
      const batch = [...pendingWrites.entries()];
      pendingWrites.clear();
      for (const [filePath, content] of batch) {
        try {
          await fs.promises.mkdir(path.dirname(filePath), { recursive: true, mode: LOG_DIR_MODE });
          // mode 只在**创建**时生效（POSIX open(2)），旧文件靠 ensureLogFileMode 收紧。
          await fs.promises.appendFile(filePath, content, { mode: LOG_FILE_MODE });
          ensureLogFileMode(filePath);
        } catch (error: unknown) {
          logger.error(
            `Failed to append log ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      rounds += 1;
    }
  });
  flushing = run.catch(() => undefined);
  await run;
}

/**
 * 第十一轮④：停机排空——不设轮次/时间上限地 flush，但用 timeoutMs 兜底。
 *
 * 语义：停机路径 stopLogWriter 后不再有 200ms 定时器接手剩余内容，所以必须
 * 「尽力一次排空」；同时 SIGTERM 不能被病态磁盘（NFS 挂起等）永久拖住——超时
 * 记 warn 并返回 false，调用方继续停机流程（与「best effort」原语义一致，只是
 * 把无界等待换成有界）。
 *
 * ⚠ 超时只解除**等待**，不取消写盘：后台 flush 仍持有 pendingWrites 快照继续
 * 尝试（其 Promise 也无法被取消）。进程随后 exit 时未完成的写盘可能丢失——
 * 这是「不永久拖住 SIGTERM」与「尽力排空」的取舍，已在 warn 文案中写明。
 */
export async function flushLogsWithTimeout(timeoutMs?: number): Promise<boolean> {
  const safeTimeout = positiveIntOr(
    timeoutMs ?? config.logFlushShutdownTimeoutMs,
    DEFAULT_FLUSH_SHUTDOWN_TIMEOUT_MS,
  );
  let timeoutHandle: NodeJS.Timeout | undefined;
  const result = await Promise.race([
    flushLogs({
      maxRounds: Number.MAX_SAFE_INTEGER,
      timeBudgetMs: Number.MAX_SAFE_INTEGER,
    }).then(
      () => 'done' as const,
      () => 'error' as const,
    ),
    new Promise<'timeout'>((resolve) => {
      timeoutHandle = setTimeout(() => resolve('timeout'), safeTimeout);
      timeoutHandle.unref?.();
    }),
  ]);
  if (timeoutHandle) clearTimeout(timeoutHandle);
  if (result === 'timeout') {
    logger.warn(
      `[log] flushLogs timed out after ${safeTimeout}ms during shutdown — ` +
        'continuing shutdown (remaining buffered log entries may be lost)',
    );
    return false;
  }
  if (result === 'error') {
    logger.warn('[log] flushLogs failed during shutdown — continuing shutdown');
    return false;
  }
  return true;
}

export function stopLogWriter(): void {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
}

// A-4（P2）python parity（routers/execute.py MAX_LOG_FILE_BYTES）：磁盘任务日志
// 的每文件字节上限与**一次性截断标记**。此前 node appendLog 落盘链路无上限，
// 高输出长跑任务可以把磁盘写满（python 侧 64MiB + 标记）。常量值与标记文案
// 与 python 逐字对齐（admin LOG-01 回填/对账按同一形态识别）。
export const MAX_LOG_FILE_BYTES = 64 * 1024 * 1024; // 67108864，python 同值
export const LOG_FILE_TRUNCATION_MARKER = `\n...[file log truncated at ${MAX_LOG_FILE_BYTES} bytes]...\n`;

/**
 * EN-02：内存缓冲溢出（单次 append 让 pending 超过 8MiB）时被切掉的最旧字节
 * **必须在日志里留下可见的一行**，并记明丢弃字节数。
 *
 * 旧实现是 `combined = combined.slice(...)` —— 一刀切掉，文件里既没有缺口也
 * 没有说明，一段丢了几 MB 的日志读起来"就像一段正常的日志"。这与本文件其它
 * 丢数据点不一致（64MiB 截断有 LOG_FILE_TRUNCATION_MARKER、BoundedLogBuffer
 * 有标记、LogStreamPusher 背压有 BACKPRESSURE_MARKER）；而磁盘/内存紧张时
 * 恰恰是最需要日志定位的时候，静默切掉最旧字节会直接误导排障。
 *
 * 形态刻意与既有 marker 同族（单行、以换行分隔、可 grep），便于运维/admin 按
 * 同一形态识别「这段日志不完整」。
 */
export const LOG_BUFFER_OVERFLOW_MARKER = (droppedBytes: number): string =>
  `\n[acf-executor] log buffer overflow: dropped ${droppedBytes} bytes\n`;

// 每文件的「磁盘 + 缓冲」字节数追踪；首次 append 时 stat 一次现值（文件可能
// 来自先前运行/同步写路径），此后按追加字节累加，避免逐条 statSync。
const trackedLogSizes = new Map<string, number>();
// 已写过截断标记的文件——标记只写一次（python file_truncated 同款单发语义）。
const truncatedLogFiles = new Set<string>();

function currentDiskSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

export function appendLog(executionId: string, content: string): void {
  const filePath = pinnedLogPaths.get(executionId) ?? getLogFilePath(executionId);
  let size = trackedLogSizes.get(filePath);
  if (size === undefined) {
    size = currentDiskSize(filePath);
  }
  const pending = pendingWrites.get(filePath) ?? '';
  // A-4: 上限已到（或已标记截断）——丢弃后续内容；标记只在越过上限后的第一
  // 次 append 时写入一次（python：`elif not file_truncated: 写标记` 同款）。
  if (truncatedLogFiles.has(filePath) || size >= MAX_LOG_FILE_BYTES) {
    if (!truncatedLogFiles.has(filePath)) {
      truncatedLogFiles.add(filePath);
      pendingWrites.set(filePath, `${pending}${LOG_FILE_TRUNCATION_MARKER}`);
      trackedLogSizes.set(filePath, size + Buffer.byteLength(LOG_FILE_TRUNCATION_MARKER));
    }
    return;
  }
  let combined = `${pending}${content}\n`;
  // Drop the oldest buffered content if a pathological chunk burst outgrows
  // the buffer — memory safety wins over log completeness.
  let droppedBytes = 0;
  if (combined.length > MAX_BUFFERED_BYTES) {
    const overflow = combined.length - MAX_BUFFERED_BYTES;
    // EN-02：丢弃字节数按 **UTF-8 字节** 记账（既用于 marker 文案，也用于下面的
    // trackedLogSizes 扣减——`slice` 按 UTF-16 码元切，中文时两者不同）。
    droppedBytes = Buffer.byteLength(combined.slice(0, overflow));
    combined = `${LOG_BUFFER_OVERFLOW_MARKER(droppedBytes)}${combined.slice(overflow)}`;
  }
  pendingWrites.set(filePath, combined);
  // A-4: 记入本次追加的字节数（含 appendLog 固有的行尾换行）。
  // EN-02：被切掉的字节必须从追踪里扣掉，否则 trackedLogSizes 会凭空偏高，
  // 让 64MiB 的截断标记**提前**触发（日志被更早封顶 = 二次丢数据）。marker
  // 自身也写进文件，故一并计入。
  const markerBytes = droppedBytes > 0 ? Buffer.byteLength(LOG_BUFFER_OVERFLOW_MARKER(droppedBytes)) : 0;
  trackedLogSizes.set(
    filePath,
    Math.max(0, size + Buffer.byteLength(content) + 1 - droppedBytes + markerBytes),
  );
  scheduleFlush();
}

/** Backwards-compatible synchronous append used by callers that must see the
 *  content on disk immediately (tests, read-back helpers). */
export function appendLogSync(executionId: string, content: string): void {
  const filePath = pinnedLogPaths.get(executionId) ?? getLogFilePath(executionId);
  // 第十一轮⑤ 承诺的「文件 0600」：mode 管新建，ensureLogFileMode 管既有文件。
  ensureLogFileMode(filePath);
  fs.appendFileSync(filePath, content + '\n', { mode: LOG_FILE_MODE });
  // A-4: 同步写绕过缓冲——作废缓存尺寸，让下一次 appendLog 重新 stat。
  trackedLogSizes.delete(filePath);
}

/** A-4: 清空指定执行的日志时同步作废尺寸/截断追踪（clearLog + 重跑同一
 *  executionId 的场景不携带上一轮的计数）。 */
export function resetLogFileTrackingForTest(): void {
  trackedLogSizes.clear();
  truncatedLogFiles.clear();
}

export function readLog(executionId: string, fromLine: number = 0, maxLines: number = 1000): { lines: string[], totalLines: number } {
  const filePath = getLogFilePath(executionId);
  
  if (!fs.existsSync(filePath)) {
    return { lines: [], totalLines: 0 };
  }
  
  const content = fs.readFileSync(filePath, 'utf-8');
  const allLines = content.split('\n').filter(line => line.length > 0);
  const totalLines = allLines.length;
  
  if (fromLine >= totalLines) {
    return { lines: [], totalLines };
  }
  
  const endIndex = Math.min(fromLine + maxLines, totalLines);
  const lines = allLines.slice(fromLine, endIndex);
  
  return { lines, totalLines };
}

export function clearLog(executionId: string): void {
  const filePath = getLogFilePath(executionId);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
  // A-4: 文件已删——作废尺寸/截断追踪，避免按旧尺寸提前截断下一轮日志。
  trackedLogSizes.delete(filePath);
  truncatedLogFiles.delete(filePath);
}

export async function deleteOldLogs(retentionDays: number): Promise<number> {
  let deletedCount = 0;
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const logsDir = getLogsDir();

  try {
    const dateDirs = await fs.promises.readdir(logsDir);
    // NETOPT-C P3: 仍被 pin 的日志分片不得物理删除——超长任务（timeout=0）
    // 跨 retention 运行时起始分片会被整目录 rmSync，后续 append 因目录消失
    // ENOENT，磁盘历史静默丢失。
    const pinnedDirs = new Set(
      [...pinnedLogPaths.values()].map((p) => path.resolve(path.dirname(p))),
    );
    for (const dateDir of dateDirs) {
      // Directory names are YYYY-MM-DD (see logDateKey) — stat.birthtime is
      // unreliable on Linux (often falls back to mtime/epoch), so derive the
      // age from the directory name instead.
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateDir);
      if (!m) continue;
      // C-12-D4：日键是 **UTC** 口径（logDateKey），年龄也必须按 UTC 零点计。
      // 旧实现 `new Date(y, m-1, d)` 取的是本机零点：东八区下把一个 UTC 键目录
      // 算老 8h，跨零点前后会**提前一天**把它删掉（保留期少一天）。历史目录
      // （旧实现按本机时区命名）在 UTC 口径下最多偏一天，仍在保留期内正常回收。
      const dirTime = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (Number.isNaN(dirTime) || dirTime >= cutoff) continue;
      const dirPath = path.resolve(path.join(logsDir, dateDir));
      if (pinnedDirs.has(dirPath)) {
        logger.debug(`Skipping log directory with pinned active log: ${dateDir}`);
        continue;
      }
      // A6: 异步删除（fs.promises.rm）——整目录递归删是重 IO，不能压住事件循环。
      await fs.promises.rm(dirPath, { recursive: true, force: true });
      deletedCount++;
      logger.debug(`Deleted old log directory: ${dateDir}`);
    }
  } catch (error: unknown) {
    logger.error(`Error deleting old logs: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (deletedCount > 0) {
    invalidateOldestLogAtCache();
  }
  return deletedCount;
}

let cleanupInterval: NodeJS.Timeout | null = null;

export function startLogCleanup(retentionDays: number = 7): void {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
  }

  logger.info(`Starting log cleanup thread (retention: ${retentionDays} days)`);

  // A6: 清扫全异步——interval 回调只负责触发，删除本身不阻塞事件循环。
  const cleanup = () => {
    void deleteOldLogs(retentionDays)
      .then((deleted) => {
        if (deleted > 0) {
          logger.info(`Cleaned up ${deleted} old log directories`);
        }
      })
      .catch((err: unknown) => {
        logger.error(
          `Log cleanup sweep failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  };

  cleanup();

  cleanupInterval = setInterval(cleanup, 24 * 60 * 60 * 1000);
}

export function stopLogCleanup(): void {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
    logger.info('Stopped log cleanup thread');
  }
  stopLogWriter();
}

// --- Workdir disk cleanup -------------------------------------------------------
// Task workdirs, git caches and downloaded packages previously accumulated
// forever — a long-running executor slowly filled the disk until every
// npm/git/uv operation failed. Strategy (aligned with the 7-day log policy):
//   - task workdirs older than CLEANUP_TTL_DAYS are removed
//   - .git_cache / .node_modules entries not touched within TTL are removed
//   - .pkg-updates keeps only the newest MAX_PKG_UPDATES package files
//   - callbacks/dead-letter keeps only the newest MAX_DEAD_LETTER_FILES files
//   - orphan callbacks/*.meta (dead-lettering failed to unlink them) older
//     than ORPHAN_META_TTL_MS are reclaimed (E13)
const CLEANUP_TTL_DAYS = Math.max(1, config.logRetentionDays || 7);
const CLEANUP_SWEEP_INTERVAL_HOURS = 6;

// --- Disk watermark governance (P2) -----------------------------------------
// TTL 清扫基于 mtime 而非磁盘水位：磁盘在 TTL 窗口内被撑满时没有主动应对
// （python 侧同缺口，见 maintenance.disk_usage_percent 对等实现）。这里补两道
// 防线：告警水位触发减半 TTL 的紧急清理；临界水位由 accept 阶段拒新任务
// （execute.ts）兜底——磁盘满时任何任务都会在写 workdir/log 阶段失败，拒绝
// 新任务比让任务在准备阶段失败更诚实。
// 阈值来自 config（DISK_WARN_PERCENT / DISK_CRITICAL_PERCENT，默认 90/95）：
// getter 在模块加载时求值一次，与 process.env 启动期读取一致；测试经
// jest.mock 替换本模块导出，行为不受影响。
export const DISK_WARN_PERCENT = config.diskWarnPercent;
export const DISK_CRITICAL_PERCENT = config.diskCriticalPercent;

/** workDir 所在文件系统的已用百分比（0-100）。fs.statfs 取 `bavail`（非 root
 *  可用块）——水位应反映"还能写多少"，而不是 root 的保留空间。计量失败返回 0：
 *  调用方按"无压力"处理，不因一次 statfs 失败误拒任务。 */
export function diskUsagePercent(): number {
  try {
    const st = fs.statfsSync(config.workDir);
    if (!st.blocks || st.bsize <= 0) return 0;
    const used = st.blocks - st.bavail;
    return Math.round((used / st.blocks) * 100);
  } catch {
    return 0;
  }
}

/** A7（第四轮审计）：同 diskUsagePercent，但计量失败返回 **null**——心跳上报
 *  用它区分「未上报」（字段缺席，admin 保留 DB 旧值）与「已上报 0%」。 */
export function diskUsagePercentOrNull(): number | null {
  try {
    const st = fs.statfsSync(config.workDir);
    if (!st.blocks || st.bsize <= 0) return null;
    const used = st.blocks - st.bavail;
    return Math.round((used / st.blocks) * 100);
  } catch {
    return null;
  }
}
const PROTECTED_WORKDIR_NAMES = new Set([
  'logs', 'meta', 'callbacks', '.git_cache', '.node_modules', '.pkg-updates', 'apps',
  // WS5（python_task_multiversion）：`.venvs` 是**按任务复用的共享缓存**，不是
  // 某个 execution 的工作目录。不加这个保护名，下面的 workdir 清扫会把整个
  // `.venvs` 目录当成一个过期任务目录整棵删掉——所有任务的 venv 一次性消失，
  // 下次每个任务都要重建 venv + 重装依赖（python 侧 `_PROTECTED_WORKDIR_NAMES`
  // 从一开始就含 `.venvs`，node 侧是本特性才引入这个目录，必须同步）。
  // 它的过期回收走下方与 .git_cache/.node_modules 同构的按分片 TTL 清扫。
  '.venvs',
  // ARCH-36（ADR-017 阶段 2）：`.device-identity` 存放安装实例盐
  // （`<workDir>/.device-identity/<kind>.salt`）。**必须保护**——下面第 1 段
  // 清扫遍历 workDir 的**所有**顶层条目（含普通文件）并按 mtime 删除，盐被删
  // 掉后下次启动会重新生成，deviceFingerprint 随之静默漂移（默认 7 天一次），
  // 于是「同一 address 出现两个指纹」这类观测全部失真，ADR-017 阶段 3 以指纹
  // 为定位键时更会把同一台机器当成新设备。python 侧
  // `maintenance._PROTECTED_WORKDIR_NAMES` 同名同源。
  '.device-identity',
  // R5b（部署模型评审 2026-10-23 §九 9.4-5b）：`.pkg-cache` 是 zip 任务包的
  // **字节缓存**（pkg-cache.ts，按 URL 键控）。第 1 段清扫按顶层条目 mtime 删
  // 除一切非基础设施目录——不保护就会在 TTL 后被整棵删掉，P2 的 N×M 重复下载
  // 原地复发。它**不走 TTL 清扫**（缓存条目的价值与"最近是否用过"而非"存在
  // 多久"挂钩）：回收由 pkg-cache 自身的字节预算（PKG_CACHE_MAX_BYTES，超限
  // 按 mtime 淘汰最旧）负责，与 .venvs 走分片 TTL 是刻意不同的策略。
  '.pkg-cache',
  // H-4b：跨进程文件锁目录（`<workDir>/.cache-locks/`）——git / pkg 缓存的
  // flock 锁文件放在这里。**必须保护**：workDir 顶层的任何条目（含普通文件
  // 与目录）都会被第 1 段清扫按 mtime 删除 ⇒ 锁文件在持有者还在持锁时被删
  // ⇒ 下一个进程会创建一个**新 inode** ⇒ 跨进程互斥**彻底失效**。
  // python 侧同名同源（maintenance.py::_PROTECTED_WORKDIR_NAMES）。
  '.cache-locks',
  // W37-3（r73 P0-1）：`.claim-ledger` 是执行器**领取账本**（claim-ledger.ts）——
  // `<workDir>/.claim-ledger/<executionId>.json`，记录「已领取未完成」的判据。
  // **必须保护**：第 1 段清扫按 mtime 删一切非保护顶层条目，而账本恰恰要在
  // 「进程崩溃后无人写、mtime 停在领取时刻」的状态下被下一次启动读到——被清扫
  // 就等于把"不许静默丢弃"重构掉了。回收由账本自己的保留期负责
  // （CLAIM_LEDGER_RETENTION_MS，且永不回收未终结记录）。
  // python 侧暂无对应实现（python 执行器没有领取账本），故不在
  // maintenance._PROTECTED_WORKDIR_NAMES 里——与 `.cache-locks` / `.pkg-cache`
  // 的既有不对称同源。
  '.claim-ledger',
]);

// E-08: active-execution guard for the workdir sweep. The set of live
// executions (and their taskIds used for .git_cache / .node_modules shards) is
// owned by routes/execute — to avoid a circular import (file-logger is already
// imported by execute.ts) we accept a provider that execute registers at load
// time (mirrors scheduler's provider pattern).
// fail-safe: if the provider throws or returns nothing, the sweep deletes
// NOTHING (liveness unknown) — aligned with python maintenance._live_workdir_names.
export interface ActiveWorkdirSet {
  executionIds: Set<string>;
  taskIds: Set<string>;
  /**
   * WS5：活跃任务对应的 `.venvs` **目录名**（`<taskId>` 或 `<taskId>-<X.Y>`）。
   *
   * 为什么不在这里按 `taskIds` 现推：venv 目录名的版本签名派生是
   * `execute.ts::venvDirName` 的**唯一职责**（DESIGN §1.2.2 的"三处同源"纪律：
   * 目录名、锁键、清扫保护集必须同源）。在这里再写一遍反向解析就是第二个事实
   * 源，两边一旦漂移，清扫会删掉活跃任务的 venv——正是那条纪律要防的事故。
   *
   * 可选：缺席（旧注册方）时 `.venvs` 分片**一律不删**（fail-safe，宁可留垃圾
   * 也不删活 venv）。
   */
  venvDirNames?: Set<string>;
  /**
   * 发现 7（P2）：活跃执行用到的 `.git_cache` **分片目录名**（`repoDirName(repoUrl)`
   * ＝ `<repoBaseName>-<sha256(repoUrl).slice(0,12)>`，例 `src1-121fa4020eb1`）。
   *
   * 为什么必须单独一套（不能复用 `taskIds`）：`.git_cache` 的子目录名由仓库 URL
   * 派生，与 taskId **结构上不可能相等**。旧实现让两组缓存共用 `taskIds`，于是
   * 注释声明的 E-08 保护对 `.git_cache` **完全失效**：TTL 清扫会把「mtime 超期
   * 但此刻正在被 checkout 使用」的 bare 缓存删掉（叠加失败路径不刷新 mtime，
   * 这种形态是常态），在飞的 `git --work-tree=... checkout` 随之失败或产出残缺
   * 文件树。
   *
   * 与 `venvDirNames` 完全同款的「单一派生点」纪律：目录名的派生只在
   * `routes/execute.ts` 用 `git-cache.ts::repoDirName`（唯一事实源）做一处，清扫
   * 侧只比对、绝不自行反推 URL/哈希。
   *
   * 可选 + fail-safe：缺席（旧注册方）⇒ `.git_cache` 分片**一律不删**（liveness
   * 未知，宁可留垃圾也不删正在 checkout 的缓存），与 `venvDirNames` 同语义。
   */
  gitCacheDirNames?: Set<string>;
}
let activeWorkdirProvider: () => ActiveWorkdirSet = () => ({ executionIds: new Set(), taskIds: new Set() });
export function registerActiveWorkdirProvider(fn: () => ActiveWorkdirSet): void {
  activeWorkdirProvider = fn;
}

/** A6: 让路原语——把长清扫切成片段，片段之间把事件循环还给心跳/pull 等常驻面。 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** A6（异步化）：`fs.promises.rm` 替代同步 rmSync——递归删整目录是重 IO，
 * libuv 线程池执行，事件循环（心跳 /health、pull 长轮询）不再被卡住。 */
async function removePath(target: string): Promise<boolean> {
  try {
    await fs.promises.rm(target, { recursive: true, force: true });
    return true;
  } catch (error: unknown) {
    logger.warn(
      `Disk cleanup failed for ${target}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

/** NETOPT-C P3: 正则转义——活跃 executionId 拼进 meta 文件名匹配时防元字符误伤。 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function removeOlderThan(
  dir: string,
  cutoffMs: number,
  options: {
    keepNewest?: number;
    directoryNames?: RegExp;
    filesOnly?: boolean;
    /** A6: 名字匹配者既不占 keepNewest 名额，也照常按 cutoff 删除。 */
    exclude?: RegExp;
    /** NETOPT-C P3: 名字匹配者一律不删（既不按 cutoff，也不计 keepNewest）——
     *  用于活跃执行的 meta 文件保护（区别于 exclude 的"不占名额但照删"）。 */
    protected?: RegExp;
  } = {},
): Promise<number> {
  let deleted = 0;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  // newest (largest mtime) first so "keep newest N" retention is deterministic
  const withMtime: Array<{ name: string; isDir: boolean; mtime: number }> = [];
  for (const entry of entries) {
    // E12: filesOnly — the dead-letter sweep must mirror getDeadLetterCount's
    // "only regular files" semantics: a stray subdirectory is neither counted
    // toward keepNewest nor recursively removed (it is not a callback payload).
    if (options.filesOnly && entry.isDirectory()) continue;
    if (options.directoryNames && entry.isDirectory() && !options.directoryNames.test(entry.name)) continue;
    // NETOPT-C P3: protected 全跳过——活跃执行的 meta 文件不受 TTL 约束。
    if (options.protected && options.protected.test(entry.name)) continue;
    // A6: 排除项不进 withMtime → 不占 keepNewest 名额，也不被保留（任由
    // cutoff 判定）。用于死信侧车：它必须与自己的 payload 同生共死，但不该
    // 把 keepNewest 的额度吃掉一半。
    if (options.exclude && options.exclude.test(entry.name)) {
      const excludedPath = path.join(dir, entry.name);
      try {
        if ((await fs.promises.stat(excludedPath)).mtimeMs < cutoffMs) {
          if (await removePath(excludedPath)) deleted++;
        }
      } catch {
        /* raced — skip */
      }
      continue;
    }
    try {
      const stat = await fs.promises.stat(path.join(dir, entry.name));
      withMtime.push({ name: entry.name, isDir: entry.isDirectory(), mtime: stat.mtimeMs });
    } catch {
      /* raced with a concurrent delete — skip */
    }
  }
  withMtime.sort((a, b) => b.mtime - a.mtime);
  for (const [index, item] of withMtime.entries()) {
    // 未过期（mtime 降序的前缀段）→ 保留，继续处理后续条目。
    if (item.mtime >= cutoffMs) continue;
    if (options.keepNewest !== undefined && index < options.keepNewest) continue;
    if (await removePath(path.join(dir, item.name))) {
      deleted++;
      // A6: 分片让路——每删一个条目把事件循环还给常驻面（心跳/pull），再继续。
      await yieldToEventLoop();
    }
  }
  return deleted;
}

/** E13: reclaim orphan callback `.meta` files stranded in the callbacks/ top
 *  level. When a callback payload is dead-lettered (or retried successfully),
 *  callback.ts unlinks the companion `<file>.json.meta`; if that unlink fails
 *  the meta is stranded forever — retryFailedCallbacks only matches
 *  `callback-*.json`, the dead-letter sweep only descends into dead-letter/,
 *  and `callbacks` itself is in PROTECTED_WORKDIR_NAMES so the workdir sweep
 *  skips it. Remove top-level `.meta` files whose companion payload json is
 *  gone and that are older than ORPHAN_META_TTL_MS. A live retry round
 *  rewrites the meta every pass (well within the window), so an aged orphan
 *  is genuinely stranded.
 *
 *  NETOPT-4: 同一清扫把回调区残留的 `*.tmp` 纳入回收——`.tmp` 是回调落盘
 *  （tmp→rename 原子写，见 callback.atomicWriteFileSync）的**中间态**，
 *  rename 完成即消失，因此一个过龄 .tmp 必然是写盘中途崩溃/失败留下的孤儿
 *  （callbacks/ 顶层与 dead-letter/ 里的侧车 tmp 都算）。ORPHAN_META_TTL_MS
 *  的年龄门保护仍在写入中的活跃 tmp。 */
async function removeOrphanCallbackMetaFiles(callbackDir: string, nowMs: number): Promise<number> {
  let deleted = 0;
  const deadDir = path.join(callbackDir, 'dead-letter');
  /** 过龄 .tmp 回收（调用方已保证 entry.isFile() 且以 .tmp 结尾）。 */
  const removeIfStaleTmp = async (dir: string, name: string): Promise<void> => {
    const tmpPath = path.join(dir, name);
    try {
      const stat = await fs.promises.stat(tmpPath);
      if (nowMs - stat.mtimeMs < ORPHAN_META_TTL_MS) return;
    } catch {
      /* raced — skip */
      return;
    }
    if (await removePath(tmpPath)) deleted++;
  };
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(callbackDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    // NETOPT-4: 残留 .tmp（写盘中途崩溃/失败）——超过孤儿 TTL 即回收
    if (entry.name.endsWith('.tmp')) {
      await removeIfStaleTmp(callbackDir, entry.name);
      continue;
    }
    if (!entry.name.endsWith('.meta')) continue;
    const metaPath = path.join(callbackDir, entry.name);
    // Companion payload: strip the trailing ".meta" -> "<...>.json".
    const jsonPath = metaPath.slice(0, -'.meta'.length);
    if (fs.existsSync(jsonPath)) continue; // still owned by a live callback file
    try {
      const stat = await fs.promises.stat(metaPath);
      if (nowMs - stat.mtimeMs < ORPHAN_META_TTL_MS) continue;
    } catch {
      /* raced — skip */
      continue;
    }
    if (await removePath(metaPath)) deleted++;
  }
  // NETOPT-4: dead-letter/ 里的残留 .tmp（侧车原子写的中间态；payload 本体
  // 经 rename 进死信目录，不会在目录内产生 payload tmp）。
  let deadEntries: fs.Dirent[];
  try {
    deadEntries = await fs.promises.readdir(deadDir, { withFileTypes: true });
  } catch {
    deadEntries = []; /* dead-letter dir absent — nothing to sweep */
  }
  for (const entry of deadEntries) {
    if (!entry.isFile() || !entry.name.endsWith('.tmp')) continue;
    await removeIfStaleTmp(deadDir, entry.name);
  }
  return deleted;
}

/** Remove expired task workdirs, stale caches, old packages and dead-letter
 *  overflow. Safe to run at startup and on an interval.
 *
 *  第四轮审计（A6）: **全异步 + 分片让路**——旧实现用 rmSync/全池 statSync
 *  同步执行，GB 级垃圾回收时事件循环被卡数百 ms~数秒（心跳 /health、pull
 *  长轮询全部停摆）。现全部 fs.promises，删除与分片之间 yieldToEventLoop()
 *  让路；语义（保护集、keepNewest、TTL）逐字节不变。 */
export async function cleanupWorkDir(
  ttlDays: number = CLEANUP_TTL_DAYS,
): Promise<{ workDirs: number; caches: number; cachesProtected: number; packages: number; deadLetters: number; orphanMetaFiles: number; metaFiles: number }> {
  const cutoff = Date.now() - ttlDays * 24 * 60 * 60 * 1000;
  let workDirs = 0;
  let caches = 0;
  let cachesProtected = 0;
  let packages = 0;
  let deadLetters = 0;
  let orphanMetaFiles = 0;
  let metaFiles = 0;

  // E-08: 活跃执行保护——liveness 未知（provider 抛错/返回空）时删 Nothing
  // （fail-safe，对齐 python maintenance._live_workdir_names）；否则跳过活跃
  // executionId 的工作目录及其关联的缓存分片（`.node_modules` 按 taskId、
  // `.git_cache` 按 repoDirName——两组口径不同，见下方第 2 段）。
  let active: ActiveWorkdirSet | null = null;
  try {
    const probe = activeWorkdirProvider();
    if (probe && probe.executionIds instanceof Set && probe.taskIds instanceof Set) {
      active = probe;
    }
  } catch {
    active = null;
  }
  if (active === null) {
    logger.warn(
      'cleanupWorkDir: active execution probe unavailable (liveness unknown) — ' +
      'skipping all deletions (fail-safe)',
    );
    return { workDirs: 0, caches: 0, cachesProtected: 0, packages: 0, deadLetters: 0, orphanMetaFiles: 0, metaFiles: 0 };
  }
  const activeExecIds = active.executionIds;
  const activeTaskIds = active.taskIds;
  // 发现 7（P2）：`.git_cache` 的分片名是 `repoDirName(repoUrl)`，与 taskId 结构上
  // 不可能相等——必须用 provider 单独派生的一套目录名。缺席 ⇒ 该目录一个都不删
  // （fail-safe：liveness 未知，宁可留垃圾也不删正在 checkout 的 bare 缓存）。
  const activeGitCacheDirNames = active.gitCacheDirNames;

  try {
    // 1. Task workdirs: any top-level entry that is not infrastructure.
    const baseEntries = await fs.promises.readdir(config.workDir, { withFileTypes: true });
    for (const entry of baseEntries) {
      if (PROTECTED_WORKDIR_NAMES.has(entry.name)) continue;
      // E-08: 跳过仍在运行（活跃）的 execution 工作目录——drain/关机期间其目录
      // mtime 可能已超 TTL，误删会破坏正在跑的任务（对照 python fail-safe）。
      if (activeExecIds.has(entry.name)) continue;
      const full = path.join(config.workDir, entry.name);
      try {
        const stat = await fs.promises.stat(full);
        if (stat.mtimeMs < cutoff) {
          if (await removePath(full)) {
            workDirs++;
            await yieldToEventLoop();
          }
        }
      } catch { /* raced — skip */ }
    }

    // 2. Shared caches (.git_cache, .node_modules): drop entries unused past TTL
    //    —但永远不删活跃执行的分片（活跃任务正在用，删了会让它在下次依赖安装
    //    时全量重装或失败；liveness 未知已被上面的 fail-safe 拦下）。
    //
    //    发现 7：**两组缓存的目录名派生源不同，保护集必须分开取**。
    //    `.node_modules/<taskId>` 的目录名就是 taskId；`.git_cache/<repoDirName>`
    //    的目录名是 `<repoBase>-<sha12>`。旧实现让两者共用 activeTaskIds，
    //    于是 `.git_cache` 的「相等判断」恒假 ⇒ E-08 保护对该目录**完全失效**，
    //    正在被 checkout 的 bare 缓存会被 TTL 删掉。
    //    「因为活跃保护而跳过」与「正常按 TTL 删除」分开计数/告警：前者不是回收
    //    成果，把它算进 caches 会让「缓存一直涨、清理却在报成功」这种形态看不出来。
    for (const cacheDirName of ['.git_cache', '.node_modules'] as const) {
      const cacheBase = path.join(config.workDir, cacheDirName);
      // 口径同源纪律：`.git_cache` → repoDirName()（execute.ts 单一派生点），
      // `.node_modules` → taskId。undefined 表示派生源缺席 ⇒ 该目录 fail-safe 不删。
      const protectNames: Set<string> | undefined =
        cacheDirName === '.git_cache' ? activeGitCacheDirNames : activeTaskIds;
      if (!protectNames) {
        logger.warn(
          `cleanupWorkDir: no active-shard protection set for ${cacheDirName} (liveness unknown) — skipping its TTL sweep (fail-safe)`,
        );
        continue;
      }
      let subEntries: fs.Dirent[];
      try {
        subEntries = await fs.promises.readdir(cacheBase, { withFileTypes: true });
      } catch {
        continue;
      }
      const protectedNames: string[] = [];
      for (const sub of subEntries) {
        const subTarget = path.join(cacheBase, sub.name);
        // E-08: 活跃分片保护——命中该目录对应派生口径的保护集即保留。
        if (sub.isDirectory() && protectNames.has(sub.name)) {
          cachesProtected++;
          protectedNames.push(sub.name);
          continue;
        }
        try {
          const stat = await fs.promises.stat(subTarget);
          if (stat.mtimeMs < cutoff) {
            if (await removePath(subTarget)) {
              caches++;
              await yieldToEventLoop();
            }
          }
        } catch { /* raced — skip */ }
      }
      if (protectedNames.length > 0) {
        logger.info(
          `cleanupWorkDir: kept ${protectedNames.length} live ${cacheDirName} shard(s) from the TTL sweep: ${protectedNames.join(', ')}`,
        );
      }
    }

    // 2b. WS5：`.venvs/<venvDirName>` 分片 TTL 清扫（与 .git_cache/.node_modules
    //     同构，对齐 python maintenance 的 `('.git_cache','caches'), ('.venvs','venvs')`
    //     循环）。venv 是**可复用资产**：健康的复用是 AC-16b 的性能语义，但
    //     永不过期会让每个用过的 taskId 都长期占着几百 MB。
    //
    //     活跃保护用的是 venv **目录名**（含版本签名），不是裸 taskId——
    //     `taskIds` 里是 `t1`，而带版本任务的 venv 目录叫 `t1-3.7`，用 taskId
    //     直接比对会漏保护。派生只在 execute.ts 做一处（见 ActiveWorkdirSet
    //     注释）；provider 没提供该集合时**一律不删**（fail-safe）。
    {
      const venvBase = path.join(config.workDir, '.venvs');
      let venvEntries: fs.Dirent[];
      try {
        venvEntries = await fs.promises.readdir(venvBase, { withFileTypes: true });
      } catch {
        venvEntries = [];
      }
      const liveVenvNames = active.venvDirNames;
      for (const sub of venvEntries) {
        if (!sub.isDirectory()) continue;
        if (!liveVenvNames) break; // liveness 未知 → 一个都不删
        if (liveVenvNames.has(sub.name)) continue;
        const subTarget = path.join(venvBase, sub.name);
        try {
          const stat = await fs.promises.stat(subTarget);
          if (stat.mtimeMs < cutoff) {
            if (await removePath(subTarget)) {
              caches++;
              await yieldToEventLoop();
            }
          }
        } catch { /* raced — skip */ }
      }
    }

    // 3. Downloaded packages: keep only the newest few regardless of age.
    packages = await removeOlderThan(path.join(process.cwd(), '.pkg-updates'), cutoff, {
      keepNewest: MAX_PKG_UPDATES,
    });

    // 4. Dead-letter callbacks: keep only the newest few for manual replay.
    //    filesOnly (E12): mirrors getDeadLetterCount's file-only semantics —
    //    a stray subdirectory is neither counted toward keepNewest nor
    //    recursively deleted here.
    //    exclude (A6): 侧车不占 keepNewest 名额，否则保留额度会被侧车吃掉
    //    一半（每份死信 payload 旁恰好一个侧车）。
    //    NETOPT-4: exclude 追加 `*.tmp`——残留 tmp 不占保留名额，也不被
    //    getDeadLetterCount 计入积压；其按孤儿 TTL 的回收在步骤 5。
    deadLetters = await removeOlderThan(path.join(config.workDir, 'callbacks', 'dead-letter'), cutoff, {
      keepNewest: MAX_DEAD_LETTER_FILES,
      filesOnly: true,
      exclude: new RegExp(`${DEAD_LETTER_SIDECAR_EXCLUDE_RE.source}|\\.tmp$`),
    });

    // 5. E13: reclaim orphan `.meta` files stranded in the callbacks/ top level.
    orphanMetaFiles = await removeOrphanCallbackMetaFiles(
      path.join(config.workDir, 'callbacks'),
      Date.now(),
    );

    // 6. NETOPT-9-3: meta/*.json — execution metadata written by execute.ts
    // writeExecMeta (one file per execution; the desktop history builder
    // and notifier read them). Nothing ever reclaimed them, so a
    // long-running executor accumulated them unboundedly, and past ~500
    // files the desktop notifier's slice(0,500) scan window could
    // permanently miss new-task terminal notifications. TTL aligns with
    // the logs; filesOnly mirrors the dead-letter sweep (only regular
    // files are reclaimed; the `meta` directory itself is protected by
    // PROTECTED_WORKDIR_NAMES so it is never swept as a workdir).
    // NETOPT-C P3: 活跃执行的 meta 文件受保护——长跑任务（timeout=0）的 meta
    // mtime 停在 running 写入时刻，按 TTL 清扫会删掉仍在用的历史/通知数据。
    metaFiles = await removeOlderThan(path.join(config.workDir, 'meta'), cutoff, {
      filesOnly: true,
      protected:
        activeExecIds.size > 0
          ? new RegExp(`^(${[...activeExecIds].map(escapeRegExp).join('|')})\\.json$`)
          : undefined,
    });
  } catch (error: unknown) {
    logger.error(
      `Workdir cleanup error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // L-1（NFR-15/D12）：解释器池不参与 TTL 清扫，改由体积红线治理。
  // 与 python maintenance.cleanup_work_dir 末尾调用 enforce_interpreter_pool_limits
  // 同构：放在同一轮里执行，一次定时任务同时管"过期"与"过大"。
  // 返回值不并入上面的计数对象（既有 test 逐键断言），回收结果走日志。
  // A6: enforceInterpreterPoolLimits 已异步化（await——池计量/删除同样不再
  // 阻塞事件循环）。
  try {
    const poolResult = await enforceInterpreterPoolLimits();
    if (poolResult.reclaimedVersions > 0 || poolResult.overLimit > 0) {
      logger.warn(`Interpreter pool enforcement: ${JSON.stringify(poolResult)}`);
    }
  } catch (error: unknown) {
    logger.error(
      `Interpreter pool enforcement failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { workDirs, caches, cachesProtected, packages, deadLetters, orphanMetaFiles, metaFiles };
}

const MAX_PKG_UPDATES = 3;
const MAX_DEAD_LETTER_FILES = 50;
const ORPHAN_META_TTL_MS = 24 * 60 * 60 * 1000;

/** Current dead-letter backlog size (file count). Reported via heartbeat so
 *  long disconnections (callbacks parked on disk) stay visible to ops. Only
 *  regular files are counted — the dead-letter retention sweep in
 *  cleanupWorkDir runs with filesOnly (E12), so it too only ever removes
 *  files: a stray subdirectory neither inflates the reported backlog nor gets
 *  reclaimed by that sweep.
 *
 *  A6: **排除 `.deadletter.json` 侧车**。A6 起每份死信 payload 旁多了一个记录
 *  死信原因/时间/救回次数的侧车文件，二者一一对应。上报的是「积压了多少条没
 *  送出去的回调」，侧车不是回调——不排除的话这个运维指标会凭空翻倍，而翻倍
 *  恰恰会掩盖对账的真实效果（对账删 payload 时会连带删侧车，指标该降一半）。
 *
 *  NETOPT-4: **排除 `*.tmp`**。tmp 是原子写（tmp→rename）的中间态，rename
 *  完成即消失；未完成的 tmp 是崩溃残留，不进「积压回调」运维指标（其回收见
 *  removeOrphanCallbackMetaFiles 的孤儿清扫）。
 */
export function getDeadLetterCount(): number {
  try {
    return fs
      .readdirSync(path.join(config.workDir, 'callbacks', 'dead-letter'), {
        withFileTypes: true,
      })
      .filter(
        (d) =>
          d.isFile() &&
          deadLetterPayloadName(d.name) === null &&
          !d.name.endsWith('.tmp'),
      )
      .length;
  } catch {
    return 0;
  }
}

/** Separate interval from the log-retention sweep so the two cleanups can be
 *  stopped/started independently. */
let workdirCleanupInterval: NodeJS.Timeout | null = null;

/** Run cleanup at startup and every CLEANUP_SWEEP_INTERVAL_HOURS. Shares the
 *  cadence/retention policy with the log cleanup (same TTL, logRetentionDays). */
export function startWorkDirCleanup(ttlDays: number = CLEANUP_TTL_DAYS): void {
  // A6: sweep 全异步——interval 回调 fire-and-forget，删除链路（含紧急二轮）
  // 不再阻塞事件循环；串行防重入（上一轮未跑完不叠开新一轮）。
  let sweeping = false;
  const sweep = () => {
    if (sweeping) return;
    sweeping = true;
    void (async () => {
      const r = await cleanupWorkDir(ttlDays);
      const total = r.workDirs + r.caches + r.packages + r.deadLetters + r.orphanMetaFiles + r.metaFiles;
      if (total > 0) {
        logger.info(
          `Workdir cleanup removed ${total} item(s): ${r.workDirs} workdir(s), ${r.caches} cache entr(ies), ${r.packages} package(s), ${r.deadLetters} dead-letter file(s), ${r.orphanMetaFiles} orphan meta file(s), ${r.metaFiles} meta file(s)`,
        );
      }
      // 发现 7：把「活跃保护跳过」单独记账——它不计入上面的回收总数（那会让
      // 「缓存只增不减、清理却一路报成功」看不出来），但必须可见：持续 >0 意味着
      // TTL 清扫对这个仓库/任务已经失效（例如 TTL 短于一次长 checkout）。
      if (r.cachesProtected > 0) {
        logger.info(
          `Workdir cleanup skipped ${r.cachesProtected} cache shard(s) protected by active executions (not counted as removed)`,
        );
      }
      // P2：磁盘水位（TTL 基于 mtime，磁盘在 TTL 窗口内被撑满时无主动应对）。
      // 告警水位 → 减半 TTL 立即再跑一轮紧急清理（回收刚生成的过期垃圾）；
      // 临界水位 → 除紧急清理外，accept 阶段会拒新任务（execute.ts 同源读取）。
      const usage = diskUsagePercent();
      if (usage >= DISK_CRITICAL_PERCENT) {
        logger.error(
          `Disk usage critical (${usage}% >= ${DISK_CRITICAL_PERCENT}%) — new task accept will be refused; running emergency cleanup with reduced TTL`,
        );
        const emergency = await cleanupWorkDir(Math.max(1, Math.floor(ttlDays / 2)));
        const eTotal =
          emergency.workDirs + emergency.caches + emergency.packages +
          emergency.deadLetters + emergency.orphanMetaFiles + emergency.metaFiles;
        if (eTotal > 0) {
          // 发现 7：紧急轮同样区分「删除」与「活跃保护跳过」——磁盘临界时
          // 「扫了但没删」是最该被看见的信号（缓存被活跃执行钉住，需要人工介入）。
          logger.warn(
            `Emergency cleanup removed ${eTotal} item(s)` +
            (emergency.cachesProtected > 0
              ? `; kept ${emergency.cachesProtected} cache shard(s) protected by active executions`
              : ''),
          );
        }
      } else if (usage >= DISK_WARN_PERCENT) {
        logger.warn(
          `Disk usage high (${usage}% >= ${DISK_WARN_PERCENT}%) — consider raising log retention budget or adding storage`,
        );
      }
    })()
      .catch((err: unknown) => {
        logger.error(
          `Workdir cleanup sweep failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      })
      .finally(() => {
        sweeping = false;
      });
  };

  sweep();
  if (workdirCleanupInterval) clearInterval(workdirCleanupInterval);
  workdirCleanupInterval = setInterval(sweep, CLEANUP_SWEEP_INTERVAL_HOURS * 60 * 60 * 1000);
  workdirCleanupInterval.unref?.();
}

export function stopWorkDirCleanup(): void {
  if (workdirCleanupInterval) {
    clearInterval(workdirCleanupInterval);
    workdirCleanupInterval = null;
  }
}

export function getLogStats(): { totalSize: number; fileCount: number } {
  let totalSize = 0;
  let fileCount = 0;
  
  const walk = (dir: string) => {
    const files = fs.readdirSync(dir);
    for (const file of files) {
      const fullPath = path.join(dir, file);
      const stat = fs.statSync(fullPath);
      
      if (stat.isDirectory()) {
        walk(fullPath);
      } else if (file.endsWith('.log')) {
        totalSize += stat.size;
        fileCount++;
      }
    }
  };
  
  try {
    walk(getLogsDir());
  } catch {
    // Ignore if logs directory doesn't exist
  }
  
  return { totalSize, fileCount };
}
