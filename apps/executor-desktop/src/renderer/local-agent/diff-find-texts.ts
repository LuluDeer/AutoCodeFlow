/**
 * R14 Diff 内查找栏文案（zh/en 成对，跟随 getRendererLocale 同一 locale 机制）。
 * 不编辑全局 texts.ts；缺键回退键名。
 */
import { getRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'diffFind.label': '在 Diff 中查找',
  'diffFind.placeholder': '在 Diff 中查找…',
  'diffFind.count': (current, total) => `${current}/${total}`,
  'diffFind.prev': '上一处匹配',
  'diffFind.next': '下一处匹配',
  'diffFind.close': '关闭查找',
} satisfies Record<string, TextEntry>;

const EN: Record<string, TextEntry> = {
  'diffFind.label': 'Find in diff',
  'diffFind.placeholder': 'Find in diff…',
  'diffFind.count': (current, total) => `${current}/${total}`,
  'diffFind.prev': 'Previous match',
  'diffFind.next': 'Next match',
  'diffFind.close': 'Close find',
};

export type DiffFindTextKey = keyof typeof ZH;

export const DIFF_FIND_TEXTS_ZH = ZH;
export const DIFF_FIND_TEXTS_EN = EN;

export function diffFindT(key: DiffFindTextKey, ...args: (string | number | boolean)[]): string {
  const locale = getRendererLocale();
  const table: Record<string, TextEntry> = locale === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}
