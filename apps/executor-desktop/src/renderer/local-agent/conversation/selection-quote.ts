/**
 * R15：对话选区引用到输入框的纯 helper（零 DOM 全局、零 React、零 IPC）。
 *
 * - `normalizeSelectionQuote`：trim、去零宽、逐行 `> ` 前缀、4000 字上限 + 截断标记。
 * - `appendQuoteToDraft`：把引用块追加到 composer 草稿末尾（已有正文时用两个换行）。
 * - `selectionQuoteStateOf`：从“选区 + 对话正文根节点 + 视口”读出可引用的纯文本与
 *   选区 rect；只接受对话正文内的选区，天然排除 composer / 查找条 / 交互控件。
 * - `selectionQuotePlacement`：把选区 rect 换算成视口内的工具条左上角坐标。
 *
 * 所有入口都对 null / 非字符串 / 非有限数做安全降级，不抛异常。
 */

/** 规范化后引用块的最大字符数（含 `> ` 前缀与截断标记行）。 */
export const SELECTION_QUOTE_MAX_CHARS = 4000;
/** 超长截断时追加的标记行（仍满足每行 `> ` 前缀）。 */
export const SELECTION_QUOTE_TRUNCATED_MARK = '\n> …';
/** 工具条与选区 / 视口边缘的间距（px）。 */
export const SELECTION_QUOTE_GAP = 8;
/** 工具条尺寸估计（只用于视口钳制，不参与真实布局）。 */
export const SELECTION_QUOTE_TOOLBAR_WIDTH = 196;
export const SELECTION_QUOTE_TOOLBAR_HEIGHT = 36;

const ZERO_WIDTH_PATTERN = /[\u180E\u200B-\u200D\u2060\uFEFF]/g;

/** 选区端点落在这些控件里时不弹引用工具条。 */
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
].join(', ');

export interface SelectionQuote {
  text: string;
  truncated: boolean;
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
  visible: boolean;
}

export interface SelectionQuoteState {
  /** 选区原始纯文本（未加 `> ` 前缀）；点击引用时再规范化一次。 */
  source: string;
  /** 选区文本的规范化预览（用于工具栏的截断提示）。 */
  quote: SelectionQuote;
  rect: SelectionQuoteRect;
  viewport: SelectionQuoteViewport;
}

export interface SelectionQuoteStateInput {
  /** 对话正文根节点（`[data-testid="wb-conversation"]`）。 */
  body?: unknown;
  /** `window.getSelection()` 结果。 */
  selection?: unknown;
  /** 视口尺寸（`window.innerWidth/innerHeight`）。 */
  viewport?: unknown;
  /** 可选：滚动区可视 rect；选区滚出该区域时视为隐藏。 */
  bounds?: unknown;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 超长引用块的截断：尽量整行保留，最后补 `> …` 标记，总长不超过上限。 */
function truncateQuoteBlock(block: string, maxChars: number): string {
  const budget = Math.max(0, maxChars - SELECTION_QUOTE_TRUNCATED_MARK.length);
  const lines = block.split('\n');
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const separator = kept.length > 0 ? 1 : 0;
    if (used + separator + line.length <= budget) {
      kept.push(line);
      used += separator + line.length;
      continue;
    }
    const room = budget - used - separator;
    // room < 2 时切出来的不是 `> ` 前缀开头的完整行，直接放弃这一行。
    if (room >= 2) kept.push(line.slice(0, room));
    break;
  }
  if (kept.length === 0) return `${block.slice(0, Math.max(0, budget))}${SELECTION_QUOTE_TRUNCATED_MARK}`;
  return `${kept.join('\n')}${SELECTION_QUOTE_TRUNCATED_MARK}`;
}

/**
 * 把选中文本规范化为引用块。
 * null / 非字符串 / 全空白 / 全零宽 → `{ text: '', truncated: false }`。
 */
export function normalizeSelectionQuote(text: unknown): SelectionQuote {
  if (typeof text !== 'string') return { text: '', truncated: false };
  const cleaned = text.replace(ZERO_WIDTH_PATTERN, '').replace(/\r\n?/g, '\n').trim();
  if (!cleaned) return { text: '', truncated: false };
  const block = cleaned.split('\n').map((line) => `> ${line}`).join('\n');
  if (block.length <= SELECTION_QUOTE_MAX_CHARS) return { text: block, truncated: false };
  return { text: truncateQuoteBlock(block, SELECTION_QUOTE_MAX_CHARS), truncated: true };
}

/**
 * 把引用块追加到草稿末尾：空草稿只放引用块；已有正文时用两个换行分隔。
 * quote 可以是规范化结果（`{ text }`）或字符串；坏值一律视为空。
 */
export function appendQuoteToDraft(draft: unknown, quote: unknown): string {
  const base = typeof draft === 'string' ? draft : '';
  let quoteText = '';
  if (typeof quote === 'string') {
    quoteText = quote;
  } else if (quote && typeof quote === 'object') {
    const text = (quote as { text?: unknown }).text;
    if (typeof text === 'string') quoteText = text;
  }
  if (!quoteText) return base;
  const trimmed = base.replace(/\s+$/, '');
  if (!trimmed) return quoteText;
  return `${trimmed}\n\n${quoteText}`;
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

/**
 * 计算工具条位置：优先浮在选区上方；上方放不下就放到下方；水平方向钳制在视口内。
 * 选区完全离开视口时返回 `visible: false`（调用方据此隐藏）。
 */
export function selectionQuotePlacement(
  rect: SelectionQuoteRect | null | undefined,
  viewport: SelectionQuoteViewport | null | undefined,
  toolbarSize?: { width?: unknown; height?: unknown } | null,
): SelectionQuotePlacement {
  const hidden: SelectionQuotePlacement = { left: 0, top: 0, visible: false };
  const normalizedRect = normalizeRect(rect);
  const normalizedViewport = normalizeViewport(viewport);
  if (!normalizedRect || !normalizedViewport) return hidden;
  if (!(normalizedRect.width > 0 || normalizedRect.height > 0)) return hidden;
  const { width: viewportWidth, height: viewportHeight } = normalizedViewport;
  if (normalizedRect.right <= 0 || normalizedRect.bottom <= 0
    || normalizedRect.left >= viewportWidth || normalizedRect.top >= viewportHeight) return hidden;
  const toolbarWidth = Math.max(1, finiteNumber(toolbarSize?.width) ?? SELECTION_QUOTE_TOOLBAR_WIDTH);
  const toolbarHeight = Math.max(1, finiteNumber(toolbarSize?.height) ?? SELECTION_QUOTE_TOOLBAR_HEIGHT);
  const maxLeft = Math.max(SELECTION_QUOTE_GAP, viewportWidth - toolbarWidth - SELECTION_QUOTE_GAP);
  // 水平居中于选区，靠近视口边缘时钳制，避免工具条被裁掉。
  const centered = normalizedRect.left + normalizedRect.width / 2 - toolbarWidth / 2;
  const left = Math.min(Math.max(centered, SELECTION_QUOTE_GAP), maxLeft);
  const maxTop = Math.max(SELECTION_QUOTE_GAP, viewportHeight - toolbarHeight - SELECTION_QUOTE_GAP);
  let top = normalizedRect.top - toolbarHeight - SELECTION_QUOTE_GAP;
  if (top < SELECTION_QUOTE_GAP) top = normalizedRect.bottom + SELECTION_QUOTE_GAP;
  top = Math.min(Math.max(top, SELECTION_QUOTE_GAP), maxTop);
  return { left: Math.round(left), top: Math.round(top), visible: true };
}

function nodeAllowedInBody(node: unknown, body: object): boolean {
  if (!node || typeof node !== 'object') return false;
  const contains = (body as { contains?: unknown }).contains;
  if (typeof contains !== 'function') return false;
  let contained = false;
  try {
    contained = Boolean(contains.call(body, node));
  } catch {
    return false;
  }
  if (!contained) return false;
  const shape = node as { nodeType?: unknown; parentElement?: unknown };
  const element = shape.nodeType === 1 ? node : shape.parentElement;
  if (!element || typeof element !== 'object') return false;
  const closest = (element as { closest?: unknown }).closest;
  if (typeof closest !== 'function') return true;
  try {
    return !closest.call(element, SELECTION_QUOTE_BLOCKED_SELECTOR);
  } catch {
    return false;
  }
}

/**
 * 从选区读取可引用状态。`body` 必须是对话正文根节点（`[data-testid="wb-conversation"]`），
 * 而不是整个滚动区：composer / 查找条输入 / 按钮 / 菜单在根之外或命中 blocklist 时返回 null。
 */
export function selectionQuoteStateOf(input: unknown): SelectionQuoteState | null {
  if (!input || typeof input !== 'object') return null;
  const { body, selection, viewport, bounds } = input as SelectionQuoteStateInput;
  if (!body || typeof body !== 'object') return null;
  if (!selection || typeof selection !== 'object') return null;
  const sel = selection as {
    rangeCount?: unknown;
    isCollapsed?: unknown;
    toString?: unknown;
    getRangeAt?: unknown;
  };
  if (sel.isCollapsed === true) return null;
  if (typeof sel.rangeCount !== 'number' || sel.rangeCount <= 0) return null;
  if (typeof sel.getRangeAt !== 'function') return null;
  let range: unknown;
  try {
    range = sel.getRangeAt.call(selection, 0);
  } catch {
    return null;
  }
  if (!range || typeof range !== 'object') return null;
  const shape = range as {
    startContainer?: unknown;
    endContainer?: unknown;
    getBoundingClientRect?: unknown;
  };
  if (!nodeAllowedInBody(shape.startContainer, body) || !nodeAllowedInBody(shape.endContainer, body)) return null;
  const source = typeof sel.toString === 'function' ? String(sel.toString.call(selection)) : '';
  const quote = normalizeSelectionQuote(source);
  if (!quote.text) return null;
  if (typeof shape.getBoundingClientRect !== 'function') return null;
  let rawRect: unknown;
  try {
    rawRect = shape.getBoundingClientRect.call(range);
  } catch {
    return null;
  }
  const rect = normalizeRect(rawRect);
  const normalizedViewport = normalizeViewport(viewport);
  if (!rect || !normalizedViewport) return null;
  const normalizedBounds = normalizeRect(bounds);
  if (normalizedBounds && (
    rect.right <= normalizedBounds.left
    || rect.left >= normalizedBounds.right
    || rect.bottom <= normalizedBounds.top
    || rect.top >= normalizedBounds.bottom
  )) return null;
  if (!selectionQuotePlacement(rect, normalizedViewport).visible) return null;
  return { source, quote, rect, viewport: normalizedViewport };
}
