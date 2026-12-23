/**
 * 新会话草稿页的分时问候：按本地小时选择对应文案 key。
 * 纯函数，便于 selftest 直接断言六个时段的边界。
 */
import type { LtKey } from './texts';

export function draftGreetingKey(date: Date): LtKey {
  const hour = date.getHours();
  if (hour >= 5 && hour < 9) return 'localWb4.draft.greeting.morningEarly';
  if (hour >= 9 && hour < 12) return 'localWb4.draft.greeting.morning';
  if (hour >= 12 && hour < 14) return 'localWb4.draft.greeting.noon';
  if (hour >= 14 && hour < 18) return 'localWb4.draft.greeting.afternoon';
  if (hour >= 18 && hour < 23) return 'localWb4.draft.greeting.evening';
  return 'localWb4.draft.greeting.lateNight';
}
