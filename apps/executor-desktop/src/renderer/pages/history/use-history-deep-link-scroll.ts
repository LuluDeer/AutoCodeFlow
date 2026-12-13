import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { TAB_SWITCH_EVENT } from '../../tab-switch';
import { historyDeepLinkFromDetail, resolveHistoryDeepLink, type HistoryRecordLike } from './history-nav';
import type { DeepLinkPagingStatus } from './use-history-paging';

/**
 * HD-07：深链目标不在首屏 40 行时，先把 visibleCount 扩到目标下标 +1，
 * 行渲染后再滚到视口中心；visibleCount 变化会重跑，覆盖「加载更早」后的滚动。
 * PERF-05：窗口化后目标还可能落在已加载前缀的顶部（被 300 行窗口裁掉）——
 * 这时设置窗口锚点把目标行带回来，anchor 引起的 windowStart 变化会重跑本
 * effect，下一轮即可找到真实 DOM 行并滚动。
 */
export function useHistoryDeepLinkScroll({
  pendingRef,
  ledger,
  selectedId,
  visibleCount,
  windowStart,
  signal,
  layoutRef,
  setVisibleCount,
  setWindowAnchor,
  scrollIntoView,
}: {
  pendingRef: RefObject<string | null>;
  ledger: ReadonlyArray<HistoryRecordLike>;
  selectedId: string | null;
  visibleCount: number;
  windowStart: number;
  /** 深链信号：同一 selectedId 再次收到深链时也强制重跑。 */
  signal: number;
  layoutRef: RefObject<HTMLElement | null>;
  setVisibleCount: Dispatch<SetStateAction<number>>;
  setWindowAnchor: Dispatch<SetStateAction<number | null>>;
  scrollIntoView: (target: HTMLElement) => void;
}) {
  useEffect(() => {
    const id = pendingRef.current;
    if (!id) return;
    const targetIndex = ledger.findIndex((run) => run.executionId === id);
    if (targetIndex < 0) return;
    if (targetIndex >= visibleCount) {
      setVisibleCount(targetIndex + 1);
      return;
    }
    // 目标在窗口起点之前（更靠「最新」一侧）→ 移动窗口锚点而不是继续
    // 增加 visibleCount（后者只会把窗口越推越远）。
    if (targetIndex < windowStart) {
      setWindowAnchor(targetIndex);
      return;
    }
    const rows = layoutRef.current?.querySelectorAll<HTMLElement>('[data-execution-id]');
    const target = rows ? Array.from(rows).find((el) => el.dataset.executionId === id) : null;
    if (!target) return;
    scrollIntoView(target);
    pendingRef.current = null;
  }, [ledger, selectedId, visibleCount, windowStart, signal, pendingRef, layoutRef, setVisibleCount, setWindowAnchor, scrollIntoView]);
}

/**
 * R399 DL-10：深链的完整编排（消费事件 → 判定命中 → 窗口外自动翻页 → 选中/清理）。
 * 从 HistoryPage 外提，既守住该文件 1033 非注释行/853 主函数行的棘轮，也让
 * 「翻页期间不碰筛选/搜索/选中」成为单一职责：只有最终命中（HD-07）才清筛选。
 * 找不到/无通道时清 pending 并由分页 hook 给出可见提示，不再静默挂起。
 */
export function useHistoryDeepLink<F extends string>({
  records,
  pendingRef,
  dataError,
  pageUntilFound,
  setStatusFilter,
  setTaskFilter,
  setQuery,
  setSelectedId,
}: {
  records: ReadonlyArray<HistoryRecordLike>;
  pendingRef: RefObject<string | null>;
  dataError: string | null;
  pageUntilFound: (executionId: string) => Promise<DeepLinkPagingStatus>;
  setStatusFilter: Dispatch<SetStateAction<F>>;
  setTaskFilter: Dispatch<SetStateAction<string>>;
  setQuery: Dispatch<SetStateAction<string>>;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
}): number {
  const [signal, setSignal] = useState(0);
  const busyRef = useRef(false);
  const linkQueryRef = useRef('');
  // R399：pending 命中已加载记录后只 applyHit 一次，避免首屏 records 为空时排队后永久不消费。
  const pendingAppliedRef = useRef(false);

  const applyHit = useCallback((id: string, query?: string) => {
    setStatusFilter('all' as F);
    setTaskFilter('');
    setQuery(query ?? '');
    setSelectedId(id);
    pendingRef.current = id; pendingAppliedRef.current = true;
    setSignal((value) => value + 1);
  }, [setStatusFilter, setTaskFilter, setQuery, setSelectedId, pendingRef]);

  useEffect(() => {
    const onSwitch = (e: Event) => {
      const link = historyDeepLinkFromDetail((e as CustomEvent).detail);
      if (link.statusFilter) setStatusFilter(link.statusFilter as F);
      if (!link.executionId && !link.query) return;
      const hit = resolveHistoryDeepLink(records, link);
      if (link.executionId && records.some((run) => run.executionId === link.executionId)) {
        applyHit(link.executionId, hit.query);
      } else if (link.executionId) {
        // 目标不在已加载窗口：只排队，不改当前选中/筛选/搜索，交给下面的翻页 effect。
        linkQueryRef.current = link.query ?? '';
        pendingRef.current = link.executionId; pendingAppliedRef.current = false;
        setSignal((value) => value + 1);
      } else if (hit.executionId) {
        applyHit(hit.executionId, hit.query);
      } else if (hit.query !== undefined) {
        setStatusFilter('all' as F);
        setTaskFilter('');
        setQuery(hit.query);
      }
    };
    window.addEventListener(TAB_SWITCH_EVENT, onSwitch);
    return () => window.removeEventListener(TAB_SWITCH_EVENT, onSwitch);
  }, [records, applyHit, setStatusFilter, setTaskFilter, setQuery, pendingRef]);

  useEffect(() => {
    const id = pendingRef.current;
    if (!id || busyRef.current) return;
    if (records.some((run) => run.executionId === id)) {
      if (!pendingAppliedRef.current) applyHit(id);
      return;
    }
    if (records.length === 0) {
      // 首屏数据尚未到达：保留 pending；读取已失败则由页内 error 行交代原因。
      if (dataError) pendingRef.current = null;
      return;
    }
    busyRef.current = true;
    void pageUntilFound(id).then((status) => {
      if (status === 'found') applyHit(id);
      else if (status !== 'busy') pendingRef.current = null;
    }).finally(() => { busyRef.current = false; });
  }, [records, dataError, pageUntilFound, pendingRef, applyHit, signal]);

  return signal;
}
