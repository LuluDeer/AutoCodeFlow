/**
 * Pure, immutable progress model for bulk restart/resume operations.
 *
 * Structure inspired by the R15 restart-resume progress pattern: an operationId
 * scopes every entry, accepted vs skipped items are announced before any agent
 * starts, excluded or late events cannot overwrite admitted progress, and
 * repeated writes for the same phase are idempotent backfills.
 *
 * This module is a pure model only; it neither starts agents nor sets timers.
 */

export const BULK_RESUME_PHASES = [
  'queued',
  'starting',
  'continued',
  'refused',
  'unconfirmed',
  'skipped',
] as const;

export type BulkResumePhase = (typeof BULK_RESUME_PHASES)[number];

export const BULK_RESUME_OUTCOMES = ['continued', 'refused', 'unconfirmed'] as const;
export type BulkResumeOutcome = (typeof BULK_RESUME_OUTCOMES)[number];

const TERMINAL_PHASES: ReadonlySet<BulkResumePhase> = new Set([
  'continued',
  'refused',
  'unconfirmed',
  'skipped',
]);

const ALLOWED_NEXT: Readonly<Record<BulkResumePhase, readonly BulkResumePhase[]>> = Object.freeze({
  queued: ['queued', 'starting', 'continued', 'refused', 'unconfirmed'],
  starting: ['starting', 'continued', 'refused', 'unconfirmed'],
  continued: ['continued'],
  refused: ['refused'],
  unconfirmed: ['unconfirmed'],
  skipped: ['skipped'],
});

export interface BulkResumeProgressEntry {
  readonly operationId: string;
  readonly sessionId: string;
  readonly phase: BulkResumePhase;
  readonly updatedAt: number;
}

export interface BulkResumeProgressState {
  readonly operationId: string;
  readonly entries: Readonly<Record<string, BulkResumeProgressEntry>>;
  readonly accepted: readonly string[];
  readonly skipped: readonly string[];
  readonly started: boolean;
  readonly closed: boolean;
}

export interface BulkResumeCreateInput {
  readonly operationId: string;
  readonly requestedIds: readonly string[];
  readonly eligibleIds: readonly string[];
  readonly at?: number;
}

export interface BulkResumePreStartSummary {
  readonly operationId: string;
  readonly acceptedIds: readonly string[];
  readonly skippedIds: readonly string[];
  readonly acceptedCount: number;
  readonly skippedCount: number;
  readonly ready: boolean;
}

export interface BulkResumeOutcomeInput {
  readonly sessionId: string;
  readonly outcome: BulkResumeOutcome;
}

export interface BulkResumeTotals {
  readonly total: number;
  readonly accepted: number;
  readonly skipped: number;
  readonly queued: number;
  readonly starting: number;
  readonly continued: number;
  readonly refused: number;
  readonly unconfirmed: number;
  readonly finished: boolean;
  readonly done: boolean;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isValidBulkResumeId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return false;
  if (value.trim() !== value || FORBIDDEN_KEYS.has(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function normalizeTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function dedupeIds(ids: readonly string[]): string[] {
  return Array.from(new Set(ids));
}

function freezeState(state: BulkResumeProgressState): BulkResumeProgressState {
  Object.freeze(state.entries);
  Object.freeze(state.accepted);
  Object.freeze(state.skipped);
  return Object.freeze(state);
}

function isTerminalPhase(phase: BulkResumePhase): boolean {
  return TERMINAL_PHASES.has(phase);
}

/** Create a fresh operation; returns null for malformed input (fail-closed). */
export function createBulkResumeProgress(input: BulkResumeCreateInput): BulkResumeProgressState | null {
  if (!input || typeof input !== 'object') return null;
  if (!isValidBulkResumeId(input.operationId)) return null;
  if (!Array.isArray(input.requestedIds) || input.requestedIds.length === 0) return null;
  if (!Array.isArray(input.eligibleIds)) return null;
  if (!input.requestedIds.every(isValidBulkResumeId)) return null;
  if (!input.eligibleIds.every(isValidBulkResumeId)) return null;

  const at = normalizeTimestamp(input.at, 0);
  const requested = dedupeIds(input.requestedIds);
  const eligible = new Set(dedupeIds(input.eligibleIds));
  const accepted = requested.filter((id) => eligible.has(id));
  const skipped = requested.filter((id) => !eligible.has(id));
  const entries: Record<string, BulkResumeProgressEntry> = {};

  for (const id of accepted) {
    entries[id] = Object.freeze({
      operationId: input.operationId,
      sessionId: id,
      phase: 'queued' as const,
      updatedAt: at,
    });
  }
  for (const id of skipped) {
    entries[id] = Object.freeze({
      operationId: input.operationId,
      sessionId: id,
      phase: 'skipped' as const,
      updatedAt: at,
    });
  }

  return freezeState({
    operationId: input.operationId,
    entries,
    accepted: Object.freeze(accepted),
    skipped: Object.freeze(skipped),
    started: false,
    closed: false,
  });
}

export function isBulkResumeOperation(state: BulkResumeProgressState, operationId: string): boolean {
  return Boolean(state) && isValidBulkResumeId(operationId) && state.operationId === operationId;
}

/** Announce accepted vs skipped items before any agent is started. */
export function getBulkResumePreStartSummary(
  state: BulkResumeProgressState,
): BulkResumePreStartSummary | null {
  if (!state || !isValidBulkResumeId(state.operationId)) return null;
  return Object.freeze({
    operationId: state.operationId,
    acceptedIds: state.accepted,
    skippedIds: state.skipped,
    acceptedCount: state.accepted.length,
    skippedCount: state.skipped.length,
    ready: !state.started && !state.closed,
  });
}

/** Mark the operation as started; idempotent for the same operationId. */
export function startBulkResume(
  state: BulkResumeProgressState,
  operationId: string,
): BulkResumeProgressState {
  if (!isBulkResumeOperation(state, operationId) || state.started || state.closed) return state;
  return freezeState({ ...state, started: true });
}

/** Advance one item; ignores stale operationIds, unknown ids, excluded items and illegal jumps. */
export function setBulkResumePhase(
  state: BulkResumeProgressState,
  operationId: string,
  sessionId: string,
  phase: BulkResumePhase,
  at?: number,
): BulkResumeProgressState {
  if (!isBulkResumeOperation(state, operationId) || state.closed) return state;
  if (!isValidBulkResumeId(sessionId)) return state;
  if (!BULK_RESUME_PHASES.includes(phase)) return state;

  const current = state.entries[sessionId];
  if (!current) return state;
  // Idempotent backfill: repeating the same phase never changes state or timestamp.
  if (current.phase === phase) return state;
  // Excluded or already-admitted items cannot be overwritten by late exclusion events.
  if (current.phase === 'skipped' || phase === 'skipped') return state;
  // No progress before the pre-start accepted/skipped announcement is consumed.
  if (!state.started) return state;
  if (isTerminalPhase(current.phase) || !ALLOWED_NEXT[current.phase].includes(phase)) return state;

  const updatedAt = Math.max(current.updatedAt, normalizeTimestamp(at, current.updatedAt));
  const nextEntry: BulkResumeProgressEntry = Object.freeze({
    operationId: state.operationId,
    sessionId,
    phase,
    updatedAt,
  });
  const entries = Object.freeze({ ...state.entries, [sessionId]: nextEntry });
  return freezeState({ ...state, entries });
}

/** Apply terminal verdicts for a batch of accepted sessionIds. */
export function applyBulkResumeOutcomes(
  state: BulkResumeProgressState,
  operationId: string,
  outcomes: readonly BulkResumeOutcomeInput[],
  at?: number,
): BulkResumeProgressState {
  if (!isBulkResumeOperation(state, operationId) || state.closed) return state;
  if (!Array.isArray(outcomes)) return state;
  if (
    !outcomes.every(
      (item) =>
        Boolean(item) &&
        typeof item === 'object' &&
        isValidBulkResumeId(item.sessionId) &&
        (BULK_RESUME_OUTCOMES as readonly string[]).includes(item.outcome),
    )
  ) {
    return state;
  }

  let next = state;
  for (const { sessionId, outcome } of outcomes) {
    next = setBulkResumePhase(next, operationId, sessionId, outcome, at);
  }
  return next;
}

/** Freeze the operation against further writes while keeping final entries for summary. */
export function closeBulkResume(
  state: BulkResumeProgressState,
  operationId: string,
): BulkResumeProgressState {
  if (!isBulkResumeOperation(state, operationId) || state.closed) return state;
  return freezeState({ ...state, closed: true });
}

type MutableBulkResumeTotals = {
  -readonly [K in keyof BulkResumeTotals]: BulkResumeTotals[K];
};

export function summarizeBulkResume(state: BulkResumeProgressState): BulkResumeTotals {
  const totals: MutableBulkResumeTotals = {
    total: 0,
    accepted: 0,
    skipped: 0,
    queued: 0,
    starting: 0,
    continued: 0,
    refused: 0,
    unconfirmed: 0,
    finished: false,
    done: false,
  };
  if (!state || !state.entries) return totals;

  for (const id of Object.keys(state.entries)) {
    const entry = state.entries[id];
    if (!entry || !isValidBulkResumeId(entry.sessionId)) continue;
    totals.total += 1;
    totals[entry.phase] += 1;
  }
  totals.accepted = state.accepted.length;
  totals.skipped = state.skipped.length;
  totals.finished =
    state.started &&
    state.accepted.every((id) => {
      const entry = state.entries[id];
      return Boolean(entry) && isTerminalPhase(entry.phase);
    });
  totals.done = totals.finished;
  return totals;
}