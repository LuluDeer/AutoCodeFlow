/**
 * R115-C2: structured cancellation attribution presentation contract.
 * Mirrors apps/admin-api/src/common/utils/cancel-attribution.ts; unknown reason
 * values fail-closed so the UI never fabricates attribution from legacy rows.
 */
export const CANCEL_REASON_CODES = [
  'user_cancel',
  'admin_kill',
  'timeout',
  'budget_exceeded',
  'supervisor_cancel',
] as const;

export type CancelReasonCode = (typeof CANCEL_REASON_CODES)[number];

export interface CancelAttributionFields {
  cancelledBy?: string | null;
  cancelReason?: string | null;
  cancelReasonDetail?: string | null;
}

export interface ResolvedCancelAttribution {
  reason: CancelReasonCode;
  reasonLabelKey: string;
  by: string | null;
  detail: string | null;
}

export const CANCEL_REASON_LABEL_KEYS: Record<CancelReasonCode, string> = {
  user_cancel: 'execDetail.cancel.reason.user_cancel',
  admin_kill: 'execDetail.cancel.reason.admin_kill',
  timeout: 'execDetail.cancel.reason.timeout',
  budget_exceeded: 'execDetail.cancel.reason.budget_exceeded',
  supervisor_cancel: 'execDetail.cancel.reason.supervisor_cancel',
};

const MAX_DETAIL_LENGTH = 200;
const MAX_ACTOR_LENGTH = 120;

function sanitizeText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  // Strip control characters so multiline backend text cannot break the attribution row.
  const cleaned = Array.from(value)
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code < 32 || code === 127 ? ' ' : ch;
    })
    .join('')
    .trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/** Returns null when the reason is missing/unknown — legacy rows fall back to existing copy. */
export function resolveCancelAttribution(
  fields?: CancelAttributionFields | null,
): ResolvedCancelAttribution | null {
  if (!fields) return null;
  const code = fields.cancelReason;
  if (typeof code !== 'string' || !(CANCEL_REASON_CODES as readonly string[]).includes(code)) {
    return null;
  }
  const reason = code as CancelReasonCode;
  return {
    reason,
    reasonLabelKey: CANCEL_REASON_LABEL_KEYS[reason],
    by: sanitizeText(fields.cancelledBy, MAX_ACTOR_LENGTH),
    detail: sanitizeText(fields.cancelReasonDetail, MAX_DETAIL_LENGTH),
  };
}
