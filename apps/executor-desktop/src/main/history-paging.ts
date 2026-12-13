import * as fs from 'fs';
import * as path from 'path';
import { checkPathWithinDomains, isValidExecutionId } from './path-domain';

/**
 * R396 · DL-08/09/22 历史数据生命周期的唯一读盘/清理实现。
 *
 * 纯 Node 模块（不 import electron），由 ipc-handlers.ts 的 history:get /
 * history:clear 两个 handler 直接调用，并由 meta-files.selftest.ts 驱动真分支。
 * handler 自身只负责取 workDir 与确认，所有游标/损坏行/删除白名单都在这里，
 * 避免 ipc-handlers.ts（体量已满）继续增长。
 *
 * 游标契约：
 *  · `before` 为 number ⇒ 只取 startTime 严格小于该值的记录；
 *  · `before` 为 string ⇒ `JSON.stringify([startTime, executionId])`，
 *    startTime 相同则取 executionId 字典序更小的记录（与排序方向一致），
 *    数字字符串按 number 处理（兼容调用方只传时间的旧习惯）；
 *  · `limit` 默认 500、上限 1000；`nextBefore` 是下一页的 `before`。
 *
 * 损坏/字段不全的 meta 不再静默丢弃：以文件名补 executionId、以 stat.mtime
 * 补 startTime，生成 status='error' 的错误行 + readErrors 明细，UI 不再出现
 * 空白行，也不会把坏文件当成「没有历史」。
 */

export const HISTORY_READ_ERROR_TEXT = '该执行记录损坏';
export const HISTORY_INCOMPLETE_TEXT = '该执行记录字段不完整';
export const DEFAULT_HISTORY_LIMIT = 500;
export const MAX_HISTORY_LIMIT = 1000;

export interface HistoryPageOptions {
  before?: number | string;
  limit?: number;
}

export interface HistoryReadError {
  file: string;
  executionId: string;
  reason: 'corrupt' | 'incomplete';
}

export interface HistoryPageResult<T = Record<string, unknown>> {
  records: T[];
  readErrors: HistoryReadError[];
  /** null = 已到最后一页；否则原样回传下一页的 before。 */
  nextBefore: string | null;
  hasMore: boolean;
  /** 游标过滤后的总条数（含错误行），供 UI 核对「全部可达」。 */
  total: number;
}

export interface HistoryClearResult {
  ok: boolean;
  deleted: { meta: number; logs: number; artifacts: number };
  /** 命中 meta 记录但落在白名单外的路径（不删，如实回传）。 */
  skipped: string[];
  errors: string[];
}

interface HistoryEntry {
  file: string;
  record: Record<string, unknown>;
  readError?: HistoryReadError;
}

interface BeforeCursor {
  startTime: number;
  executionId?: string;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nonEmptyString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

function startOfEntry(entry: HistoryEntry): number {
  return finiteNumber(entry.record.startTime, 0);
}

function idOfEntry(entry: HistoryEntry): string {
  return nonEmptyString(entry.record.executionId, '');
}

/** 与 renderer/pages/history/history-cursor.ts 的 oldestHistoryCursor 同口径。 */
export function historyCursor(record: { executionId: string; startTime?: number }): string {
  return JSON.stringify([
    finiteNumber(record.startTime, 0),
    nonEmptyString(record.executionId, ''),
  ]);
}

function parseBefore(raw: number | string | undefined): BeforeCursor | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { startTime: raw } : null;
  }
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  if (raw.trim().startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length === 2) {
        const time = Number(parsed[0]);
        const id = typeof parsed[1] === 'string' ? parsed[1] : '';
        if (Number.isFinite(time) && id !== '') return { startTime: time, executionId: id };
      }
    } catch {
      return null;
    }
    return null;
  }
  const numeric = Number(raw);
  return Number.isFinite(numeric) ? { startTime: numeric } : null;
}

function normalizeLimit(limit: unknown): number {
  const value = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : DEFAULT_HISTORY_LIMIT;
  return Math.min(MAX_HISTORY_LIMIT, Math.max(1, value));
}

function isBeforeCursor(entry: HistoryEntry, cursor: BeforeCursor): boolean {
  const time = startOfEntry(entry);
  if (time !== cursor.startTime) return time < cursor.startTime;
  if (!cursor.executionId) return false;
  // 排序是 startTime / executionId 双倒序：同时间内字典序更小者才是「更早」。
  return idOfEntry(entry) < cursor.executionId;
}

function compareEntries(a: HistoryEntry, b: HistoryEntry): number {
  const byTime = startOfEntry(b) - startOfEntry(a);
  if (byTime !== 0) return byTime;
  const aId = idOfEntry(a);
  const bId = idOfEntry(b);
  return aId < bId ? 1 : aId > bId ? -1 : 0;
}

function normalizeEntry(raw: unknown, file: string, mtime: number, corrupt: boolean): HistoryEntry {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : null;
  const fromFile = path.basename(file, '.json');
  const executionId = nonEmptyString(obj?.executionId, fromFile);
  const incomplete = corrupt || obj === null
    || typeof obj.executionId !== 'string' || obj.executionId.trim() === ''
    || typeof obj.taskName !== 'string' || obj.taskName.trim() === ''
    || typeof obj.startTime !== 'number' || !Number.isFinite(obj.startTime)
    || typeof obj.status !== 'string' || obj.status.trim() === '';
  const errorMessage = corrupt
    ? HISTORY_READ_ERROR_TEXT
    : incomplete
      ? HISTORY_INCOMPLETE_TEXT
      : nonEmptyString(obj?.errorMessage, '');
  const artifacts = Array.isArray(obj?.artifactPaths)
    ? obj.artifactPaths.filter((item): item is string => typeof item === 'string' && item !== '')
    : [];
  const record: Record<string, unknown> = {
    ...(obj ?? {}),
    executionId,
    taskId: nonEmptyString(obj?.taskId, executionId),
    taskName: nonEmptyString(obj?.taskName, executionId),
    startTime: finiteNumber(obj?.startTime, finiteNumber(mtime, 0)),
    status: incomplete ? 'error' : nonEmptyString(obj?.status, 'error'),
    artifactPaths: artifacts,
  };
  if (errorMessage) record.errorMessage = errorMessage;
  if (incomplete) record.readError = true;
  const readError: HistoryReadError | undefined = incomplete
    ? { file, executionId, reason: corrupt ? 'corrupt' : 'incomplete' }
    : undefined;
  return readError ? { file, record, readError } : { file, record };
}

/** 读全量 meta（含坏文件），供分页与清理共用；单文件异常不击穿整批。 */
export async function readHistoryEntries(metaDir: string): Promise<HistoryEntry[]> {
  let names: string[];
  try {
    names = (await fs.promises.readdir(metaDir)).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }
  const entries = await Promise.all(names.map(async (file) => {
    const target = path.join(metaDir, file);
    const stat = await fs.promises.stat(target).catch(() => null);
    const mtime = stat ? stat.mtimeMs : 0;
    let raw: unknown;
    let corrupt = false;
    try {
      raw = JSON.parse(await fs.promises.readFile(target, 'utf-8')) as unknown;
    } catch {
      corrupt = true;
      raw = null;
    }
    return normalizeEntry(raw, file, mtime, corrupt);
  }));
  return entries.sort(compareEntries);
}

async function buildPage(
  metaDir: string,
  options: HistoryPageOptions,
): Promise<HistoryPageResult> {
  const all = await readHistoryEntries(metaDir);
  const cursor = parseBefore(options.before);
  const eligible = cursor ? all.filter((entry) => isBeforeCursor(entry, cursor)) : all;
  const limit = normalizeLimit(options.limit);
  const page = eligible.slice(0, limit);
  const hasMore = eligible.length > limit;
  const last = page[page.length - 1];
  return {
    records: page.map((entry) => entry.record),
    readErrors: page.flatMap((entry) => entry.readError ? [entry.readError] : []),
    nextBefore: hasMore && last ? historyCursor(last.record as { executionId: string; startTime?: number }) : null,
    hasMore,
    total: eligible.length,
  };
}

export function emptyHistoryPage(): HistoryPageResult {
  return { records: [], readErrors: [], nextBefore: null, hasMore: false, total: 0 };
}

/** 旧调用方（StatusWindow / 首屏）仍拿数组，且仍只有默认 500 条。 */
export async function readHistoryPage(metaDir: string): Promise<Array<Record<string, unknown>>>;
/** 带 options 时返回游标分页信封。 */
export async function readHistoryPage(
  metaDir: string,
  options: HistoryPageOptions,
): Promise<HistoryPageResult>;
export async function readHistoryPage(
  metaDir: string,
  options?: HistoryPageOptions,
): Promise<Array<Record<string, unknown>> | HistoryPageResult> {
  const page = await buildPage(metaDir, options ?? {});
  return options ? page : page.records;
}

function isSafeDir(root: string): boolean {
  try {
    const stat = fs.lstatSync(root);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function existingTargets(candidates: string[], roots: string[]): Promise<string[]> {
  const targets: string[] = [];
  for (const candidate of candidates) {
    const stat = await fs.promises.stat(candidate).catch(() => null);
    if (!stat?.isFile()) continue;
    const check = checkPathWithinDomains(candidate, roots);
    if (check.ok && check.resolvedPath) targets.push(check.resolvedPath);
  }
  return Array.from(new Set(targets));
}

async function removeFiles(targets: string[]): Promise<{ count: number; errors: string[] }> {
  let count = 0;
  const errors: string[] = [];
  for (const target of targets) {
    try {
      await fs.promises.unlink(target);
      count += 1;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        errors.push(`${target}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return { count, errors };
}

/**
 * 清空历史：meta 全删；日志按 executionId 白名单删；产物只删 meta 中登记、
 * 且 realpath 落在 workDir/logs 或 workDir/artifacts 的文件。工作区文件不删。
 */
export async function clearHistoryArtifacts(metaDir: string, workDir: string): Promise<HistoryClearResult> {
  const entries = await readHistoryEntries(metaDir);
  const roots = [path.join(workDir, 'logs'), path.join(workDir, 'artifacts')].filter(isSafeDir);
  const logsBase = path.join(workDir, 'logs');
  let logNames: string[] = [];
  try {
    logNames = await fs.promises.readdir(logsBase);
  } catch {
    logNames = [];
  }
  const dateDirs = logNames.filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name));
  const logCandidates: string[] = [];
  const artifactCandidates: string[] = [];
  const skipped: string[] = [];
  for (const entry of entries) {
    const executionId = idOfEntry(entry);
    if (isValidExecutionId(executionId)) {
      for (const name of dateDirs) {
        logCandidates.push(path.join(logsBase, name, `${executionId}.log`));
      }
      logCandidates.push(path.join(logsBase, `${executionId}.log`));
    }
    const artifacts = Array.isArray(entry.record.artifactPaths) ? entry.record.artifactPaths : [];
    for (const artifact of artifacts) {
      if (typeof artifact !== 'string' || artifact === '') continue;
      if (!checkPathWithinDomains(artifact, roots).ok) skipped.push(artifact);
      artifactCandidates.push(artifact);
    }
  }
  const [metaResult, logResult, artifactResult] = await Promise.all([
    removeFiles(entries.map((entry) => path.join(metaDir, entry.file))),
    removeFiles(await existingTargets(logCandidates, roots)),
    removeFiles(await existingTargets(artifactCandidates, roots)),
  ]);
  return {
    ok: metaResult.errors.length === 0 && logResult.errors.length === 0 && artifactResult.errors.length === 0,
    deleted: { meta: metaResult.count, logs: logResult.count, artifacts: artifactResult.count },
    skipped,
    errors: [...metaResult.errors, ...logResult.errors, ...artifactResult.errors],
  };
}
