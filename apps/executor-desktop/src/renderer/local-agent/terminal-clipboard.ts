/**
 * R29 终端剪贴板纯函数：选区 / 快捷键判定、复制全部上限、剪贴板桥结果判定。
 *
 * 不读 window / document 全局，由 Pane 传入选区与桥返回值，selftest 可直接断言。
 * 语义：
 * - 有非空选区时 Ctrl/Cmd+C 一律优先复制，不发送中断；
 * - 无选区时只有 Ctrl+C（不带 Cmd）回落为中断；
 * - writeClipboardText 仅 result.ok === true 才算成功（缺桥 / 拒绝 / 异常均失败）。
 */

/** 复制全部的行数上限（只保留最近的行）。 */
export const TERMINAL_COPY_ALL_MAX_LINES = 1000;
/** 复制全部的字符上限（只保留尾部最新输出；远低于 preload 1 MiB 载荷上限）。 */
export const TERMINAL_COPY_ALL_MAX_CHARS = 100_000;

export interface TerminalCopyKeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export type TerminalCopyKeyAction = 'copy' | 'interrupt' | 'none';

/**
 * Ctrl/Cmd+C 判定：非空选区优先 copy；无选区时仅 Ctrl+C 回落 interrupt；
 * 其它键 / 带 Alt / Shift 的组合返回 none（不劫持）。
 */
export function terminalCopyKeyAction(
  event: TerminalCopyKeyEventLike | null | undefined,
  selection: string,
): TerminalCopyKeyAction {
  if (!event || typeof event.key !== 'string' || event.key.toLowerCase() !== 'c') return 'none';
  if (event.altKey || event.shiftKey) return 'none';
  if (!event.ctrlKey && !event.metaKey) return 'none';
  if (typeof selection === 'string' && selection.length > 0) return 'copy';
  if (event.ctrlKey && !event.metaKey) return 'interrupt';
  return 'none';
}

export interface TerminalSelectionLike {
  toString(): string;
  anchorNode?: Node | null;
  focusNode?: Node | null;
}

export interface TerminalSelectionRoot {
  contains(node: Node | null): boolean;
}

/** 文档选区文本；空选区 / 缺失返回空串。 */
export function selectionText(selection: TerminalSelectionLike | null | undefined): string {
  if (!selection || typeof selection.toString !== 'function') return '';
  const text = selection.toString();
  return typeof text === 'string' ? text : '';
}

/**
 * 输出区选区文本：非空，且（能判定时）选区至少一端落在输出区 root 内。
 * root 尚未挂载（测试替身 / 首帧）时不据此丢弃文本；选区完全在输出区外则返回空串。
 */
export function outputSelectionText(
  selection: TerminalSelectionLike | null | undefined,
  output: TerminalSelectionRoot | null | undefined,
): string {
  const text = selectionText(selection);
  if (!text) return '';
  if (!output) return text;
  const anchor = selection?.anchorNode ?? null;
  const focus = selection?.focusNode ?? null;
  if (anchor === null && focus === null) return text;
  const insideOutput = (anchor !== null && output.contains(anchor))
    || (focus !== null && output.contains(focus));
  return insideOutput ? text : '';
}

export interface TerminalTextAreaSelectionLike {
  selectionStart?: number | null;
  selectionEnd?: number | null;
}

/** textarea 自身选区文本（原生复制路径）；无选区 / 越界 / 非法返回空串。 */
export function textareaSelectionText(
  value: string,
  target: TerminalTextAreaSelectionLike | null | undefined,
): string {
  if (typeof value !== 'string' || !target) return '';
  const start = target.selectionStart;
  const end = target.selectionEnd;
  if (typeof start !== 'number' || typeof end !== 'number') return '';
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
  if (start < 0 || end <= start) return '';
  return value.slice(start, Math.min(end, value.length));
}

export interface TerminalCopyAllLine {
  text: string;
}

export interface TerminalCopyAllOptions {
  maxLines?: number;
  maxChars?: number;
}

export interface TerminalCopyAllResult {
  text: string;
  truncated: boolean;
  charCount: number;
}

function positiveLimit(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

/** 复制全部：最多最近 maxLines 行、maxChars 字符；超限只取尾部（最新输出）。 */
export function buildTerminalCopyAllText(
  lines: readonly TerminalCopyAllLine[] | null | undefined,
  options: TerminalCopyAllOptions = {},
): TerminalCopyAllResult {
  const maxLines = positiveLimit(options.maxLines, TERMINAL_COPY_ALL_MAX_LINES);
  const maxChars = positiveLimit(options.maxChars, TERMINAL_COPY_ALL_MAX_CHARS);
  const list = Array.isArray(lines) ? lines : [];
  const truncatedLines = list.length > maxLines;
  const selected = truncatedLines ? list.slice(list.length - maxLines) : list;
  let text = selected
    .map((line) => (line && typeof line.text === 'string' ? line.text : ''))
    .join('\n');
  const truncatedChars = text.length > maxChars;
  if (truncatedChars) text = text.slice(text.length - maxChars);
  return { text, truncated: truncatedLines || truncatedChars, charCount: text.length };
}

/** 与既有 writeClipboardText 桥同口径：只有 result.ok === true 才算成功。 */
export function clipboardWriteSucceeded(result: unknown): boolean {
  return Boolean(
    result
    && typeof result === 'object'
    && (result as { ok?: unknown }).ok === true,
  );
}
