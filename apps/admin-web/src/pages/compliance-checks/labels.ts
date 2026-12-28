import type { TFunction } from 'i18next';

import type {
  ComplianceCheckRunStatus,
  ComplianceCheckSeverity,
  ComplianceWaiverStatus,
} from './types';

/**
 * 枚举 → 文案 / 颜色映射。
 *
 * 文案函数内部一律使用字面量 key 调用 t()（不做 `t(var)` 动态调用），
 * 保证 i18n 缺键守卫能静态识别全部用到的词条。
 */
export const RUN_STATUS_COLORS: Record<ComplianceCheckRunStatus, string> = {
  in_progress: 'processing',
  completed: 'success',
};

export function runStatusLabel(t: TFunction, status: ComplianceCheckRunStatus): string {
  return status === 'completed'
    ? t('complianceChecks.status.completed')
    : t('complianceChecks.status.inProgress');
}

export const SEVERITY_COLORS: Record<ComplianceCheckSeverity, string> = {
  low: 'default',
  medium: 'gold',
  high: 'error',
};

export function severityLabel(t: TFunction, severity: ComplianceCheckSeverity): string {
  if (severity === 'high') return t('complianceChecks.severity.high');
  if (severity === 'medium') return t('complianceChecks.severity.medium');
  return t('complianceChecks.severity.low');
}

export function resultStatusLabel(t: TFunction, passed: boolean | null): string {
  if (passed === true) return t('complianceChecks.result.passed');
  if (passed === false) return t('complianceChecks.result.failed');
  return t('complianceChecks.result.pending');
}

export function resultStatusColor(passed: boolean | null): string {
  if (passed === true) return 'success';
  if (passed === false) return 'error';
  return 'default';
}

export const WAIVER_STATUS_COLORS: Record<ComplianceWaiverStatus, string> = {
  pending: 'processing',
  approved: 'success',
  rejected: 'error',
  cancelled: 'default',
  expired: 'warning',
};

export function waiverStatusLabel(t: TFunction, status: ComplianceWaiverStatus): string {
  if (status === 'pending') return t('complianceChecks.waiver.status.pending');
  if (status === 'approved') return t('complianceChecks.waiver.status.approved');
  if (status === 'rejected') return t('complianceChecks.waiver.status.rejected');
  if (status === 'cancelled') return t('complianceChecks.waiver.status.cancelled');
  return t('complianceChecks.waiver.status.expired');
}
