/**
 * R110-X2: display-only task progress model.
 *
 * Display values are derived, never written back to stored progress: stored is
 * the floor, execution-time display approaches a soft cap asymptotically,
 * terminal success yields 100, and any other terminal state preserves stored.
 * Pure functions only — no store or side effects.
 */

export const PROGRESS_SOFT_CAP = 99;
export const PROGRESS_ASYMPTOTE_TAU_MS = 120_000;
export const PROGRESS_MAX_SEGMENTS = 4;

export const SUCCESS_PROGRESS_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'succeeded',
  'success',
]);
export const EXECUTING_PROGRESS_STATUSES: ReadonlySet<string> = new Set([
  'running',
  'executing',
  'in_progress',
  'active',
]);
export const TERMINAL_PROGRESS_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'succeeded',
  'success',
  'failed',
  'error',
  'cancelled',
]);

export type ProgressBreakdownKey = 'done' | 'active' | 'pending' | 'blocked';
export type SoftDisplayReason =
  | 'terminal-success'
  | 'terminal-preserved'
  | 'executing-ramp'
  | 'non-executing'
  | 'invalid-input';

export interface SoftDisplayProgressInput {
  readonly stored: unknown;
  readonly status: string;
  readonly startedAt?: number | string | null;
  readonly updatedAt?: number | string | null;
  readonly createdAt?: number | string | null;
  readonly now?: number;
  readonly softCap?: number;
  readonly tauMs?: number;
}

export interface SoftDisplayProgressResult {
  /** The clamped stored value — never replaced by the display value. */
  readonly stored: number;
  /** Display-only value in [0, 100]; < 100 unless terminal success. */
  readonly display: number;
  readonly reason: SoftDisplayReason;
}

export interface ProgressBreakdownSegment {
  readonly key: ProgressBreakdownKey;
  readonly count: number;
  readonly ratio: number;
}

export interface ProgressBreakdown {
  readonly total: number;
  readonly segments: readonly ProgressBreakdownSegment[];
}

/** Single canonical clamp for all progress reads/writes: invalid -> fallback. */
export function clampTaskProgress(raw: unknown, fallback = 0): number {
  const safeFallback = Number.isFinite(fallback)
    ? Math.max(0, Math.min(100, Math.trunc(fallback)))
    : 0;
  if (typeof raw !== 'number' && typeof raw !== 'string') return safeFallback;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const num = typeof raw === 'number' ? raw : trimmed === '' ? NaN : Number(trimmed);
  if (!Number.isFinite(num)) return safeFallback;
  return Math.max(0, Math.min(100, Math.trunc(num)));
}

export function isTerminalProgressStatus(status: string): boolean {
  return typeof status === 'string' && TERMINAL_PROGRESS_STATUSES.has(status.toLowerCase());
}

function parseTimestamp(value: number | string | null | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function anchorTime(input: SoftDisplayProgressInput): number | null {
  return (
    parseTimestamp(input.startedAt) ??
    parseTimestamp(input.updatedAt) ??
    parseTimestamp(input.createdAt) ??
    null
  );
}

/**
 * Compute display-only progress. Never mutates input or promotes display into stored.
 * - terminal success -> 100
 * - other terminal -> stored
 * - executing states -> monotonic asymptotic approach to softCap (< 100)
 * - queued/paused/unknown -> stored (no climb)
 */
export function softDisplayProgressForSubtask(
  input: SoftDisplayProgressInput,
): SoftDisplayProgressResult {
  const validStored =
    (typeof input.stored === 'number' && Number.isFinite(input.stored)) ||
    (typeof input.stored === 'string' &&
      input.stored.trim() !== '' &&
      Number.isFinite(Number(input.stored)));
  if (!validStored) {
    return { stored: 0, display: 0, reason: 'invalid-input' };
  }
  const stored = clampTaskProgress(input.stored);
  const status = typeof input.status === 'string' ? input.status.toLowerCase() : '';

  if (SUCCESS_PROGRESS_STATUSES.has(status)) {
    return { stored, display: 100, reason: 'terminal-success' };
  }
  if (TERMINAL_PROGRESS_STATUSES.has(status)) {
    return { stored, display: stored, reason: 'terminal-preserved' };
  }
  if (!EXECUTING_PROGRESS_STATUSES.has(status)) {
    return { stored, display: stored, reason: 'non-executing' };
  }

  const rawCap = input.softCap;
  const cap = rawCap === undefined
    ? PROGRESS_SOFT_CAP
    : Math.max(0, Math.min(99, Math.trunc(Number.isFinite(rawCap) ? rawCap : PROGRESS_SOFT_CAP)));
  const tau = input.tauMs === undefined || !Number.isFinite(input.tauMs) || input.tauMs <= 0
    ? PROGRESS_ASYMPTOTE_TAU_MS
    : input.tauMs;
  const now = Number.isFinite(input.now) ? (input.now as number) : Date.now();
  const anchor = anchorTime(input);
  const elapsed = anchor === null ? 0 : Math.max(0, now - anchor);
  const floor = stored;
  if (elapsed === 0 || cap <= floor) {
    return { stored, display: floor, reason: 'executing-ramp' };
  }
  const approach = 1 - Math.exp(-elapsed / tau);
  const next = floor + (cap - floor) * approach;
  const display = Math.min(cap, Math.max(floor, next));
  return { stored, display, reason: 'executing-ramp' };
}

/**
 * Format a percentage string. Incomplete work is capped strictly below 100 at
 * the chosen precision (e.g. 99.9% at precision=1, 99% at precision=0).
 */
export function formatProgress(
  value: number | SoftDisplayProgressResult,
  precision = 1,
): string {
  const digits = Number.isInteger(precision) ? Math.max(0, Math.min(2, precision)) : 1;
  const step = 10 ** -digits;
  const ceiling = 100 - step;
  const isResult = typeof value === 'object' && value !== null;
  const raw = isResult ? value.display : value;
  const isTerminalSuccess = isResult && value.reason === 'terminal-success';
  if (!Number.isFinite(raw)) return '0%';
  const display = isTerminalSuccess
    ? 100
    : Math.max(0, Math.min(ceiling, raw));
  const rounded = Number(display.toFixed(digits));
  const capped = isTerminalSuccess ? 100 : Math.min(ceiling, rounded);
  return `${capped.toFixed(digits)}%`;
}

function breakdownKeyFor(status: string): ProgressBreakdownKey {
  const normalized = typeof status === 'string' ? status.toLowerCase() : '';
  if (SUCCESS_PROGRESS_STATUSES.has(normalized)) return 'done';
  if (EXECUTING_PROGRESS_STATUSES.has(normalized)) return 'active';
  if (
    normalized === 'failed' ||
    normalized === 'error' ||
    normalized === 'cancelled'
  ) return 'blocked';
  return 'pending';
}

/** Deterministic segmented breakdown; invalid/empty input yields zeroed segments. */
export function progressBreakdown(
  items: readonly (string | { readonly status?: unknown })[],
): ProgressBreakdown {
  const counts: Record<ProgressBreakdownKey, number> = {
    done: 0,
    active: 0,
    pending: 0,
    blocked: 0,
  };
  let total = 0;
  if (Array.isArray(items)) {
    for (const item of items) {
      const status = typeof item === 'string'
        ? item
        : item && typeof item === 'object' && typeof item.status === 'string'
          ? item.status
          : '';
      if (!status) continue;
      counts[breakdownKeyFor(status)] += 1;
      total += 1;
    }
  }
  const keys: readonly ProgressBreakdownKey[] = ['done', 'active', 'pending', 'blocked'];
  return {
    total,
    segments: keys.map((key) => ({
      key,
      count: counts[key],
      ratio: total === 0 ? 0 : counts[key] / total,
    })),
  };
}
