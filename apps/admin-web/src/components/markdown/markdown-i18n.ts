/**
 * Markdown 富代码块 / 内联预览 / 图表卡片的 i18n 解析器。
 *
 * 与 rich-preview-i18n.ts 保持一致：
 *  - 优先查询全站 react-i18next 词典（若已合入 locales/ 则自动切换语言）；
 *  - 词条未注册时优雅回退内置英文默认串，零裸 key、零硬编码中文。
 */
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

export const MARKDOWN_UI_FALLBACKS = {
  'markdown.code.lines': '{{count}} lines',
  'markdown.code.expandAll': 'Expand all',
  'markdown.code.expandMoreLines': 'Expand all (+{{count}} lines)',
  'markdown.code.collapse': 'Collapse',
  'markdown.code.wrap': 'Wrap',
  'markdown.code.wrapOnTip': 'Soft word wrap enabled — click to switch to horizontal scroll',
  'markdown.code.wrapOffTip': 'Horizontal scroll — click to enable soft word wrap',
  'markdown.html.code': 'Code',
  'markdown.html.preview': 'Preview',
  'markdown.html.compactHeight': 'Compact',
  'markdown.html.tallHeight': 'Tall',
  'markdown.html.heightTip': 'Toggle inline preview height',
  'markdown.html.expandFullscreen': 'Open fullscreen preview',
  'markdown.html.fullscreenTitle': 'Sandboxed {{kind}} Preview',
  'markdown.mermaid.diagram': 'Diagram',
  'markdown.mermaid.source': 'Source',
  'markdown.mermaid.zoomOut': 'Zoom out',
  'markdown.mermaid.zoomIn': 'Zoom in',
  'markdown.mermaid.zoomReset': 'Reset zoom to 100%',
  'markdown.mermaid.fit': 'Fit',
  'markdown.mermaid.fitTip': 'Fit diagram to container width',
  'markdown.mermaid.fullscreen': 'Fullscreen',
  'markdown.mermaid.fullscreenTitle': 'Diagram Preview',
  'markdown.mermaid.downloadSvg': 'Download SVG',
  'markdown.mermaid.downloadedSvg': 'SVG downloaded',
  'markdown.mermaid.downloadFailed': 'Unable to download SVG in this environment',
  'markdown.mermaid.streamingHint':
    'Waiting for complete diagram syntax — showing source.',
  'markdown.mermaid.unsupportedHint':
    'Diagram type "{{type}}" is not rendered inline yet — showing source.',
  'markdown.mermaid.fallbackHint':
    'Could not parse diagram syntax — showing source.',
  'markdown.mermaid.kind.flowchart': 'Flowchart',
  'markdown.mermaid.kind.sequence': 'Sequence',
} as const;

export type MarkdownUiKey = keyof typeof MARKDOWN_UI_FALLBACKS;

type TemplateVars = Record<string, string | number>;

function formatFallback(template: string, vars?: TemplateVars): string {
  if (!vars) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{{${k}}}`,
  );
}

export function useMarkdownI18n() {
  const { i18n } = useTranslation();

  const mt = useCallback(
    (key: MarkdownUiKey, vars?: TemplateVars): string => {
      if (i18n.exists(key)) {
        const resolver = i18n.getFixedT(i18n.language) as unknown as (
          k: string,
          o?: Record<string, string | number>,
        ) => string;
        return String(vars ? resolver(key, vars) : resolver(key));
      }
      return formatFallback(MARKDOWN_UI_FALLBACKS[key], vars);
    },
    [i18n],
  );

  return { mt, language: i18n.language };
}
