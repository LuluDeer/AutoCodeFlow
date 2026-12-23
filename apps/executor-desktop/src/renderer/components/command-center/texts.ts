/**
 * 命令中心局部双语表：刻意不碰共享 texts.ts / i18n.ts（其他 agent 维护）。
 * 键集由 CCTextKey 收口，缺键回退键名，和 createCfgTexts 同口径。
 */
import { resolveRendererLocale } from '../../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'palette.title': '快捷命令面板',
  'palette.placeholder': '输入命令 / 任务 / 文件，或用 > # @ 限定范围…',
  'palette.quickActions': '快捷操作',
  'palette.navigation': '页面导航',
  'palette.emptyTitle': '无匹配结果',
  'palette.emptyHint': (q) => `未找到与「${String(q)}」匹配的内容`,
  'palette.clearSearch': '清除搜索',
  'palette.footerHint': '回车执行 · ↑↓ 选择 · Esc 关闭',
  'palette.current': '当前',
  'palette.action.newSession': '新建 AI 对话任务',
  'palette.action.theme': (mode) => `切换外观主题（当前：${String(mode)}）`,
  'palette.action.sidebar': '折叠 / 展开侧边栏',
  'palette.action.terminal': '切换底部终端',
  'palette.action.inspector': '切换详情面板',
  'palette.action.openSettings': '打开系统设置',
  'palette.theme.light': '浅色',
  'palette.theme.dark': '深色',
  'palette.theme.system': '跟随系统',
  'palette.nav.workbench': '前往 · 工作台',
  'palette.nav.status': '前往 · 状态监控',
  'palette.nav.logs': '前往 · 日志中心',
  'palette.nav.history': '前往 · 执行历史',
  'palette.nav.apps': '前往 · 本地应用',
  'palette.nav.console': '前往 · 中台操作台',
  'palette.nav.config': '前往 · 系统设置',
  'cc.tab.all': '全部',
  'cc.tab.actions': '操作',
  'cc.tab.tasks': '任务',
  'cc.tab.files': '文件',
  'cc.tabs.aria': '命令范围',
  'cc.group.recentTasks': '最近任务',
  'cc.group.recentFiles': '最近变更文件',
  'cc.group.recentChanges': '当前任务最近变更',
  'cc.group.tasks': '任务',
  'cc.group.files': '文件',
  'cc.group.executions': '历史执行',
  'cc.group.suggested': '建议',
  'cc.group.panels': '面板',
  'cc.group.configure': '配置',
  'cc.group.transcripts': '正文匹配',
  'cc.search.loading': '搜索正文中…',
  'cc.search.failed': '正文检索失败，仅显示本地匹配',
  'cc.search.retry': '重试',
  'cc.files.error': '工作区文件列表读取失败',
  'cc.hint.prefix': '> 操作 · # 任务 · @ 文件',
  'cc.history.label': '最近使用',
  'cc.history.clear': '清空',
  'cc.history.remove': '移除这条历史',
  'cc.task.status': (s) => `状态：${String(s)}`,
  'cc.execution.status': (s) => `状态：${String(s)}`,
} satisfies Record<string, TextEntry>;

const EN = {
  'palette.title': 'Command Palette',
  'palette.placeholder': 'Search commands, tasks, files, or use > # @ to scope…',
  'palette.quickActions': 'Quick Actions',
  'palette.navigation': 'Navigation',
  'palette.emptyTitle': 'No matches',
  'palette.emptyHint': (q) => `Nothing matches “${String(q)}”`,
  'palette.clearSearch': 'Clear search',
  'palette.footerHint': 'Enter to run · ↑↓ to navigate · Esc to close',
  'palette.current': 'Current',
  'palette.action.newSession': 'New AI Workbench Session',
  'palette.action.theme': (mode) => `Switch theme (current: ${String(mode)})`,
  'palette.action.sidebar': 'Toggle sidebar',
  'palette.action.terminal': 'Toggle terminal',
  'palette.action.inspector': 'Toggle details panel',
  'palette.action.openSettings': 'Open settings',
  'palette.theme.light': 'Light',
  'palette.theme.dark': 'Dark',
  'palette.theme.system': 'System',
  'palette.nav.workbench': 'Go to Workbench',
  'palette.nav.status': 'Go to Status',
  'palette.nav.logs': 'Go to Logs',
  'palette.nav.history': 'Go to History',
  'palette.nav.apps': 'Go to Apps',
  'palette.nav.console': 'Go to Platform Console',
  'palette.nav.config': 'Go to Settings',
  'cc.tab.all': 'All',
  'cc.tab.actions': 'Actions',
  'cc.tab.tasks': 'Tasks',
  'cc.tab.files': 'Files',
  'cc.tabs.aria': 'Command scope',
  'cc.group.recentTasks': 'Recent tasks',
  'cc.group.recentFiles': 'Recent changed files',
  'cc.group.recentChanges': 'Recent changes',
  'cc.group.tasks': 'Tasks',
  'cc.group.files': 'Files',
  'cc.group.executions': 'Execution history',
  'cc.group.suggested': 'Suggested',
  'cc.group.panels': 'Panels',
  'cc.group.configure': 'Configure',
  'cc.group.transcripts': 'Transcript matches',
  'cc.search.loading': 'Searching transcripts…',
  'cc.search.failed': 'Transcript search failed — showing local matches only',
  'cc.search.retry': 'Retry',
  'cc.files.error': 'Could not load workspace files',
  'cc.hint.prefix': '> Actions · # Tasks · @ Files',
  'cc.history.label': 'Recently used',
  'cc.history.clear': 'Clear',
  'cc.history.remove': 'Remove this entry',
  'cc.task.status': (s) => `Status: ${String(s)}`,
  'cc.execution.status': (s) => `Status: ${String(s)}`,
} satisfies Record<string, TextEntry>;

export const CC_TEXTS_ZH = ZH;
export const CC_TEXTS_EN = EN;
export type CCTextKey = keyof typeof ZH;

export function tCC(key: CCTextKey, ...args: (string | number | boolean)[]): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  const entry = (locale === 'en' ? EN : ZH)[key] as TextEntry | undefined;
  if (entry == null) return key;
  return typeof entry === 'function' ? entry(...args) : entry;
}
