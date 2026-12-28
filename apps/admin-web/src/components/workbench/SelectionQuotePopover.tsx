/**
 * Wave 58 FE-9 — SelectionQuotePopover (inspired by R7 + R8 + R10).
 *
 * Floating quick-action popover attached safely to a workbench timeline
 * container `ref` (`containerRef`):
 *  - Tracks selections via `mouseup`, `keyup`, and `selectionchange`.
 *  - Ignores selections inside `<input>`, `<textarea>`, `contentEditable`,
 *    or outside `[minChars, maxChars]` (default `4..4000` chars).
 *  - Computes viewport-clamped `position: fixed` coordinates above the
 *    selection rect (flipping below when space above is insufficient) with
 *    zero reflow and GPU-composited pop-in (`opacity` + `transform`).
 *  - Offers 3 crisp 1-click actions:
 *      1. "Quote to Composer" (`> quoted text\n\n` via `onQuoteToComposer`)
 *      2. "Ask /btw" (`onAskBtw(rawText)`)
 *      3. "Copy" (`copyText(rawText)`)
 *  - Dismisses cleanly on `Escape`, outside click, scroll, or resize.
 *  - Zero XSS: renders plain text strictly (`textContent` / React text nodes).
 */
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  CheckOutlined,
  CopyOutlined,
  MessageOutlined,
  QuestionCircleOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../utils/clipboard';
import { groupDigits } from '../../utils/number-format';
import './workbench-ux-wave58.css';

export const SELECTION_POPOVER_MIN_CHARS = 4;
export const SELECTION_POPOVER_MAX_CHARS = 4000;
export const DEFAULT_POPOVER_WIDTH = 344;
export const DEFAULT_POPOVER_HEIGHT = 38;
export const DEFAULT_POPOVER_GAP = 10;
export const DEFAULT_POPOVER_MARGIN = 10;

const COPIED_DISMISS_DELAY_MS = 650;
const ZERO_WIDTH_RE = /[\u180E\u200B-\u200D\u2060\uFEFF]/g;
const IGNORED_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON']);
const IGNORED_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'button']);

export interface SelectionRectLike {
  left: number;
  top: number;
  right?: number;
  bottom?: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface PopoverSizeOptions {
  popoverWidth?: number;
  popoverHeight?: number;
  gap?: number;
  margin?: number;
}

export interface ClampedPopoverPosition {
  left: number;
  top: number;
  placement: 'above' | 'below';
  arrowLeft: number;
}

export interface SelectionQuotePopoverProps {
  /** Container ref whose text selections trigger the floating popover. */
  containerRef: RefObject<HTMLElement | null>;
  /** Triggered when clicking "Quote to Composer"; passes Markdown blockquote and raw text. */
  onQuoteToComposer?: (quotedMarkdown: string, rawText: string) => void;
  /** Triggered when clicking "Ask /btw"; passes the clean raw selection text. */
  onAskBtw?: (rawText: string) => void;
  /** Optional callback notified after clicking "Copy". */
  onCopy?: (rawText: string, ok: boolean) => void;
  /** Disable selection tracking and immediately dismiss any open popover. */
  disabled?: boolean;
  /** Minimum trimmed character count required to display popover (default: 4). */
  minChars?: number;
  /** Maximum trimmed character count allowed (default: 4000). */
  maxChars?: number;
  /** Whether to show the "Ask /btw" action (default: true). */
  showBtwAction?: boolean;
  /** Optional fixed z-index override (default: 1060). */
  zIndex?: number;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: 'zh' | 'en';
  className?: string;
  style?: CSSProperties;
}

interface PopoverCopy {
  readonly toolbarAria: string;
  readonly quoteLabel: string;
  readonly quoteTitle: string;
  readonly btwLabel: string;
  readonly btwTitle: string;
  readonly copyLabel: string;
  readonly copiedLabel: string;
  readonly copyTitle: string;
  readonly charsSelected: (count: number) => string;
}

const EN_COPY: PopoverCopy = {
  toolbarAria: 'Selection quick actions',
  quoteLabel: 'Quote to Composer',
  quoteTitle: 'Insert selection as a Markdown blockquote into the composer',
  btwLabel: 'Ask /btw',
  btwTitle: 'Ask a read-only /btw side question about this excerpt',
  copyLabel: 'Copy',
  copiedLabel: 'Copied',
  copyTitle: 'Copy selected text to clipboard',
  charsSelected: (count) => `${groupDigits(count)} chars selected`,
};

const ZH_COPY: PopoverCopy = {
  toolbarAria: '划词快捷操作',
  quoteLabel: '引用到输入框',
  quoteTitle: '将选中文本作为 Markdown 引用块插入输入框',
  btwLabel: '追问 /btw',
  btwTitle: '针对选中片段发起只读 /btw 旁路追问',
  copyLabel: '复制',
  copiedLabel: '已复制',
  copyTitle: '复制选中文本到剪贴板',
  charsSelected: (count) => `已选 ${groupDigits(count)} 字符`,
};

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

function trimHighSurrogate(text: string): string {
  if (text.length === 0) return text;
  const lastCode = text.charCodeAt(text.length - 1);
  return lastCode >= 0xd800 && lastCode <= 0xdbff ? text.slice(0, -1) : text;
}

/**
 * Pure helper: clean plain text and format as a Markdown blockquote ending
 * with `\n\n` (`> line 1\n> line 2\n\n`), bounded safely to `maxChars`.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function formatMarkdownBlockquote(
  raw: string,
  maxChars: number = SELECTION_POPOVER_MAX_CHARS,
): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(ZERO_WIDTH_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!cleaned) return '';

  const limit =
    typeof maxChars === 'number' && Number.isFinite(maxChars) && maxChars > 0
      ? Math.floor(maxChars)
      : SELECTION_POPOVER_MAX_CHARS;

  const quotedBody = cleaned
    .split('\n')
    .map((line) => {
      const trimmedLine = line.trimEnd();
      return trimmedLine.length > 0 ? `> ${trimmedLine}` : '>';
    })
    .join('\n');

  const full = `${quotedBody}\n\n`;
  if (full.length <= limit) return full;

  const suffix = '…\n\n';
  if (limit <= suffix.length + 2) {
    return `> ${suffix}`;
  }

  const budget = limit - suffix.length;
  const sliced = trimHighSurrogate(quotedBody.slice(0, budget)).replace(/[ \t]+$/, '');
  const safeBody = sliced.length >= 2 ? sliced : '> ';
  return `${safeBody}${suffix}`;
}

/**
 * Pure helper: compute viewport-clamped `position: fixed` coordinates placed
 * above the selection rect (or flipped below when vertical headroom is tight).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function computeClampedPopoverPosition(
  rect: SelectionRectLike,
  viewport: ViewportSize,
  options?: PopoverSizeOptions,
): ClampedPopoverPosition {
  const vw = Math.max(0, finiteOr(viewport.width, 0));
  const vh = Math.max(0, finiteOr(viewport.height, 0));
  const popoverWidth = Math.max(40, finiteOr(options?.popoverWidth, DEFAULT_POPOVER_WIDTH));
  const popoverHeight = Math.max(20, finiteOr(options?.popoverHeight, DEFAULT_POPOVER_HEIGHT));
  const gap = Math.max(0, finiteOr(options?.gap, DEFAULT_POPOVER_GAP));
  const margin = Math.max(0, finiteOr(options?.margin, DEFAULT_POPOVER_MARGIN));

  const rectLeft = finiteOr(rect.left, 0);
  const rectTop = finiteOr(rect.top, 0);
  const rectWidth = Math.max(0, finiteOr(rect.width, 0));
  const rectHeight = Math.max(0, finiteOr(rect.height, 0));
  const rectRight = finiteOr(rect.right, rectLeft + rectWidth);
  const rectBottom = finiteOr(rect.bottom, rectTop + rectHeight);

  const anchorX = rectLeft + Math.max(0, rectRight - rectLeft) / 2;
  const maxLeft = Math.max(margin, vw - popoverWidth - margin);
  const left = Math.round(clamp(anchorX - popoverWidth / 2, margin, maxLeft));

  const aboveTop = rectTop - popoverHeight - gap;
  const belowTop = rectBottom + gap;
  const maxTop = Math.max(margin, vh - popoverHeight - margin);

  let placement: 'above' | 'below';
  let top: number;

  if (aboveTop >= margin) {
    placement = 'above';
    top = Math.round(clamp(aboveTop, margin, maxTop));
  } else if (belowTop + popoverHeight <= vh - margin) {
    placement = 'below';
    top = Math.round(clamp(belowTop, margin, maxTop));
  } else {
    const spaceAbove = rectTop;
    const spaceBelow = vh - rectBottom;
    placement = spaceAbove >= spaceBelow ? 'above' : 'below';
    top = Math.round(clamp(placement === 'above' ? aboveTop : belowTop, margin, maxTop));
  }

  const arrowLeft = Math.round(clamp(anchorX - left, 16, Math.max(16, popoverWidth - 16)));

  return { left, top, placement, arrowLeft };
}

function elementOf(node: Node | null): HTMLElement | null {
  if (!node) return null;
  if (node.nodeType === Node.ELEMENT_NODE) return node as HTMLElement;
  return node.parentElement;
}

function isEditableElement(el: HTMLElement | null): boolean {
  let cur: HTMLElement | null = el;
  while (cur) {
    if (IGNORED_TAGS.has(cur.tagName)) return true;
    if (cur.isContentEditable === true) return true;
    const ceAttr = cur.getAttribute('contenteditable');
    if (ceAttr !== null && ceAttr.toLowerCase() !== 'false') return true;
    const role = cur.getAttribute('role')?.toLowerCase();
    if (role && IGNORED_ROLES.has(role)) return true;
    if (cur.getAttribute('data-selection-quote-ignore') === 'true') return true;
    cur = cur.parentElement;
  }
  return false;
}

function clearBrowserSelection(): void {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return;
  try {
    window.getSelection()?.removeAllRanges?.();
  } catch {
    /* ignore synthetic selection errors */
  }
}

interface ActiveSelectionState {
  rawText: string;
  rect: SelectionRectLike;
}

export const SelectionQuotePopover = memo(function SelectionQuotePopover({
  containerRef,
  onQuoteToComposer,
  onAskBtw,
  onCopy,
  disabled = false,
  minChars = SELECTION_POPOVER_MIN_CHARS,
  maxChars = SELECTION_POPOVER_MAX_CHARS,
  showBtwAction = true,
  zIndex = 1060,
  locale,
  className,
  style,
}: SelectionQuotePopoverProps) {
  const { i18n } = useTranslation();
  const resolvedLang = locale ?? i18n.resolvedLanguage ?? i18n.language ?? 'zh';
  const isEn = resolvedLang.toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const [selectionState, setSelectionState] = useState<ActiveSelectionState | null>(null);
  const [copied, setCopied] = useState(false);
  const [measuredSize, setMeasuredSize] = useState<{ width: number; height: number }>({
    width: DEFAULT_POPOVER_WIDTH,
    height: DEFAULT_POPOVER_HEIGHT,
  });

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const isPointerDownRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    clearCopyTimer();
    setCopied(false);
    setSelectionState(null);
  }, [clearCopyTimer]);

  const readValidSelection = useCallback((): ActiveSelectionState | null => {
    if (disabled || typeof window === 'undefined' || typeof window.getSelection !== 'function') {
      return null;
    }
    const container = containerRef.current;
    if (!container) return null;

    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (
      activeEl &&
      !popoverRef.current?.contains(activeEl) &&
      (IGNORED_TAGS.has(activeEl.tagName) ||
        activeEl.isContentEditable === true ||
        (activeEl.getAttribute('contenteditable') !== null &&
          activeEl.getAttribute('contenteditable')?.toLowerCase() !== 'false'))
    ) {
      return null;
    }

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

    const range = sel.getRangeAt(0);
    const commonEl = elementOf(range.commonAncestorContainer);
    const startEl = elementOf(range.startContainer);
    const endEl = elementOf(range.endContainer);

    if (
      !container.contains(range.commonAncestorContainer) ||
      !container.contains(range.startContainer) ||
      !container.contains(range.endContainer)
    ) {
      return null;
    }

    if (
      (popoverRef.current &&
        (popoverRef.current.contains(range.startContainer) ||
          popoverRef.current.contains(range.endContainer))) ||
      isEditableElement(commonEl) ||
      isEditableElement(startEl) ||
      isEditableElement(endEl)
    ) {
      return null;
    }

    const rawText = (sel.toString() || range.toString()).replace(ZERO_WIDTH_RE, '').trim();
    if (rawText.length < minChars || rawText.length > maxChars) {
      return null;
    }

    let rawRect = range.getBoundingClientRect();
    if (rawRect.width === 0 && rawRect.height === 0) {
      const clientRects = typeof range.getClientRects === 'function' ? range.getClientRects() : null;
      if (clientRects && clientRects.length > 0) {
        rawRect = clientRects[0];
      }
    }
    if (rawRect.width === 0 && rawRect.height === 0) {
      return null;
    }

    return {
      rawText,
      rect: {
        left: rawRect.left,
        top: rawRect.top,
        right: rawRect.right,
        bottom: rawRect.bottom,
        width: rawRect.width,
        height: rawRect.height,
      },
    };
  }, [containerRef, disabled, maxChars, minChars]);

  const syncSelection = useCallback(() => {
    const next = readValidSelection();
    if (!next) {
      setSelectionState((prev) => (prev ? null : prev));
      return;
    }
    clearCopyTimer();
    setCopied(false);
    setSelectionState(next);
  }, [clearCopyTimer, readValidSelection]);

  useEffect(() => {
    if (disabled) {
      dismiss();
      return;
    }

    const isInsidePopover = (target: EventTarget | null): boolean =>
      Boolean(target instanceof Node && popoverRef.current?.contains(target));

    const handleMouseDown = (event: MouseEvent) => {
      if (isInsidePopover(event.target)) return;
      const container = containerRef.current;
      if (container && event.target instanceof Node && container.contains(event.target)) {
        isPointerDownRef.current = true;
      }
      dismiss();
    };

    const handleMouseUp = (event: MouseEvent) => {
      const wasDown = isPointerDownRef.current;
      isPointerDownRef.current = false;
      if (event.button !== 0 || isInsidePopover(event.target)) return;
      const container = containerRef.current;
      if (wasDown || (container && event.target instanceof Node && container.contains(event.target))) {
        syncSelection();
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return;
      if (isInsidePopover(event.target)) return;
      syncSelection();
    };

    const handleSelectionChange = () => {
      if (isPointerDownRef.current) return;
      syncSelection();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      dismiss();
    };

    const handleScrollOrResize = () => {
      dismiss();
    };

    document.addEventListener('mousedown', handleMouseDown, true);
    document.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('keyup', handleKeyUp);
    document.addEventListener('selectionchange', handleSelectionChange);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);

    return () => {
      document.removeEventListener('mousedown', handleMouseDown, true);
      document.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('keyup', handleKeyUp);
      document.removeEventListener('selectionchange', handleSelectionChange);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [containerRef, disabled, dismiss, syncSelection]);

  useEffect(() => clearCopyTimer, [clearCopyTimer]);

  useLayoutEffect(() => {
    const node = popoverRef.current;
    if (!selectionState || !node) return;
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    if (width > 0 && height > 0) {
      setMeasuredSize((prev) =>
        Math.abs(prev.width - width) <= 1 && Math.abs(prev.height - height) <= 1
          ? prev
          : { width, height },
      );
    }
  }, [selectionState, isEn, copied, showBtwAction]);

  const handleQuoteClick = useCallback(() => {
    if (!selectionState) return;
    const rawText = selectionState.rawText;
    const quotedMarkdown = formatMarkdownBlockquote(rawText, maxChars);
    clearBrowserSelection();
    dismiss();
    onQuoteToComposer?.(quotedMarkdown, rawText);
  }, [dismiss, maxChars, onQuoteToComposer, selectionState]);

  const handleBtwClick = useCallback(() => {
    if (!selectionState) return;
    const rawText = selectionState.rawText;
    clearBrowserSelection();
    dismiss();
    onAskBtw?.(rawText);
  }, [dismiss, onAskBtw, selectionState]);

  const handleCopyClick = useCallback(async () => {
    if (!selectionState) return;
    const rawText = selectionState.rawText;
    const ok = await copyText(rawText);
    onCopy?.(rawText, ok);
    if (ok) {
      setCopied(true);
      clearCopyTimer();
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        clearBrowserSelection();
        setCopied(false);
        setSelectionState(null);
      }, COPIED_DISMISS_DELAY_MS);
    }
  }, [clearCopyTimer, onCopy, selectionState]);

  const handleToolbarKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
        return;
      }
      if (
        event.key !== 'ArrowRight' &&
        event.key !== 'ArrowLeft' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return;
      }
      const root = popoverRef.current;
      if (!root) return;
      const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      if (buttons.length === 0) return;
      const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
      let nextIdx = idx;
      if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = buttons.length - 1;
      else if (event.key === 'ArrowRight') nextIdx = idx < 0 ? 0 : (idx + 1) % buttons.length;
      else if (event.key === 'ArrowLeft')
        nextIdx = idx < 0 ? buttons.length - 1 : (idx - 1 + buttons.length) % buttons.length;
      event.preventDefault();
      buttons[nextIdx]?.focus();
    },
    [dismiss],
  );

  if (!selectionState || disabled) return null;

  const viewport: ViewportSize =
    typeof window !== 'undefined'
      ? {
          width: window.innerWidth || document.documentElement?.clientWidth || 1024,
          height: window.innerHeight || document.documentElement?.clientHeight || 768,
        }
      : { width: 1024, height: 768 };

  const position = computeClampedPopoverPosition(selectionState.rect, viewport, {
    popoverWidth: measuredSize.width,
    popoverHeight: measuredSize.height,
  });

  const popoverNode = (
    <div
      ref={popoverRef}
      role="toolbar"
      aria-label={`${copy.toolbarAria} · ${copy.charsSelected(selectionState.rawText.length)}`}
      data-testid="selection-quote-popover"
      data-placement={position.placement}
      className={className ? `acf-w58-quote-popover ${className}` : 'acf-w58-quote-popover'}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onKeyDown={handleToolbarKeyDown}
      style={{
        left: position.left,
        top: position.top,
        zIndex,
        ...style,
      }}
    >
      <button
        type="button"
        className="acf-w58-quote-action acf-w58-quote-action--primary"
        data-testid="selection-quote-action-quote"
        title={copy.quoteTitle}
        aria-label={copy.quoteLabel}
        onClick={handleQuoteClick}
      >
        <span className="acf-w58-quote-action-icon" aria-hidden="true">
          <MessageOutlined />
        </span>
        <span>{copy.quoteLabel}</span>
      </button>

      {showBtwAction ? (
        <button
          type="button"
          className="acf-w58-quote-action acf-w58-quote-action--btw"
          data-testid="selection-quote-action-btw"
          title={copy.btwTitle}
          aria-label={copy.btwLabel}
          onClick={handleBtwClick}
        >
          <span className="acf-w58-quote-action-icon" aria-hidden="true">
            <QuestionCircleOutlined />
          </span>
          <span>{copy.btwLabel}</span>
        </button>
      ) : null}

      <span className="acf-w58-quote-divider" aria-hidden="true" />

      <button
        type="button"
        className={
          copied
            ? 'acf-w58-quote-action acf-w58-quote-action--copied'
            : 'acf-w58-quote-action'
        }
        data-testid="selection-quote-action-copy"
        data-copied={copied ? 'true' : 'false'}
        title={copy.copyTitle}
        aria-label={copied ? copy.copiedLabel : copy.copyLabel}
        onClick={() => {
          void handleCopyClick();
        }}
      >
        <span className="acf-w58-quote-action-icon" aria-hidden="true">
          {copied ? <CheckOutlined /> : <CopyOutlined />}
        </span>
        <span>{copied ? copy.copiedLabel : copy.copyLabel}</span>
      </button>

      <span
        className="acf-w58-quote-caret"
        aria-hidden="true"
        style={{ left: position.arrowLeft }}
      />
    </div>
  );

  return typeof document !== 'undefined' && document.body
    ? createPortal(popoverNode, document.body)
    : popoverNode;
});

export default SelectionQuotePopover;
