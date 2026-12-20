/**
 * R15 对话选区引用工具条：单实例浮动按钮，点击只触发 onQuote。
 *
 * 位置由纯 helper `selectionQuotePlacement` 计算（fixed + 视口坐标）；
 * 颜色沿用既有语义 token，不新增配色。工具条挂载期间自行接管 Esc / 点击空白隐藏，
 * 避免 ConversationPane 增加全局快捷键监听。键盘可达性依赖原生 <button>：
 * Tab 聚焦、Enter/Space 触发 click。
 */
import React, { useEffect, useRef } from 'react';
import { Quote } from 'lucide-react';
import {
  selectionQuotePlacement,
  type SelectionQuoteRect,
  type SelectionQuoteViewport,
} from '../conversation/selection-quote';
import { selectionQuoteT } from '../conversation/selection-quote-texts';

export interface SelectionQuoteToolbarProps {
  rect: SelectionQuoteRect;
  viewport: SelectionQuoteViewport;
  truncated?: boolean;
  onQuote: () => void;
  onDismiss?: () => void;
}

const TOOLBAR_SELECTOR = '[data-testid="wb-selection-quote"]';

export default function SelectionQuoteToolbar({
  rect,
  viewport,
  truncated = false,
  onQuote,
  onDismiss,
}: SelectionQuoteToolbarProps): React.JSX.Element | null {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      // Esc 隐藏时同步清掉选区，避免滚动区随后的 keyup/scroll 把工具条再次唤出。
      const selection = typeof window !== 'undefined' && typeof window.getSelection === 'function'
        ? window.getSelection()
        : null;
      if (selection && typeof selection.removeAllRanges === 'function') selection.removeAllRanges();
      dismissRef.current?.();
    };
    const handleMouseDown = (event: MouseEvent): void => {
      const target = event.target as Element | null;
      if (target && typeof target.closest === 'function' && target.closest(TOOLBAR_SELECTOR)) return;
      dismissRef.current?.();
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleMouseDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleMouseDown, true);
    };
  }, []);

  const placement = selectionQuotePlacement(rect, viewport);
  if (!placement.visible) return null;

  return (
    <div
      role="toolbar"
      aria-label={selectionQuoteT('selectionQuote.aria')}
      data-testid="wb-selection-quote"
      className="wb-selection-quote fixed z-40 flex items-center gap-1.5 rounded-lg border border-border-default bg-elevated px-1.5 py-1 text-ui-xs text-fg-primary shadow-md"
      style={{ left: placement.left, top: placement.top }}
      onMouseDown={(event) => { event.preventDefault(); }}
    >
      {truncated ? (
        <span
          className="whitespace-nowrap px-1 text-fg-muted"
          data-testid="wb-selection-quote-truncated"
        >
          {selectionQuoteT('selectionQuote.truncated')}
        </span>
      ) : null}
      <button
        type="button"
        data-testid="wb-selection-quote-button"
        aria-label={selectionQuoteT('selectionQuote.action')}
        title={selectionQuoteT('selectionQuote.action')}
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border-subtle bg-subtle px-2 py-1 text-ui-xs font-medium text-fg-primary transition-colors hover:bg-menu-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        onClick={onQuote}
      >
        <Quote className="size-3 text-fg-muted" aria-hidden="true" />
        <span>{selectionQuoteT('selectionQuote.action')}</span>
      </button>
    </div>
  );
}
