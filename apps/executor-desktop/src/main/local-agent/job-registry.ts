// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1128 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Detachable Local Background Job Registry (`local.job_*`).
 *
 * Clean-room local runtime subsystem (inspired by R13 #5) enabling local agent
 * turns and desktop sessions to spawn long-running background commands (dev
 * servers, watchers, test suites) without blocking the conversation loop.
 *
 * Security & resource invariants:
 * - Pure Node (zero top-level Electron imports), injectable `spawnFn` &
 *   `killProcessGroupFn` for deterministic selftests.
 * - Workspace containment enforced on every `cwd` (lexical + segment-wise
 *   `lstatSync` symlink rejection + `realpathSync` verification + system root
 *   denylist).
 * - Parameterized `spawn(command, args, { shell: false })` only — never passes
 *   raw command strings to a shell.
 * - Minimal isolated environment (`buildSafeJobEnv`), stripping host secrets
 *   and dangerous dynamic-linker / Node-option overrides.
 * - Per-session concurrency cap (`MAX_CONCURRENT_JOBS_PER_SESSION = 4`).
 * - Per-job bounded `256 KiB` UTF-8-safe output ring buffer with monotonic
 *   byte-cursor incremental reads (`readJobOutput` / `readOutput`) and secret
 *   redaction on every chunk.
 * - Cross-platform process-group termination (`kill(-pid)` on POSIX with
 *   `detached: true`; `taskkill /pid <pid> /T /F` on Windows), with graceful
 *   `SIGTERM` → `SIGKILL` escalation and synchronous `disposeAll()` for quit.
 * - Emits `onActiveCountChanged(count)` hook for `QuitGuard` & `PowerHoldManager`.
 */

import { spawn, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isSystemRootPath } from './workspace-root-policy';

/** Hard per-session cap on concurrently running local background jobs. */
export const MAX_CONCURRENT_JOBS_PER_SESSION = 4;

/** Maximum total jobs retained in memory per session (active + recent terminal history). */
export const MAX_TOTAL_JOBS_PER_SESSION = 32;

/** Per-job bounded output ring buffer capacity (256 KiB). */
export const MAX_OUTPUT_BUFFER_BYTES = 256 * 1024;

/** Default byte cap per incremental `readJobOutput` call. */
export const DEFAULT_READ_CHUNK_BYTES = 64 * 1024;

/** Maximum byte cap per incremental `readJobOutput` call. */
export const MAX_READ_CHUNK_BYTES = MAX_OUTPUT_BUFFER_BYTES;

/** Graceful SIGTERM wait before escalating to SIGKILL on `stopJob`. */
export const DEFAULT_STOP_GRACE_MS = 1_500;

export const MAX_COMMAND_LENGTH = 512;
export const MAX_ARGS_COUNT = 64;
export const MAX_ARG_LENGTH = 8 * 1024;
export const MAX_LABEL_LENGTH = 160;
export const MAX_CWD_LENGTH = 4_096;

/** Local tool identifiers exposed to `runner.ts` / tool dispatcher wiring. */
export const LOCAL_TOOL_JOB_START = 'local.job_start';
export const LOCAL_TOOL_JOB_STATUS = 'local.job_status';
export const LOCAL_TOOL_JOB_LIST = 'local.job_list';
export const LOCAL_TOOL_JOB_READ_OUTPUT = 'local.job_read_output';
export const LOCAL_TOOL_JOB_STOP = 'local.job_stop';

export const LOCAL_JOB_TOOL_NAMES = [
  LOCAL_TOOL_JOB_START,
  LOCAL_TOOL_JOB_STATUS,
  LOCAL_TOOL_JOB_LIST,
  LOCAL_TOOL_JOB_READ_OUTPUT,
  LOCAL_TOOL_JOB_STOP,
] as const;

export type LocalJobToolName = (typeof LOCAL_JOB_TOOL_NAMES)[number];

export type LocalJobStatus = 'running' | 'completed' | 'failed' | 'stopped';

export type LocalJobRegistryErrorCode =
  | 'INVALID_INPUT'
  | 'WORKSPACE_CONTAINMENT_VIOLATION'
  | 'CONCURRENCY_LIMIT_EXCEEDED'
  | 'SPAWN_FAILED'
  | 'JOB_NOT_FOUND';

export class LocalJobRegistryError extends Error {
  readonly code: LocalJobRegistryErrorCode;

  constructor(code: LocalJobRegistryErrorCode, message: string) {
    super(message);
    this.name = 'LocalJobRegistryError';
    this.code = code;
  }
}

/** IPC-safe serializable snapshot of a local background job. */
export interface LocalJobSnapshot {
  jobId: string;
  sessionId: string;
  label: string;
  command: string;
  args: string[];
  /** Relative path within `workspaceRoot` (`'.'` for workspace root). */
  cwdRelative: string;
  status: LocalJobStatus;
  pid: number | null;
  startedAt: number;
  startedAtIso: string;
  endedAt: number | null;
  endedAtIso: string | null;
  elapsedMs: number;
  exitCode: number | null;
  signal: string | null;
  errorMessage: string | null;
  /** Total UTF-8 bytes ever written to this job's sanitized output stream. */
  outputTotalBytes: number;
  /** Earliest cursor byte offset still retained inside the ring buffer. */
  outputStartCursor: number;
  /** True when earlier bytes have been evicted from the ring buffer. */
  outputTruncated: boolean;
}

export interface LocalJobReadOutputResult {
  jobId: string;
  sessionId: string;
  status: LocalJobStatus;
  chunk: string;
  fromCursor: number;
  nextCursor: number;
  earliestCursor: number;
  totalBytes: number;
  droppedBeforeCursor: boolean;
  hasMore: boolean;
  eof: boolean;
}

export interface StartLocalJobInput {
  sessionId: string;
  workspaceRoot: string;
  command: string;
  args?: readonly string[];
  /** Optional relative path (or contained absolute path) inside `workspaceRoot`. */
  cwd?: string;
  /** Optional human-readable label displayed in the Background Jobs drawer. */
  label?: string;
  /** Optional extra env vars filtered against dangerous/injection keys. */
  env?: Readonly<Record<string, string>>;
}

export interface StopLocalJobOptions {
  /** Skip SIGTERM grace window and terminate the process group immediately. */
  force?: boolean;
  /** Override SIGTERM → SIGKILL escalation grace window in milliseconds. */
  graceMs?: number;
}

export interface StopLocalJobResult {
  jobId: string;
  stopped: boolean;
  alreadyTerminal: boolean;
  signalSent: 'SIGTERM' | 'SIGKILL' | null;
  status: LocalJobStatus;
}

export interface DisposeSessionResult {
  sessionId: string;
  stoppedCount: number;
  removedCount: number;
}

export interface DisposeAllResult {
  stoppedCount: number;
}

/** Structural subset of a readable child stream so real streams and mocks align. */
export interface JobChildStreamLike {
  readable?: boolean;
  readableEnded?: boolean;
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'end' | 'close', listener: () => void): unknown;
}

/** Structural subset of `ChildProcess` accepted from `spawnFn`. */
export interface JobChildProcessLike {
  readonly pid?: number;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly stdout: JobChildStreamLike | null;
  readonly stderr: JobChildStreamLike | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: 'error', listener: (err: Error) => void): unknown;
}

export type SpawnJobFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => JobChildProcessLike;

export type KillProcessGroupFn = (
  child: JobChildProcessLike,
  signal: 'SIGTERM' | 'SIGKILL',
  platform: NodeJS.Platform,
) => void;

export interface LocalJobRegistryOptions {
  spawnFn?: SpawnJobFn;
  killProcessGroupFn?: KillProcessGroupFn;
  platform?: NodeJS.Platform;
  now?: () => number;
  maxConcurrentPerSession?: number;
  maxTotalPerSession?: number;
  maxOutputBytes?: number;
  stopGraceMs?: number;
  knownSecrets?: readonly string[];
  onActiveCountChanged?: (count: number) => void;
  onJobChanged?: (snapshot: LocalJobSnapshot) => void;
}

export interface ResolvedJobCwd {
  workspaceRoot: string;
  cwd: string;
  cwdRelative: string;
}

// ── Secret Redaction ─────────────────────────────────────────────────────────

const PEM_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const PEM_HEADER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;

const KNOWN_TOKEN_RE =
  /\b(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9._~+/=-]{8,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9._-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?)\b/g;

const AUTH_SCHEME_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

const URL_CREDENTIALS_RE =
  /([a-z][a-z0-9+.-]*:\/\/)([^:@/\s]{1,128}):([^@/\s]{1,256})@/gi;

const SECRET_KV_RE =
  /\b([A-Za-z0-9_.-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|session[_-]?secret|private[_-]?key|secret[_-]?key|password|passwd|secret|token|credential|authorization))\s*([:=])\s*(['"]?)([^\s'",;}\]`]+)\3/gi;

const REDACTED = '[REDACTED]';

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Redacts API keys, bearer/basic auth tokens, JWTs, PEM private keys,
 * URL-embedded credentials, secret key=value pairs, and optional known literal
 * secrets before output enters the ring buffer or crosses IPC.
 */
export function sanitizeJobOutputChunk(
  text: string,
  knownSecrets?: readonly string[],
): string {
  if (typeof text !== 'string' || text.length === 0) return '';
  let out = text
    .replace(PEM_BLOCK_RE, REDACTED)
    .replace(PEM_HEADER_RE, REDACTED)
    .replace(URL_CREDENTIALS_RE, `$1${REDACTED}:${REDACTED}@`)
    .replace(AUTH_SCHEME_RE, `$1 ${REDACTED}`)
    .replace(KNOWN_TOKEN_RE, REDACTED)
    .replace(SECRET_KV_RE, (_match, key: string, sep: string, quote: string, val: string) => {
      if (val === REDACTED || val === '[redacted]') {
        return `${key}${sep}${quote}${REDACTED}${quote}`;
      }
      return `${key}${sep}${quote}${REDACTED}${quote}`;
    });

  if (knownSecrets && knownSecrets.length > 0) {
    for (const secret of knownSecrets) {
      if (typeof secret !== 'string' || secret.length < 6) continue;
      if (out.includes(secret)) {
        out = out.replace(new RegExp(escapeRegExp(secret), 'g'), REDACTED);
      }
    }
  }
  return out;
}

// ── Isolated Environment ─────────────────────────────────────────────────────

const FORBIDDEN_ENV_KEY_RE =
  /^(?:LD_|DYLD_|NODE_OPTIONS$|ELECTRON_|ACF_.*(?:TOKEN|KEY|SECRET)|OPENAI_|ANTHROPIC_|AWS_SECRET|AWS_SESSION_TOKEN|GITHUB_TOKEN$|GH_TOKEN$)/i;

const VALID_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/**
 * Builds a minimal child-process environment matching `terminal-pty.ts` hygiene:
 * never leaks main-process tokens or credentials to spawned jobs, and filters
 * caller-supplied env overrides against linker / runtime injection keys.
 */
export function buildSafeJobEnv(
  extraEnv?: Readonly<Record<string, string>>,
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    HOME: baseEnv.HOME ?? os.homedir(),
    USER: baseEnv.USER ?? '',
    LOGNAME: baseEnv.LOGNAME ?? baseEnv.USER ?? '',
    SHELL: baseEnv.SHELL ?? (platform === 'win32' ? (baseEnv.ComSpec ?? 'cmd.exe') : '/bin/sh'),
    PATH: baseEnv.PATH ?? '',
    LANG: baseEnv.LANG ?? 'en_US.UTF-8',
    TERM: 'dumb',
    NO_COLOR: '1',
  };

  if (baseEnv.TMPDIR) env.TMPDIR = baseEnv.TMPDIR;
  if (platform === 'win32') {
    if (baseEnv.SystemRoot) env.SystemRoot = baseEnv.SystemRoot;
    if (baseEnv.ComSpec) env.ComSpec = baseEnv.ComSpec;
    if (baseEnv.PATHEXT) env.PATHEXT = baseEnv.PATHEXT;
    if (baseEnv.USERPROFILE) env.USERPROFILE = baseEnv.USERPROFILE;
    if (baseEnv.TEMP) env.TEMP = baseEnv.TEMP;
    if (baseEnv.TMP) env.TMP = baseEnv.TMP;
  }

  if (extraEnv && typeof extraEnv === 'object') {
    let added = 0;
    for (const [key, rawVal] of Object.entries(extraEnv)) {
      if (added >= 32) break;
      if (!VALID_ENV_KEY_RE.test(key)) continue;
      if (FORBIDDEN_ENV_KEY_RE.test(key)) continue;
      if (typeof rawVal !== 'string' || rawVal.length > 4_096 || rawVal.includes('\0')) continue;
      env[key] = rawVal;
      added += 1;
    }
  }
  return env;
}

// ── Workspace Containment ────────────────────────────────────────────────────

function normalizeComparePath(p: string, platform: NodeJS.Platform): string {
  const normalized = path.normalize(p);
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isPathContained(root: string, candidate: string, platform: NodeJS.Platform): boolean {
  const normRoot = normalizeComparePath(root, platform);
  const normCandidate = normalizeComparePath(candidate, platform);
  const rel = path.relative(normRoot, normCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Validates that `workspaceRoot` is a real non-system directory and that
 * `requestedCwd` (if provided) resolves strictly inside `workspaceRoot` with
 * zero `..` traversal and zero symlink escapes along any segment.
 */
export function resolveContainedJobCwd(
  workspaceRoot: string,
  requestedCwd?: string,
  platform: NodeJS.Platform = process.platform,
): ResolvedJobCwd {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim() || workspaceRoot.includes('\0')) {
    throw new LocalJobRegistryError('INVALID_INPUT', 'workspaceRoot must be a non-empty path');
  }

  const resolvedRoot = path.resolve(workspaceRoot.trim());
  if (isSystemRootPath(resolvedRoot)) {
    throw new LocalJobRegistryError(
      'WORKSPACE_CONTAINMENT_VIOLATION',
      'workspaceRoot points to a protected system directory',
    );
  }

  let rootStat: fs.Stats;
  try {
    rootStat = fs.statSync(resolvedRoot);
  } catch {
    throw new LocalJobRegistryError(
      'WORKSPACE_CONTAINMENT_VIOLATION',
      'workspaceRoot does not exist',
    );
  }
  if (!rootStat.isDirectory()) {
    throw new LocalJobRegistryError(
      'WORKSPACE_CONTAINMENT_VIOLATION',
      'workspaceRoot is not a directory',
    );
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
  } catch {
    throw new LocalJobRegistryError(
      'WORKSPACE_CONTAINMENT_VIOLATION',
      'workspaceRoot could not be resolved',
    );
  }
  if (isSystemRootPath(realRoot)) {
    throw new LocalJobRegistryError(
      'WORKSPACE_CONTAINMENT_VIOLATION',
      'workspaceRoot resolves to a protected system directory',
    );
  }

  if (requestedCwd === undefined || requestedCwd === null || requestedCwd.trim() === '' || requestedCwd.trim() === '.') {
    return { workspaceRoot: realRoot, cwd: realRoot, cwdRelative: '.' };
  }

  if (typeof requestedCwd !== 'string' || requestedCwd.length > MAX_CWD_LENGTH || requestedCwd.includes('\0')) {
    throw new LocalJobRegistryError('INVALID_INPUT', 'cwd must be a valid path string');
  }

  const trimmedCwd = requestedCwd.trim();
  const candidateFromResolved = path.isAbsolute(trimmedCwd)
    ? path.resolve(trimmedCwd)
    : path.resolve(resolvedRoot, trimmedCwd);

  let lexicalRel: string | null = null;
  if (isPathContained(resolvedRoot, candidateFromResolved, platform)) {
    lexicalRel = path.relative(resolvedRoot, candidateFromResolved);
  } else if (path.isAbsolute(trimmedCwd) && isPathContained(realRoot, candidateFromResolved, platform)) {
    lexicalRel = path.relative(realRoot, candidateFromResolved);
  }

  if (lexicalRel === null) {
    throw new LocalJobRegistryError(
      'WORKSPACE_CONTAINMENT_VIOLATION',
      'Requested cwd escapes workspaceRoot',
    );
  }

  const segments = lexicalRel
    .split(path.sep)
    .filter((seg) => seg.length > 0 && seg !== '.');

  if (segments.some((seg) => seg === '..')) {
    throw new LocalJobRegistryError(
      'WORKSPACE_CONTAINMENT_VIOLATION',
      'Requested cwd contains disallowed parent traversal',
    );
  }

  // Walk every segment from realRoot using lstatSync to reject symlink escapes.
  let current = realRoot;
  for (const seg of segments) {
    current = path.join(current, seg);
    let segStat: fs.Stats;
    try {
      segStat = fs.lstatSync(current);
    } catch {
      throw new LocalJobRegistryError(
        'WORKSPACE_CONTAINMENT_VIOLATION',
        'Requested cwd directory does not exist inside workspaceRoot',
      );
    }
    if (segStat.isSymbolicLink()) {
      throw new LocalJobRegistryError(
        'WORKSPACE_CONTAINMENT_VIOLATION',
        'Symbolic link segments are not allowed in job cwd',
      );
    }
    if (!segStat.isDirectory()) {
      throw new LocalJobRegistryError(
        'WORKSPACE_CONTAINMENT_VIOLATION',
        'Requested cwd is not a directory',
      );
    }
  }

  let realTarget: string;
  try {
    realTarget = fs.realpathSync(current);
  } catch {
    throw new LocalJobRegistryError(
      'WORKSPACE_CONTAINMENT_VIOLATION',
      'Requested cwd could not be resolved',
    );
  }
  if (!isPathContained(realRoot, realTarget, platform)) {
    throw new LocalJobRegistryError(
      'WORKSPACE_CONTAINMENT_VIOLATION',
      'Resolved cwd escapes workspaceRoot',
    );
  }

  const cwdRelative = segments.length === 0 ? '.' : segments.join('/');
  return { workspaceRoot: realRoot, cwd: realTarget, cwdRelative };
}

// ── Bounded UTF-8 Ring Buffer ────────────────────────────────────────────────

/**
 * Counts trailing bytes of an incomplete multi-byte UTF-8 sequence at the end
 * of `buf` so incremental cursor reads never split a character in half.
 */
function incompleteTrailingUtf8Bytes(buf: Buffer): number {
  const len = buf.length;
  if (len === 0) return 0;

  let contCount = 0;
  let idx = len - 1;
  while (idx >= 0 && contCount < 3 && (buf[idx] & 0xc0) === 0x80) {
    contCount += 1;
    idx -= 1;
  }
  if (idx < 0) return 0;

  const lead = buf[idx];
  const available = len - idx;
  if ((lead & 0x80) === 0) return 0;
  if ((lead & 0xe0) === 0xc0) return available < 2 ? available : 0;
  if ((lead & 0xf0) === 0xe0) return available < 3 ? available : 0;
  if ((lead & 0xf8) === 0xf0) return available < 4 ? available : 0;
  return 0;
}

export interface RingBufferReadSlice {
  text: string;
  fromCursor: number;
  nextCursor: number;
  earliestCursor: number;
  totalBytes: number;
  droppedBeforeCursor: boolean;
  hasMore: boolean;
}

/**
 * Memory-bounded UTF-8 output ring buffer with monotonic byte cursors.
 * Retains at most `maxBytes` (default 256 KiB) of the most recent output while
 * advancing `earliestCursor` cleanly on UTF-8 character boundaries when evicting.
 */
export class BoundedOutputRingBuffer {
  readonly maxBytes: number;
  private chunks: Buffer[] = [];
  private bufferedBytes = 0;
  private startOffset = 0;
  private totalWritten = 0;

  constructor(maxBytes: number = MAX_OUTPUT_BUFFER_BYTES) {
    if (!Number.isFinite(maxBytes) || maxBytes < 16) {
      throw new LocalJobRegistryError('INVALID_INPUT', 'maxBytes must be >= 16');
    }
    this.maxBytes = Math.trunc(maxBytes);
  }

  get totalBytes(): number {
    return this.totalWritten;
  }

  get earliestCursor(): number {
    return this.startOffset;
  }

  get retainedBytes(): number {
    return this.bufferedBytes;
  }

  get truncated(): boolean {
    return this.startOffset > 0;
  }

  append(text: string): void {
    if (!text) return;
    const buf = Buffer.from(text, 'utf8');
    if (buf.length === 0) return;

    this.totalWritten += buf.length;

    if (buf.length >= this.maxBytes) {
      const kept = buf.subarray(buf.length - this.maxBytes);
      this.chunks = [Buffer.from(kept)];
      this.bufferedBytes = kept.length;
      this.startOffset = this.totalWritten - kept.length;
      this.alignStartToUtf8Boundary();
      return;
    }

    this.chunks.push(buf);
    this.bufferedBytes += buf.length;

    const overflow = this.bufferedBytes - this.maxBytes;
    if (overflow > 0) {
      this.dropFront(overflow);
      this.alignStartToUtf8Boundary();
    }
  }

  read(cursor = 0, maxBytes: number = DEFAULT_READ_CHUNK_BYTES): RingBufferReadSlice {
    const requestedCursor =
      typeof cursor === 'number' && Number.isFinite(cursor) && cursor > 0
        ? Math.trunc(cursor)
        : 0;
    const effectiveMax =
      typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0
        ? Math.min(this.maxBytes, Math.trunc(maxBytes))
        : Math.min(this.maxBytes, DEFAULT_READ_CHUNK_BYTES);

    const droppedBeforeCursor = requestedCursor < this.startOffset;
    const clampedStart = Math.min(
      this.totalWritten,
      Math.max(requestedCursor, this.startOffset),
    );
    const available = this.totalWritten - clampedStart;

    if (available <= 0) {
      return {
        text: '',
        fromCursor: clampedStart,
        nextCursor: clampedStart,
        earliestCursor: this.startOffset,
        totalBytes: this.totalWritten,
        droppedBeforeCursor,
        hasMore: false,
      };
    }

    const wantBytes = Math.min(available, effectiveMax);
    const relOffset = clampedStart - this.startOffset;
    const slice = this.copyRange(relOffset, wantBytes);

    let take = slice.length;
    if (clampedStart + take < this.totalWritten) {
      const partial = incompleteTrailingUtf8Bytes(slice);
      if (partial > 0 && partial < take) {
        take -= partial;
      }
    }

    const finalBuf = take === slice.length ? slice : slice.subarray(0, take);
    const nextCursor = clampedStart + take;
    return {
      text: finalBuf.toString('utf8'),
      fromCursor: clampedStart,
      nextCursor,
      earliestCursor: this.startOffset,
      totalBytes: this.totalWritten,
      droppedBeforeCursor,
      hasMore: nextCursor < this.totalWritten,
    };
  }

  private dropFront(bytesToDrop: number): void {
    let remaining = bytesToDrop;
    while (remaining > 0 && this.chunks.length > 0) {
      const head = this.chunks[0];
      if (head.length <= remaining) {
        this.chunks.shift();
        remaining -= head.length;
        this.bufferedBytes -= head.length;
        this.startOffset += head.length;
      } else {
        this.chunks[0] = head.subarray(remaining);
        this.bufferedBytes -= remaining;
        this.startOffset += remaining;
        remaining = 0;
      }
    }
  }

  private alignStartToUtf8Boundary(): void {
    // Skip up to 3 orphaned UTF-8 continuation bytes (10xxxxxx) at the front.
    let skipped = 0;
    while (skipped < 3 && this.chunks.length > 0) {
      const head = this.chunks[0];
      if (head.length === 0) {
        this.chunks.shift();
        continue;
      }
      if ((head[0] & 0xc0) !== 0x80) break;
      this.dropFront(1);
      skipped += 1;
    }
  }

  private copyRange(relOffset: number, length: number): Buffer {
    const out = Buffer.allocUnsafe(length);
    let written = 0;
    let skipped = 0;
    for (const chunk of this.chunks) {
      if (written >= length) break;
      const chunkEnd = skipped + chunk.length;
      if (chunkEnd <= relOffset) {
        skipped = chunkEnd;
        continue;
      }
      const startInChunk = Math.max(0, relOffset - skipped);
      const canCopy = Math.min(chunk.length - startInChunk, length - written);
      chunk.copy(out, written, startInChunk, startInChunk + canCopy);
      written += canCopy;
      skipped = chunkEnd;
    }
    return written === length ? out : out.subarray(0, written);
  }
}

// ── Cross-platform Process-Group Termination ─────────────────────────────────

/**
 * Terminates the entire spawned process tree cleanly:
 * - POSIX: `process.kill(-pid, signal)` targets the detached process group
 *   leader and all descendants, falling back to `child.kill(signal)`.
 * - Windows: fires `taskkill /pid <pid> /T /F` (detached, hidden) with
 *   fallback to `child.kill(signal)`.
 */
export function signalJobProcessTree(
  child: JobChildProcessLike,
  signal: 'SIGTERM' | 'SIGKILL',
  platform: NodeJS.Platform = process.platform,
): void {
  const pid = child.pid;
  if (platform === 'win32') {
    if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
      try {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          detached: true,
          stdio: 'ignore',
        });
        killer.on('error', () => {
          /* taskkill unavailable — fall through gracefully */
        });
        killer.unref?.();
        return;
      } catch {
        /* fallback to direct child.kill */
      }
    }
    try {
      child.kill(signal);
    } catch {
      /* process already exited */
    }
    return;
  }

  if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      /* process group already gone or not detached — fallback to direct kill */
    }
  }
  try {
    child.kill(signal);
  } catch {
    /* process already exited */
  }
}

// ── LocalJobRegistry ─────────────────────────────────────────────────────────

interface JobEntry {
  jobId: string;
  sessionId: string;
  label: string;
  command: string;
  sanitizedArgs: string[];
  cwdRelative: string;
  child: JobChildProcessLike;
  status: LocalJobStatus;
  pid: number | null;
  startedAt: number;
  endedAt: number | null;
  exitCode: number | null;
  signal: string | null;
  errorMessage: string | null;
  buffer: BoundedOutputRingBuffer;
  stopRequested: boolean;
  killTimer: ReturnType<typeof setTimeout> | null;
  countedActive: boolean;
}

function defaultSpawnJob(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
): JobChildProcessLike {
  return spawn(command, [...args], options);
}

function validateCommandAndArgs(
  rawCommand: unknown,
  rawArgs: unknown,
): { command: string; args: string[] } {
  if (typeof rawCommand !== 'string') {
    throw new LocalJobRegistryError('INVALID_INPUT', 'command must be a non-empty string');
  }
  const command = rawCommand.trim();
  if (!command || command.length > MAX_COMMAND_LENGTH || /[\0\r\n]/.test(command)) {
    throw new LocalJobRegistryError(
      'INVALID_INPUT',
      'command must be a single-line executable name/path without control characters',
    );
  }

  if (rawArgs === undefined || rawArgs === null) {
    return { command, args: [] };
  }
  if (!Array.isArray(rawArgs)) {
    throw new LocalJobRegistryError('INVALID_INPUT', 'args must be an array of strings');
  }
  if (rawArgs.length > MAX_ARGS_COUNT) {
    throw new LocalJobRegistryError(
      'INVALID_INPUT',
      `args count exceeds maximum of ${MAX_ARGS_COUNT}`,
    );
  }

  const args: string[] = [];
  for (const item of rawArgs) {
    if (typeof item !== 'string' || item.length > MAX_ARG_LENGTH || item.includes('\0')) {
      throw new LocalJobRegistryError(
        'INVALID_INPUT',
        'each arg must be a valid string without null bytes',
      );
    }
    args.push(item);
  }
  return { command, args };
}

function formatDefaultLabel(command: string, sanitizedArgs: readonly string[]): string {
  const base = path.basename(command);
  const combined = sanitizedArgs.length > 0 ? `${base} ${sanitizedArgs.join(' ')}` : base;
  return combined.length > MAX_LABEL_LENGTH
    ? `${combined.slice(0, MAX_LABEL_LENGTH - 1)}…`
    : combined;
}

function normalizeLabel(
  rawLabel: unknown,
  command: string,
  sanitizedArgs: readonly string[],
  knownSecrets?: readonly string[],
): string {
  if (typeof rawLabel === 'string' && rawLabel.trim().length > 0) {
    const clean = sanitizeJobOutputChunk(rawLabel.trim().replace(/[\r\n\t]+/g, ' '), knownSecrets);
    return clean.length > MAX_LABEL_LENGTH
      ? `${clean.slice(0, MAX_LABEL_LENGTH - 1)}…`
      : clean;
  }
  return formatDefaultLabel(command, sanitizedArgs);
}

function streamStillOpen(stream: JobChildStreamLike | null): boolean {
  if (!stream) return false;
  if (stream.readableEnded === true) return false;
  if (stream.readable === false) return false;
  return true;
}

export class LocalJobRegistry {
  private readonly spawnFn: SpawnJobFn;
  private readonly killProcessGroupFn: KillProcessGroupFn;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => number;
  private readonly maxConcurrentPerSession: number;
  private readonly maxTotalPerSession: number;
  private readonly maxOutputBytes: number;
  private readonly stopGraceMs: number;
  private readonly knownSecrets: readonly string[];

  private readonly jobs = new Map<string, JobEntry>();
  private readonly sessionJobIds = new Map<string, string[]>();
  private readonly activeCountListeners = new Set<(count: number) => void>();
  private readonly jobChangedListeners = new Set<(snapshot: LocalJobSnapshot) => void>();
  private activeTotal = 0;

  constructor(options: LocalJobRegistryOptions = {}) {
    this.spawnFn = options.spawnFn ?? defaultSpawnJob;
    this.killProcessGroupFn = options.killProcessGroupFn ?? signalJobProcessTree;
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? (() => Date.now());
    this.maxConcurrentPerSession =
      typeof options.maxConcurrentPerSession === 'number' &&
      Number.isFinite(options.maxConcurrentPerSession) &&
      options.maxConcurrentPerSession >= 1
        ? Math.trunc(options.maxConcurrentPerSession)
        : MAX_CONCURRENT_JOBS_PER_SESSION;
    this.maxTotalPerSession =
      typeof options.maxTotalPerSession === 'number' &&
      Number.isFinite(options.maxTotalPerSession) &&
      options.maxTotalPerSession >= this.maxConcurrentPerSession
        ? Math.trunc(options.maxTotalPerSession)
        : Math.max(MAX_TOTAL_JOBS_PER_SESSION, this.maxConcurrentPerSession);
    this.maxOutputBytes =
      typeof options.maxOutputBytes === 'number' &&
      Number.isFinite(options.maxOutputBytes) &&
      options.maxOutputBytes >= 16
        ? Math.trunc(options.maxOutputBytes)
        : MAX_OUTPUT_BUFFER_BYTES;
    this.stopGraceMs =
      typeof options.stopGraceMs === 'number' &&
      Number.isFinite(options.stopGraceMs) &&
      options.stopGraceMs >= 0
        ? Math.trunc(options.stopGraceMs)
        : DEFAULT_STOP_GRACE_MS;
    this.knownSecrets = options.knownSecrets ? [...options.knownSecrets] : [];

    if (typeof options.onActiveCountChanged === 'function') {
      this.activeCountListeners.add(options.onActiveCountChanged);
    }
    if (typeof options.onJobChanged === 'function') {
      this.jobChangedListeners.add(options.onJobChanged);
    }
  }

  /**
   * Registers a callback invoked whenever the global active (running) job count
   * changes. Designed for direct wiring to `QuitGuard` and `PowerHoldManager`.
   */
  onActiveCountChanged(listener: (count: number) => void): () => void {
    if (typeof listener !== 'function') return () => undefined;
    this.activeCountListeners.add(listener);
    return () => {
      this.activeCountListeners.delete(listener);
    };
  }

  /** Registers a listener invoked on job start, exit, error, or stop transitions. */
  onJobChanged(listener: (snapshot: LocalJobSnapshot) => void): () => void {
    if (typeof listener !== 'function') return () => undefined;
    this.jobChangedListeners.add(listener);
    return () => {
      this.jobChangedListeners.delete(listener);
    };
  }

  /** Returns active running job count globally, or for a single `sessionId`. */
  getActiveJobCount(sessionId?: string): number {
    if (sessionId === undefined) return this.activeTotal;
    const cleanId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!cleanId) return 0;
    const ids = this.sessionJobIds.get(cleanId);
    if (!ids) return 0;
    let count = 0;
    for (const id of ids) {
      const entry = this.jobs.get(id);
      if (entry && entry.status === 'running') count += 1;
    }
    return count;
  }

  /**
   * Starts a detachable background job bound to `sessionId` inside
   * `workspaceRoot`. Enforces per-session concurrency cap (`4`) and strict
   * workspace containment on `cwd`.
   */
  startJob(input: StartLocalJobInput): LocalJobSnapshot {
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
    if (!sessionId || sessionId.length > 128) {
      throw new LocalJobRegistryError('INVALID_INPUT', 'sessionId must be a non-empty string');
    }

    const { command, args } = validateCommandAndArgs(input.command, input.args);
    const resolved = resolveContainedJobCwd(input.workspaceRoot, input.cwd, this.platform);

    const activeForSession = this.getActiveJobCount(sessionId);
    if (activeForSession >= this.maxConcurrentPerSession) {
      throw new LocalJobRegistryError(
        'CONCURRENCY_LIMIT_EXCEEDED',
        `Session already has ${activeForSession} running background jobs (max ${this.maxConcurrentPerSession})`,
      );
    }

    const spawnOptions: SpawnOptions = {
      cwd: resolved.cwd,
      env: buildSafeJobEnv(input.env, process.env, this.platform),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
      // Detached process group on POSIX so `kill(-pid)` reaps grandchildren cleanly.
      detached: this.platform !== 'win32',
    };

    let child: JobChildProcessLike;
    try {
      child = this.spawnFn(command, args, spawnOptions);
    } catch (err: unknown) {
      const detail = sanitizeJobOutputChunk(
        err instanceof Error ? err.message : String(err),
        this.knownSecrets,
      );
      throw new LocalJobRegistryError('SPAWN_FAILED', `Failed to spawn job: ${detail}`);
    }

    const jobId = `job_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const startedAt = this.now();
    const sanitizedArgs = args.map((arg) => sanitizeJobOutputChunk(arg, this.knownSecrets));
    const label = normalizeLabel(input.label, command, sanitizedArgs, this.knownSecrets);
    const pid = typeof child.pid === 'number' && Number.isInteger(child.pid) && child.pid > 0
      ? child.pid
      : null;

    const entry: JobEntry = {
      jobId,
      sessionId,
      label,
      command: sanitizeJobOutputChunk(command, this.knownSecrets),
      sanitizedArgs,
      cwdRelative: resolved.cwdRelative,
      child,
      status: 'running',
      pid,
      startedAt,
      endedAt: null,
      exitCode: null,
      signal: null,
      errorMessage: null,
      buffer: new BoundedOutputRingBuffer(this.maxOutputBytes),
      stopRequested: false,
      killTimer: null,
      countedActive: true,
    };

    this.jobs.set(jobId, entry);
    const list = this.sessionJobIds.get(sessionId) ?? [];
    list.push(jobId);
    this.sessionJobIds.set(sessionId, list);
    this.evictOldTerminalJobs(sessionId);

    this.adjustActiveCount(1);
    this.attachChildListeners(entry);

    const snapshot = this.toSnapshot(entry);
    this.emitJobChanged(snapshot);
    return snapshot;
  }

  getJobStatus(jobId: string): LocalJobSnapshot | null {
    const cleanId = typeof jobId === 'string' ? jobId.trim() : '';
    if (!cleanId) return null;
    const entry = this.jobs.get(cleanId);
    return entry ? this.toSnapshot(entry) : null;
  }

  /**
   * Lists jobs for a session (or all sessions if omitted), sorted with running
   * jobs first and newest jobs first within each group.
   */
  listJobs(sessionId?: string): LocalJobSnapshot[] {
    const entries: JobEntry[] = [];
    if (sessionId !== undefined) {
      const cleanId = typeof sessionId === 'string' ? sessionId.trim() : '';
      const ids = cleanId ? this.sessionJobIds.get(cleanId) : undefined;
      if (ids) {
        for (const id of ids) {
          const entry = this.jobs.get(id);
          if (entry) entries.push(entry);
        }
      }
    } else {
      for (const entry of this.jobs.values()) {
        entries.push(entry);
      }
    }

    entries.sort((a, b) => {
      const aRunning = a.status === 'running' ? 0 : 1;
      const bRunning = b.status === 'running' ? 0 : 1;
      if (aRunning !== bRunning) return aRunning - bRunning;
      return b.startedAt - a.startedAt;
    });

    return entries.map((entry) => this.toSnapshot(entry));
  }

  /**
   * Cursor-based incremental read of a job's secret-redacted output buffer.
   * Pass `result.nextCursor` into the subsequent call to stream new output only.
   */
  readJobOutput(
    jobId: string,
    cursor = 0,
    maxBytes: number = DEFAULT_READ_CHUNK_BYTES,
  ): LocalJobReadOutputResult {
    const cleanId = typeof jobId === 'string' ? jobId.trim() : '';
    const entry = cleanId ? this.jobs.get(cleanId) : undefined;
    if (!entry) {
      throw new LocalJobRegistryError('JOB_NOT_FOUND', `Background job not found: ${cleanId}`);
    }

    const clampedMax =
      typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0
        ? Math.min(MAX_READ_CHUNK_BYTES, Math.trunc(maxBytes))
        : DEFAULT_READ_CHUNK_BYTES;

    const slice = entry.buffer.read(cursor, clampedMax);
    // Defense-in-depth redaction catches any secret split across two stdout chunks.
    const safeChunk = sanitizeJobOutputChunk(slice.text, this.knownSecrets);
    const eof = entry.status !== 'running' && !slice.hasMore;

    return {
      jobId: entry.jobId,
      sessionId: entry.sessionId,
      status: entry.status,
      chunk: safeChunk,
      fromCursor: slice.fromCursor,
      nextCursor: slice.nextCursor,
      earliestCursor: slice.earliestCursor,
      totalBytes: slice.totalBytes,
      droppedBeforeCursor: slice.droppedBeforeCursor,
      hasMore: slice.hasMore,
      eof,
    };
  }

  /** Convenience alias matching `readOutput(jobId, cursor)` callers. */
  readOutput(
    jobId: string,
    cursor = 0,
    maxBytes: number = DEFAULT_READ_CHUNK_BYTES,
  ): LocalJobReadOutputResult {
    return this.readJobOutput(jobId, cursor, maxBytes);
  }

  /**
   * Cleanly terminates a running job's process group (`SIGTERM` with fallback
   * `SIGKILL` escalation after `graceMs`, or immediate `SIGKILL` when `force: true`).
   */
  stopJob(jobId: string, opts: StopLocalJobOptions = {}): StopLocalJobResult {
    const cleanId = typeof jobId === 'string' ? jobId.trim() : '';
    const entry = cleanId ? this.jobs.get(cleanId) : undefined;
    if (!entry) {
      throw new LocalJobRegistryError('JOB_NOT_FOUND', `Background job not found: ${cleanId}`);
    }

    if (entry.status !== 'running') {
      return {
        jobId: entry.jobId,
        stopped: false,
        alreadyTerminal: true,
        signalSent: null,
        status: entry.status,
      };
    }

    const force = opts.force === true;
    const graceMs =
      typeof opts.graceMs === 'number' && Number.isFinite(opts.graceMs) && opts.graceMs >= 0
        ? Math.trunc(opts.graceMs)
        : this.stopGraceMs;

    const signalSent: 'SIGTERM' | 'SIGKILL' = force ? 'SIGKILL' : 'SIGTERM';
    entry.stopRequested = true;
    entry.status = 'stopped';
    entry.signal = signalSent;
    entry.endedAt = this.now();
    this.releaseActiveSlot(entry);
    this.clearKillTimer(entry);

    this.killProcessGroupFn(entry.child, signalSent, this.platform);

    if (!force && graceMs > 0) {
      const timer = setTimeout(() => {
        entry.killTimer = null;
        if (entry.child.exitCode === null && entry.child.signalCode === null) {
          this.killProcessGroupFn(entry.child, 'SIGKILL', this.platform);
        }
      }, graceMs);
      timer.unref?.();
      entry.killTimer = timer;
    }

    this.emitJobChanged(this.toSnapshot(entry));
    return {
      jobId: entry.jobId,
      stopped: true,
      alreadyTerminal: false,
      signalSent,
      status: entry.status,
    };
  }

  /**
   * Terminates all running jobs for `sessionId` and removes the session's job
   * records from memory (for session deletion / teardown).
   */
  disposeSession(
    sessionId: string,
    opts: { force?: boolean } = {},
  ): DisposeSessionResult {
    const cleanId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!cleanId) {
      return { sessionId: '', stoppedCount: 0, removedCount: 0 };
    }

    const ids = this.sessionJobIds.get(cleanId);
    if (!ids || ids.length === 0) {
      this.sessionJobIds.delete(cleanId);
      return { sessionId: cleanId, stoppedCount: 0, removedCount: 0 };
    }

    let stoppedCount = 0;
    const force = opts.force === true;
    for (const id of [...ids]) {
      const entry = this.jobs.get(id);
      if (!entry) continue;
      if (entry.status === 'running') {
        const res = this.stopJob(id, { force });
        if (res.stopped) stoppedCount += 1;
      } else {
        this.clearKillTimer(entry);
      }
      this.jobs.delete(id);
    }

    const removedCount = ids.length;
    this.sessionJobIds.delete(cleanId);
    return { sessionId: cleanId, stoppedCount, removedCount };
  }

  /**
   * Synchronously force-terminates all running job process groups across every
   * session (designed for Electron `before-quit` and test teardown).
   */
  disposeAll(): DisposeAllResult {
    let stoppedCount = 0;
    for (const entry of [...this.jobs.values()]) {
      this.clearKillTimer(entry);
      if (entry.status === 'running') {
        const res = this.stopJob(entry.jobId, { force: true });
        if (res.stopped) stoppedCount += 1;
      }
    }
    return { stoppedCount };
  }

  // ── Internal Lifecycle Helpers ─────────────────────────────────────────────

  private attachChildListeners(entry: JobEntry): void {
    const { child } = entry;

    const appendStreamChunk = (chunk: Buffer | string): void => {
      const raw = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (!raw) return;
      const clean = sanitizeJobOutputChunk(raw, this.knownSecrets);
      entry.buffer.append(clean);
    };

    if (child.stdout) {
      child.stdout.on('data', appendStreamChunk);
      child.stdout.on('error', () => {
        /* ignore broken pipe errors on job exit */
      });
    }
    if (child.stderr) {
      child.stderr.on('data', appendStreamChunk);
      child.stderr.on('error', () => {
        /* ignore broken pipe errors on job exit */
      });
    }

    let exitObserved: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let finalized = false;

    const finalize = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (finalized) return;
      finalized = true;
      this.clearKillTimer(entry);

      if (entry.exitCode === null && typeof code === 'number') {
        entry.exitCode = code;
      }
      if (signal && (!entry.signal || !entry.stopRequested)) {
        entry.signal = signal;
      }

      if (entry.status === 'running') {
        entry.endedAt = this.now();
        if (entry.stopRequested) {
          entry.status = 'stopped';
        } else if (code === 0 && !signal) {
          entry.status = 'completed';
        } else {
          entry.status = 'failed';
        }
        this.releaseActiveSlot(entry);
        this.emitJobChanged(this.toSnapshot(entry));
      } else {
        // Already marked stopped via stopJob; emit updated exitCode/signal snapshot if still tracked.
        if (this.jobs.has(entry.jobId)) {
          this.emitJobChanged(this.toSnapshot(entry));
        }
      }
    };

    child.once('exit', (code, signal) => {
      exitObserved = { code, signal };
      this.clearKillTimer(entry);
      if (!streamStillOpen(child.stdout) && !streamStillOpen(child.stderr)) {
        finalize(code, signal);
      }
    });

    child.once('close', (code, signal) => {
      const finalCode = code !== null ? code : (exitObserved?.code ?? null);
      const finalSignal = signal ?? exitObserved?.signal ?? null;
      finalize(finalCode, finalSignal);
    });

    child.once('error', (err: Error) => {
      this.clearKillTimer(entry);
      const cleanMessage = sanitizeJobOutputChunk(
        err instanceof Error ? err.message : String(err),
        this.knownSecrets,
      ).slice(0, 400);
      entry.errorMessage = cleanMessage;
      entry.buffer.append(`[job error: ${cleanMessage}]\n`);
      if (entry.status === 'running') {
        entry.endedAt = this.now();
        entry.status = entry.stopRequested ? 'stopped' : 'failed';
        this.releaseActiveSlot(entry);
        this.emitJobChanged(this.toSnapshot(entry));
      }
      finalized = true;
    });
  }

  private clearKillTimer(entry: JobEntry): void {
    if (entry.killTimer !== null) {
      clearTimeout(entry.killTimer);
      entry.killTimer = null;
    }
  }

  private releaseActiveSlot(entry: JobEntry): void {
    if (!entry.countedActive) return;
    entry.countedActive = false;
    this.adjustActiveCount(-1);
  }

  private adjustActiveCount(delta: number): void {
    const next = Math.max(0, this.activeTotal + delta);
    if (next === this.activeTotal) return;
    this.activeTotal = next;
    for (const listener of [...this.activeCountListeners]) {
      try {
        listener(next);
      } catch {
        /* isolate subscriber exceptions */
      }
    }
  }

  private emitJobChanged(snapshot: LocalJobSnapshot): void {
    for (const listener of [...this.jobChangedListeners]) {
      try {
        listener(snapshot);
      } catch {
        /* isolate subscriber exceptions */
      }
    }
  }

  private evictOldTerminalJobs(sessionId: string): void {
    const ids = this.sessionJobIds.get(sessionId);
    if (!ids || ids.length <= this.maxTotalPerSession) return;

    while (ids.length > this.maxTotalPerSession) {
      const evictIdx = ids.findIndex((id) => {
        const entry = this.jobs.get(id);
        return !entry || entry.status !== 'running';
      });
      if (evictIdx < 0) break;
      const [removedId] = ids.splice(evictIdx, 1);
      const removed = this.jobs.get(removedId);
      if (removed) {
        this.clearKillTimer(removed);
        this.jobs.delete(removedId);
      }
    }
  }

  private toSnapshot(entry: JobEntry): LocalJobSnapshot {
    const nowMs = this.now();
    const endReference = entry.endedAt ?? nowMs;
    return {
      jobId: entry.jobId,
      sessionId: entry.sessionId,
      label: entry.label,
      command: entry.command,
      args: [...entry.sanitizedArgs],
      cwdRelative: entry.cwdRelative,
      status: entry.status,
      pid: entry.pid,
      startedAt: entry.startedAt,
      startedAtIso: new Date(entry.startedAt).toISOString(),
      endedAt: entry.endedAt,
      endedAtIso: entry.endedAt !== null ? new Date(entry.endedAt).toISOString() : null,
      elapsedMs: Math.max(0, endReference - entry.startedAt),
      exitCode: entry.exitCode,
      signal: entry.signal,
      errorMessage: entry.errorMessage,
      outputTotalBytes: entry.buffer.totalBytes,
      outputStartCursor: entry.buffer.earliestCursor,
      outputTruncated: entry.buffer.truncated,
    };
  }
}

// ── Lazy Default Singleton ───────────────────────────────────────────────────

let defaultRegistry: LocalJobRegistry | null = null;

/**
 * Returns the lazily instantiated process-wide `LocalJobRegistry` singleton.
 * Safe to import in selftests without triggering side effects.
 */
export function getDefaultLocalJobRegistry(): LocalJobRegistry {
  if (!defaultRegistry) {
    defaultRegistry = new LocalJobRegistry();
  }
  return defaultRegistry;
}
