/**
 * PERF-05：历史台账的渲染窗口。
 *
 * `visibleCount` 仍然是「已加载到第几条」的数据语义（初始 40，每次「加载更早」
 * +40）；当它超过 300 时，只渲染 `slice(visibleCount-300, visibleCount)` 这
 * 300 行，DOM 不再随加载条数线性增长。搜索/筛选始终在调用方对全量 ledger
 * 完成后再进入本函数，窗口只影响渲染，不影响数据口径。
 *
 * `anchorIndex` 只给深链/详情联动使用：目标行不在默认窗口内时把窗口移到
 * 目标附近并保证目标行可见；普通选中不传 anchor，避免把窗口钉在最新行、
 * 让「加载更早」永远推不动。
 */
export const HISTORY_WINDOW_SIZE = 300;

export interface HistoryWindowView<R> {
  rows: R[];
  total: number;
  /** 0-based inclusive start of the rendered slice. */
  start: number;
  /** 0-based exclusive end of the rendered slice. */
  end: number;
  /** 1-based first visible row (0 when empty). */
  from: number;
  /** 1-based last visible row (0 when empty). */
  to: number;
  /** Number of rendered rows. */
  size: number;
  /** True when only a bounded slice of the loaded prefix is rendered. */
  windowed: boolean;
}

export function historyWindowView<R>(
  ledger: ReadonlyArray<R>,
  visibleCount: number,
  anchorIndex: number | null = null,
): HistoryWindowView<R> {
  const total = ledger.length;
  const loaded = Math.max(0, Math.min(total, Number.isFinite(visibleCount) ? Math.floor(visibleCount) : 0));
  let start = loaded > HISTORY_WINDOW_SIZE ? loaded - HISTORY_WINDOW_SIZE : 0;
  let end = loaded;

  if (anchorIndex !== null && anchorIndex >= 0 && anchorIndex < total && (anchorIndex < start || anchorIndex >= end)) {
    // 目标在默认窗口外：以目标为中心取 300 行（靠近两端时贴边），保证
    // HD-07 的 scrollIntoView 一定能找到真实 DOM 行。
    start = Math.max(0, Math.min(anchorIndex - Math.floor(HISTORY_WINDOW_SIZE / 2), total - HISTORY_WINDOW_SIZE));
    end = Math.min(total, Math.max(anchorIndex + 1, start + HISTORY_WINDOW_SIZE));
  }

  const rows = ledger.slice(start, end);
  return {
    rows,
    total,
    start,
    end,
    from: rows.length === 0 ? 0 : start + 1,
    to: rows.length === 0 ? 0 : end,
    size: rows.length,
    windowed: loaded > HISTORY_WINDOW_SIZE || start > 0,
  };
}
