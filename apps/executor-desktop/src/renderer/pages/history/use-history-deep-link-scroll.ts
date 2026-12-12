import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { HistoryRecordLike } from './history-nav';

/**
 * HD-07：深链目标不在首屏 40 行时，先把 visibleCount 扩到目标下标 +1，
 * 行渲染后再滚到视口中心；visibleCount 变化会重跑，覆盖「加载更早」后的滚动。
 */
export function useHistoryDeepLinkScroll({
  pendingRef,
  ledger,
  selectedId,
  visibleCount,
  layoutRef,
  setVisibleCount,
  scrollIntoView,
}: {
  pendingRef: RefObject<string | null>;
  ledger: ReadonlyArray<HistoryRecordLike>;
  selectedId: string | null;
  visibleCount: number;
  layoutRef: RefObject<HTMLElement | null>;
  setVisibleCount: Dispatch<SetStateAction<number>>;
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
    const rows = layoutRef.current?.querySelectorAll<HTMLElement>('[data-execution-id]');
    const target = rows ? Array.from(rows).find((el) => el.dataset.executionId === id) : null;
    if (!target) return;
    scrollIntoView(target);
    pendingRef.current = null;
  }, [ledger, selectedId, visibleCount, pendingRef, layoutRef, setVisibleCount, scrollIntoView]);
}
