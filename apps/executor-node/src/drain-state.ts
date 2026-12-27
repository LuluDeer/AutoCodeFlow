/**
 * Shared executor drain mode & job outcome counter state.
 *
 * Kept in its own leaf module (depends only on `shutdown-state`) so routes,
 * scheduler, pull loop, and callback delivery can read/update drain state and
 * terminal job counters without circular imports or pulling Express startup
 * into non-HTTP modules.
 *
 * Semantics:
 * - `draining` is an operational maintenance flag toggled via `POST /api/drain`
 *   (and cancellable via `{ cancelDrain: true }` as long as permanent shutdown
 *   has not started).
 * - Whenever `isExecutorShuttingDown()` is true, `isExecutorDraining()` is also
 *   true (shutting down implies draining and cannot be un-drained).
 * - `drainedAt` is stamped once active jobs reach 0 while draining.
 */
import { isExecutorShuttingDown } from './shutdown-state';

export type JobOutcomeStatus = 'succeeded' | 'failed' | 'cancelled';

export interface DrainStateSnapshot {
  draining: boolean;
  shuttingDown: boolean;
  drainStartedAt: string | null;
  drainedAt: string | null;
}

let draining = false;
let drainStartedAt: string | null = null;
let drainedAt: string | null = null;

/**
 * Dependency-inversion hooks so `pull.ts` can wire its reserved-slot reader
 * and in-flight long-poll aborter into `drain-state.ts` without introducing
 * circular imports into this leaf module.
 */
const onDrainStartListeners = new Set<() => void>();
let pullReservedSlotsReader: () => number = () => 0;

export function registerOnDrainStart(listener: () => void): () => void {
  onDrainStartListeners.add(listener);
  return () => {
    onDrainStartListeners.delete(listener);
  };
}

export function registerPullReservedSlotsReader(reader: () => number): void {
  pullReservedSlotsReader = reader;
}

export function getReservedPullSlots(): number {
  try {
    const raw = pullReservedSlotsReader();
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return Math.floor(raw);
    }
  } catch {
    /* defensive fallback */
  }
  return 0;
}

const MAX_RECORDED_EXECUTION_IDS = 10_000;
const recordedExecutionIds = new Set<string>();
const jobOutcomeCounters: Record<JobOutcomeStatus, number> = {
  succeeded: 0,
  failed: 0,
  cancelled: 0,
};

export function isExecutorDraining(): boolean {
  return draining || isExecutorShuttingDown();
}

export function getDrainState(activeJobs?: number): DrainStateSnapshot {
  const shuttingDown = isExecutorShuttingDown();
  const effectiveDraining = draining || shuttingDown;
  if (effectiveDraining) {
    if (!drainStartedAt) {
      drainStartedAt = new Date().toISOString();
    }
    if (activeJobs !== undefined && activeJobs <= 0 && !drainedAt) {
      drainedAt = new Date().toISOString();
    }
  }
  return {
    draining: effectiveDraining,
    shuttingDown,
    drainStartedAt: effectiveDraining ? drainStartedAt : null,
    drainedAt: effectiveDraining ? drainedAt : null,
  };
}

export function markDrainedIfZero(activeJobs: number): void {
  if ((draining || isExecutorShuttingDown()) && activeJobs <= 0 && !drainedAt) {
    drainedAt = new Date().toISOString();
  }
}

export function setExecutorDraining(
  value: boolean,
  activeJobs?: number,
): DrainStateSnapshot {
  let transitionedToDraining = false;
  if (value) {
    const now = new Date().toISOString();
    if (!draining) {
      draining = true;
      transitionedToDraining = true;
      drainStartedAt = drainStartedAt ?? now;
    }
    if (activeJobs !== undefined && activeJobs <= 0 && !drainedAt) {
      drainedAt = now;
    }
  } else {
    // Only clear operational drain if permanent shutdown has not started.
    if (!isExecutorShuttingDown()) {
      draining = false;
      drainStartedAt = null;
      drainedAt = null;
    }
  }
  if (transitionedToDraining) {
    for (const listener of onDrainStartListeners) {
      try {
        listener();
      } catch {
        /* best-effort drain transition hook */
      }
    }
  }
  return getDrainState(activeJobs);
}

/**
 * Record a terminal job outcome for Prometheus counters.
 *
 * Deduplicates by `executionId` across a bounded FIFO window so duplicate
 * callbacks (e.g. kill race overwriting a process-close callback) are never
 * double-counted while keeping memory strictly bounded.
 */
export function recordJobOutcome(
  status: JobOutcomeStatus,
  executionId?: string,
): void {
  if (executionId) {
    if (recordedExecutionIds.has(executionId)) {
      return;
    }
    if (recordedExecutionIds.size >= MAX_RECORDED_EXECUTION_IDS) {
      const oldest = recordedExecutionIds.values().next().value;
      if (oldest !== undefined) {
        recordedExecutionIds.delete(oldest);
      }
    }
    recordedExecutionIds.add(executionId);
  }
  jobOutcomeCounters[status] += 1;
}

export function getJobOutcomeCounters(): Record<JobOutcomeStatus, number> {
  return {
    succeeded: jobOutcomeCounters.succeeded,
    failed: jobOutcomeCounters.failed,
    cancelled: jobOutcomeCounters.cancelled,
  };
}

export function resetDrainStateForTest(): void {
  draining = false;
  drainStartedAt = null;
  drainedAt = null;
}

export function resetJobOutcomeCountersForTest(): void {
  jobOutcomeCounters.succeeded = 0;
  jobOutcomeCounters.failed = 0;
  jobOutcomeCounters.cancelled = 0;
  recordedExecutionIds.clear();
}
