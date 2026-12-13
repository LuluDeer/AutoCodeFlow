import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { HistoryRecordLike } from './history-nav';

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
