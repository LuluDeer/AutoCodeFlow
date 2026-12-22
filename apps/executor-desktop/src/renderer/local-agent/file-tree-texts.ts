/**
 * 文件树本地文案（zh/en 成对）。
 *
 * 只服务 file-tree-* 切片；不编辑全局 texts.ts。缺键回退键名，与既有本地
 * texts 模块口径一致；locale 走 renderer i18n 的 resolveRendererLocale。
 */
import { resolveRendererLocale, type RendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const FILE_TREE_ZH = {
  'fileTree.filter.placeholder': '过滤文件路径...',
  'fileTree.filter.aria': '过滤文件路径',
  'fileTree.filter.clear': '清空过滤词',
  'fileTree.changed.toggle': '仅看变更',
  'fileTree.changed.title': '只显示 Git 变更或本会话改动的文件',
  'fileTree.hidden.toggle': '隐藏文件',
  'fileTree.hidden.title': '显示以「.」开头的隐藏文件；.git / node_modules / dist / build 始终排除',
  'fileTree.empty.filtered': '未找到匹配的文件',
  'fileTree.empty.noFiles': '工作区暂无文件',
  'fileTree.changed.empty': '当前筛选下没有变更文件；关闭「仅看变更」可查看全部文件',
  'fileTree.select.aria': (path) => `选择 ${path} 注入对话上下文`,
  'fileTree.select.title': '注入对话上下文',
  'fileTree.previewFile': (name) => `预览 ${name}`,
  'fileTree.revealInFolder': '在文件夹中显示',
  'fileTree.revealAria': (name) => `在文件夹中显示 ${name}`,
  'fileTree.revealUnavailable': '当前环境不支持打开本地目录',
  'fileTree.dirChanged': (count) => `目录包含 ${count} 个变更`,
  'fileTree.context.menuLabel': '文件操作',
  'fileTree.context.preview': '预览',
  'fileTree.context.copyPath': '复制路径',
  'fileTree.context.reveal': '在文件夹中显示',
  'fileTree.context.copied': '已复制路径',
  'fileTree.context.copyFailed': '复制路径失败',
  'fileTree.status.M': '已修改',
  'fileTree.status.A': '已新增',
  'fileTree.status.D': '已删除',
  'fileTree.status.R': '已重命名',
  'fileTree.status.U': '未合并（冲突）',
  'fileTree.status.?': '未跟踪',
  'fileTree.status.staged': '（已暂存）',
  'fileTree.status.unstaged': '（未暂存）',
  'fileTree.tree.aria': '工作区文件树：方向键导航，Enter 预览，Space 选择',
  'fileTree.ancestor.label': '当前所在层级',
} as const satisfies Record<string, TextEntry>;

export const FILE_TREE_EN: Record<keyof typeof FILE_TREE_ZH, TextEntry> = {
  'fileTree.filter.placeholder': 'Filter file paths...',
  'fileTree.filter.aria': 'Filter file paths',
  'fileTree.filter.clear': 'Clear filter',
  'fileTree.changed.toggle': 'Only changed',
  'fileTree.changed.title': 'Show only files with Git changes or session changes',
  'fileTree.hidden.toggle': 'Hidden files',
  'fileTree.hidden.title': 'Show hidden dotfiles (e.g. .env). .git / node_modules / dist / build always stay excluded',
  'fileTree.empty.filtered': 'No matching files',
  'fileTree.empty.noFiles': 'No files in workspace',
  'fileTree.changed.empty': 'No changed files match this filter. Turn off “Only changed” to see all files.',
  'fileTree.select.aria': (path) => `Select ${path} to inject into conversation context`,
  'fileTree.select.title': 'Inject into conversation context',
  'fileTree.previewFile': (name) => `Preview ${name}`,
  'fileTree.revealInFolder': 'Reveal in folder',
  'fileTree.revealAria': (name) => `Reveal ${name} in folder`,
  'fileTree.revealUnavailable': 'Opening local folders is not supported in this environment',
  'fileTree.dirChanged': (count) => `Directory contains ${count} change${Number(count) === 1 ? '' : 's'}`,
  'fileTree.context.menuLabel': 'File actions',
  'fileTree.context.preview': 'Preview',
  'fileTree.context.copyPath': 'Copy path',
  'fileTree.context.reveal': 'Reveal in folder',
  'fileTree.context.copied': 'Path copied',
  'fileTree.context.copyFailed': 'Could not copy path',
  'fileTree.status.M': 'Modified',
  'fileTree.status.A': 'Added',
  'fileTree.status.D': 'Deleted',
  'fileTree.status.R': 'Renamed',
  'fileTree.status.U': 'Unmerged (conflict)',
  'fileTree.status.?': 'Untracked',
  'fileTree.status.staged': ' (staged)',
  'fileTree.status.unstaged': ' (unstaged)',
  'fileTree.tree.aria': 'Workspace file tree: arrow keys navigate, Enter previews, Space selects',
  'fileTree.ancestor.label': 'Current location',
};

export type FileTreeTextKey = keyof typeof FILE_TREE_ZH;

export function ftForLocale(
  locale: RendererLocale,
  key: FileTreeTextKey,
  ...args: (string | number | boolean)[]
): string {
  const entry: TextEntry | undefined = (locale === 'en' ? FILE_TREE_EN : FILE_TREE_ZH)[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}

/** 当前界面语言（与既有本地 texts 同口径：无 navigator 的自检按 zh）。 */
export function fileTreeLocale(): RendererLocale {
  if (typeof navigator === 'undefined') return 'zh';
  return resolveRendererLocale(() => navigator.language);
}

export function ft(key: FileTreeTextKey, ...args: (string | number | boolean)[]): string {
  return ftForLocale(fileTreeLocale(), key, ...args);
}
