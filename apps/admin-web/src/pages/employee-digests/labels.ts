/**
 * R40-W2：汇总 / 订阅面板共用的文案与格式化小工具。
 * 逐字面量 t()，避免动态键（i18n 守卫静态可判）。
 */
import type { DigestPeriodType } from './types';

type TFunction = ReturnType<typeof import('react-i18next').useTranslation>['t'];

/** 周期类型本地化。 */
export function periodTypeLabel(t: TFunction, type: DigestPeriodType): string {
  return type === 'daily'
    ? t('employeeDigests.periodType.daily')
    : t('employeeDigests.periodType.weekly');
}

/** 触发来源本地化。 */
export function sourceLabel(t: TFunction, source: 'cron' | 'manual'): string {
  return source === 'cron'
    ? t('employeeDigests.source.cron')
    : t('employeeDigests.source.manual');
}

/** 周几本地化（0=周日 … 6=周六）。 */
export function weekdayLabel(t: TFunction, weekday: number): string {
  switch (weekday) {
    case 0:
      return t('employeeDigests.weekday.0');
    case 1:
      return t('employeeDigests.weekday.1');
    case 2:
      return t('employeeDigests.weekday.2');
    case 3:
      return t('employeeDigests.weekday.3');
    case 4:
      return t('employeeDigests.weekday.4');
    case 5:
      return t('employeeDigests.weekday.5');
    default:
      return t('employeeDigests.weekday.6');
  }
}

/** 成功率格式化；无样本为 null，渲染破折号。 */
export function formatSuccessRate(rate: number | null): string {
  return rate === null ? '—' : `${rate}%`;
}
