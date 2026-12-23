/**
 * R29 Diff 审阅器读侧文案（zh/en 成对，跟随 getRendererLocale 同一 locale 机制）。
 * 不编辑全局 texts.ts；缺键回退键名。计数用命名占位符 `{count}`，两侧一致。
 */
import { getRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'diffPreview.binary': '二进制',
  'diffPreview.binaryUnavailable': '二进制文件已变更，无法按文本行展示差异。',
  'diffPreview.noTextDiff': '暂无可展示的文本差异。',
  'diffPreview.copy': '复制 Diff',
  'diffPreview.copied': '已复制 Diff',
  'diffPreview.copiedShort': '已复制',
  'diffPreview.empty': '暂无文件变更',
  'diffPreview.modifiedCount': '共修改 {count} 个文件',
  'diffPreview.collapseAll': '全部折叠',
  'diffPreview.expandAll': '全部展开',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'diffPreview.binary': 'Binary',
  'diffPreview.binaryUnavailable': 'Binary file changed; text diff is not available.',
  'diffPreview.noTextDiff': 'No text diff to show.',
  'diffPreview.copy': 'Copy diff',
  'diffPreview.copied': 'Diff copied',
  'diffPreview.copiedShort': 'Copied',
  'diffPreview.empty': 'No file changes',
  'diffPreview.modifiedCount': 'Files changed: {count}',
  'diffPreview.collapseAll': 'Collapse all',
  'diffPreview.expandAll': 'Expand all',
};

export type DiffPreviewTextKey = keyof typeof ZH;

export const DIFF_PREVIEW_TEXTS_ZH = ZH;
export const DIFF_PREVIEW_TEXTS_EN = EN;

/** 命名占位符按出现顺序取 args；未传参时保留占位符原文。 */
function interpolateDiffPreview(text: string, args: readonly (string | number | boolean)[]): string {
  let index = 0;
  return text.replace(/\{[A-Za-z][A-Za-z0-9_]*\}/g, (match) => {
    const value = args[index];
    index += 1;
    return value === undefined ? match : String(value);
  });
}

export function tDiffPreview(
  key: DiffPreviewTextKey,
  ...args: (string | number | boolean)[]
): string {
  const locale = getRendererLocale();
  const table: Record<string, TextEntry> = locale === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : interpolateDiffPreview(String(entry), args);
}
