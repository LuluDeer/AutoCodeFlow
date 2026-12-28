/**
 * W4-2 待办截止时间文案：未来时间用「n 天后 / n 小时后到期」，过去时间复用既有
 * 相对时间格式化（刚刚 / n 分钟前 / n 小时前 / n 天前）。
 */
import type { TFunction } from 'i18next';
import { formatRelativeTime } from '../../utils/timeFormat';

export function formatDueText(value: string | null, t: TFunction): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';

  const diffMs = date.getTime() - Date.now();
  if (diffMs > 0) {
    const hours = Math.floor(diffMs / 3_600_000);
    if (hours < 1) {
      return t('myTodo.futureMins', { n: Math.max(1, Math.floor(diffMs / 60_000)) });
    }
    if (hours < 24) return t('myTodo.futureHours', { n: hours });
    return t('myTodo.futureDays', { n: Math.ceil(hours / 24) });
  }

  return formatRelativeTime(date, t);
}
