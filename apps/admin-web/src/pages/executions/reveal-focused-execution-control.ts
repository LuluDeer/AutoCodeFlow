import { useEffect, useState, type FocusEvent } from 'react';

/** 原生 Tab 不会主动避开覆盖其焦点的列表内 sticky dock。 */
export function revealFocusedExecutionControl(event: FocusEvent<HTMLDivElement>) {
  const { currentTarget: list, target } = event;
  if (!(target instanceof HTMLElement) || !target.closest('.lpx-card') || !target.matches(':focus-visible')) return;
  requestAnimationFrame(() => {
    if (document.activeElement !== target || !list.contains(target)) return;
    const dock = list.querySelector('[data-testid="executions-bulkbar"][data-state="open"]');
    if (!dock) return;
    const control = target.closest('label.ant-checkbox-wrapper') ?? target;
    const rect = control.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();
    const focusRingGap = 4;
    if (
      rect.top < dockRect.bottom && rect.bottom + focusRingGap > dockRect.top &&
      rect.left < dockRect.right && rect.right > dockRect.left
    ) {
      window.scrollBy({ top: rect.bottom + focusRingGap - dockRect.top, behavior: 'instant' });
    }
  });
}

export function useExecutionSelection() {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // 第一次勾选会新增吸底工具条；为靠近屏幕底边的卡片 / 行预留其高度。
  useEffect(() => {
    if (!selectedIds.length) return;
    const row = document.activeElement?.closest('.exec-history :is(.lpx-card, tr[data-row-key])');
    row?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [selectedIds]);
  return [selectedIds, setSelectedIds] as const;
}
