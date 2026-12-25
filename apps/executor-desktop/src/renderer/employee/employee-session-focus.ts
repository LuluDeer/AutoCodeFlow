/**
 * C1 检索命中定位 hook：detail 到达后把 `[data-step-seq="<focusSeq>"]` 滚到视口
 * 中央并短暂高亮。
 *
 * 纪律：
 *  - 只对同一个 focusSeq 应用一次：后续 detail 轮询 / SSE 更新不重复强制滚动；
 *  - 找不到该步骤（不存在 / 被过滤如 system）→ 保持不滚；
 *  - focusSeq 变化时重置「已应用」标记，允许新的定位；
 *  - 不改变步骤内容与结构（高亮只是 SessionMessageList 的 class / data 属性）。
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { SessionDetailView } from './model';

export interface EmployeeSessionFocusResult {
  /** 挂到可滚动容器上的 ref（在其内部按 data-step-seq 查找）。 */
  scrollRef: RefObject<HTMLDivElement | null>;
  /** 当前短暂高亮的 step seq（约 1.6s 后自动清除）。 */
  highlightSeq: number | null;
}

export function useEmployeeSessionFocus(
  focusSeq: number | null | undefined,
  detail: SessionDetailView | null,
): EmployeeSessionFocusResult {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const focusAppliedRef = useRef<number | null>(null);
  const [highlightSeq, setHighlightSeq] = useState<number | null>(null);

  // focusSeq 变化 → 重置「已应用」标记，允许对新的 seq 再定位一次。
  useEffect(() => {
    focusAppliedRef.current = null;
    setHighlightSeq(null);
  }, [focusSeq]);

  // detail 到达后，若 focusSeq 对应步骤已渲染 → 滚到视口中央 + 短暂高亮。
  useEffect(() => {
    if (focusSeq === null || focusSeq === undefined) return;
    if (focusAppliedRef.current === focusSeq) return;
    const root = scrollRef.current;
    if (!root) return;
    const target = Array.from(root.querySelectorAll('[data-step-seq]')).find(
      (node) => node.getAttribute('data-step-seq') === String(focusSeq),
    );
    if (!target) return;
    focusAppliedRef.current = focusSeq;
    if (typeof (target as HTMLElement).scrollIntoView === 'function') {
      (target as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    setHighlightSeq(focusSeq);
  }, [focusSeq, detail]);

  // 高亮短暂保留后自动撤掉。
  useEffect(() => {
    if (highlightSeq === null) return undefined;
    const timer = window.setTimeout(() => setHighlightSeq(null), 1600);
    return () => window.clearTimeout(timer);
  }, [highlightSeq]);

  return { scrollRef, highlightSeq };
}
