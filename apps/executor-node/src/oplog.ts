import fs from 'fs';
import path from 'path';
import { Writable } from 'node:stream';
import { sanitizeLogText } from './sanitize-log-text';
import { redactUrl } from './redact-url';

export const MAX_OPLOG_LINES = 2000;
export const DEFAULT_OPLOG_TAIL = 200;
export const MAX_OPLOG_LINE_LENGTH = 2000;
const FALLBACK_TAIL_MAX_BYTES = 512 * 1024;
const OLDEST_LOG_CACHE_TTL_MS = 60_000;
const OLDEST_LOG_MAX_STAT_CALLS = 2000;
const DATE_DIR_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface OplogSnapshot {
  lines: string[];
  totalBuffered: number;
  logRetentionDays: number | null;
  oldestLogAt: string | null;
  collectedAt: string;
}

// Secret scrubbing patterns applied before lines enter or leave the oplog buffer.
const AUTH_SCHEME_SECRET_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const KV_SECRET_RE =
  /(\b(?:authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|executor[_-]?(?:shared[_-]?)?token|executor[_-]?secret|client[_-]?secret|private[_-]?key|secret[_-]?key|password|passwd|cookie|set-cookie|token|secret)\b\s*["']?\s*[:=]\s*["']?)([^\s"',;}\]]{4,})/gi;
const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;

function scrubEnvSecrets(text: string): string {
  let out = text;
  for (const key of ['EXECUTOR_SHARED_TOKEN', 'EXECUTOR_SECRET'] as const) {
    const val = (process.env[key] ?? '').trim();
    if (val.length >= 8 && out.includes(val)) {
      out = out.split(val).join('[REDACTED]');
    }
  }
  return out;
}

/**
 * Sanitize an ops log line: strip/escape control characters, redact embedded URL
 * credentials and common bearer/JWT/key-value secrets, and bound line length.
 */
export function sanitizeOplogLine(raw: string): string {
  let text = sanitizeLogText(raw);
  text = redactUrl(text);
  text = scrubEnvSecrets(text);
  text = text.replace(AUTH_SCHEME_SECRET_RE, '$1 [REDACTED]');
  text = text.replace(JWT_TOKEN_RE, '[REDACTED_JWT]');
  text = text.replace(KV_SECRET_RE, '$1[REDACTED]');
  if (text.length > MAX_OPLOG_LINE_LENGTH) {
    text = `${text.slice(0, MAX_OPLOG_LINE_LENGTH)}...[truncated]`;
  }
  return text;
}

/** Clamp requested tail count into [1, MAX_OPLOG_LINES], defaulting to 200. */
export function clampOplogTail(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_OPLOG_TAIL;
  }
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || Number.isNaN(parsed)) {
    return DEFAULT_OPLOG_TAIL;
  }
  return Math.min(Math.max(Math.floor(parsed), 1), MAX_OPLOG_LINES);
}

// Fixed-capacity circular ring buffer for recent structured ops log lines.
const ringBuffer: Array<string | undefined> = new Array(MAX_OPLOG_LINES);
let ringHead = 0;
let ringCount = 0;

export function pushOplogLine(raw: string): void {
  const trimmed = raw.trim();
  if (!trimmed) return;
  const sanitized = sanitizeOplogLine(trimmed);
  ringBuffer[ringHead] = sanitized;
  ringHead = (ringHead + 1) % MAX_OPLOG_LINES;
  if (ringCount < MAX_OPLOG_LINES) {
    ringCount += 1;
  }
}

export function getBufferedOplogCount(): number {
  return ringCount;
}

export function readBufferedOplogLines(tail: number): string[] {
  const count = Math.min(clampOplogTail(tail), ringCount);
  if (count === 0) return [];
  const start = (ringHead - count + MAX_OPLOG_LINES) % MAX_OPLOG_LINES;
  const result: string[] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    result[i] = ringBuffer[(start + i) % MAX_OPLOG_LINES] ?? '';
  }
  return result;
}

/**
 * Lightweight Writable sink attached to the Winston executor logger so startup,
 * pull, heartbeat, error, and maintenance logs land in the in-memory ring buffer.
 */
export function createOplogWritableStream(): Writable {
  return new Writable({
    write(chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
      try {
        const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) {
            pushOplogLine(line);
          }
        }
      } catch {
        // Never disrupt logging if ring-buffer capture fails.
      } finally {
        callback();
      }
    },
  });
}

/**
 * Bounded fallback tail of an optional configured local ops log file.
 * Reads at most FALLBACK_TAIL_MAX_BYTES from EOF, skips symlinks/non-files,
 * and sanitizes every line.
 */
export function readFallbackLogFileTail(filePath: string, maxLines: number): string[] {
  const trimmed = filePath.trim();
  if (!trimmed) return [];
  const limit = clampOplogTail(maxLines);
  let fd: number | undefined;
  try {
    const resolved = path.resolve(trimmed);
    const lstat = fs.lstatSync(resolved);
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size <= 0) {
      return [];
    }
    const readSize = Math.min(lstat.size, FALLBACK_TAIL_MAX_BYTES);
    const startOffset = lstat.size - readSize;
    const buf = Buffer.alloc(readSize);
    fd = fs.openSync(resolved, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, readSize, startOffset);
    const rawText = buf.subarray(0, bytesRead).toString('utf8');
    const parts = rawText.split(/\r?\n/);
    // If we started mid-file, drop the likely truncated first partial line.
    if (startOffset > 0 && parts.length > 1) {
      parts.shift();
    }
    const nonEmpty = parts.filter((line) => line.trim().length > 0);
    return nonEmpty.slice(-limit).map((line) => sanitizeOplogLine(line));
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

// Lightweight cached oldest-log mtime scanner (60s TTL) so heartbeats stay fast.
let oldestLogCache: { dir: string; value: string | null; expiresAt: number } | null = null;

export function invalidateOldestLogAtCache(): void {
  oldestLogCache = null;
}

export function scanOldestLogAt(logsDir: string): string | null {
  try {
    if (!fs.existsSync(logsDir)) return null;
    const entries = fs.readdirSync(logsDir, { withFileTypes: true });
    let minMtimeMs = Number.POSITIVE_INFINITY;
    let statCalls = 0;

    const scanFile = (fullPath: string): void => {
      if (statCalls >= OLDEST_LOG_MAX_STAT_CALLS) return;
      statCalls += 1;
      try {
        const st = fs.statSync(fullPath);
        if (st.isFile() && st.mtimeMs < minMtimeMs) {
          minMtimeMs = st.mtimeMs;
        }
      } catch {
        // File may have been deleted concurrently during cleanup.
      }
    };

    const dateDirs: string[] = [];
    const otherDirs: string[] = [];

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(logsDir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.log')) {
        scanFile(fullPath);
      } else if (entry.isDirectory()) {
        if (DATE_DIR_RE.test(entry.name)) {
          dateDirs.push(entry.name);
        } else {
          otherDirs.push(entry.name);
        }
      }
    }

    // Sort date directories ascending so the earliest non-empty date directory is scanned first.
    dateDirs.sort();
    for (const dirName of dateDirs) {
      if (statCalls >= OLDEST_LOG_MAX_STAT_CALLS) break;
      const subDir = path.join(logsDir, dirName);
      let foundInDateDir = false;
      try {
        const subEntries = fs.readdirSync(subDir, { withFileTypes: true });
        for (const sub of subEntries) {
          if (statCalls >= OLDEST_LOG_MAX_STAT_CALLS) break;
          if (sub.isSymbolicLink() || !sub.isFile() || !sub.name.endsWith('.log')) continue;
          foundInDateDir = true;
          scanFile(path.join(subDir, sub.name));
        }
      } catch {
        // Ignore transient directory errors.
      }
      // Once we find log files in the earliest non-empty YYYY-MM-DD directory, later date
      // directories are strictly newer (unless mtimes were skewed); stop scanning to stay fast.
      if (foundInDateDir) break;
    }

    for (const dirName of otherDirs) {
      if (statCalls >= OLDEST_LOG_MAX_STAT_CALLS) break;
      const subDir = path.join(logsDir, dirName);
      try {
        const subEntries = fs.readdirSync(subDir, { withFileTypes: true });
        for (const sub of subEntries) {
          if (statCalls >= OLDEST_LOG_MAX_STAT_CALLS) break;
          if (sub.isSymbolicLink() || !sub.isFile() || !sub.name.endsWith('.log')) continue;
          scanFile(path.join(subDir, sub.name));
        }
      } catch {
        // Ignore transient directory errors.
      }
    }

    return Number.isFinite(minMtimeMs) ? new Date(minMtimeMs).toISOString() : null;
  } catch {
    return null;
  }
}

export function getOldestLogAtCached(logsDir: string, nowMs: number = Date.now()): string | null {
  if (
    oldestLogCache &&
    oldestLogCache.dir === logsDir &&
    nowMs < oldestLogCache.expiresAt
  ) {
    return oldestLogCache.value;
  }
  const value = scanOldestLogAt(logsDir);
  oldestLogCache = {
    dir: logsDir,
    value,
    expiresAt: nowMs + OLDEST_LOG_CACHE_TTL_MS,
  };
  return value;
}

export interface ReadOplogSnapshotOptions {
  tail?: unknown;
  logsDir: string;
  logRetentionDays: number | null;
  fallbackLogFile?: string | null;
  now?: Date;
}

export function readOplogSnapshot(options: ReadOplogSnapshotOptions): OplogSnapshot {
  const tail = clampOplogTail(options.tail);
  const buffered = readBufferedOplogLines(tail);
  let lines = buffered;

  if (buffered.length < tail && options.fallbackLogFile) {
    const fileLines = readFallbackLogFileTail(options.fallbackLogFile, tail);
    if (buffered.length === 0) {
      lines = fileLines.slice(-tail);
    } else if (fileLines.length > 0) {
      const needed = tail - buffered.length;
      const bufferedSet = new Set(buffered);
      const older = fileLines.filter((line) => !bufferedSet.has(line)).slice(-needed);
      lines = [...older, ...buffered].slice(-tail);
    }
  }

  const now = options.now ?? new Date();
  return {
    lines,
    totalBuffered: getBufferedOplogCount(),
    logRetentionDays:
      typeof options.logRetentionDays === 'number' && Number.isFinite(options.logRetentionDays)
        ? options.logRetentionDays
        : null,
    oldestLogAt: getOldestLogAtCached(options.logsDir, now.getTime()),
    collectedAt: now.toISOString(),
  };
}

export function resetOplogForTest(): void {
  ringBuffer.fill(undefined);
  ringHead = 0;
  ringCount = 0;
  oldestLogCache = null;
}
