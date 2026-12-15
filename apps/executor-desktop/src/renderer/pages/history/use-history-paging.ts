import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ipcErrorMessage } from '../../ipc-error';
import { createHistoryTexts } from './history-copy';
import { oldestHistoryCursor, type HistoryPageEnvelope } from './history-cursor';
import { pageHistoryUntilFound, type HistoryRecordLike } from './history-nav';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';

const t = createHistoryTexts(createCfgTexts(resolveRendererLocale(() => navigator.language)));

export type DeepLinkPagingStatus = 'found' | 'missing' | 'error' | 'busy' | 'unsupported';

export interface HistoryPagingView {
  loading: boolean;
  hasMore: boolean;
  error: string | null;
  loadOlder: () => void;
  /** R399 DL-10：为深链自动向前翻页；found 时目标已并入 records。 */
  pageUntilFound: (executionId: string) => Promise<DeepLinkPagingStatus>;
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
    // 失败计数基线一并复位：否则刷新/清空后旧基线仍挂着，新出现的读取失败
    // 可能因「数量 ≤ 旧基线」永远不再弹出 notice。
    noticedErrors.current = 0;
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

  const pageUntilFound = useCallback(async (executionId: string): Promise<DeepLinkPagingStatus> => {
    const api = window.electronAPI;
    if (inFlight.current) return 'busy';
    if (!executionId || typeof api?.getHistoryBefore !== 'function') {
      onNotice({ kind: 'err', text: t('history.notice.deepLinkMissing') });
      return 'unsupported';
    }
    if (records.some((record) => record.executionId === executionId)) return 'found';
    inFlight.current = true;
    setLoading(true);
    setError(null);
    try {
      const result = await pageHistoryUntilFound<T>({
        executionId,
        records,
        cursorOf: oldestHistoryCursor,
        fetchPage: (before) => api.getHistoryBefore(before) as Promise<HistoryPageEnvelope<T>>,
        // 翻到的页并入累计台账；窗口说明（共 N 条）随 records 自然更新。
        onPage: (fresh) => {
          setRecords((current) => {
            const known = new Set(current.map((record) => record.executionId));
            return [...current, ...fresh.filter((record) => !known.has(record.executionId))];
          });
        },
      });
      if (result.pages > 0) setHasMore(result.hasMore);
      if (result.status === 'error') setError(result.error ?? t('history.notice.deepLinkMissing'));
      if (result.status === 'found' && result.pages > 0) {
        onNotice({ kind: 'ok', text: t('history.notice.deepLinkLoaded', result.total) });
      }
      if (result.status === 'missing') {
        onNotice({ kind: 'err', text: t('history.notice.deepLinkMissing') });
      }
      return result.status;
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [records, setRecords, onNotice]);

  return { loading, hasMore, error, loadOlder, pageUntilFound };
}
