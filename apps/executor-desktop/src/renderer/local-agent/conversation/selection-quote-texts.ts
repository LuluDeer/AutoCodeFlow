/**
 * R15 对话选区引用工具条文案（zh/en 成对，跟随 getRendererLocale 同一 locale 机制）。
 * 不编辑全局 texts.ts；缺键回退键名。
 */
import { getRendererLocale } from '../../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'selectionQuote.aria': '引用选区',
  'selectionQuote.action': '引用到输入框',
  'selectionQuote.truncated': '已截断至 4000 字',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'selectionQuote.aria': 'Quote selection',
  'selectionQuote.action': 'Quote to input',
  'selectionQuote.truncated': 'Truncated to 4,000 characters',
};

export type SelectionQuoteTextKey = keyof typeof ZH;

export const SELECTION_QUOTE_TEXTS_ZH = ZH;
export const SELECTION_QUOTE_TEXTS_EN = EN;

export function selectionQuoteT(key: SelectionQuoteTextKey, ...args: (string | number | boolean)[]): string {
  const table: Record<string, TextEntry> = getRendererLocale() === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}
