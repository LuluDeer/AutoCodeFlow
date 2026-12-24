import type { TFunction } from 'i18next';

import type { ShiftHandoffStatus } from './types';

/**
 * 状态 → 文案。用 switch 而不是查表：每个分支里的 `t('…')` 都是**字面量键**，
 * i18n-key-check 能静态核对（查表写法会变成动态键，需登记 baseline）。
 */
export function statusLabel(t: TFunction, status: ShiftHandoffStatus): string {
  switch (status) {
    case 'published':
      return t('shiftHandoff.status.published');
    case 'acknowledged':
      return t('shiftHandoff.status.acknowledged');
    case 'cancelled':
      return t('shiftHandoff.status.cancelled');
    default:
      return t('shiftHandoff.status.draft');
  }
}

/** 状态 → Tag 颜色（与资产移交页同一套语义色）。 */
export const STATUS_COLOR: Record<ShiftHandoffStatus, string> = {
  draft: 'default',
  published: 'gold',
  acknowledged: 'green',
  cancelled: 'red',
};

/** 列表状态过滤下拉的取值顺序（不含 'all'，由页面自行补）。 */
export const STATUS_OPTIONS: ShiftHandoffStatus[] = [
  'draft',
  'published',
  'acknowledged',
  'cancelled',
];

/**
 * 快照分区名 → 文案。同样用 switch 保证键为字面量；未知分区原样回显，
 * 便于后端新增分区时不被前端吞掉。
 */
export function sectionLabel(t: TFunction, section: string): string {
  switch (section) {
    case 'openTasks':
      return t('shiftHandoff.sectionLabel.openTasks');
    case 'pendingApprovals':
      return t('shiftHandoff.sectionLabel.pendingApprovals');
    case 'activeSessions':
      return t('shiftHandoff.sectionLabel.activeSessions');
    case 'oncall':
      return t('shiftHandoff.sectionLabel.oncall');
    default:
      return section;
  }
}

/** 值班来源（覆盖 / 轮换 / 无）→ 文案。 */
export function oncallViaLabel(
  t: TFunction,
  via: 'override' | 'rotation' | 'none',
): string {
  switch (via) {
    case 'override':
      return t('shiftHandoff.oncall.via.override');
    case 'rotation':
      return t('shiftHandoff.oncall.via.rotation');
    default:
      return t('shiftHandoff.oncall.via.none');
  }
}
