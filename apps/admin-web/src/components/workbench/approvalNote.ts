/**
 * R34 · 审批附言（可选）的共享口径。
 *
 * 与 admin-api `DecideWorkbenchApprovalDto.note` 对齐：`@MaxLength(500)`。
 * 提交前 trim；trim 后为空视为「没有附言」——调用方必须省略 note 键，
 * 而不是发送空串（后端会把它当非空写进审计 detail）。trim 后仍超长也不发送。
 */
export const APPROVAL_NOTE_MAX_LENGTH = 500;

/** 提交口径：去首尾空白；空串/纯空白 → undefined（调用方据此省略 note 键）。 */
export function normalizeApprovalNote(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** trim 后仍超过后端上限（>500）的附言不得发送。 */
export function isApprovalNoteTooLong(trimmed: string): boolean {
  return trimmed.length > APPROVAL_NOTE_MAX_LENGTH;
}
