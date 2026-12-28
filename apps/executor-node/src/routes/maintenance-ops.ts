// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1114 > 900、runSafeWorkDirGc@L771 函数体 396 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Executor-Node Day-2 Maintenance Operations:
 *   - `GET  /api/config/effective` — explicit allowlisted, 100% secret-redacted
 *     effective runtime configuration with source provenance (`env | default | runtime_override`).
 *   - `POST /api/gc-workdir` — safe stale completed task workDir garbage collector
 *     (dryRun=true by default; refuses symlinks & path escapes; never touches active
 *     executions, running meta entries, protected infrastructure dirs, or recent entries).
 */
import { Router, Request, Response, NextFunction } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import {
  config,
  DEAD_LETTER_TTL_MAX_DAYS,
  EXECUTOR_VERSION,
  PROTOCOL_VERSION,
} from '../config';
import { logger } from '../logger';
import { verifyToken } from '../middleware/auth';
import { getCurrentAdminUrl } from '../admin-client';
import { normalizePathKeyForWin32 } from '../path-safety';
import {
  resolveMetricsAuthMode,
  type MetricsAuthMode,
} from './diagnostics-metrics';
import { listActiveExecutionIds } from './execute';

// ---------------------------------------------------------------------------
// Constants & Types
// ---------------------------------------------------------------------------

export type ConfigValueSource = 'env' | 'default' | 'runtime_override';

export interface EffectiveLogLimits {
  retentionDays: number;
  flushMaxRounds: number;
  flushTimeBudgetMs: number;
  flushShutdownTimeoutMs: number;
  maxPageLines: number;
  maxBufferedBytes: number;
}

export interface EffectiveConfigSources {
  workDir: ConfigValueSource;
  maxConcurrency: ConfigValueSource;
  timeoutCapMs: ConfigValueSource;
  taskSandbox: ConfigValueSource;
  pullMode: ConfigValueSource;
  metricsAuthMode: ConfigValueSource;
  logLimits: {
    retentionDays: ConfigValueSource;
    flushMaxRounds: ConfigValueSource;
    flushTimeBudgetMs: ConfigValueSource;
    flushShutdownTimeoutMs: ConfigValueSource;
  };
  adminApiOrigin: ConfigValueSource;
  hasExecutorToken: ConfigValueSource;
  hasAdminApiToken: ConfigValueSource;
}

export interface EffectiveConfigResponse {
  runtime: 'node';
  executorVersion: string;
  protocolVersion: number;
  workDir: string;
  maxConcurrency: number;
  timeoutCapMs: number;
  taskSandbox: string;
  pullMode: boolean;
  metricsAuthMode: MetricsAuthMode;
  logLimits: EffectiveLogLimits;
  hasExecutorToken: boolean;
  hasAdminApiToken: boolean;
  adminApiOrigin: string | null;
  sources: EffectiveConfigSources;
  timestamp: string;
}

export type GcSkippedReason =
  | 'symlink'
  | 'active'
  | 'path_escape'
  | 'max_delete_count'
  | 'delete_failed';

export interface GcCandidate {
  name: string;
  kind: 'directory' | 'file' | 'symlink' | 'other';
  bytes: number;
  mtimeIso: string | null;
  ageHours: number | null;
  metaStatus: string | null;
  activeSource?: 'live' | 'meta' | 'both';
  eligible: boolean;
  deleted: boolean;
  skippedReason: GcSkippedReason | null;
}

export interface GcWorkDirResult {
  workDir: string;
  dryRun: boolean;
  maxAgeHours: number;
  maxDeleteCount: number;
  cutoffIso: string;
  candidates: GcCandidate[];
  reclaimableBytes: number;
  reclaimedBytes: number;
  deletedCount: number;
  skippedActiveCount: number;
  skippedSymlinkCount: number;
  skippedProtectedCount: number;
  skippedTooNewCount: number;
  skippedPathEscapeCount: number;
  skippedErrorCount: number;
  truncated: boolean;
  timestamp: string;
}

export interface MaintenanceOpsDeps {
  authMiddleware?: (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => void | Promise<void>;
  getActiveExecutionIds?: () => Iterable<string>;
  getEnv?: () => NodeJS.ProcessEnv;
  now?: () => number;
  getCurrentAdminUrl?: () => string | undefined;
}

const DEFAULT_WORK_DIR = '/tmp/autocodeflow/tasks';
const DEFAULT_ADMIN_API_URL = 'http://admin-api:3105';
const DEFAULT_MAX_CONCURRENCY = 10;
const MAX_CONCURRENCY_UPPER = 10_000;
const DEFAULT_TASK_TIMEOUT_SECONDS = 300;
const DEFAULT_LOG_RETENTION_DAYS = 7;
const DEFAULT_LOG_FLUSH_MAX_ROUNDS = 8;
const DEFAULT_LOG_FLUSH_TIME_BUDGET_MS = 2_000;
const DEFAULT_LOG_FLUSH_SHUTDOWN_TIMEOUT_MS = 5_000;
const LOG_PAGE_MAX_LINES = 2_000;
const LOG_MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

const GC_DEFAULT_DRY_RUN = true;
const GC_DEFAULT_MAX_AGE_HOURS = 24;
const GC_MIN_AGE_HOURS = 1;
const GC_MAX_AGE_HOURS = 720;
const GC_DEFAULT_MAX_DELETE_COUNT = 100;
const GC_MIN_DELETE_COUNT = 1;
const GC_MAX_DELETE_COUNT = 500;
const GC_MAX_META_BYTES = 1_048_576;
const GC_MAX_WALK_DEPTH = 64;
const GC_MAX_WALK_ENTRIES = 50_000;

const ENV_BOOL_TRUE = new Set(['true', '1', 'yes', 'on', 't', 'y']);
const ENV_BOOL_FALSE = new Set(['false', '0', 'no', 'off', 'f', 'n']);

/**
 * Infrastructure subdirectories inside `workDir` that GC must NEVER delete.
 * Mirrors `PROTECTED_WORKDIR_NAMES` in `src/file-logger.ts`.
 */
export const PROTECTED_GC_ENTRY_NAMES = new Set<string>([
  'logs',
  'meta',
  'callbacks',
  '.git_cache',
  '.node_modules',
  '.pkg-updates',
  'apps',
  '.venvs',
  '.device-identity',
  '.pkg-cache',
  '.cache-locks',
  '.claim-ledger',
]);

/** Disallowed request-body keys that attempt to override the GC root path. */
const DISALLOWED_GC_PATH_OVERRIDE_KEYS = [
  'workDir',
  'WORK_DIR',
  'dir',
  'path',
  'subdir',
  'target',
  'targetDir',
  'root',
] as const;

// ---------------------------------------------------------------------------
// Secret-safe effective configuration builder
// ---------------------------------------------------------------------------

/**
 * Extract strict `scheme://host[:port]` origin from an HTTP(S) URL.
 *
 * Security invariant: NEVER returns userinfo (`user:pass@`), pathname, query
 * string, fragment, or raw unparseable strings (which might contain secrets).
 */
export function extractSafeOrigin(
  rawUrl: string | undefined | null,
): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function readCaseInsensitiveEnvWorkDir(env: NodeJS.ProcessEnv): string {
  if (env.WORK_DIR) return env.WORK_DIR;
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'work_dir');
  return (key && env[key]) || '';
}

function resolveIntSource(
  actual: number,
  envRaw: string | undefined,
  defaultValue: number,
  clamp: (v: number) => number,
): ConfigValueSource {
  const trimmed = (envRaw ?? '').trim();
  if (trimmed !== '') {
    const parsed = parseInt(trimmed, 10);
    if (Number.isFinite(parsed)) {
      return actual !== clamp(parsed) ? 'runtime_override' : 'env';
    }
  }
  return actual !== defaultValue ? 'runtime_override' : 'default';
}

export function buildEffectiveConfigSnapshot(options?: {
  env?: NodeJS.ProcessEnv;
  getCurrentAdminUrl?: () => string | undefined;
  now?: () => number;
}): EffectiveConfigResponse {
  const env = options?.env ?? process.env;
  const getAdminUrl = options?.getCurrentAdminUrl ?? getCurrentAdminUrl;
  const nowMs = (options?.now ?? Date.now)();

  // 1. workDir
  const envWorkDir = readCaseInsensitiveEnvWorkDir(env);
  const workDir = config.workDir;
  const expectedWorkDir = envWorkDir || DEFAULT_WORK_DIR;
  const workDirSource: ConfigValueSource =
    workDir !== expectedWorkDir
      ? 'runtime_override'
      : envWorkDir
        ? 'env'
        : 'default';

  // 2. maxConcurrency
  const maxConcurrency = config.maxConcurrentTasks;
  const maxConcurrencySource = resolveIntSource(
    maxConcurrency,
    env.MAX_CONCURRENT_TASKS,
    DEFAULT_MAX_CONCURRENCY,
    (v) => Math.min(Math.max(v, 1), MAX_CONCURRENCY_UPPER),
  );

  // 3. timeoutCapMs (derived from taskTimeoutSeconds)
  const taskTimeoutSeconds = config.taskTimeoutSeconds;
  const timeoutCapMs = taskTimeoutSeconds > 0 ? taskTimeoutSeconds * 1000 : 0;
  const timeoutCapSource = resolveIntSource(
    taskTimeoutSeconds,
    env.TASK_TIMEOUT_SECONDS,
    DEFAULT_TASK_TIMEOUT_SECONDS,
    (v) => v,
  );

  // 4. taskSandbox
  const envSandboxRaw = (env.TASK_SANDBOX ?? '').trim().toLowerCase();
  const effectiveSandboxRaw = (config.taskSandbox || '').trim().toLowerCase();
  const taskSandbox = effectiveSandboxRaw || 'none';
  const taskSandboxSource: ConfigValueSource =
    effectiveSandboxRaw !== envSandboxRaw
      ? 'runtime_override'
      : envSandboxRaw !== ''
        ? 'env'
        : 'default';

  // 5. pullMode
  const pullMode = Boolean(config.pullMode);
  const envPullRaw = (env.EXECUTOR_PULL_MODE ?? '').trim().toLowerCase();
  const hasEnvPull =
    ENV_BOOL_TRUE.has(envPullRaw) || ENV_BOOL_FALSE.has(envPullRaw);
  const expectedPull = hasEnvPull ? ENV_BOOL_TRUE.has(envPullRaw) : false;
  const pullModeSource: ConfigValueSource =
    pullMode !== expectedPull
      ? 'runtime_override'
      : hasEnvPull
        ? 'env'
        : 'default';

  // 6. metricsAuthMode
  const metricsAuthMode = resolveMetricsAuthMode(env);
  const metricsAuthModeSource: ConfigValueSource =
    (env.EXECUTOR_METRICS_AUTH ?? '').trim() !== '' ? 'env' : 'default';

  // 7. logLimits
  const logLimits: EffectiveLogLimits = {
    retentionDays: config.logRetentionDays,
    flushMaxRounds: config.logFlushMaxRounds,
    flushTimeBudgetMs: config.logFlushTimeBudgetMs,
    flushShutdownTimeoutMs: config.logFlushShutdownTimeoutMs,
    maxPageLines: LOG_PAGE_MAX_LINES,
    maxBufferedBytes: LOG_MAX_BUFFERED_BYTES,
  };
  const logLimitSources = {
    retentionDays: resolveIntSource(
      logLimits.retentionDays,
      env.LOG_RETENTION_DAYS,
      DEFAULT_LOG_RETENTION_DAYS,
      (v) => Math.min(Math.max(v, 1), DEAD_LETTER_TTL_MAX_DAYS),
    ),
    flushMaxRounds: resolveIntSource(
      logLimits.flushMaxRounds,
      env.LOG_FLUSH_MAX_ROUNDS,
      DEFAULT_LOG_FLUSH_MAX_ROUNDS,
      (v) => Math.min(Math.max(v, 1), 1_000),
    ),
    flushTimeBudgetMs: resolveIntSource(
      logLimits.flushTimeBudgetMs,
      env.LOG_FLUSH_TIME_BUDGET_MS,
      DEFAULT_LOG_FLUSH_TIME_BUDGET_MS,
      (v) => Math.min(Math.max(v, 50), 60_000),
    ),
    flushShutdownTimeoutMs: resolveIntSource(
      logLimits.flushShutdownTimeoutMs,
      env.LOG_FLUSH_SHUTDOWN_TIMEOUT_MS,
      DEFAULT_LOG_FLUSH_SHUTDOWN_TIMEOUT_MS,
      (v) => Math.min(Math.max(v, 100), 60_000),
    ),
  };

  // 8. adminApiOrigin (origin-only, NEVER path/query/userinfo/tokens)
  let currentActiveAdminUrl: string | undefined;
  try {
    currentActiveAdminUrl = getAdminUrl();
  } catch {
    currentActiveAdminUrl = undefined;
  }
  const configuredHaUrl = Array.isArray(config.adminApiUrls)
    ? config.adminApiUrls.find(
        (u) => typeof u === 'string' && u.trim().length > 0,
      )
    : undefined;
  const effectiveAdminUrlRaw =
    currentActiveAdminUrl ||
    configuredHaUrl ||
    config.adminApiUrlExternal ||
    config.adminApiUrlInternal ||
    config.adminApiUrl ||
    '';
  const adminApiOrigin = extractSafeOrigin(effectiveAdminUrlRaw);

  const envHaUrls = (env.ADMIN_API_URLS || '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  const envAdminUrlRaw =
    envHaUrls[0] ||
    (env.ADMIN_API_URL_EXTERNAL || '').trim() ||
    (env.ADMIN_API_URL_INTERNAL || '').trim() ||
    (env.ADMIN_API_URL || '').trim() ||
    '';
  const hasEnvAdminUrl = envAdminUrlRaw.length > 0;
  const expectedAdminOrigin = extractSafeOrigin(
    hasEnvAdminUrl ? envAdminUrlRaw : DEFAULT_ADMIN_API_URL,
  );
  const adminApiOriginSource: ConfigValueSource =
    adminApiOrigin !== expectedAdminOrigin
      ? 'runtime_override'
      : hasEnvAdminUrl
        ? 'env'
        : 'default';

  // 9. Secret presence flags (booleans ONLY — never echo token values)
  const hasEnvExecutorToken = Boolean(
    (env.EXECUTOR_SHARED_TOKEN || '').trim() ||
      (env.EXECUTOR_SECRET || '').trim(),
  );
  const hasRuntimeExecutorToken = Boolean((config.token || '').trim());
  const hasExecutorToken = hasEnvExecutorToken || hasRuntimeExecutorToken;
  const hasExecutorTokenSource: ConfigValueSource = hasEnvExecutorToken
    ? 'env'
    : hasRuntimeExecutorToken
      ? 'runtime_override'
      : 'default';

  const hasEnvAdminApiToken = Boolean(
    (env.ADMIN_API_TOKEN || '').trim() ||
      (env.EXECUTION_CALLBACK_SECRET || '').trim(),
  );
  const hasRuntimeAdminApiToken = Boolean(
    (config.executionCallbackSecret || '').trim() ||
      (config.executorTokenHash || '').trim(),
  );
  const hasAdminApiToken = hasEnvAdminApiToken || hasRuntimeAdminApiToken;
  const hasAdminApiTokenSource: ConfigValueSource = hasEnvAdminApiToken
    ? 'env'
    : hasRuntimeAdminApiToken
      ? 'runtime_override'
      : 'default';

  return {
    runtime: 'node',
    executorVersion: EXECUTOR_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    workDir,
    maxConcurrency,
    timeoutCapMs,
    taskSandbox,
    pullMode,
    metricsAuthMode,
    logLimits,
    hasExecutorToken,
    hasAdminApiToken,
    adminApiOrigin,
    sources: {
      workDir: workDirSource,
      maxConcurrency: maxConcurrencySource,
      timeoutCapMs: timeoutCapSource,
      taskSandbox: taskSandboxSource,
      pullMode: pullModeSource,
      metricsAuthMode: metricsAuthModeSource,
      logLimits: logLimitSources,
      adminApiOrigin: adminApiOriginSource,
      hasExecutorToken: hasExecutorTokenSource,
      hasAdminApiToken: hasAdminApiTokenSource,
    },
    timestamp: new Date(nowMs).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Safe stale workDir garbage collector helpers
// ---------------------------------------------------------------------------

function errnoCodeOf(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

function isCaseInsensitivePlatform(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin';
}

function isSafeEntrySegment(name: string): boolean {
  if (!name || name === '.' || name === '..') return false;
  if (/[\\/\0]/.test(name)) return false;
  return path.basename(name) === name;
}

function hasParentTraversalSegment(rawPath: string): boolean {
  return /(^|[\\/])\.\.([\\/]|$)/.test(rawPath);
}

function isDirectChildLexical(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  return (
    path.dirname(resolvedCandidate) === resolvedRoot &&
    resolvedCandidate !== resolvedRoot
  );
}

function isDirectChildReal(
  rootRealPath: string,
  candidatePath: string,
): boolean {
  try {
    const candidateReal = fs.realpathSync(candidatePath);
    return (
      path.dirname(candidateReal) === rootRealPath &&
      candidateReal !== rootRealPath
    );
  } catch {
    return false;
  }
}

interface SafeMetaContext {
  dirPath: string;
  realPath: string;
}

/**
 * Validate `<workDir>/meta` without following symlinks.
 * Returns null if `meta` does not exist, is a symlink, is not a directory,
 * or resolves outside `workDirRealPath`.
 */
function resolveSafeMetaDir(
  resolvedWorkDir: string,
  workDirRealPath: string,
): SafeMetaContext | null {
  const metaDir = path.join(resolvedWorkDir, 'meta');
  let st: fs.Stats;
  try {
    st = fs.lstatSync(metaDir);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    return null;
  }
  try {
    const realPath = fs.realpathSync(metaDir);
    if (path.dirname(realPath) !== workDirRealPath) {
      return null;
    }
    return { dirPath: metaDir, realPath };
  } catch {
    return null;
  }
}

/**
 * Read execution status from `<workDir>/meta/<executionId>.json` without
 * following symlinks. Returns `{ running, status }`.
 */
function readMetaStatusSafe(
  metaCtx: SafeMetaContext | null,
  entryName: string,
): { running: boolean; status: string | null } {
  if (!metaCtx || !isSafeEntrySegment(entryName)) {
    return { running: false, status: null };
  }
  const metaFile = path.join(metaCtx.dirPath, `${entryName}.json`);
  if (!isDirectChildLexical(metaCtx.dirPath, metaFile)) {
    return { running: false, status: null };
  }
  let st: fs.Stats;
  try {
    st = fs.lstatSync(metaFile);
  } catch {
    return { running: false, status: null };
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > GC_MAX_META_BYTES) {
    return { running: false, status: null };
  }
  if (!isDirectChildReal(metaCtx.realPath, metaFile)) {
    return { running: false, status: null };
  }
  try {
    const raw = fs.readFileSync(metaFile, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const status =
        typeof parsed.status === 'string'
          ? parsed.status.trim().toLowerCase()
          : null;
      return { running: status === 'running', status };
    }
  } catch {
    // Unparseable meta file — do not crash GC
  }
  return { running: false, status: null };
}

/**
 * Measure total byte size of a file or directory tree strictly via `lstatSync`
 * (NEVER follows symlinks; bounded depth and entry count).
 */
export function measureEntryBytesNoFollow(
  targetPath: string,
  topStat?: fs.Stats,
): number {
  let rootStat: fs.Stats;
  try {
    rootStat = topStat ?? fs.lstatSync(targetPath);
  } catch {
    return 0;
  }
  if (rootStat.isSymbolicLink()) {
    return 0;
  }
  if (!rootStat.isDirectory()) {
    return Number.isFinite(rootStat.size) && rootStat.size > 0
      ? rootStat.size
      : 0;
  }

  let totalBytes = 0;
  let visited = 0;
  const stack: Array<{ dir: string; depth: number }> = [
    { dir: targetPath, depth: 0 },
  ];

  while (stack.length > 0 && visited < GC_MAX_WALK_ENTRIES) {
    const current = stack.pop()!;
    let names: string[];
    try {
      names = fs.readdirSync(current.dir);
    } catch {
      continue;
    }
    for (const childName of names) {
      if (visited >= GC_MAX_WALK_ENTRIES) break;
      visited++;
      const childPath = path.join(current.dir, childName);
      let childStat: fs.Stats;
      try {
        childStat = fs.lstatSync(childPath);
      } catch {
        continue;
      }
      // Strictly never follow symlinks during size calculation.
      if (childStat.isSymbolicLink()) {
        continue;
      }
      if (childStat.isDirectory()) {
        if (current.depth < GC_MAX_WALK_DEPTH) {
          stack.push({ dir: childPath, depth: current.depth + 1 });
        }
      } else if (Number.isFinite(childStat.size) && childStat.size > 0) {
        totalBytes += childStat.size;
      }
    }
  }

  return totalBytes;
}

function unlinkWithReadOnlyFallback(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    const code = errnoCodeOf(err);
    if (code === 'ENOENT') return;
    if (code === 'EACCES' || code === 'EPERM') {
      try {
        fs.chmodSync(filePath, 0o600);
      } catch {
        /* best effort */
      }
      fs.unlinkSync(filePath);
      return;
    }
    throw err;
  }
}

/**
 * Safely delete a single top-level entry inside `workDir` WITHOUT EVER
 * following symlinks:
 *   - Top-level target must NOT be a symlink (refuses immediately if symlink).
 *   - Nested symlinks inside a task directory are unlinked as links only
 *     (`unlinkSync`) and NEVER traversed into.
 *   - Nested real directories are emptied bottom-up and removed with `rmdirSync`.
 */
function safeDeleteEntryNoFollow(
  entryPath: string,
  resolvedWorkDir: string,
  workDirRealPath: string,
): void {
  if (!isDirectChildLexical(resolvedWorkDir, entryPath)) {
    throw new Error(`Refusing to delete outside workDir: ${entryPath}`);
  }
  const topStat = fs.lstatSync(entryPath);
  if (topStat.isSymbolicLink()) {
    throw new Error(`Refusing to delete symlink entry: ${entryPath}`);
  }
  if (!isDirectChildReal(workDirRealPath, entryPath)) {
    throw new Error(`Refusing to delete path-escaping entry: ${entryPath}`);
  }

  if (!topStat.isDirectory()) {
    unlinkWithReadOnlyFallback(entryPath);
    return;
  }

  const removeDirRecursive = (dirPath: string, depth: number): void => {
    if (depth > GC_MAX_WALK_DEPTH) {
      throw new Error(`Directory nesting exceeded safety limit: ${dirPath}`);
    }
    const dirStat = fs.lstatSync(dirPath);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error(`Refusing to traverse non-directory/symlink: ${dirPath}`);
    }
    let names: string[];
    try {
      names = fs.readdirSync(dirPath);
    } catch (err) {
      if (errnoCodeOf(err) === 'ENOENT') return;
      throw err;
    }
    for (const childName of names) {
      const childPath = path.join(dirPath, childName);
      let childStat: fs.Stats;
      try {
        childStat = fs.lstatSync(childPath);
      } catch (err) {
        if (errnoCodeOf(err) === 'ENOENT') continue;
        throw err;
      }
      if (childStat.isSymbolicLink()) {
        // Remove the symlink itself without touching its target.
        fs.unlinkSync(childPath);
      } else if (childStat.isDirectory()) {
        removeDirRecursive(childPath, depth + 1);
      } else {
        unlinkWithReadOnlyFallback(childPath);
      }
    }
    try {
      fs.rmdirSync(dirPath);
    } catch (err) {
      if (errnoCodeOf(err) !== 'ENOENT') throw err;
    }
  };

  removeDirRecursive(entryPath, 0);
}

function buildActiveLookup(ids: Iterable<string>): {
  exact: Set<string>;
  normalized: Set<string>;
} {
  const exact = new Set<string>();
  const normalized = new Set<string>();
  const caseInsensitive = isCaseInsensitivePlatform();
  for (const raw of ids) {
    if (typeof raw !== 'string' || !raw) continue;
    exact.add(raw);
    if (caseInsensitive) {
      normalized.add(normalizePathKeyForWin32(raw));
    }
  }
  return { exact, normalized };
}

function isInActiveLookup(
  entryName: string,
  lookup: { exact: Set<string>; normalized: Set<string> },
): boolean {
  if (lookup.exact.has(entryName)) return true;
  if (
    isCaseInsensitivePlatform() &&
    lookup.normalized.has(normalizePathKeyForWin32(entryName))
  ) {
    return true;
  }
  return false;
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export interface RunGcWorkDirOptions {
  workDir: string;
  dryRun: boolean;
  maxAgeHours: number;
  maxDeleteCount: number;
  getActiveExecutionIds: () => Iterable<string>;
  nowMs: number;
}

export type RunGcWorkDirOutcome =
  | { ok: true; result: GcWorkDirResult }
  | { ok: false; status: 400 | 503; error: string };

export async function runSafeWorkDirGc(
  options: RunGcWorkDirOptions,
): Promise<RunGcWorkDirOutcome> {
  const {
    workDir: rawWorkDir,
    dryRun,
    maxAgeHours,
    maxDeleteCount,
    getActiveExecutionIds,
    nowMs,
  } = options;

  const trimmedWorkDir = (rawWorkDir ?? '').trim();
  if (
    !trimmedWorkDir ||
    trimmedWorkDir.includes('\0') ||
    hasParentTraversalSegment(trimmedWorkDir)
  ) {
    return {
      ok: false,
      status: 400,
      error: 'workDir 路径不安全（为空、含 NUL 字节或包含 ".." 穿越片段）',
    };
  }

  const resolvedWorkDir = path.resolve(trimmedWorkDir);
  if (path.parse(resolvedWorkDir).root === resolvedWorkDir) {
    return {
      ok: false,
      status: 400,
      error: '拒绝将文件系统根目录作为 workDir 执行清理',
    };
  }

  const cutoffMs = nowMs - maxAgeHours * 60 * 60 * 1000;
  const cutoffIso = new Date(cutoffMs).toISOString();
  const timestamp = new Date(nowMs).toISOString();

  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(resolvedWorkDir);
  } catch (err) {
    if (errnoCodeOf(err) === 'ENOENT') {
      return {
        ok: true,
        result: {
          workDir: resolvedWorkDir,
          dryRun,
          maxAgeHours,
          maxDeleteCount,
          cutoffIso,
          candidates: [],
          reclaimableBytes: 0,
          reclaimedBytes: 0,
          deletedCount: 0,
          skippedActiveCount: 0,
          skippedSymlinkCount: 0,
          skippedProtectedCount: 0,
          skippedTooNewCount: 0,
          skippedPathEscapeCount: 0,
          skippedErrorCount: 0,
          truncated: false,
          timestamp,
        },
      };
    }
    return {
      ok: false,
      status: 400,
      error: `无法访问 workDir：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (rootStat.isSymbolicLink()) {
    return {
      ok: false,
      status: 400,
      error: 'workDir 不能是符号链接（拒绝跟随符号链接执行清理）',
    };
  }
  if (!rootStat.isDirectory()) {
    return {
      ok: false,
      status: 400,
      error: 'workDir 不是目录',
    };
  }

  let workDirRealPath: string;
  try {
    workDirRealPath = fs.realpathSync(resolvedWorkDir);
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: `无法解析 workDir 真实路径：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Fail-closed: if we cannot read the live active execution set, refuse GC.
  let activeLookup: { exact: Set<string>; normalized: Set<string> };
  try {
    activeLookup = buildActiveLookup(getActiveExecutionIds());
  } catch {
    return {
      ok: false,
      status: 503,
      error: '无法获取活跃执行列表，拒绝执行工作目录清理（fail-safe）',
    };
  }

  const metaCtx = resolveSafeMetaDir(resolvedWorkDir, workDirRealPath);

  let topNames: string[];
  try {
    topNames = fs.readdirSync(resolvedWorkDir).sort();
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: `无法读取 workDir 目录内容：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const skippedCandidates: GcCandidate[] = [];
  const eligibleEntries: Array<{
    entryPath: string;
    mtimeMs: number;
    candidate: GcCandidate;
  }> = [];

  let skippedActiveCount = 0;
  let skippedSymlinkCount = 0;
  let skippedProtectedCount = 0;
  let skippedTooNewCount = 0;
  let skippedPathEscapeCount = 0;
  let skippedErrorCount = 0;

  for (const entryName of topNames) {
    // 1. Protect infrastructure directories (including `meta` root dir itself).
    if (PROTECTED_GC_ENTRY_NAMES.has(entryName)) {
      skippedProtectedCount++;
      continue;
    }

    // 2. Reject any suspicious entry names or lexical path escapes.
    if (!isSafeEntrySegment(entryName)) {
      skippedPathEscapeCount++;
      skippedCandidates.push({
        name: entryName,
        kind: 'other',
        bytes: 0,
        mtimeIso: null,
        ageHours: null,
        metaStatus: null,
        eligible: false,
        deleted: false,
        skippedReason: 'path_escape',
      });
      continue;
    }

    const entryPath = path.join(resolvedWorkDir, entryName);
    if (!isDirectChildLexical(resolvedWorkDir, entryPath)) {
      skippedPathEscapeCount++;
      skippedCandidates.push({
        name: entryName,
        kind: 'other',
        bytes: 0,
        mtimeIso: null,
        ageHours: null,
        metaStatus: null,
        eligible: false,
        deleted: false,
        skippedReason: 'path_escape',
      });
      continue;
    }

    // 3. Strictly inspect via lstatSync (NEVER follow symlinks).
    let entryStat: fs.Stats;
    try {
      entryStat = fs.lstatSync(entryPath);
    } catch (err) {
      if (errnoCodeOf(err) !== 'ENOENT') {
        skippedErrorCount++;
      }
      continue;
    }

    const mtimeMs = entryStat.mtimeMs;
    const mtimeIso = Number.isFinite(mtimeMs)
      ? new Date(mtimeMs).toISOString()
      : null;
    const ageHours = Number.isFinite(mtimeMs)
      ? Math.max(0, Math.round(((nowMs - mtimeMs) / 3_600_000) * 100) / 100)
      : null;

    if (entryStat.isSymbolicLink()) {
      skippedSymlinkCount++;
      skippedCandidates.push({
        name: entryName,
        kind: 'symlink',
        bytes: 0,
        mtimeIso,
        ageHours,
        metaStatus: null,
        eligible: false,
        deleted: false,
        skippedReason: 'symlink',
      });
      continue;
    }

    const kind: GcCandidate['kind'] = entryStat.isDirectory()
      ? 'directory'
      : entryStat.isFile()
        ? 'file'
        : 'other';

    // 4. Physical containment check (defense-in-depth against mount/link escapes).
    if (!isDirectChildReal(workDirRealPath, entryPath)) {
      skippedPathEscapeCount++;
      skippedCandidates.push({
        name: entryName,
        kind,
        bytes: 0,
        mtimeIso,
        ageHours,
        metaStatus: null,
        eligible: false,
        deleted: false,
        skippedReason: 'path_escape',
      });
      continue;
    }

    // 5. Active/running execution protection (live registry + meta status === 'running').
    const activeInLive = isInActiveLookup(entryName, activeLookup);
    const metaInfo = readMetaStatusSafe(metaCtx, entryName);
    if (activeInLive || metaInfo.running) {
      skippedActiveCount++;
      skippedCandidates.push({
        name: entryName,
        kind,
        bytes: 0,
        mtimeIso,
        ageHours,
        metaStatus: metaInfo.status,
        activeSource:
          activeInLive && metaInfo.running
            ? 'both'
            : activeInLive
              ? 'live'
              : 'meta',
        eligible: false,
        deleted: false,
        skippedReason: 'active',
      });
      continue;
    }

    // 6. Age threshold check: never delete entries younger than `maxAgeHours`.
    if (!Number.isFinite(mtimeMs) || mtimeMs >= cutoffMs) {
      skippedTooNewCount++;
      continue;
    }

    const bytes = measureEntryBytesNoFollow(entryPath, entryStat);
    eligibleEntries.push({
      entryPath,
      mtimeMs,
      candidate: {
        name: entryName,
        kind,
        bytes,
        mtimeIso,
        ageHours,
        metaStatus: metaInfo.status,
        eligible: true,
        deleted: false,
        skippedReason: null,
      },
    });
  }

  // Reclaim oldest stale workdirs first when bounded by `maxDeleteCount`.
  eligibleEntries.sort((a, b) => a.mtimeMs - b.mtimeMs);

  let reclaimableBytes = 0;
  let reclaimedBytes = 0;
  let deletedCount = 0;
  let truncated = false;

  const selected = eligibleEntries.slice(0, maxDeleteCount);
  const capped = eligibleEntries.slice(maxDeleteCount);
  if (capped.length > 0) {
    truncated = true;
    for (const item of capped) {
      item.candidate.skippedReason = 'max_delete_count';
    }
  }

  for (const item of selected) {
    reclaimableBytes += item.candidate.bytes;

    if (dryRun) {
      continue;
    }

    // TOCTOU re-check right before actual deletion: re-verify live active IDs,
    // meta status, non-symlink lstat, and physical containment.
    let liveNowLookup: { exact: Set<string>; normalized: Set<string> };
    try {
      liveNowLookup = buildActiveLookup(getActiveExecutionIds());
    } catch {
      skippedErrorCount++;
      item.candidate.skippedReason = 'delete_failed';
      continue;
    }

    const metaNow = readMetaStatusSafe(metaCtx, item.candidate.name);
    if (isInActiveLookup(item.candidate.name, liveNowLookup) || metaNow.running) {
      skippedActiveCount++;
      reclaimableBytes -= item.candidate.bytes;
      item.candidate.eligible = false;
      item.candidate.metaStatus = metaNow.status;
      item.candidate.skippedReason = 'active';
      continue;
    }

    let freshStat: fs.Stats;
    try {
      freshStat = fs.lstatSync(item.entryPath);
    } catch (err) {
      if (errnoCodeOf(err) === 'ENOENT') {
        continue;
      }
      skippedErrorCount++;
      item.candidate.skippedReason = 'delete_failed';
      continue;
    }
    if (freshStat.isSymbolicLink()) {
      skippedSymlinkCount++;
      reclaimableBytes -= item.candidate.bytes;
      item.candidate.kind = 'symlink';
      item.candidate.eligible = false;
      item.candidate.skippedReason = 'symlink';
      continue;
    }

    try {
      safeDeleteEntryNoFollow(item.entryPath, resolvedWorkDir, workDirRealPath);
      item.candidate.deleted = true;
      deletedCount++;
      reclaimedBytes += item.candidate.bytes;
    } catch (err) {
      skippedErrorCount++;
      item.candidate.skippedReason = 'delete_failed';
      logger.warn(
        `gc-workdir failed to delete ${item.candidate.name}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    await yieldTick();
  }

  const candidates: GcCandidate[] = [
    ...selected.map((e) => e.candidate),
    ...capped.map((e) => e.candidate),
    ...skippedCandidates,
  ];

  return {
    ok: true,
    result: {
      workDir: resolvedWorkDir,
      dryRun,
      maxAgeHours,
      maxDeleteCount,
      cutoffIso,
      candidates,
      reclaimableBytes,
      reclaimedBytes,
      deletedCount,
      skippedActiveCount,
      skippedSymlinkCount,
      skippedProtectedCount,
      skippedTooNewCount,
      skippedPathEscapeCount,
      skippedErrorCount,
      truncated,
      timestamp,
    },
  };
}

// ---------------------------------------------------------------------------
// Router factory & default instance
// ---------------------------------------------------------------------------

export function createMaintenanceOpsRouter(
  deps: MaintenanceOpsDeps = {},
): Router {
  const authMiddleware = deps.authMiddleware ?? verifyToken;
  const getActiveExecutionIds =
    deps.getActiveExecutionIds ?? listActiveExecutionIds;
  const getEnv = deps.getEnv ?? (() => process.env);
  const now = deps.now ?? Date.now;
  const getAdminUrl = deps.getCurrentAdminUrl ?? getCurrentAdminUrl;

  const maintenanceOpsRouter = Router();
  maintenanceOpsRouter.use(authMiddleware as any);

  let destructiveGcRunning = false;

  maintenanceOpsRouter.get('/config/effective', (_req: Request, res: Response) => {
    const snapshot = buildEffectiveConfigSnapshot({
      env: getEnv(),
      getCurrentAdminUrl: getAdminUrl,
      now,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(snapshot);
  });

  maintenanceOpsRouter.post('/gc-workdir', async (req: Request, res: Response) => {
    if (
      req.body !== undefined &&
      req.body !== null &&
      (typeof req.body !== 'object' || Array.isArray(req.body))
    ) {
      res.status(400).json({ error: '请求体必须为 JSON 对象' });
      return;
    }

    const rawBody =
      req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};

    for (const forbiddenKey of DISALLOWED_GC_PATH_OVERRIDE_KEYS) {
      if (rawBody[forbiddenKey] !== undefined) {
        res.status(400).json({
          error: `不允许通过参数 "${forbiddenKey}" 覆盖清理根目录，仅允许清理当前配置的 workDir`,
        });
        return;
      }
    }

    const { dryRun, maxAgeHours, maxDeleteCount } = rawBody;

    if (dryRun !== undefined && typeof dryRun !== 'boolean') {
      res.status(400).json({ error: 'dryRun 必须为布尔值' });
      return;
    }

    if (
      maxAgeHours !== undefined &&
      (typeof maxAgeHours !== 'number' ||
        !Number.isFinite(maxAgeHours) ||
        maxAgeHours < GC_MIN_AGE_HOURS ||
        maxAgeHours > GC_MAX_AGE_HOURS)
    ) {
      res.status(400).json({
        error: `maxAgeHours 必须在 ${GC_MIN_AGE_HOURS} 到 ${GC_MAX_AGE_HOURS} 之间（小时）`,
      });
      return;
    }

    if (
      maxDeleteCount !== undefined &&
      (typeof maxDeleteCount !== 'number' ||
        !Number.isInteger(maxDeleteCount) ||
        maxDeleteCount < GC_MIN_DELETE_COUNT ||
        maxDeleteCount > GC_MAX_DELETE_COUNT)
    ) {
      res.status(400).json({
        error: `maxDeleteCount 必须在 ${GC_MIN_DELETE_COUNT} 到 ${GC_MAX_DELETE_COUNT} 之间（整数）`,
      });
      return;
    }

    const effectiveDryRun = dryRun ?? GC_DEFAULT_DRY_RUN;
    const effectiveMaxAgeHours = maxAgeHours ?? GC_DEFAULT_MAX_AGE_HOURS;
    const effectiveMaxDeleteCount =
      maxDeleteCount ?? GC_DEFAULT_MAX_DELETE_COUNT;

    if (!effectiveDryRun) {
      if (destructiveGcRunning) {
        res.status(409).json({ error: '工作目录清理正在进行中，请稍后重试' });
        return;
      }
      destructiveGcRunning = true;
    }

    try {
      const outcome = await runSafeWorkDirGc({
        workDir: config.workDir,
        dryRun: effectiveDryRun,
        maxAgeHours: effectiveMaxAgeHours,
        maxDeleteCount: effectiveMaxDeleteCount,
        getActiveExecutionIds,
        nowMs: now(),
      });

      if (!outcome.ok) {
        res.status(outcome.status).json({ error: outcome.error });
        return;
      }

      if (!effectiveDryRun && outcome.result.deletedCount > 0) {
        logger.info(
          `gc-workdir removed ${outcome.result.deletedCount} stale entr(ies), reclaimed ${outcome.result.reclaimedBytes} bytes`,
        );
      }

      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(outcome.result);
    } finally {
      if (!effectiveDryRun) {
        destructiveGcRunning = false;
      }
    }
  });

  return maintenanceOpsRouter;
}

export const maintenanceOpsRouter = createMaintenanceOpsRouter();
