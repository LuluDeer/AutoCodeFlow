/**
 * R119-G3: adapter between useSessionBatch and lib/bulk-resume-progress.
 * Pure model only — never starts agents, sets timers, or calls APIs.
 * Every write is scoped by operationId so late events from prior operations
 * can never overwrite the current batch progress (fail-closed).
 */
import {
  applyBulkResumeOutcomes,
  closeBulkResume,
  createBulkResumeProgress,
  getBulkResumePreStartSummary,
  isBulkResumeOperation,
  setBulkResumePhase,
  startBulkResume,
  summarizeBulkResume,
  type BulkResumeOutcome,
  type BulkResumeOutcomeInput,
  type BulkResumePreStartSummary,
  type BulkResumeProgressState,
  type BulkResumeTotals,
} from '../../lib/bulk-resume-progress';
import type { BatchAction } from './sessionBatch';

let operationSeq = 0;

/** Unique operationId acceptable to isValidBulkResumeId (<=128, no control chars). */
export function nextSessionBatchOperationId(action: BatchAction, at = Date.now()): string {
  operationSeq += 1;
  return `batch-${action}-${at}-${operationSeq}`;
}

export function createSessionBatchProgress(
  action: BatchAction,
  requestedIds: readonly string[],
  eligibleIds: readonly string[],
  at?: number,
): BulkResumeProgressState | null {
  return createBulkResumeProgress({
    operationId: nextSessionBatchOperationId(action, at),
    requestedIds,
    eligibleIds,
    at,
  });
}

export function preStartSessionBatchProgress(
  state: BulkResumeProgressState | null,
): BulkResumePreStartSummary | null {
  return state ? getBulkResumePreStartSummary(state) : null;
}

export function beginSessionBatchProgress(
  state: BulkResumeProgressState | null,
  operationId: string,
): BulkResumeProgressState | null {
  return state ? startBulkResume(state, operationId) : null;
}

export function markSessionBatchStarting(
  state: BulkResumeProgressState | null,
  operationId: string,
  sessionId: string,
  at?: number,
): BulkResumeProgressState | null {
  return state
    ? setBulkResumePhase(state, operationId, sessionId, 'starting', at)
    : null;
}

function outcomeForAction(action: BatchAction, ok: boolean): BulkResumeOutcome {
  if (ok) return 'continued';
  return action === 'cancel' ? 'refused' : 'unconfirmed';
}

export function settleSessionBatchItem(
  state: BulkResumeProgressState | null,
  operationId: string,
  sessionId: string,
  ok: boolean,
  action: BatchAction,
  at?: number,
): BulkResumeProgressState | null {
  return state
    ? setBulkResumePhase(state, operationId, sessionId, outcomeForAction(action, ok), at)
    : null;
}

export function applySessionBatchOutcomes(
  state: BulkResumeProgressState | null,
  operationId: string,
  results: readonly { id: string; ok: boolean }[],
  action: BatchAction,
  at?: number,
): BulkResumeProgressState | null {
  if (!state) return null;
  const outcomes: BulkResumeOutcomeInput[] = results.map((r) => ({
    sessionId: r.id,
    outcome: outcomeForAction(action, r.ok),
  }));
  return applyBulkResumeOutcomes(state, operationId, outcomes, at);
}

export function closeSessionBatchProgress(
  state: BulkResumeProgressState | null,
  operationId: string,
): BulkResumeProgressState | null {
  return state ? closeBulkResume(state, operationId) : null;
}

export function sessionBatchProgressTotals(
  state: BulkResumeProgressState | null,
): BulkResumeTotals | null {
  return state ? summarizeBulkResume(state) : null;
}

export function isSessionBatchOperation(
  state: BulkResumeProgressState | null,
  operationId: string,
): boolean {
  return Boolean(state && isBulkResumeOperation(state, operationId));
}