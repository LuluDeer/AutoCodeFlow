/**
 * W7-4 评测集页面枚举文案与状态色映射（静态 key，避免动态 i18n 键）。
 */
import type { TFunction } from 'i18next';

import type { EvalDatasetScope, EvalRunStatus } from './types';

export function scopeLabel(t: TFunction, scope: EvalDatasetScope): string {
  return scope === 'team'
    ? t('agentEvals.scope.team')
    : t('agentEvals.scope.private');
}

export function scopeColor(scope: EvalDatasetScope): string {
  return scope === 'team' ? 'blue' : 'default';
}

export function runStatusLabel(t: TFunction, status: EvalRunStatus): string {
  switch (status) {
    case 'completed':
      return t('agentEvals.run.status.completed');
    case 'cancelled':
      return t('agentEvals.run.status.cancelled');
    default:
      return t('agentEvals.run.status.running');
  }
}

export function runStatusColor(status: EvalRunStatus): string {
  if (status === 'completed') return 'green';
  if (status === 'cancelled') return 'default';
  return 'processing';
}

export function formatPassRate(value: number | null, t: TFunction): string {
  if (value === null || value === undefined) {
    return t('agentEvals.run.passRateEmpty');
  }
  return `${value}%`;
}
