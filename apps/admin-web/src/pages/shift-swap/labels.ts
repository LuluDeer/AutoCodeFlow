import type { TFunction } from 'i18next';

import type { ShiftSwapStatus } from './types';

/**
 * 状态 → 文案。用 switch 而不是查表：每个分支里的 `t('…')` 都是**字面量键**，
 * i18n-key-check 能静态核对（查表写法会变成动态键）。
 */
export function statusLabel(t: TFunction, status: ShiftSwapStatus): string {
  switch (status) {
    case 'pending_admin':
      return t('shiftSwap.status.pending_admin');
    case 'approved':
      return t('shiftSwap.status.approved');
    case 'rejected':
      return t('shiftSwap.status.rejected');
    case 'cancelled':
      return t('shiftSwap.status.cancelled');
    default:
      return t('shiftSwap.status.pending_peer');
  }
}

/** 状态 → Tag 颜色。 */
export const STATUS_COLOR: Record<ShiftSwapStatus, string> = {
  pending_peer: 'gold',
  pending_admin: 'blue',
  approved: 'green',
  rejected: 'red',
  cancelled: 'default',
};
