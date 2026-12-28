/**
 * Floating selection-quote toolbar for the Web Workbench timeline.
 *
 * Monitors text selections inside `containerRef`, ignores interactive controls
 * and short selections (< 3 chars by default), clamps coordinates to the viewport,
 * and offers:
 *  - "Quote & ask" (引用追问): formats selection as Markdown `> ...` (with optional step #).
 *  - "Fork & ask" (新分支追问): shown when `onForkQuote` is provided (connects to F3 branching).
 *
 * Automatically dismisses on outside click, Escape, scroll, or viewport resize.
 * Portaled to `document.body` so ancestor container-query / overflow contexts never
 * clip or shift `position: fixed` coordinates.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Button, Tag, Tooltip, theme } from 'antd';
import { BranchesOutlined, MessageOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  SELECTION_QUOTE_MAX_CHARS,
  SELECTION_QUOTE_MIN_CHARS,
  SELECTION_QUOTE_TOOLBAR_HEIGHT,
  SELECTION_QUOTE_TOOLBAR_WIDTH,
  formatSelectionQuote,
  selectionQuotePlacement,
  selectionQuoteStateOf,
  type SelectionQuoteState,
} from './selection-quote';

const TOOLBAR_TEST_ID = 'workbench-selection-quote';
const TOOLBAR_SELECTOR = `[data-testid="${TOOLBAR_TEST_ID}"]`;

export interface SelectionQuotePayload {
  /** Formatted Markdown blockquote (`> ...`, optionally prefixed with source step #). */
  quotedText: string;
  /** Cleaned plain text selected by the user (without `> ` prefix). */
  rawText: string;
  /** Optional source step sequence number detected from `[data-step-seq]`. */
  stepSeq?: number;
  /** True when the quote exceeded `maxChars` and was truncated with `> …`. */
  truncated: boolean;
}

export interface WorkbenchSelectionQuoteBarProps {
  /** Ref pointing to the timeline or message container whose text can be quoted. */
  containerRef: RefObject<HTMLElement | null>;
  /** Invoked when the user clicks "引用追问" / "Quote & ask". */
  onQuote: (quotedText: string, meta: SelectionQuotePayload) => void;
  /** Optional callback for "新分支追问" / "Fork & ask" (F3 branch integration). Hidden when omitted. */
  onForkQuote?: (quotedText: string, meta: SelectionQuotePayload) => void;
  /** Disable selection tracking and hide the floating bar. */
  disabled?: boolean;
  /** Minimum trimmed characters required to display the bar (default: 3). */
  minChars?: number;
  /** Maximum formatted quote length (default: 4000). */
  maxChars?: number;
  /** Fixed layer z-index (default: 1050). */
  zIndex?: number;
}

function clearBrowserSelection(): void {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return;
  try {
    window.getSelection()?.removeAllRanges?.();
  } catch { /* ignore synthetic selection errors */ }
}

function useSelectionQuoteTracker(
  containerRef: RefObject<HTMLElement | null>,
  disabled: boolean,
  minChars: number,
  maxChars: number,
) {
  const [quoteState, setQuoteState] = useState<SelectionQuoteState | null>(null);
  const draggingRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  const dismiss = useCallback(() => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setQuoteState(null);
  }, []);

  const readCurrentSelection = useCallback((): SelectionQuoteState | null => {
    if (disabled || typeof window === 'undefined' || typeof window.getSelection !== 'function') {
      return null;
    }
    const container = containerRef.current;
    if (!container) return null;
    const viewport = {
      width: window.innerWidth || document.documentElement?.clientWidth || 0,
      height: window.innerHeight || document.documentElement?.clientHeight || 0,
    };
    return selectionQuoteStateOf({
      container,
      selection: window.getSelection(),
      viewport,
      minChars,
      maxChars,
    });
  }, [containerRef, disabled, maxChars, minChars]);

  const scheduleSync = useCallback(() => {
    if (disabled) {
      setQuoteState(null);
      return;
    }
    if (typeof requestAnimationFrame !== 'function') {
      setQuoteState(readCurrentSelection());
      return;
    }
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      setQuoteState(readCurrentSelection());
    });
  }, [disabled, readCurrentSelection]);

  useEffect(() => {
    if (disabled) dismiss();
  }, [disabled, dismiss]);

  useEffect(() => {
    if (disabled || typeof document === 'undefined' || typeof window === 'undefined') return undefined;

    const isInsideToolbar = (target: EventTarget | null) => {
      const el = target as Element | null;
      return Boolean(el && typeof el.closest === 'function' && el.closest(TOOLBAR_SELECTOR));
    };

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (isInsideToolbar(event.target)) return;
      const container = containerRef.current;
      if (container && event.target instanceof Node && container.contains(event.target)) {
        draggingRef.current = true;
      }
      dismiss();
    };

    const handlePointerUp = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const wasDragging = draggingRef.current;
      draggingRef.current = false;
      if (isInsideToolbar(event.target)) return;
      const container = containerRef.current;
      if (wasDragging || (container && event.target instanceof Node && container.contains(event.target))) {
        scheduleSync();
      }
    };

    const handleTouchEnd = () => {
      const wasDragging = draggingRef.current;
      draggingRef.current = false;
      if (wasDragging) scheduleSync();
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return;
      const container = containerRef.current;
      if (!container) return;
      const anchor = window.getSelection?.()?.anchorNode ?? null;
      const inside = (document.activeElement && container.contains(document.activeElement))
        || (anchor && container.contains(anchor));
      if (inside) scheduleSync();
    };

    const handleSelectionChange = () => {
      if (draggingRef.current) return;
      const sel = window.getSelection?.();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setQuoteState((prev) => (prev ? null : prev));
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      clearBrowserSelection();
      dismiss();
    };

    const handleScrollOrResize = () => {
      setQuoteState((prev) => (prev ? null : prev));
    };

    document.addEventListener('mousedown', handlePointerDown, true);
    document.addEventListener('touchstart', handlePointerDown, { capture: true, passive: true });
    document.addEventListener('mouseup', handlePointerUp);
    document.addEventListener('touchend', handleTouchEnd, { passive: true });
    document.addEventListener('keyup', handleKeyUp);
    document.addEventListener('selectionchange', handleSelectionChange);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);

    return () => {
      if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      document.removeEventListener('mousedown', handlePointerDown, true);
      document.removeEventListener('touchstart', handlePointerDown, true);
      document.removeEventListener('mouseup', handlePointerUp);
      document.removeEventListener('touchend', handleTouchEnd);
      document.removeEventListener('keyup', handleKeyUp);
      document.removeEventListener('selectionchange', handleSelectionChange);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [containerRef, disabled, dismiss, scheduleSync]);

  return { quoteState, dismiss };
}

export function WorkbenchSelectionQuoteBar({
  containerRef,
  onQuote,
  onForkQuote,
  disabled = false,
  minChars = SELECTION_QUOTE_MIN_CHARS,
  maxChars = SELECTION_QUOTE_MAX_CHARS,
  zIndex = 1050,
}: WorkbenchSelectionQuoteBarProps) {
  const { t, i18n } = useTranslation();
  const { token } = theme.useToken();
  const isEn = (i18n.language || '').toLowerCase().startsWith('en');

  const { quoteState, dismiss } = useSelectionQuoteTracker(containerRef, disabled, minChars, maxChars);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [toolbarSize, setToolbarSize] = useState({
    width: SELECTION_QUOTE_TOOLBAR_WIDTH,
    height: SELECTION_QUOTE_TOOLBAR_HEIGHT,
  });

  useLayoutEffect(() => {
    const node = toolbarRef.current;
    if (!quoteState || !node) return;
    const { offsetWidth: width, offsetHeight: height } = node;
    if (width > 0 && height > 0) {
      setToolbarSize((prev) => (
        Math.abs(prev.width - width) <= 1 && Math.abs(prev.height - height) <= 1
          ? prev
          : { width, height }
      ));
    }
  }, [quoteState, onForkQuote]);

  const buildPayload = useCallback((state: SelectionQuoteState): SelectionQuotePayload | null => {
    const sourceLabel = state.stepSeq !== undefined
      ? t('workbench.selectionQuote.stepSource', {
        seq: state.stepSeq,
        defaultValue: isEn ? 'Step #{{seq}}' : '步骤 #{{seq}}',
      })
      : undefined;
    const formatted = formatSelectionQuote(state.source, { stepSeq: state.stepSeq, sourceLabel, maxChars });
    if (!formatted.text) return null;
    return {
      quotedText: formatted.text,
      rawText: formatted.rawText,
      ...(state.stepSeq !== undefined ? { stepSeq: state.stepSeq } : {}),
      truncated: formatted.truncated,
    };
  }, [isEn, maxChars, t]);

  const triggerAction = (handler: (quotedText: string, meta: SelectionQuotePayload) => void) => {
    if (!quoteState) return;
    const payload = buildPayload(quoteState);
    clearBrowserSelection();
    dismiss();
    if (payload) handler(payload.quotedText, payload);
  };

  if (disabled || !quoteState) return null;
  const placement = selectionQuotePlacement(quoteState.rect, quoteState.viewport, toolbarSize);
  if (!placement.visible) return null;

  const quoteLabel = t('workbench.selectionQuote.quoteAsk', { defaultValue: isEn ? 'Quote & ask' : '引用追问' });
  const forkLabel = t('workbench.selectionQuote.forkAsk', { defaultValue: isEn ? 'Fork & ask' : '新分支追问' });

  const barNode = (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={t('workbench.selectionQuote.aria', { defaultValue: isEn ? 'Selection quote actions' : '划词引用追问工具条' })}
      data-testid={TOOLBAR_TEST_ID}
      data-placement={placement.side}
      onMouseDown={(event) => { event.preventDefault(); }}
      style={{
        position: 'fixed',
        left: placement.left,
        top: placement.top,
        zIndex,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '4px 6px',
        borderRadius: token.borderRadiusLG,
        border: `1px solid ${token.colorBorderSecondary}`,
        background: token.colorBgElevated,
        boxShadow: token.boxShadowSecondary,
        color: token.colorText,
        userSelect: 'none',
        whiteSpace: 'nowrap',
      }}
    >
      {quoteState.stepSeq !== undefined ? (
        <Tag
          color="blue"
          data-testid="workbench-selection-quote-step"
          style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px', paddingInline: 6, fontVariantNumeric: 'tabular-nums' }}
        >
          #{quoteState.stepSeq}
        </Tag>
      ) : null}

      {quoteState.quote.truncated ? (
        <span data-testid="workbench-selection-quote-truncated" style={{ fontSize: 11, color: token.colorTextSecondary, paddingInline: 2 }}>
          {t('workbench.selectionQuote.truncated', { defaultValue: isEn ? 'Excerpt truncated' : '长引用已截断' })}
        </span>
      ) : null}

      <Tooltip
        title={t('workbench.selectionQuote.quoteAskTip', {
          defaultValue: isEn ? 'Insert selection as blockquote into the composer' : '将选中文本作为引用块填入输入框继续追问',
        })}
        mouseEnterDelay={0.4}
      >
        <Button
          type="primary"
          size="small"
          icon={<MessageOutlined aria-hidden />}
          data-testid="workbench-selection-quote-ask"
          aria-label={quoteLabel}
          onClick={() => triggerAction(onQuote)}
        >
          {quoteLabel}
        </Button>
      </Tooltip>

      {onForkQuote ? (
        <Tooltip
          title={t('workbench.selectionQuote.forkAskTip', {
            defaultValue: isEn ? 'Branch a new conversation thread from this excerpt' : '基于此片段创建新分支继续追问',
          })}
          mouseEnterDelay={0.4}
        >
          <Button
            type="default"
            size="small"
            icon={<BranchesOutlined aria-hidden />}
            data-testid="workbench-selection-quote-fork"
            aria-label={forkLabel}
            onClick={() => triggerAction(onForkQuote)}
          >
            {forkLabel}
          </Button>
        </Tooltip>
      ) : null}
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(barNode, document.body) : barNode;
}

export default WorkbenchSelectionQuoteBar;
