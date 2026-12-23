/**
 * 历史 V2 的深链接线：监听白名单 TabSwitch 事件，已加载立即选中，
 * 未加载则排队并在 active 后沿 cursor 有限翻页。状态仍在页面，hits 只做编排。
 */
import { useEffect, useRef, useState } from 'react';
import { TAB_SWITCH_EVENT } from '../../tab-switch';
import { historyDeepLinkFromDetail, resolveHistoryDeepLink } from '../history/history-nav';
import { historyV2Bridge } from './history-v2-bridge';
import { normalizeHistoryPage, type HistoryStatusFilter, type HistoryV2Record } from './history-v2-data';
import { pageV2UntilFound } from './history-v2-deep-link';

export interface UseHistoryV2DeepLinkOptions {
  active: boolean;
  records: HistoryV2Record[];
  cursor: string | number | null;
  recordsRef: { current: HistoryV2Record[] };
  setRecords: (records: HistoryV2Record[]) => void;
  setCursor: (cursor: string | number | null) => void;
  setHasMore: (hasMore: boolean) => void;
  setStatus: (status: HistoryStatusFilter) => void;
  setQuery: (query: string) => void;
  setSelectedId: (id: string | null) => void;
}

export function useHistoryV2DeepLink({
  active,
  records,
  cursor,
  recordsRef,
  setRecords,
  setCursor,
  setHasMore,
  setStatus,
  setQuery,
  setSelectedId,
}: UseHistoryV2DeepLinkOptions): void {
  const pendingRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const [signal, setSignal] = useState(0);

  // 面板常驻挂载（hidden 切换），监听不依赖 active。
  useEffect(() => {
    const onSwitch = (event: Event): void => {
      const link = historyDeepLinkFromDetail((event as CustomEvent).detail);
      if (link.statusFilter) setStatus(link.statusFilter);
      if (link.executionId) {
        setQuery('');
        if (recordsRef.current.some((record) => record.executionId === link.executionId)) {
          pendingRef.current = null;
          setStatus('all');
          setSelectedId(link.executionId);
        } else {
          pendingRef.current = link.executionId;
          setSignal((value) => value + 1);
        }
        return;
      }
      if (!link.query) return;
      const hit = resolveHistoryDeepLink(recordsRef.current, { query: link.query });
      if (hit.query !== undefined) setQuery(hit.query);
      if (hit.executionId) {
        setStatus('all');
        setSelectedId(hit.executionId);
      }
    };
    window.addEventListener(TAB_SWITCH_EVENT, onSwitch);
    return () => window.removeEventListener(TAB_SWITCH_EVENT, onSwitch);
  }, [recordsRef, setQuery, setSelectedId, setStatus]);

  // 目标不在首屏：沿游标翻页直到命中（有硬上限）；失败/找不到静默停。
  useEffect(() => {
    const pendingId = pendingRef.current;
    if (!pendingId || busyRef.current || !active) return;
    const loaded = recordsRef.current;
    if (loaded.some((record) => record.executionId === pendingId)) {
      pendingRef.current = null;
      setStatus('all');
      setQuery('');
      setSelectedId(pendingId);
      return;
    }
    const api = historyV2Bridge();
    if (loaded.length === 0 || typeof api.getHistoryBefore !== 'function') return;
    busyRef.current = true;
    void pageV2UntilFound({
      executionId: pendingId,
      records: loaded,
      cursor,
      fetchPage: async (before) => normalizeHistoryPage(await api.getHistoryBefore!(before)),
    }).then((result) => {
      if (result.records.length !== loaded.length) {
        recordsRef.current = result.records;
        setRecords(result.records);
        setCursor(result.cursor);
        setHasMore(result.hasMore);
      }
      pendingRef.current = null;
      if (result.status === 'found') {
        setStatus('all');
        setQuery('');
        setSelectedId(pendingId);
      }
    }).catch(() => {
      pendingRef.current = null;
    }).finally(() => {
      busyRef.current = false;
    });
  }, [active, cursor, records, recordsRef, setCursor, setHasMore, setQuery, setRecords, setSelectedId, setStatus, signal]);
}
