/**
 * Workbench session status truth source.
 *
 * Terminal statuses are settled outcomes: no more follow-up, no resume, no live
 * stream. `waiting_input` is deliberately NOT terminal — the backend can resume
 * that state (apps/admin-api/.../workbench-session-interaction.adapter.ts:105),
 * so the UI must keep the session stream/polling alive and allow a follow-up.
 *
 * Recoverable statuses are the open states the workbench can send into:
 * pending/queued/running/waiting_input. Unknown statuses stay non-terminal so
 * the stream keeps refreshing; they are simply not claimed as recoverable.
 */
const TERMINAL_SESSION_STATUSES = new Set([
  'succeeded',
  'completed',
  'failed',
  'cancelled',
  // Backend AgentSessionStatus aliases and terminal states.
  'canceled',
  'aborted',
  'budget_exceeded',
  'error',
]);

const RECOVERABLE_SESSION_STATUSES = new Set([
  'pending',
  'queued',
  'running',
  'waiting_input',
  'started',
]);

function normalizeStatus(status: string | null | undefined): string {
  return typeof status === 'string' ? status.trim().toLowerCase() : '';
}

export function isTerminalStatus(status: string | null | undefined): boolean {
  return TERMINAL_SESSION_STATUSES.has(normalizeStatus(status));
}

export function isRecoverableStatus(status: string | null | undefined): boolean {
  const normalized = normalizeStatus(status);
  return Boolean(normalized) && !isTerminalStatus(normalized) && RECOVERABLE_SESSION_STATUSES.has(normalized);
}
