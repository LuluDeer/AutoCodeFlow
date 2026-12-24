/**
 * W4-8 · 状态标签与颜色映射（显式对象映射，不拼 i18n key 字符串）。
 */
import type { GovMemoryStatus } from './types';

/** 状态 → i18n 词条键（字面量）。 */
export const STATUS_LABEL_KEYS: Record<GovMemoryStatus, string> = {
  active: 'memoryGov.status.active',
  superseded: 'memoryGov.status.superseded',
  archived: 'memoryGov.status.archived',
};

/** 状态 → antd Tag 颜色。 */
export const STATUS_COLORS: Record<GovMemoryStatus, string> = {
  active: 'green',
  superseded: 'orange',
  archived: 'default',
};

/** 未知状态回落为 active 词条。 */
export function statusLabelKey(status: string): string {
  if (status === 'superseded' || status === 'archived') {
    return STATUS_LABEL_KEYS[status];
  }
  return STATUS_LABEL_KEYS.active;
}

export function statusColor(status: string): string {
  if (status === 'superseded' || status === 'archived') {
    return STATUS_COLORS[status];
  }
  return STATUS_COLORS.active;
}
