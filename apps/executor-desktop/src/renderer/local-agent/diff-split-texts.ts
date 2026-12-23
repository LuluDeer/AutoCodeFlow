/**
 * R22 Diff 并排视图文案（zh/en 成对，跟随 getRendererLocale 同一 locale 机制）。
 * 不编辑全局 texts.ts；缺键回退键名。
 */
import { getRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'diffView.label': 'Diff 视图',
  'diffView.unified': '统一',
  'diffView.split': '并排',
  'diffView.switchUnified': '切换到统一视图',
  'diffView.switchSplit': '切换到并排视图',
} satisfies Record<string, TextEntry>;

const EN: Record<string, TextEntry> = {
  'diffView.label': 'Diff view',
  'diffView.unified': 'Unified',
  'diffView.split': 'Split',
  'diffView.switchUnified': 'Switch to unified view',
  'diffView.switchSplit': 'Switch to split view',
};

export type DiffSplitTextKey = keyof typeof ZH;

export const DIFF_SPLIT_TEXTS_ZH = ZH;
export const DIFF_SPLIT_TEXTS_EN = EN;

export function diffSplitT(key: DiffSplitTextKey, ...args: (string | number | boolean)[]): string {
  const locale = getRendererLocale();
  const table: Record<string, TextEntry> = locale === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}
