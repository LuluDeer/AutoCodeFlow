/**
 * R87-A3：待审批表格的跨页选择合并与行勾选属性（纯函数，从 PendingApprovalTable 抽出）。
 */
import type { Key } from 'react';
import type { TFunction } from 'i18next';
import type { ApprovalItem } from '../types';
import { isApprovalExpired } from '../expiry';

export function mergePendingApprovalSelection(
  keys: Key[],
  rows: ApprovalItem[],
  selectedKeys: string[],
  selected: Record<string, ApprovalItem>,
): Record<string, ApprovalItem> {
  const next: Record<string, ApprovalItem> = {};
  for (const row of rows) {
    if (isApprovalExpired(row)) continue;
    next[`${row.source}::${row.id}`] = row;
  }
  // 保留跨页已选：未被本次 keys 覆盖的旧条目仍在（已过期的旧条目剔除）。
  const kept = selectedKeys.filter((k) => keys.some((kk) => String(kk) === k));
  for (const k of kept) {
    const keptItem = selected[k];
    if (keptItem && !isApprovalExpired(keptItem)) next[k] = keptItem;
  }
  return next;
}

/** 行勾选框属性：过期行禁用并带说明 title（R87-A3 抽出，保持主函数 < 300 行）。 */
export function pendingApprovalCheckboxProps(row: ApprovalItem, t: TFunction) {
  const expired = isApprovalExpired(row);
  return {
    'aria-label': row.title || row.id,
    disabled: expired,
    ...(expired ? { title: t('approvalCenter.expiry.selectDisabled') } : {}),
  };
}
