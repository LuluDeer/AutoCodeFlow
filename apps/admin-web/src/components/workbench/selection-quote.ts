/**
 * Pure selection-quote utilities for the Web Workbench timeline.
 *
 * - Ignores selections inside interactive controls (buttons, inputs, links, dialogs, etc.).
 * - Ignores short selections below `SELECTION_QUOTE_MIN_CHARS` (default 3).
 * - Formats selected text as a Markdown blockquote (`> ...`) with optional source step seq.
 * - Computes viewport-clamped floating toolbar coordinates with top/bottom flip.
 *
 * Zero React dependency and zero DOM mutation; all inputs degrade safely without throwing.
 */

/** Minimum trimmed characters required to trigger the quote toolbar. */
export const SELECTION_QUOTE_MIN_CHARS = 3;

/** Maximum length of the formatted blockquote (including `> ` prefixes and truncation marker). */
export const SELECTION_QUOTE_MAX_CHARS = 4000;

/** Suffix appended when the formatted blockquote exceeds the character budget. */
export const SELECTION_QUOTE_TRUNCATED_MARK = '\n> …';

/** Spacing (px) between the floating toolbar and selection / viewport edges. */
export const SELECTION_QUOTE_GAP = 8;

/** Fallback toolbar size estimates used for clamping before DOM measurement. */
export const SELECTION_QUOTE_TOOLBAR_WIDTH = 248;
export const SELECTION_QUOTE_TOOLBAR_HEIGHT = 38;

const ZERO_WIDTH_PATTERN = /[\u180E\u200B-\u200D\u2060\uFEFF]/g;

/** Interactive controls where text selection must not trigger the quote toolbar. */
export const SELECTION_QUOTE_BLOCKED_SELECTOR = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'option',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="dialog"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="option"]',
  '[role="tab"]',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[data-selection-quote-ignore="true"]',
  '[data-testid="workbench-selection-quote"]',
].join(', ');

export interface SelectionQuote {
  /** Formatted Markdown blockquote (`> ...`). */
  text: string;
  /** Cleaned plain text without `> ` prefix. */
  rawText: string;
  /** True when the blockquote was truncated to fit `maxChars`. */
  truncated: boolean;
}

export interface FormatSelectionQuoteOptions {
  /** Optional source step sequence number from `[data-step-seq]`. */
  stepSeq?: number;
  /** Optional localized source header label (e.g. "Step #4"). Defaults to `#${stepSeq}` when `stepSeq` is set. */
  sourceLabel?: string;
  /** Maximum formatted characters (defaults to `SELECTION_QUOTE_MAX_CHARS`). */
  maxChars?: number;
}

export interface SelectionQuoteRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface SelectionQuoteViewport {
  width: number;
  height: number;
}

export interface SelectionQuotePlacement {
  left: number;
  top: number;
  side: 'top' | 'bottom';
  visible: boolean;
}

export interface SelectionQuoteState {
  /** Cleaned raw selected plain text (without `> ` prefix). */
  source: string;
  /** Pre-normalized quote preview (used for truncation hint). */
  quote: SelectionQuote;
  /** Optional source step sequence extracted from ancestor `[data-step-seq]`. */
  stepSeq?: number;
  /** Selection bounding rectangle in viewport coordinates. */
  rect: SelectionQuoteRect;
  /** Viewport size at read time. */
  viewport: SelectionQuoteViewport;
}

export interface SelectionQuoteStateInput {
  /** Target container element (e.g. timeline scroll body). */
  container?: unknown;
  /** Result of `window.getSelection()`. */
  selection?: unknown;
  /** Viewport dimensions (`window.innerWidth` / `window.innerHeight`). */
  viewport?: unknown;
  /** Optional visible scroll bounds; defaults to `container.getBoundingClientRect()`. */
  bounds?: unknown;
  /** Minimum trimmed character count (defaults to `SELECTION_QUOTE_MIN_CHARS`). */
  minChars?: number;
  /** Maximum formatted quote length (defaults to `SELECTION_QUOTE_MAX_CHARS`). */
  maxChars?: number;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function positiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  return undefined;
}

/** Remove zero-width characters, normalize line endings, and trim outer whitespace. */
export function cleanSelectionText(text: unknown): string {
  if (typeof text !== 'string') return '';
  return text.replace(ZERO_WIDTH_PATTERN, '').replace(/\r\n?/g, '\n').trim();
}

/** Truncate a Markdown blockquote on line boundaries whenever possible, keeping total length <= maxChars. */
function truncateQuoteBlock(block: string, maxChars: number): string {
  const budget = Math.max(0, maxChars - SELECTION_QUOTE_TRUNCATED_MARK.length);
  const lines = block.split('\n');
  const kept: string[] = [];
  let used = 0;

  for (const line of lines) {
    const sep = kept.length > 0 ? 1 : 0;
    if (used + sep + line.length <= budget) {
      kept.push(line);
      used += sep + line.length;
      continue;
    }
    const room = budget - used - sep;
    // Keep partial line only if it preserves the `> ` prefix plus content.
    if (room >= 3) {
      kept.push(line.slice(0, room));
    }
    break;
  }

  if (kept.length === 0) {
    return `${block.slice(0, Math.max(0, budget))}${SELECTION_QUOTE_TRUNCATED_MARK}`;
  }
  return `${kept.join('\n')}${SELECTION_QUOTE_TRUNCATED_MARK}`;
}

/**
 * Format raw selected text into a Markdown blockquote (`> ...`) with optional source step reference.
 */
export function formatSelectionQuote(
  text: unknown,
  options: FormatSelectionQuoteOptions = {},
): SelectionQuote {
  const cleaned = cleanSelectionText(text);
  if (!cleaned) return { text: '', rawText: '', truncated: false };

  const maxChars = Math.max(
    SELECTION_QUOTE_TRUNCATED_MARK.length + 8,
    finiteNumber(options.maxChars) ?? SELECTION_QUOTE_MAX_CHARS,
  );
  const seq = positiveInt(options.stepSeq);
  const label = typeof options.sourceLabel === 'string' && options.sourceLabel.trim()
    ? options.sourceLabel.trim()
    : seq !== undefined
      ? `#${seq}`
      : '';

  const bodyLines = cleaned.split('\n').map((line) => (line.length > 0 ? `> ${line}` : '>'));
  const block = label ? `> [${label}]\n${bodyLines.join('\n')}` : bodyLines.join('\n');

  if (block.length <= maxChars) {
    return { text: block, rawText: cleaned, truncated: false };
  }
  return {
    text: truncateQuoteBlock(block, maxChars),
    rawText: cleaned,
    truncated: true,
  };
}

/** Normalize plain text into a Markdown blockquote without step header. */
export function normalizeSelectionQuote(
  text: unknown,
  maxChars: number = SELECTION_QUOTE_MAX_CHARS,
): SelectionQuote {
  return formatSelectionQuote(text, { maxChars });
}

/**
 * Append a formatted blockquote to an existing composer draft.
 * Separates existing text with a blank line (`\n\n`).
 */
export function appendQuoteToDraft(
  draft: unknown,
  quote: unknown,
  options?: { trailingBlankLine?: boolean },
): string {
  const base = typeof draft === 'string' ? draft : '';
  let quoteText = '';
  if (typeof quote === 'string') {
    quoteText = quote.trim();
  } else if (quote && typeof quote === 'object') {
    const candidate = (quote as { text?: unknown }).text;
    if (typeof candidate === 'string') quoteText = candidate.trim();
  }
  if (!quoteText) return base;

  const trimmedBase = base.replace(/\s+$/, '');
  const suffix = options?.trailingBlankLine ? '\n\n' : '';
  if (!trimmedBase) return `${quoteText}${suffix}`;
  return `${trimmedBase}\n\n${quoteText}${suffix}`;
}

function normalizeRect(value: unknown): SelectionQuoteRect | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const left = finiteNumber(raw.left);
  const top = finiteNumber(raw.top);
  const right = finiteNumber(raw.right);
  const bottom = finiteNumber(raw.bottom);
  if (left === null || top === null || right === null || bottom === null) return null;
  const width = finiteNumber(raw.width) ?? Math.max(0, right - left);
  const height = finiteNumber(raw.height) ?? Math.max(0, bottom - top);
  return { left, top, right, bottom, width, height };
}

function normalizeViewport(value: unknown): SelectionQuoteViewport | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const width = finiteNumber(raw.width);
  const height = finiteNumber(raw.height);
  if (width === null || height === null || width <= 0 || height <= 0) return null;
  return { width, height };
}

function rectsIntersect(a: SelectionQuoteRect, b: SelectionQuoteRect): boolean {
  return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
}

/**
 * Compute viewport-clamped toolbar coordinates.
 * Prefers placing the bar centered above the selection; flips below when near the top edge.
 * Returns `visible: false` if the selection is empty or scrolled completely outside the viewport.
 */
export function selectionQuotePlacement(
  rect: SelectionQuoteRect | null | undefined,
  viewport: SelectionQuoteViewport | null | undefined,
  toolbarSize?: { width?: unknown; height?: unknown } | null,
): SelectionQuotePlacement {
  const hidden: SelectionQuotePlacement = { left: 0, top: 0, side: 'top', visible: false };
  const normalizedRect = normalizeRect(rect);
  const normalizedViewport = normalizeViewport(viewport);
  if (!normalizedRect || !normalizedViewport) return hidden;
  if (!(normalizedRect.width > 0 || normalizedRect.height > 0)) return hidden;

  const { width: vw, height: vh } = normalizedViewport;
  if (
    normalizedRect.right <= 0
    || normalizedRect.bottom <= 0
    || normalizedRect.left >= vw
    || normalizedRect.top >= vh
  ) {
    return hidden;
  }

  const toolbarWidth = Math.max(1, finiteNumber(toolbarSize?.width) ?? SELECTION_QUOTE_TOOLBAR_WIDTH);
  const toolbarHeight = Math.max(1, finiteNumber(toolbarSize?.height) ?? SELECTION_QUOTE_TOOLBAR_HEIGHT);

  const maxLeft = Math.max(SELECTION_QUOTE_GAP, vw - toolbarWidth - SELECTION_QUOTE_GAP);
  const centered = normalizedRect.left + normalizedRect.width / 2 - toolbarWidth / 2;
  const left = Math.round(Math.min(Math.max(centered, SELECTION_QUOTE_GAP), maxLeft));

  const maxTop = Math.max(SELECTION_QUOTE_GAP, vh - toolbarHeight - SELECTION_QUOTE_GAP);
  const aboveTop = normalizedRect.top - toolbarHeight - SELECTION_QUOTE_GAP;
  let side: 'top' | 'bottom' = 'top';
  let top = aboveTop;

  if (aboveTop < SELECTION_QUOTE_GAP) {
    const belowTop = normalizedRect.bottom + SELECTION_QUOTE_GAP;
    if (belowTop + toolbarHeight <= vh - SELECTION_QUOTE_GAP || belowTop <= maxTop) {
      side = 'bottom';
      top = belowTop;
    } else {
      top = SELECTION_QUOTE_GAP;
    }
  }

  top = Math.round(Math.min(Math.max(top, SELECTION_QUOTE_GAP), maxTop));
  return { left, top, side, visible: true };
}

interface NodeLike {
  nodeType?: number;
  parentElement?: ElementLike | null;
  parentNode?: NodeLike | null;
}

interface ElementLike extends NodeLike {
  contains?: (other: unknown) => boolean;
  closest?: (selector: string) => ElementLike | null;
  getAttribute?: (name: string) => string | null;
  getBoundingClientRect?: () => unknown;
}

interface RangeLike {
  startContainer?: unknown;
  endContainer?: unknown;
  getBoundingClientRect?: () => unknown;
  getClientRects?: () => ArrayLike<unknown>;
}

interface SelectionLike {
  isCollapsed?: boolean;
  rangeCount?: number;
  anchorNode?: unknown;
  focusNode?: unknown;
  toString?: () => string;
  getRangeAt?: (index: number) => RangeLike | null | undefined;
}

function asElement(node: unknown): ElementLike | null {
  if (!node || typeof node !== 'object') return null;
  const candidate = node as ElementLike;
  if (typeof candidate.closest === 'function') return candidate;
  if (candidate.parentElement && typeof candidate.parentElement.closest === 'function') {
    return candidate.parentElement;
  }
  const parent = candidate.parentNode as ElementLike | null | undefined;
  if (parent && typeof parent.closest === 'function') return parent;
  return null;
}

function isInsideContainer(container: ElementLike, node: unknown): boolean {
  if (!node || typeof container.contains !== 'function') return false;
  try {
    return container.contains(node);
  } catch {
    return false;
  }
}

function isInsideBlockedControl(container: ElementLike, node: unknown): boolean {
  const el = asElement(node);
  if (!el || typeof el.closest !== 'function') return false;
  try {
    const blocked = el.closest(SELECTION_QUOTE_BLOCKED_SELECTOR);
    if (!blocked) return false;
    // Block whether the interactive element is inside or wraps the container.
    if (blocked === container) return true;
    return true;
  } catch {
    return false;
  }
}

/** Extract optional `[data-step-seq]` integer from a DOM node inside the container. */
export function extractStepSeqFromNode(node: unknown, container: unknown): number | undefined {
  const el = asElement(node);
  const root = asElement(container);
  if (!el || typeof el.closest !== 'function') return undefined;
  try {
    const stepHost = el.closest('[data-step-seq]');
    if (!stepHost) return undefined;
    if (root && typeof root.contains === 'function' && stepHost !== root && !root.contains(stepHost)) {
      return undefined;
    }
    return positiveInt(stepHost.getAttribute?.('data-step-seq'));
  } catch {
    return undefined;
  }
}

function extractRangeRect(range: RangeLike | null | undefined): SelectionQuoteRect | null {
  if (!range) return null;
  const primary = typeof range.getBoundingClientRect === 'function'
    ? normalizeRect(range.getBoundingClientRect())
    : null;
  if (primary && (primary.width > 0 || primary.height > 0)) {
    return primary;
  }

  if (typeof range.getClientRects !== 'function') return null;
  const list = range.getClientRects();
  if (!list || list.length === 0) return null;

  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let found = false;

  for (let i = 0; i < list.length; i += 1) {
    const r = normalizeRect(list[i]);
    if (!r || !(r.width > 0 || r.height > 0)) continue;
    found = true;
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }

  if (!found) return null;
  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

/**
 * Inspect the current DOM selection inside `container` and return a validated quote state,
 * or `null` when the selection is empty, too short (< minChars), outside the container,
 * inside an interactive control, or scrolled out of view.
 */
export function selectionQuoteStateOf(input: SelectionQuoteStateInput): SelectionQuoteState | null {
  const container = asElement(input.container);
  const selection = (input.selection ?? null) as SelectionLike | null;
  const viewport = normalizeViewport(input.viewport);

  if (!container || !selection || !viewport) return null;
  if (selection.isCollapsed) return null;

  const rangeCount = typeof selection.rangeCount === 'number' ? selection.rangeCount : 0;
  if (rangeCount <= 0) return null;

  let range: RangeLike | null | undefined;
  try {
    range = typeof selection.getRangeAt === 'function' ? selection.getRangeAt(0) : null;
  } catch {
    return null;
  }
  if (!range) return null;

  const endpoints = [
    selection.anchorNode,
    selection.focusNode,
    range.startContainer,
    range.endContainer,
  ].filter((node) => node != null);

  if (endpoints.length === 0) return null;
  for (const node of endpoints) {
    if (!isInsideContainer(container, node)) return null;
    if (isInsideBlockedControl(container, node)) return null;
  }

  const rawSelected = typeof selection.toString === 'function' ? selection.toString() : '';
  const cleaned = cleanSelectionText(rawSelected);
  const minChars = Math.max(1, finiteNumber(input.minChars) ?? SELECTION_QUOTE_MIN_CHARS);
  if (cleaned.length < minChars) return null;

  const rect = extractRangeRect(range);
  if (!rect) return null;

  // Reject selections scrolled completely outside the container's visible bounds.
  const bounds = normalizeRect(input.bounds)
    ?? (typeof container.getBoundingClientRect === 'function'
      ? normalizeRect(container.getBoundingClientRect())
      : null);
  if (bounds && (bounds.width > 0 || bounds.height > 0) && !rectsIntersect(rect, bounds)) {
    return null;
  }

  const placement = selectionQuotePlacement(rect, viewport);
  if (!placement.visible) return null;

  const startSeq = extractStepSeqFromNode(range.startContainer ?? selection.anchorNode, container);
  const endSeq = extractStepSeqFromNode(range.endContainer ?? selection.focusNode, container);
  const stepSeq = startSeq !== undefined && (endSeq === undefined || startSeq === endSeq)
    ? startSeq
    : undefined;

  const maxChars = finiteNumber(input.maxChars) ?? SELECTION_QUOTE_MAX_CHARS;
  const quote = formatSelectionQuote(cleaned, { stepSeq, maxChars });
  if (!quote.text) return null;

  return {
    source: cleaned,
    quote,
    ...(stepSeq !== undefined ? { stepSeq } : {}),
    rect,
    viewport,
  };
}
