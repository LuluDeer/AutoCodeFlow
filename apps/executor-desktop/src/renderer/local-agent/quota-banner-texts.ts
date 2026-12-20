/**
 * D22 上下文配额提示条文案（zh/en 成对，跟随 getRendererLocale 同一 locale 机制）。
 * 不编辑全局 texts.ts；缺键回退键名。只显示百分比与真实 token 数，不提预算/轮次/成本。
 */
import { getRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'quotaBanner.aria': '上下文配额提示',
  'quotaBanner.label': '上下文用量',
  'quotaBanner.usage': (percent, used, limit) => `${percent}% · ${used} / ${limit}`,
  'quotaBanner.dismiss': '本次会话内关闭提示',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'quotaBanner.aria': 'Context quota notice',
  'quotaBanner.label': 'Context usage',
  'quotaBanner.usage': (percent, used, limit) => `${percent}% · ${used} / ${limit}`,
  'quotaBanner.dismiss': 'Dismiss for this session',
};

export type QuotaBannerTextKey = keyof typeof ZH;

export const QUOTA_BANNER_TEXTS_ZH = ZH;
export const QUOTA_BANNER_TEXTS_EN = EN;

export function quotaBannerT(
  key: QuotaBannerTextKey,
  ...args: (string | number | boolean)[]
): string {
  const table: Record<string, TextEntry> = getRendererLocale() === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}
