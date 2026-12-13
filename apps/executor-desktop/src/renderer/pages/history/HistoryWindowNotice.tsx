import React from 'react';
import type { HistoryWindowView } from './history-window';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

/**
 * PERF-05：窗口化后的可见说明。只有在实际发生窗口裁剪时渲染，顶部与底部
 * 各一条，保证窗内用户始终能知道当前看到的是第几段、一共有多少条。
 */
export default function HistoryWindowNotice({
  position,
  view,
  t,
}: {
  position: 'top' | 'bottom';
  view: HistoryWindowView<unknown>;
  t: Translate;
}): React.JSX.Element | null {
  if (!view.windowed) return null;
  return (
    <div
      className={`historyx-window-note is-${position}`}
      data-testid={`historyx-window-note-${position}`}
      role="status"
    >
      {t('historyx.window.notice', view.size, view.from, view.to, view.total)}
    </div>
  );
}
