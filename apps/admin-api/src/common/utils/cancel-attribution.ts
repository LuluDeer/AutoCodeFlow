/**
 * Wave 100 - structured cancellation attribution (migration 1790000000465).
 * Used by task_executions / agent_sessions cancel_reason (varchar + CHECK).
 * Unknown values normalize to null (fail-closed).
 */
export const CANCEL_REASONS = [
  "user_cancel",
  "admin_kill",
  "timeout",
  "budget_exceeded",
  "supervisor_cancel",
] as const;

export type CancelReason = (typeof CANCEL_REASONS)[number];

export const CANCEL_REASON_VALUES: readonly string[] = CANCEL_REASONS;

export function normalizeCancelReason(value: unknown): CancelReason | null {
  return typeof value === "string" && CANCEL_REASON_VALUES.includes(value)
    ? (value as CancelReason)
    : null;
}
