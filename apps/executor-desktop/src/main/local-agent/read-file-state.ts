/**
 * 预检会话级「已读文件状态表」：防止先读安全版本、后写危险版本、再让模型基于
 * 旧快照编辑的 TOCTOU 与证据污染。
 *
 * 设计口径（思路参考 R12 的 ReadFileState，不复制实现）：
 * - 每条记录只保存规范化路径、内容摘要（sha256，换行规范化后按 UTF-16LE 计算）、
 *   字节长度与读取轮次，不保存正文；
 * - 同一会话内重读同名文件：摘要与字节长度一致 → `stable`（幂等重读）；
 *   不一致 → `changed`，**不覆盖**已读证据，由调用方 fail-closed 拒绝；
 * - 本会话自己 edit 写盘成功后用 `recordSelfWrite` 同步新摘要，避免把自身写入
 *   误判为外部改动；
 * - 有界：条目数（默认 256）与跟踪总字节数（默认 4 MiB）双上限，超限返回
 *   `cap_exceeded` 且不记录（fail-closed）；
 * - 会话结束调用 `dispose()` 清空状态表。
 *
 * 纯 Node 实现，不依赖 Electron，selftest 可直跑。
 */
import { createHash } from 'node:crypto';

export const READ_FILE_STATE_MAX_ENTRIES = 256;
export const READ_FILE_STATE_MAX_TOTAL_BYTES = 4 * 1024 * 1024;

export type ReadFileStateStatus = 'first_read' | 'stable' | 'changed' | 'cap_exceeded';

export interface ReadFileStateEntry {
  /** 规范化后的相对路径（/ 分隔、无前导 ./）。 */
  path: string;
  /** 规范化内容摘要：sha256 小写 hex。 */
  digest: string;
  /** 原始内容的 UTF-8 字节长度。 */
  byteLength: number;
  /** 最近一次读取轮次（1 起始，由调用方传入）。 */
  turn: number;
}

export interface ReadFileStateSnapshot {
  ok: boolean;
  status: ReadFileStateStatus;
  path: string;
  digest: string;
  byteLength: number;
  turn: number;
  /** 仅 status === 'changed' 时出现：上次已读快照的摘要/字节长度/轮次（不含正文）。 */
  previous?: { digest: string; byteLength: number; turn: number };
}

export interface ReadFileStateOptions {
  maxEntries?: number;
  maxTotalBytes?: number;
}

export interface ReadFileStateSession {
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
  size(): number;
  totalBytes(): number;
  get(relPath: string): ReadFileStateEntry | undefined;
  entries(): ReadFileStateEntry[];
  /** 记录一次工具读取；同路径内容变化 → ok:false,status:'changed'（不覆盖旧证据）。 */
  recordRead(relPath: string, content: string, turn: number): ReadFileStateSnapshot;
  /** 本会话自己写盘成功后同步新内容。 */
  recordSelfWrite(relPath: string, content: string, turn: number): ReadFileStateSnapshot;
  /** 清空状态表并标记关闭（幂等）。 */
  dispose(): void;
  /** 是否已 dispose。 */
  readonly disposed: boolean;
}

function clampPositiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const n = Math.trunc(value);
  if (n < 1) return fallback;
  return Math.min(max, n);
}

/** 规范化相对路径：统一分隔符、去掉前导 `./`、折叠重复 `/`；Windows 下大小写归一。 */
export function normalizeReadFilePath(relPath: string): string {
  let normalized = relPath.trim().replace(/\\/g, '/');
  normalized = normalized.replace(/\/{2,}/g, '/');
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  if (normalized.endsWith('/') && normalized.length > 1) normalized = normalized.replace(/\/+$/, '');
  if (process.platform === 'win32') normalized = normalized.toLowerCase();
  return normalized;
}

/** 规范化内容摘要：CRLF → LF 后按 UTF-16LE 计算 sha256 小写 hex。 */
export function digestReadFileContent(content: string): string {
  const normalized = content.replace(/\r\n/g, '\n');
  return createHash('sha256').update(normalized, 'utf16le').digest('hex');
}

/** 已读条目与当前正文是否一致（摘要 + UTF-8 字节长度）。 */
export function readFileStateMatches(entry: ReadFileStateEntry, content: string): boolean {
  return (
    // constant-time-exempt: 本地刚算出的内容 sha256 摘要比对（防重复读），非秘密
    entry.digest === digestReadFileContent(content) &&
    entry.byteLength === Buffer.byteLength(content, 'utf8')
  );
}

export function createReadFileStateSession(options: ReadFileStateOptions = {}): ReadFileStateSession {
  const maxEntries = clampPositiveInt(options.maxEntries, READ_FILE_STATE_MAX_ENTRIES, READ_FILE_STATE_MAX_ENTRIES);
  const maxTotalBytes = clampPositiveInt(options.maxTotalBytes, READ_FILE_STATE_MAX_TOTAL_BYTES, READ_FILE_STATE_MAX_TOTAL_BYTES);
  const table = new Map<string, ReadFileStateEntry>();
  let trackedBytes = 0;
  let closed = false;

  const snapshot = (
    status: ReadFileStateStatus,
    pathValue: string,
    digest: string,
    byteLength: number,
    turn: number,
    previous?: ReadFileStateEntry,
  ): ReadFileStateSnapshot => ({
    ok: status === 'first_read' || status === 'stable',
    status,
    path: pathValue,
    digest,
    byteLength,
    turn,
    ...(previous
      ? { previous: { digest: previous.digest, byteLength: previous.byteLength, turn: previous.turn } }
      : {}),
  });

  const session: ReadFileStateSession = {
    maxEntries,
    maxTotalBytes,
    get disposed() {
      return closed;
    },
    size(): number {
      return table.size;
    },
    totalBytes(): number {
      return trackedBytes;
    },
    get(relPath: string): ReadFileStateEntry | undefined {
      const key = normalizeReadFilePath(relPath);
      const found = table.get(key);
      return found ? { ...found } : undefined;
    },
    entries(): ReadFileStateEntry[] {
      return [...table.values()].map((entry) => ({ ...entry }));
    },
    recordRead(relPath: string, content: string, turn: number): ReadFileStateSnapshot {
      const key = normalizeReadFilePath(relPath);
      const digest = digestReadFileContent(content);
      const byteLength = Buffer.byteLength(content, 'utf8');
      const safeTurn = Number.isFinite(turn) ? Math.trunc(turn) : 0;
      if (closed) return snapshot('cap_exceeded', key, digest, byteLength, safeTurn);
      const existing = table.get(key);
      if (!existing) {
        if (table.size >= maxEntries || trackedBytes + byteLength > maxTotalBytes) {
          return snapshot('cap_exceeded', key, digest, byteLength, safeTurn);
        }
        const entry: ReadFileStateEntry = { path: key, digest, byteLength, turn: safeTurn };
        table.set(key, entry);
        trackedBytes += byteLength;
        return snapshot('first_read', key, digest, byteLength, safeTurn);
      }
      // constant-time-exempt: 本地刚算出的内容 sha256 摘要比对（文件变更检测），非秘密
      if (existing.digest === digest && existing.byteLength === byteLength) {
        existing.turn = safeTurn;
        return snapshot('stable', key, digest, byteLength, safeTurn);
      }
      // 外部改动：保留旧证据原样不覆盖，交由调用方拒绝/标记。
      return snapshot('changed', key, digest, byteLength, safeTurn, existing);
    },
    recordSelfWrite(relPath: string, content: string, turn: number): ReadFileStateSnapshot {
      const key = normalizeReadFilePath(relPath);
      const digest = digestReadFileContent(content);
      const byteLength = Buffer.byteLength(content, 'utf8');
      const safeTurn = Number.isFinite(turn) ? Math.trunc(turn) : 0;
      if (closed) return snapshot('cap_exceeded', key, digest, byteLength, safeTurn);
      const existing = table.get(key);
      if (!existing) {
        if (table.size >= maxEntries || trackedBytes + byteLength > maxTotalBytes) {
          return snapshot('cap_exceeded', key, digest, byteLength, safeTurn);
        }
        table.set(key, { path: key, digest, byteLength, turn: safeTurn });
        trackedBytes += byteLength;
        return snapshot('first_read', key, digest, byteLength, safeTurn);
      }
      trackedBytes = Math.max(0, trackedBytes - existing.byteLength) + byteLength;
      table.set(key, { path: key, digest, byteLength, turn: safeTurn });
      return snapshot('stable', key, digest, byteLength, safeTurn);
    },
    dispose(): void {
      table.clear();
      trackedBytes = 0;
      closed = true;
    },
  };
  return session;
}
