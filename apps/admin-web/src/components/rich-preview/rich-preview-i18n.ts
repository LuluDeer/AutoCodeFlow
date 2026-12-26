/**
 * 富文本预览组件库 i18n 解析器。
 *
 * 复用全站 `react-i18next` 实例：
 *  - 当 `locales/groups/shared.{zh,en}.ts` 注册了 `richPreview.*` 词条时自动优先返回对应语种；
 *  - 词条尚未合入全局词典前优雅回退到内置英文默认值，零裸 key、零硬编码中文。
 */
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

export const RICH_PREVIEW_FALLBACKS = {
  'richPreview.copy': 'Copy',
  'richPreview.copied': 'Copied',
  'richPreview.copyCode': 'Copy code',
  'richPreview.copyTsv': 'Copy TSV',
  'richPreview.copyTsvTip': 'Copy as TSV (paste directly into Excel / Sheets)',
  'richPreview.copyCsv': 'Copy CSV',
  'richPreview.downloadCsv': 'Download CSV',
  'richPreview.copiedTsv': 'Copied as TSV',
  'richPreview.copiedCsv': 'Copied as CSV',
  'richPreview.copiedCell': 'Cell copied',
  'richPreview.tableSummary': '{{rows}} rows · {{cols}} cols',
  'richPreview.csvFilterPlaceholder': 'Filter rows by keyword...',
  'richPreview.csvRowCount': '{{filtered}} / {{total}} rows · {{cols}} cols',
  'richPreview.csvClickCellTip': 'Click cell to copy',
  'richPreview.csvTruncatedRows':
    'Showing the first {{shown}} of {{total}} rows for responsiveness. Download the full file to inspect all rows.',
  'richPreview.csvTruncatedSource':
    'Preview content was truncated by the size limit; showing rows parsed from the preview prefix. Download the full file for complete data.',
  'richPreview.csvEmpty': 'No tabular rows found',
  'richPreview.csvNoMatch': 'No rows match the current filter',
  'richPreview.diffUnified': 'Unified',
  'richPreview.diffSplit': 'Split',
  'richPreview.diffCopy': 'Copy diff',
  'richPreview.diffFiles': '{{count}} files',
  'richPreview.diffEmpty': 'Empty diff',
  'richPreview.diffOriginal': 'Original',
  'richPreview.diffModified': 'Modified',
  'richPreview.htmlPreview': 'Preview',
  'richPreview.htmlSource': 'Source',
  'richPreview.htmlSandboxBadge': 'Sandboxed',
  'richPreview.htmlSandboxTip':
    'Rendered in an isolated iframe without same-origin access, cookies, or referrer.',
  'richPreview.htmlEmpty': 'Empty HTML document',
  'richPreview.jsonTree': 'Tree',
  'richPreview.jsonTable': 'Table',
  'richPreview.jsonSource': 'Source',
  'richPreview.jsonExpandAll': 'Expand all',
  'richPreview.jsonCollapseAll': 'Collapse all',
  'richPreview.jsonInvalidFallback':
    'Content could not be parsed as valid JSON (possibly truncated) — showing raw source.',
  'richPreview.viewRich': 'Preview',
  'richPreview.viewRaw': 'Source',
  'richPreview.wrapLines': 'Wrap',
  'richPreview.lineNumbers': 'Lines',
  'richPreview.truncatedNotice':
    'Preview content was truncated due to size limits. Download the full artifact to view everything.',
  'richPreview.binaryNotice': 'This artifact is a binary file and cannot be rendered inline.',
  'richPreview.imageLoadFailed': 'Failed to decode image preview.',
  'richPreview.imageUnavailable':
    'Inline image stream is not loaded — download the artifact to view locally.',
  'richPreview.emptyContent': 'No content available',
  'richPreview.format.csv': 'CSV',
  'richPreview.format.tsv': 'TSV',
  'richPreview.format.json': 'JSON',
  'richPreview.format.markdown': 'Markdown',
  'richPreview.format.diff': 'Diff',
  'richPreview.format.html': 'HTML',
  'richPreview.format.svg': 'SVG',
  'richPreview.format.image': 'Image',
  'richPreview.format.text': 'Text',
  'richPreview.format.binary': 'Binary',
} as const;

export type RichPreviewKey = keyof typeof RICH_PREVIEW_FALLBACKS;

type TemplateVars = Record<string, string | number>;

function formatFallback(template: string, vars?: TemplateVars): string {
  if (!vars) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{{${k}}}`,
  );
}

/**
 * 订阅语言切换并按 key 解析文案（先查全局 i18n 字典，缺失时回退内置英文默认串）。
 */
export function useRichPreviewI18n() {
  const { i18n } = useTranslation();

  const rt = useCallback(
    (key: RichPreviewKey, vars?: TemplateVars): string => {
      if (i18n.exists(key)) {
        const resolver = i18n.getFixedT(i18n.language) as unknown as (
          k: string,
          o?: Record<string, string | number>,
        ) => string;
        return String(vars ? resolver(key, vars) : resolver(key));
      }
      return formatFallback(RICH_PREVIEW_FALLBACKS[key], vars);
    },
    [i18n],
  );

  return { rt, language: i18n.language };
}
