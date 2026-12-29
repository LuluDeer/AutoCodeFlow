import type { ApprovalItem } from './types';

/**
 * 判定待办是否已过期。
 *
 * - `expiresAt` 为 null / undefined / 空白字符串时视为永不过期；
 * - 无法解析的时间字符串按不过期处理，避免脏数据阻断正常审批；
 * - 使用 `Date.now()` 与后端返回的时间字符串做同一时刻比较（时区无关）。
 */
export function isApprovalExpired(
  item: Pick<ApprovalItem, 'expiresAt'> | { expiresAt?: string | null } | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const raw = item?.expiresAt;
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const expiresMs = Date.parse(raw);
  if (!Number.isFinite(expiresMs)) return false;
  return expiresMs <= nowMs;
}
