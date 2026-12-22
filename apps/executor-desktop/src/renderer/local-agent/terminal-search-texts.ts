/**
 * 底部终端搜索 / 折叠 / 回到底部的本地文案（zh/en 成对）。
 * 只服务 BottomTerminalPane 的本地控制条，不进入全局 texts.ts。
 */
import { resolveRendererLocale, type RendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const TERMINAL_SEARCH_ZH = {
  'terminalSearch.label': '搜索终端输出',
  'terminalSearch.open': '搜索输出 (Ctrl+F)',
  'terminalSearch.close': '关闭搜索',
  'terminalSearch.placeholder': '搜索终端输出…',
  'terminalSearch.inputLabel': '搜索终端输出',
  'terminalSearch.prev': '上一处匹配',
  'terminalSearch.next': '下一处匹配',
  'terminalSearch.clear': '清空搜索',
  'terminalSearch.count': (current, total) => `${current} / ${total}`,
  'terminalSearch.countAria': (current, total) => `第 ${current} 处，共 ${total} 处`,
  'terminalSearch.noMatches': '无匹配',
  'terminalSearch.fold': '折叠长输出',
  'terminalSearch.unfold': '展开全部',
  'terminalSearch.folded': (count) => `已折叠 ${count} 行，点击展开`,
  'terminalSearch.scrollBottom': '回到底部',
} as const satisfies Record<string, TextEntry>;

export const TERMINAL_SEARCH_EN: Record<keyof typeof TERMINAL_SEARCH_ZH, TextEntry> = {
  'terminalSearch.label': 'Search terminal output',
  'terminalSearch.open': 'Search output (Ctrl+F)',
  'terminalSearch.close': 'Close search',
  'terminalSearch.placeholder': 'Search terminal output…',
  'terminalSearch.inputLabel': 'Search terminal output',
  'terminalSearch.prev': 'Previous match',
  'terminalSearch.next': 'Next match',
  'terminalSearch.clear': 'Clear search',
  'terminalSearch.count': (current, total) => `${current} / ${total}`,
  'terminalSearch.countAria': (current, total) => `Match ${current} of ${total}`,
  'terminalSearch.noMatches': 'No matches',
  'terminalSearch.fold': 'Fold long output',
  'terminalSearch.unfold': 'Expand all',
  'terminalSearch.folded': (count) => `${count} lines folded — click to expand`,
  'terminalSearch.scrollBottom': 'Back to bottom',
};

export type TerminalSearchTextKey = keyof typeof TERMINAL_SEARCH_ZH;

export function terminalSearchTForLocale(
  locale: RendererLocale,
  key: TerminalSearchTextKey,
  ...args: (string | number | boolean)[]
): string {
  const entry: TextEntry | undefined = (locale === 'en' ? TERMINAL_SEARCH_EN : TERMINAL_SEARCH_ZH)[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}

function terminalSearchLocale(): RendererLocale {
  return typeof navigator === 'undefined'
    ? 'zh'
    : resolveRendererLocale(() => navigator.language || 'zh');
}

export function terminalSearchT(
  key: TerminalSearchTextKey,
  ...args: (string | number | boolean)[]
): string {
  return terminalSearchTForLocale(terminalSearchLocale(), key, ...args);
}
