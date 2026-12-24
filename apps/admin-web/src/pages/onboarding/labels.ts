import type { OnboardingRunScope, OnboardingRunStatus } from './types';

/**
 * 枚举 → i18n 文案键映射（显式 Record，键值即完整 onboarding.* 字面量，
 * 供组件 t() 直取，避免动态 t(var) 被守卫漏识别）。
 */
export const RUN_STATUS_LABEL_KEYS: Record<OnboardingRunStatus, string> = {
  active: 'onboarding.status.active',
  completed: 'onboarding.status.completed',
  cancelled: 'onboarding.status.cancelled',
};

export const RUN_STATUS_COLORS: Record<OnboardingRunStatus, string> = {
  active: 'processing',
  completed: 'success',
  cancelled: 'default',
};

export const RUN_SCOPE_LABEL_KEYS: Record<'all' | OnboardingRunScope, string> = {
  all: 'onboarding.scope.all',
  employee: 'onboarding.scope.employee',
  manager: 'onboarding.scope.manager',
};

export const RUN_STATUS_OPTIONS: OnboardingRunStatus[] = ['active', 'completed', 'cancelled'];
