import { Router, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import { logger } from '../logger';
import { getPinnedLogFilePath } from '../file-logger';
import {
  pageLogLines as pageLogLinesIndexed,
  pageLogLinesFromFd as pageLogLinesIndexedFromFd,
} from '../log-page-index';
// A3（kill/logs 契约化）：出参契约（由 protocol.json 生成，勿手改产物）
import { LogsResponseSchema } from '../generated/protocol.schemas';

export const logsRouter = Router();

/** LOG-02 / Round 4 task-21: return the requested page plus totals.
 *  Response semantics are unchanged (lines split on '\n' / '\r\n' / lone '\r',
 *  trailing empty piece dropped, `totalLines` counts every line, `hasMore`
 *  flags a further page) — but the read is no longer O(file) per request.
 *
 *  `log-page-index.ts` keeps a per-file line index: the first request pays one
 *  sequential scan, later pages seek to the nearest checkpoint (≤500 lines
 *  back) and appended bytes are the only thing re-scanned. Previously every
 *  page of a 64MB log re-read all 64MB, and admin LOG-01 backfill pages at
 *  2000 lines/page. */
export async function pageLogLines(
  logFile: string,
  fromLine: number,
  limit: number,
): Promise<{ lines: string[]; totalLines: number; hasMore: boolean }> {
  return pageLogLinesIndexed(logFile, fromLine, limit);
}

/** Resolve the executor's shared token from env/config. Env priority mirrors
 *  config.ts. Consumed by /health (routes/health.ts) to report whether auth is
 *  configured. The /api/* Bearer gate itself lives in middleware/auth.ts
 *  (verifyToken) — the single, timing-safe, fail-closed check. */
export function getExecutorAuthToken(): string {
  return process.env.EXECUTOR_SHARED_TOKEN || process.env.EXECUTOR_SECRET || config.token || '';
}

/**
 * N4: resolve `candidate` to its **physical** path and only accept it when the
 * physical path is strictly inside the already-resolved `logsBase`.
 *
 * `path.resolve()` / `startsWith()` are pure string operations: a pre-existing
 * symlink at `logs/<dateDir>` (or a pinned path) still starts with
 * `logsBase + path.sep` while pointing outside. Realpath both sides and use
 * `path.relative` so symlink escapes and sibling prefixes (`logs-evil/`) are
 * rejected. Missing / broken paths return `undefined` (caller keeps 404).
 */
function realFileInside(baseRealPath: string, candidate: string): string | undefined {
  let realCandidate: string;
  try {
    realCandidate = fs.realpathSync(candidate);
  } catch {
    return undefined;
  }
  return isStrictlyInside(baseRealPath, realCandidate) ? realCandidate : undefined;
}

/** `candidateRealPath` 必须严格位于 `baseRealPath` 内（排除自身、父级与同前缀兄弟）。 */
function isStrictlyInside(baseRealPath: string, candidateRealPath: string): boolean {
  const relative = path.relative(baseRealPath, candidateRealPath);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export type SafeOpenLogFileResult =
  | { ok: true; fd: number }
  | { ok: false; reason: 'not-found' | 'read-error'; error?: unknown };

function closeLogFdQuietly(fd: number): void {
  try {
    fs.closeSync(fd);
  } catch {
    // best-effort：这里已经要把请求判成 404，关 fd 失败不再覆盖原判。
  }
}

/**
 * N4 残余（R35）：`realFileInside` 的 realpath 闸到真正 open 之间仍有一个窗口——
 * 同 UID 可在这一刻把末级文件换成指向 logsBase 外的 symlink。这里把「校验」和
 * 「打开」合成一步：
 *   · POSIX：`O_RDONLY | O_NOFOLLOW` 原子打开（末级是 symlink 时内核返回 ELOOP）；
 *   · 打开后 `fstatSync(fd)` 必须仍是普通文件，否则关闭并判 not-found（路由 404）；
 *   · 之后只许用这个 fd 读（pageLogLinesFromFd），不再按路径 reopen。
 * ELOOP / ENOENT / ENOTDIR → not-found（路由 404）；其它 open 错误 → read-error
 * （路由 500，维持既有失败语义）。
 *
 * Windows 没有 O_NOFOLLOW：flags 退化为 O_RDONLY；先 lstat 记下 dev/ino 并拒绝
 * 已是 symlink 的末级，open 后再用 fstat 的 dev/ino 比对，并用当前 realpath 再验
 * 一次仍在 `logsBaseRealPath` 内。这些 post-open 校验只能缩小窗口、不能完全消除
 * （open 之后到复核之前路径又被换回的竞态仍可能漏判）——属该平台残余边界。
 */
export function safeOpenLogFile(
  logFile: string,
  logsBaseRealPath?: string,
): SafeOpenLogFileResult {
  // automock 等场景下 fs.constants 可能不完整：缺 O_NOFOLLOW 时按平台无该旗标处理。
  const constants = fs.constants as typeof fs.constants | undefined;
  const noFollow = typeof constants?.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  const flags = (typeof constants?.O_RDONLY === 'number' ? constants.O_RDONLY : 0) | noFollow;

  // 没有 O_NOFOLLOW 的平台（Windows）：先记录 pre-open 身份；已明显是 symlink 时
  // 直接拒绝（POSIX 上由内核 O_NOFOLLOW 的 ELOOP 负责，不走这条）。
  let before: fs.Stats | undefined;
  if (noFollow === 0) {
    try {
      before = fs.lstatSync(logFile);
    } catch {
      before = undefined;
    }
    if (before && typeof before.isSymbolicLink === 'function' && before.isSymbolicLink()) {
      return { ok: false, reason: 'not-found' };
    }
  }

  let fd: number;
  try {
    fd = fs.openSync(logFile, flags);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ELOOP' || code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, reason: 'not-found' };
    }
    return { ok: false, reason: 'read-error', error: err };
  }

  let after: fs.Stats | undefined;
  try {
    after = fs.fstatSync(fd);
  } catch {
    after = undefined;
  }

  if (after) {
    if (typeof after.isFile === 'function' && !after.isFile()) {
      closeLogFdQuietly(fd);
      return { ok: false, reason: 'not-found' };
    }
    // 无 O_NOFOLLOW 时：打开到的 inode 必须就是 pre-open lstat 看到的那个。
    if (noFollow === 0 && before && (before.dev !== after.dev || before.ino !== after.ino)) {
      closeLogFdQuietly(fd);
      return { ok: false, reason: 'not-found' };
    }
  }

  if (noFollow === 0 && logsBaseRealPath !== undefined) {
    // 第二道 post-open 校验（仅无 O_NOFOLLOW 平台）：此刻路径仍须 realpath 在
    // logsBase 内。注意它仍不是原子的（残余边界见函数注释）。
    let currentReal: string | undefined;
    try {
      currentReal = fs.realpathSync(logFile);
    } catch {
      currentReal = undefined;
    }
    if (currentReal === undefined || !isStrictlyInside(logsBaseRealPath, currentReal)) {
      closeLogFdQuietly(fd);
      return { ok: false, reason: 'not-found' };
    }
  }

  return { ok: true, fd };
}

// @types/express 5：单一命名段参数显式收窄为 string（见 execute.ts kill 路由的说明）。
logsRouter.get('/logs/:executionId', async (req: Request<{ executionId: string }>, res: Response) => {
  const { executionId } = req.params;
  // N4: basename guard — reject if executionId contains path separators or is modified by basename
  const safeId = path.basename(executionId);
  if (safeId !== executionId || safeId === '' || safeId === '.' || safeId === '..') {
    res.status(400).json({ error: '无效的 executionId' });
    return;
  }

  // B-05: file-logger writes to logs/{date}/{executionId}.log
  // NETOPT-D P3-6: 钉路径（accept 时 pin 的启动日分片）是活跃执行的单一事实
  // 源——长任务跨天后这里不靠"猜日期目录"，直接命中；日期扫描降级为兜底
  // （旧执行/未 pin 场景），flat 路径兜底保持原状。
  const logsBase = path.resolve(path.join(config.workDir, 'logs'));
  // N4: 真实路径闸。logsBase 自身可能不存在（404）或本身是配置指向的软链
  // （允许——基准就是它的真实目标）；此后每个候选都必须 realpath 后仍落在
  // 这个真实基准内。纯字符串 `startsWith(logsBase + sep)` 挡不住 dateDir 软链。
  let logsBaseReal: string | undefined;
  try {
    logsBaseReal = fs.realpathSync(logsBase);
  } catch {
    logsBaseReal = undefined;
  }
  let logFile: string | undefined;
  if (logsBaseReal) {
    const pinned = getPinnedLogFilePath(safeId);
    if (pinned) {
      // N4: pin 只是「首选路径」，同样必须复验物理包含性（旧实现直接采用）。
      logFile = realFileInside(logsBaseReal, pinned);
    }
    if (!logFile) {
      // Scan dated subdirectories most-recent first
      let dateDirs: string[] = [];
      try {
        dateDirs = (fs.readdirSync(logsBase) as string[]).sort().reverse();
      } catch {
        // readdirSync may fail (e.g. in test environments); fall through to direct-path check
      }
      for (const dateDir of dateDirs) {
        const candidate = path.resolve(path.join(logsBase, dateDir, `${safeId}.log`));
        // N4: realpath containment — a `logs/<dateDir>` symlink pointing outside
        // logsBase resolves to a path whose relative() starts with `..`.
        logFile = realFileInside(logsBaseReal, candidate);
        if (logFile) {
          break;
        }
      }
      // Fallback: check flat path logs/{executionId}.log (supports simple layouts and tests)
      if (!logFile) {
        const directPath = path.resolve(path.join(logsBase, `${safeId}.log`));
        logFile = realFileInside(logsBaseReal, directPath);
      }
    }
  }

  if (!logFile) {
    res.status(404).json({ error: '日志文件不存在' });
    return;
  }

  // Clamp negatives — slice(-1) would silently return just the last line.
  const fromLine = Math.max(0, parseInt(String(req.query.fromLine ?? '0'), 10) || 0);
  // LOG-01 admin backfill pages with limit=2000 and relies on hasMore to
  // advance; returning the entire tail at once used to blow up both ends'
  // memory on large logs. Clamp to the admin-side page size.
  const MAX_LIMIT = 2000;
  const requestedLimit = parseInt(String(req.query.limit ?? '500'), 10) || 500;
  const limit = Math.min(Math.max(requestedLimit, 1), MAX_LIMIT);

  // N4 残余（R35）：realpath 闸通过后不可再按路径直接读——必须先用 O_NOFOLLOW
  // 原子打开；此后全程只用这个 fd（pageLogLinesFromFd），不按路径 reopen。
  const opened = safeOpenLogFile(logFile, logsBaseReal);
  if (!opened.ok) {
    if (opened.reason === 'not-found') {
      res.status(404).json({ error: '日志文件不存在' });
      return;
    }
    const msg = opened.error instanceof Error ? opened.error.message : String(opened.error);
    logger.error(`Failed to open log file ${logFile}: ${msg}`);
    res.status(500).json({ error: '读取日志文件失败' });
    return;
  }
  const fd = opened.fd;
  try {
    // A3：出参必经生成的 LogsResponse（{lines,totalLines,hasMore}，forbid 额外键），
    // 与 executor-python 同源——任一侧改字段名/形状这里立即 500，而不是静默漂移。
    const page = await pageLogLinesIndexedFromFd(fd, logFile, fromLine, limit);
    const checked = LogsResponseSchema.safeParse(page);
    if (!checked.success) {
      const where = checked.error.issues[0]?.path.join('.') || '(root)';
      throw new Error(`logs 响应违反 executor-protocol 协议，位置 ${where}`);
    }
    res.json(page);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`Failed to read log file ${logFile}: ${msg}`);
    res.status(500).json({ error: '读取日志文件失败' });
  } finally {
    try {
      fs.closeSync(fd);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to close log file fd for ${logFile}: ${msg}`);
    }
  }
});
