import { startOf, type HistoryRecordLike } from './history-nav';

/**
 * R396 DL-08：渲染层游标计算，必须与 main/history-paging.ts 的 historyCursor
 * 逐字同口径：`JSON.stringify([startTime, executionId])`。
 * 主进程分页返回 nextBefore 时直接透传；首屏（旧 getHistory 返回数组）才用它。
 */
export function oldestHistoryCursor(records: ReadonlyArray<HistoryRecordLike>): string | null {
  let oldest: HistoryRecordLike | null = null;
  let oldestStart = 0;
  for (const record of records) {
    if (!record.executionId) continue;
    const start = startOf(record);
    if (
      !oldest
      || start < oldestStart
      || (start === oldestStart && record.executionId < oldest.executionId)
    ) {
      oldest = record;
      oldestStart = start;
    }
  }
  return oldest ? JSON.stringify([oldestStart, oldest.executionId]) : null;
}

export interface HistoryPageEnvelope<T> {
  records: T[];
  readErrors?: Array<{ file?: string; executionId?: string; reason?: string }>;
  nextBefore?: string | null;
  hasMore?: boolean;
  total?: number;
}
