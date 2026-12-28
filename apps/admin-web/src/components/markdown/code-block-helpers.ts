/**
 * Markdown 代码块纯函数工具：行数统计、折叠阈值、默认软换行策略、
 * Diff / Mermaid / 内联 HTML&SVG 预览分发判定。
 */

/** 代码块超过该行数时默认折叠并展示行数徽标与展开按钮。 */
export const CODE_FOLD_LINE_THRESHOLD = 18;

/** 折叠态默认展示的近似可视行数（配合底部渐变遮罩，兼顾可读与紧凑）。 */
export const CODE_FOLD_VISIBLE_LINES = 14;

/** 折叠态最大像素高度（与 12px * 1.55 行高 + 内边距对齐）。 */
export const CODE_FOLD_COLLAPSED_PX = 286;

const DIFF_LANGS = new Set(['diff', 'patch', 'udiff']);
const MERMAID_LANGS = new Set(['mermaid', 'mmd']);
const HTML_LANGS = new Set(['html', 'htm', 'xhtml']);
const SVG_LANGS = new Set(['svg']);
const AUTO_WRAP_LANGS = new Set([
  '',
  'text',
  'txt',
  'plain',
  'plaintext',
  'log',
  'logs',
  'markdown',
  'md',
  'output',
  'console',
]);

export type InlineHtmlPreviewKind = 'html' | 'svg';

export function normalizeLang(lang: string): string {
  return lang.trim().toLowerCase();
}

/** 精确统计代码块行数（统一处理 CRLF/CR）。 */
export function countCodeLines(text: string): number {
  if (!text) return 0;
  return text.replace(/\r\n?/g, '\n').split('\n').length;
}

/** 行数超过阈值（> 18）时启用折叠与行数徽标。 */
export function shouldOfferFold(lineCount: number): boolean {
  return lineCount > CODE_FOLD_LINE_THRESHOLD;
}

/** text / log / markdown / 无语言代码块默认开启软换行，代码语言默认横向滚动。 */
export function shouldDefaultWrap(lang: string): boolean {
  return AUTO_WRAP_LANGS.has(normalizeLang(lang));
}

export function isDiffBlock(lang: string): boolean {
  return DIFF_LANGS.has(normalizeLang(lang));
}

export function isMermaidBlock(lang: string): boolean {
  return MERMAID_LANGS.has(normalizeLang(lang));
}

/**
 * 识别是否应提供「Code | Preview」内联沙箱预览：
 *  - 显式 `html` / `htm` / `xhtml` / `svg` 语言标记；
 *  - 或内容首部以 `<!DOCTYPE` / `<html` / `<svg` / `<?xml ... <svg` 开头。
 */
export function detectInlinePreviewKind(
  lang: string,
  text: string,
): InlineHtmlPreviewKind | null {
  const norm = normalizeLang(lang);
  if (isDiffBlock(norm) || isMermaidBlock(norm)) return null;

  const trimmed = text.trim();
  if (!trimmed) return null;

  if (SVG_LANGS.has(norm)) return 'svg';
  if (HTML_LANGS.has(norm)) return 'html';

  if (/^<svg(?:\s|>)/i.test(trimmed) || /^<\?xml[\s\S]{0,240}?<svg(?:\s|>)/i.test(trimmed)) {
    return 'svg';
  }
  if (/^<!doctype\s+html\b/i.test(trimmed) || /^<!doctype\b/i.test(trimmed) || /^<html(?:\s|>)/i.test(trimmed)) {
    return 'html';
  }
  return null;
}

export function sanitizeDownloadFilename(base: string, ext: string): string {
  const cleanBase = base
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'diagram';
  const cleanExt = ext.replace(/^\.+/, '').toLowerCase() || 'svg';
  return `${cleanBase}.${cleanExt}`;
}
