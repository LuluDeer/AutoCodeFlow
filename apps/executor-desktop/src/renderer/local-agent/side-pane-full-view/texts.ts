/**
 * 右侧面板完整视图 / 动态 tab 的局部双语文本。
 * 刻意不写入全局 texts.ts：这一切片只在本目录内消费。
 */
import { resolveRendererLocale } from '../../i18n';

export type SidePaneTextKey =
  | 'fullView.enter'
  | 'fullView.exit'
  | 'fullView.surface'
  | 'fullView.surface.conversation'
  | 'fullView.surface.inspector'
  | 'tab.menu'
  | 'tab.close'
  | 'tab.closeOthers'
  | 'tab.closeAll'
  | 'tab.reopenRecent'
  | 'tab.closeAria';

const ZH: Record<SidePaneTextKey, string> = {
  'fullView.enter': '进入完整视图',
  'fullView.exit': '退出完整视图',
  'fullView.surface': '完整视图内容',
  'fullView.surface.conversation': '对话',
  'fullView.surface.inspector': '详情',
  'tab.menu': '标签页操作',
  'tab.close': '关闭标签页',
  'tab.closeOthers': '关闭其他标签页',
  'tab.closeAll': '关闭全部标签页',
  'tab.reopenRecent': '重新打开最近关闭',
  'tab.closeAria': '关闭标签页',
};

const EN: Record<SidePaneTextKey, string> = {
  'fullView.enter': 'Enter full view',
  'fullView.exit': 'Exit full view',
  'fullView.surface': 'Full view content',
  'fullView.surface.conversation': 'Conversation',
  'fullView.surface.inspector': 'Details',
  'tab.menu': 'Tab actions',
  'tab.close': 'Close tab',
  'tab.closeOthers': 'Close other tabs',
  'tab.closeAll': 'Close all tabs',
  'tab.reopenRecent': 'Reopen recently closed',
  'tab.closeAria': 'Close tab',
};

export const SIDE_PANE_TEXT_KEYS = Object.keys(ZH) as SidePaneTextKey[];

export function tSidePane(key: SidePaneTextKey): string {
  const locale = typeof navigator === 'undefined'
    ? 'zh'
    : resolveRendererLocale(() => navigator.language);
  return (locale === 'en' ? EN : ZH)[key] ?? key;
}
