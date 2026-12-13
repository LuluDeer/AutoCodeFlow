import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ipcErrorMessage } from '../../ipc-error';
import { createHistoryTexts } from './history-copy';
import { oldestHistoryCursor, type HistoryPageEnvelope } from './history-cursor';
import type { HistoryRecordLike } from './history-nav';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';

const t = createHistoryTexts(createCfgTexts(resolveRendererLocale(() => navigator.language)));

export interface HistoryPagingView {
  loading: boolean;
  hasMore: boolean;
  error: string | null;
  loadOlder: () => void;
}

interface UseHistoryPagingOptions<T extends HistoryRecordLike> {
  records: ReadonlyArray<T>;
  setRecords: Dispatch<SetStateAction<T[]>>;
  /** 每次首屏/刷新/清空递增，用于丢弃上一轮的分页游标状态。 */
  resetToken: number;
  onNotice: (notice: { kind: 'ok' | 'err'; text: string }) => void;
}

/**
 * R396 DL-08/09：「加载更早执行」的真分页状态机。
 *
 * 首屏仍走旧 getHistory()（500 条数组，StatusWindow 共享同一契约）；后续每页
 * 走 getHistoryBefore(cursor) 拿信封，去重后追加到累计 records。排序/搜索/
 * 300 行窗口继续消费 HistoryPage 的累计数组，只是数据来源不再局限于内存。
 */
export function useHistoryPaging<T extends HistoryRecordLike>({
  records,
  setRecords,
  resetToken,
  onNotice,
}: UseHistoryPagingOptions<T>): HistoryPagingView {
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const noticedErrors = useRef(0);

  const readErrorCount = records.reduce((count, record) => count + (record.readError ? 1 : 0), 0);
  useEffect(() => {
    setHasMore(true);
    setError(null);
    inFlight.current = false;
  }, [resetToken]);
  useEffect(() => {
    if (readErrorCount > noticedErrors.current) {
      onNotice({ kind: 'err', text: t('history.notice.readErrors', readErrorCount) });
    }
    noticedErrors.current = readErrorCount;
  }, [readErrorCount, onNotice]);

  const loadOlder = useCallback(() => {
    const api = window.electronAPI;
    if (inFlight.current || !hasMore || typeof api?.getHistoryBefore !== 'function') return;
    const before = oldestHistoryCursor(records);
    if (!before) return;
    inFlight.current = true;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const page = await api.getHistoryBefore(before) as HistoryPageEnvelope<T>;
        const incoming = Array.isArray(page?.records) ? page.records : [];
        const seen = new Set(records.map((record) => record.executionId));
        const fresh = incoming.filter((record) => !seen.has(record.executionId));
        setRecords((current) => {
          const known = new Set(current.map((record) => record.executionId));
          return [...current, ...fresh.filter((record) => !known.has(record.executionId))];
        });
        setHasMore(page?.hasMore === true && incoming.length > 0);
      } catch (err) {
        setError(ipcErrorMessage(err));
      } finally {
        inFlight.current = false;
        setLoading(false);
      }
    })();
  }, [records, hasMore, setRecords]);

  return { loading, hasMore, error, loadOlder };
}
