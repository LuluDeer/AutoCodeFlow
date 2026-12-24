/**
 * W14-3 调度计划文案标签（静态 key，避免动态 `t(key)` 触发缺键守卫与孤儿误报）。
 */
import type { TFunction } from 'i18next';

import type { PersonalAutomationScheduleRunStatus } from './types';

export function runStatusLabel(t: TFunction, status: PersonalAutomationScheduleRunStatus): string {
  switch (status) {
    case 'ok':
      return t('personalAutomationSchedules.status.ok');
    case 'failed':
      return t('personalAutomationSchedules.status.failed');
    case 'skipped':
      return t('personalAutomationSchedules.status.skipped');
  }
}

export function runStatusColor(status: PersonalAutomationScheduleRunStatus): string {
  switch (status) {
    case 'ok':
      return 'green';
    case 'failed':
      return 'red';
    case 'skipped':
      return 'orange';
  }
}

/** 截断长 ID 展示（未关联到规则名时回退用）。 */
export function shortId(id: string, head = 8): string {
  if (id.length <= head + 1) return id;
  return `${id.slice(0, head)}…`;
}
