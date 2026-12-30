/**
 * R112-Z1 · 终态快照短时保留纯函数模型（R14 TaskProgressOverlay 终态快照保留 4 秒反馈）。
 * 可控时钟、无 React / 后端依赖；新操作或切换 executionId 立即清除旧快照。
 */
import { isTerminalProgressStatus } from './task-progress-model';
import { isTerminalTaskStatus } from './task-status-model';

export const TERMINAL_SNAPSHOT_RETENTION_MS = 4000;

/** AgentSession 域终态名（与 task/execution 终态合并判定；未知一律 fail-closed）。 */
const AGENT_TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  'succeeded', 'aborted', 'budget_exceeded', 'timed_out', 'error',
]);

export interface TerminalSnapshotClock {
  readonly now: () => number;
  readonly setTimer: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer: (handle: ReturnType<typeof setTimeout>) => void;
}

export const REAL_TERMINAL_SNAPSHOT_CLOCK: TerminalSnapshotClock = {
  now: () => Date.now(),
  setTimer: (fn, delayMs) => setTimeout(fn, delayMs),
  clearTimer: (handle) => clearTimeout(handle),
};

export interface TerminalSnapshotInput {
  readonly executionId: string;
  readonly status: string;
  readonly label: string;
  readonly atMs?: number;
}

export interface TerminalSnapshot {
  readonly executionId: string;
  readonly status: string;
  readonly label: string;
  readonly capturedAtMs: number;
}

export interface TerminalSnapshotState {
  readonly snapshot: TerminalSnapshot | null;
  readonly remainingMs: number;
}

export function isTerminalSnapshotStatus(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const status = raw.trim().toLowerCase();
  if (!status || status === 'unknown') return false;
  return (
    isTerminalTaskStatus(status) ||
    isTerminalProgressStatus(status) ||
    AGENT_TERMINAL_STATUSES.has(status)
  );
}

/** 捕获一次终态快照（不可变）；非终态/未知/缺 executionId 返回 null。 */
export function captureTerminalSnapshot(input: TerminalSnapshotInput): TerminalSnapshot | null {
  if (typeof input.executionId !== 'string' || input.executionId.trim() === '') return null;
  if (!isTerminalSnapshotStatus(input.status)) return null;
  const atMs = Number.isFinite(input.atMs) ? (input.atMs as number) : Date.now();
  return Object.freeze({
    executionId: input.executionId,
    status: input.status.trim().toLowerCase(),
    label: typeof input.label === 'string' ? input.label : '',
    capturedAtMs: atMs,
  });
}

/** 快照剩余可见毫秒；超时返回 0。 */
export function terminalSnapshotRemainingMs(
  snapshot: TerminalSnapshot | null,
  now: number,
  retentionMs = TERMINAL_SNAPSHOT_RETENTION_MS,
): number {
  if (!snapshot || !Number.isFinite(now)) return 0;
  const safeRetention = Number.isFinite(retentionMs) && retentionMs > 0
    ? Math.trunc(retentionMs)
    : TERMINAL_SNAPSHOT_RETENTION_MS;
  return Math.max(0, snapshot.capturedAtMs + safeRetention - now);
}

export interface TerminalSnapshotStoreOptions {
  readonly retentionMs?: number;
  readonly now?: () => number;
}

export interface TerminalSnapshotStore {
  readonly retentionMs: number;
  observe(input: TerminalSnapshotInput): TerminalSnapshotState;
  state(atMs?: number): TerminalSnapshotState;
  clear(): void;
}

export function createTerminalSnapshotStore(
  options: TerminalSnapshotStoreOptions = {},
): TerminalSnapshotStore {
  const retentionMs = Number.isFinite(options.retentionMs) && (options.retentionMs as number) > 0
    ? Math.trunc(options.retentionMs as number)
    : TERMINAL_SNAPSHOT_RETENTION_MS;
  const now = options.now ?? Date.now;
  let current: TerminalSnapshot | null = null;

  function state(atMs = now()): TerminalSnapshotState {
    const remainingMs = terminalSnapshotRemainingMs(current, atMs, retentionMs);
    if (remainingMs <= 0) {
      current = null;
      return { snapshot: null, remainingMs: 0 };
    }
    return { snapshot: current, remainingMs };
  }

  return {
    retentionMs,
    observe(input: TerminalSnapshotInput): TerminalSnapshotState {
      const atMs = Number.isFinite(input.atMs) ? (input.atMs as number) : now();
      // 新操作（非终态/未知）或切换 executionId：立即清除，不延续旧快照。
      if (!input.executionId || typeof input.executionId !== 'string' ||
          !isTerminalSnapshotStatus(input.status)) {
        current = null;
        return { snapshot: null, remainingMs: 0 };
      }
      const alive = state(atMs);
      if (alive.snapshot && alive.snapshot.executionId === input.executionId) {
        // 保留首次捕获的终态快照，不被后续轮询覆盖。
        return alive;
      }
      current = captureTerminalSnapshot(input);
      return state(atMs);
    },
    state,
    clear(): void { current = null; },
  };
}