/** 任务历史 V2 的 IPC 形态归一与纯数据辅助。 */
import { historyV2T } from './history-texts';

export type UnknownRecord = Record<string, unknown>;
export type HistoryStatusFilter = 'all' | 'running' | 'success' | 'failed' | 'canceled' | 'error';

export interface HistoryV2Record {
  executionId: string;
  taskId: string;
  taskName: string;
  goal: string;
  status: Exclude<HistoryStatusFilter, 'all'>;
  startTime: number;
  endTime?: number;
  exitCode?: number;
  errorMessage?: string;
  workDir?: string;
  sessionId?: string;
  steps: UnknownRecord[];
  artifacts: string[];
}

export interface HistoryBridge {
  getHistory?: () => Promise<unknown>;
  getHistoryBefore?: (before: number | string) => Promise<unknown>;
  readLog?: (executionId: string, fromLine?: number) => Promise<unknown>;
  revealExecLog?: (executionId: string) => Promise<unknown>;
  onHistoryChanged?: (cb: () => void) => (() => void) | void;
  clearHistory?: () => Promise<unknown>;
  writeClipboardText?: (text: string) => Promise<unknown>;
}

export interface HistoryPageEnvelope {
  records: HistoryV2Record[];
  nextBefore: string | number | null;
  hasMore: boolean;
}

function recordOf(value: unknown): UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : {};
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function statusOf(value: unknown): HistoryV2Record['status'] {
  const raw = str(value).toLowerCase();
  return raw === 'success' || raw === 'failed' || raw === 'canceled' || raw === 'error' || raw === 'running'
    ? raw
    : 'error';
}

function stringsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').slice(0, 50);
}

function stepsOf(raw: UnknownRecord): UnknownRecord[] {
  const source = Array.isArray(raw.steps) ? raw.steps : Array.isArray(raw.timeline) ? raw.timeline : [];
  return source.slice(0, 100).map(recordOf);
}

export function normalizeRecord(value: unknown): HistoryV2Record | null {
  const raw = recordOf(value);
  const executionId = str(raw.executionId);
  if (!executionId) return null;
  const artifacts = stringsOf(raw.artifactPaths);
  const result: HistoryV2Record = {
    executionId,
    taskId: str(raw.taskId),
    taskName: str(raw.taskName) || str(raw.projectName) || executionId,
    goal: str(raw.goal) || str(raw.command) || str(raw.prompt),
    status: statusOf(raw.status),
    startTime: num(raw.startTime) ?? 0,
    steps: stepsOf(raw),
    artifacts,
  };
  const endTime = num(raw.endTime);
  if (endTime !== undefined) result.endTime = endTime;
  const exitCode = num(raw.exitCode);
  if (exitCode !== undefined) result.exitCode = exitCode;
  const errorMessage = str(raw.errorMessage);
  if (errorMessage) result.errorMessage = errorMessage;
  const workDir = str(raw.workDir);
  if (workDir) result.workDir = workDir;
  const sessionId = str(raw.sessionId) || str(raw.localSessionId);
  if (sessionId) result.sessionId = sessionId;
  return result;
}

export function normalizeHistoryPage(value: unknown): HistoryPageEnvelope {
  if (Array.isArray(value)) {
    const records = value.map(normalizeRecord).filter((r): r is HistoryV2Record => r !== null);
    const last = records[records.length - 1];
    return {
      records,
      nextBefore: last ? JSON.stringify([last.startTime, last.executionId]) : null,
      hasMore: false,
    };
  }
  const raw = recordOf(value);
  const source = Array.isArray(raw.records) ? raw.records : Array.isArray(raw.items) ? raw.items : [];
  const records = source.map(normalizeRecord).filter((r): r is HistoryV2Record => r !== null);
  const cursor = raw.nextBefore;
  return {
    records,
    nextBefore: typeof cursor === 'string' || typeof cursor === 'number' ? cursor : null,
    hasMore: raw.hasMore === true,
  };
}

export function logLinesOf(value: unknown): string[] {
  const raw = recordOf(value);
  const source = Array.isArray(raw) ? value : Array.isArray(raw.lines) ? raw.lines : [];
  return (source as unknown[]).filter((line): line is string => typeof line === 'string').slice(-500);
}

export function matchesRecord(record: HistoryV2Record, query: string, status: HistoryStatusFilter): boolean {
  if (status !== 'all' && record.status !== status) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [record.executionId, record.taskId, record.taskName, record.goal, record.errorMessage ?? '']
    .some((value) => value.toLowerCase().includes(q));
}

export function formatTime(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return historyV2T('historyV2.missing');
  try {
    return new Date(value).toLocaleString();
  } catch {
    return historyV2T('historyV2.missing');
  }
}

export function formatDuration(record: HistoryV2Record): string {
  const { startTime, endTime } = record;
  if (endTime === undefined || !Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime < startTime) {
    return historyV2T('historyV2.missing');
  }
  const ms = endTime - startTime;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;
  return `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m`;
}

export function statusText(status: HistoryV2Record['status']): string {
  return historyV2T(`historyV2.status.${status}` as Parameters<typeof historyV2T>[0]);
}

export function detailText(record: HistoryV2Record): string {
  return [
    `${historyV2T('historyV2.detail.task')}: ${record.taskName}`,
    `${historyV2T('historyV2.detail.execution')}: ${record.executionId}`,
    `${historyV2T('historyV2.detail.goal')}: ${record.goal || historyV2T('historyV2.missing')}`,
    `${historyV2T('historyV2.detail.started')}: ${formatTime(record.startTime)}`,
    `${historyV2T('historyV2.detail.duration')}: ${formatDuration(record)}`,
    `${historyV2T('historyV2.detail.exitCode')}: ${record.exitCode ?? historyV2T('historyV2.missing')}`,
    record.errorMessage ? `Error: ${record.errorMessage}` : '',
    `${historyV2T('historyV2.detail.steps')}: ${record.steps.length}`,
    `${historyV2T('historyV2.detail.artifacts')}: ${record.artifacts.join(', ') || historyV2T('historyV2.missing')}`,
  ].filter(Boolean).join('\n');
}

export function openLinkedSession(sessionId: string): void {
  if (!sessionId || typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new Event('acf:open-local-workbench'));
  window.dispatchEvent(new CustomEvent('acf:focus-session', { detail: sessionId }));
}
