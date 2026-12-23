/**
 * 工作台空态与最近会话的纯函数（不依赖 React/DOM）。
 *
 * 座席约定：
 * - 搜索/筛选零命中时只保留**一个**主反馈面（主区 `wb-main-filtered-out`），
 *   左栏不再重复渲染「没有匹配」块——判定见 `LocalWorkbench.tsx` 的
 *   `shouldShowFilteredOutMain`（导出纯函数，selftest 用自动桩加载真模块验证）。
 * - 草稿页最近会话只从 controller 已有的 `sessions` 派生：过滤软删除、
 *   按 `updatedAt` 倒序、最多 `RECENT_SESSION_LIMIT` 条；不额外发 IPC。
 */

import type { LocalSessionStatus } from './types';

/** 草稿页最多展示的最近会话条数（1–3 条）。 */
export const RECENT_SESSION_LIMIT = 3;

/** controller.sessions 里本模块真正读取的字段（便于纯函数测试）。 */
export interface RecentSessionLike {
  id?: string | null;
  title?: string | null;
  goal?: string | null;
  status?: LocalSessionStatus | null;
  updatedAt?: string | null;
  /** 软删除时刻；有值即不进入最近会话。 */
  deletedAt?: string | null;
}

/** 最近会话行只暴露标题/状态/更新时间三类信息。 */
export interface RecentSessionItem {
  id: string;
  title: string;
  status: LocalSessionStatus;
  updatedAt?: string;
}

function updatedAtMs(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * 从 controller.sessions 派生最近会话：过滤已删除、按更新时间倒序、最多 3 条。
 * 不改动入参数组；同 `updatedAt` 时保持入参顺序（Array#sort 稳定）。
 */
export function deriveRecentSessions(
  sessions: readonly RecentSessionLike[] | null | undefined,
  limit: number = RECENT_SESSION_LIMIT,
): RecentSessionItem[] {
  if (!Array.isArray(sessions)) return [];
  const take = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : RECENT_SESSION_LIMIT;
  if (take === 0) return [];
  return sessions
    .filter((item) => typeof item?.id === 'string' && item.id.trim() !== '' && !item.deletedAt)
    .map((item) => ({
      id: item.id as string,
      title: (item.title ?? '').trim() || (item.goal ?? '').trim(),
      status: item.status ?? 'idle',
      updatedAt: item.updatedAt ?? undefined,
    }))
    .sort((a, b) => updatedAtMs(b.updatedAt) - updatedAtMs(a.updatedAt))
    .slice(0, take);
}

export type RelativeSessionTimeKey =
  | 'localWb4.time.justNow'
  | 'localWb4.time.minutesAgo'
  | 'localWb4.time.hoursAgo'
  | 'localWb4.time.daysAgo';

export interface RelativeSessionTime {
  key: RelativeSessionTimeKey;
  /** 只有分钟/小时/天三档带数值；「刚刚」不带。 */
  value?: number;
}

/**
 * 相对时间（与左栏会话行同口径）：刚刚 / N 分钟 / N 小时 / N 天。
 * 返回文案键 + 数值，交给 `lt()` 解析，避免本模块依赖 i18n 运行时。
 */
export function relativeSessionTime(
  iso: string | null | undefined,
  now: number = Date.now(),
): RelativeSessionTime | null {
  const time = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(time)) return null;
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes < 1) return { key: 'localWb4.time.justNow' };
  if (minutes < 60) return { key: 'localWb4.time.minutesAgo', value: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { key: 'localWb4.time.hoursAgo', value: hours };
  return { key: 'localWb4.time.daysAgo', value: Math.floor(hours / 24) };
}
