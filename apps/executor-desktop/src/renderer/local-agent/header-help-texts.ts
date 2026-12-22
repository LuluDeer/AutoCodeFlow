/**
 * 工作台顶栏「帮助与快捷键」菜单的本地文案（zh/en 成对）。
 * 只服务 header-help-menu；快捷键键位是事实数据，不随语言翻译。
 * 不进全局 texts.ts，避免与其它切片争同一张表。
 */
import { resolveRendererLocale, type RendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const HEADER_HELP_ZH = {
  'headerHelp.button.aria': '帮助与快捷键',
  'headerHelp.menu.aria': '帮助与快捷键',
  'headerHelp.section.shortcuts': '快捷键',
  'headerHelp.shortcut.palette': '命令中心',
  'headerHelp.shortcut.tab1': '切换到工作台',
  'headerHelp.shortcut.tab2': '切换到状态监控',
  'headerHelp.shortcut.tab3': '切换到日志中心',
  'headerHelp.shortcut.tab4': '切换到历史',
  'headerHelp.shortcut.tab5': '切换到应用',
  'headerHelp.shortcut.tab6': '切换到中台操作',
  'headerHelp.shortcut.tab7': '切换到配置',
  'headerHelp.shortcut.sidebar': '侧栏',
  'headerHelp.shortcut.terminal': '终端',
  'headerHelp.shortcut.settings': '设置',
  'headerHelp.shortcut.newSession': '新建会话',
  'headerHelp.shortcut.bottomTerminal': '底部终端',
  'headerHelp.shortcut.conversationFind': '对话查找',
  'headerHelp.shortcut.terminalFind': '终端查找',
  'headerHelp.shortcut.diffFind': '差异查找',
  'headerHelp.shortcut.approval': '审批卡：允许 / 拒绝',
  'headerHelp.action.openPalette': '打开命令中心',
  'headerHelp.note.customize': '可在「设置 → 快捷键」中修改这些绑定。',
} as const satisfies Record<string, TextEntry>;

export const HEADER_HELP_EN: Record<keyof typeof HEADER_HELP_ZH, TextEntry> = {
  'headerHelp.button.aria': 'Help and keyboard shortcuts',
  'headerHelp.menu.aria': 'Help and keyboard shortcuts',
  'headerHelp.section.shortcuts': 'Keyboard shortcuts',
  'headerHelp.shortcut.palette': 'Command center',
  'headerHelp.shortcut.tab1': 'Go to Workbench',
  'headerHelp.shortcut.tab2': 'Go to Status',
  'headerHelp.shortcut.tab3': 'Go to Logs',
  'headerHelp.shortcut.tab4': 'Go to History',
  'headerHelp.shortcut.tab5': 'Go to Apps',
  'headerHelp.shortcut.tab6': 'Go to Operations',
  'headerHelp.shortcut.tab7': 'Go to Settings',
  'headerHelp.shortcut.sidebar': 'Sidebar',
  'headerHelp.shortcut.terminal': 'Terminal',
  'headerHelp.shortcut.settings': 'Settings',
  'headerHelp.shortcut.newSession': 'New session',
  'headerHelp.shortcut.bottomTerminal': 'Bottom terminal',
  'headerHelp.shortcut.conversationFind': 'Search conversation',
  'headerHelp.shortcut.terminalFind': 'Search terminal',
  'headerHelp.shortcut.diffFind': 'Search diff',
  'headerHelp.shortcut.approval': 'Approval card: allow / deny',
  'headerHelp.action.openPalette': 'Open command center',
  'headerHelp.note.customize': 'Change these bindings in Settings → Shortcuts.',
};

export type HeaderHelpTextKey = keyof typeof HEADER_HELP_ZH;

export function headerHelpTForLocale(locale: RendererLocale, key: HeaderHelpTextKey): string {
  const entry: TextEntry | undefined = (locale === 'en' ? HEADER_HELP_EN : HEADER_HELP_ZH)[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry()) : entry;
}

function headerHelpLocale(): RendererLocale {
  return typeof navigator === 'undefined'
    ? 'zh'
    : resolveRendererLocale(() => navigator.language || 'zh');
}

export function headerHelpT(key: HeaderHelpTextKey): string {
  return headerHelpTForLocale(headerHelpLocale(), key);
}
