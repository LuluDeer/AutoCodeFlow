/**
 * Git 状态面板（读侧）独立 zh/en 文案表。
 * 只服务 GitStatusPane 的只读展示与加载失败态；写操作文案仍在 git-write-texts.ts。
 * 键名带 status 前缀，避免与其它 *-texts.ts 表跨文件撞键（check:i18n 会判重）。
 */
import { getRendererLocale } from '../i18n';

export type GitStatusTextKey =
  | 'statusModified'
  | 'statusAdded'
  | 'statusDeleted'
  | 'statusRenamed'
  | 'statusCopied'
  | 'statusUntracked'
  | 'refreshAria'
  | 'loadingLabel'
  | 'nonRepoTitle'
  | 'nonRepoHint'
  | 'aheadTitle'
  | 'behindTitle'
  | 'dirtyCountLabel'
  | 'cleanLabel'
  | 'cleanTitle'
  | 'cleanHint'
  | 'stagedGroup'
  | 'unstagedGroup'
  | 'loadErrorTitle'
  | 'loadErrorHint'
  | 'loadErrorUnknown'
  | 'retryButton'
  | 'contextMenuLabel'
  | 'contextCopyPath'
  | 'contextReveal'
  | 'contextCopySuccess'
  | 'contextCopyFailed'
  | 'contextCopyBridgeMissing'
  | 'contextRevealSuccess'
  | 'contextRevealFailed'
  | 'contextRevealFailedDetail'
  | 'contextRevealDeleted'
  | 'contextRevealNoSession'
  | 'contextRevealNoPath';

export const ZH: Record<GitStatusTextKey, string> = {
  statusModified: '已修改',
  statusAdded: '新增',
  statusDeleted: '已删除',
  statusRenamed: '重命名',
  statusCopied: '复制',
  statusUntracked: '未跟踪',
  refreshAria: '刷新 Git 状态',
  loadingLabel: '正在读取 Git 状态…',
  nonRepoTitle: '当前工作区不是 Git 仓库',
  nonRepoHint: '仅在本地 Git 仓库中展示分支与文件变更（只读）',
  aheadTitle: '领先上游 {0} 个提交',
  behindTitle: '落后上游 {0} 个提交',
  dirtyCountLabel: '{0} 项变更',
  cleanLabel: '干净',
  cleanTitle: '工作区干净',
  cleanHint: '当前分支暂无未提交的文件变更',
  stagedGroup: '已暂存',
  unstagedGroup: '未暂存变更',
  loadErrorTitle: '读取 Git 状态失败',
  loadErrorHint: '请检查工作区访问权限后重试。',
  loadErrorUnknown: '未知错误，请重试',
  retryButton: '重试',
  contextMenuLabel: '文件操作',
  contextCopyPath: '复制相对路径',
  contextReveal: '在文件管理器中显示',
  contextCopySuccess: '已复制相对路径：{0}',
  contextCopyFailed: '复制相对路径失败',
  contextCopyBridgeMissing: '复制失败：剪贴板桥不可用',
  contextRevealSuccess: '已在文件管理器中显示：{0}',
  contextRevealFailed: '在文件管理器中显示失败',
  contextRevealFailedDetail: '在文件管理器中显示失败：{0}',
  contextRevealDeleted: '文件已删除，无法在文件管理器中显示',
  contextRevealNoSession: '缺少会话信息，无法在文件管理器中显示',
  contextRevealNoPath: '缺少文件路径，无法在文件管理器中显示',
};

export const EN: Record<GitStatusTextKey, string> = {
  statusModified: 'Modified',
  statusAdded: 'Added',
  statusDeleted: 'Deleted',
  statusRenamed: 'Renamed',
  statusCopied: 'Copied',
  statusUntracked: 'Untracked',
  refreshAria: 'Refresh Git status',
  loadingLabel: 'Loading Git status…',
  nonRepoTitle: 'This workspace is not a Git repository',
  nonRepoHint: 'Branch and file changes are shown only in local Git repositories (read-only)',
  aheadTitle: '{0} commit(s) ahead of upstream',
  behindTitle: '{0} commit(s) behind upstream',
  dirtyCountLabel: '{0} change(s)',
  cleanLabel: 'Clean',
  cleanTitle: 'Working tree is clean',
  cleanHint: 'No uncommitted file changes on this branch',
  stagedGroup: 'Staged',
  unstagedGroup: 'Unstaged changes',
  loadErrorTitle: 'Failed to load Git status',
  loadErrorHint: 'Check workspace access and try again.',
  loadErrorUnknown: 'Unknown error, please try again',
  retryButton: 'Retry',
  contextMenuLabel: 'File actions',
  contextCopyPath: 'Copy relative path',
  contextReveal: 'Reveal in file manager',
  contextCopySuccess: 'Copied relative path: {0}',
  contextCopyFailed: 'Failed to copy relative path',
  contextCopyBridgeMissing: 'Copy failed: clipboard bridge unavailable',
  contextRevealSuccess: 'Revealed in file manager: {0}',
  contextRevealFailed: 'Failed to reveal in file manager',
  contextRevealFailedDetail: 'Failed to reveal in file manager: {0}',
  contextRevealDeleted: 'File is deleted; cannot reveal in file manager',
  contextRevealNoSession: 'Session unavailable; cannot reveal in file manager',
  contextRevealNoPath: 'File path unavailable; cannot reveal in file manager',
};

/** 极简占位替换；按当前渲染语言分表，缺参留空串。 */
export function tGitStatus(key: GitStatusTextKey, ...args: Array<string | number>): string {
  const table = getRendererLocale() === 'en' ? EN : ZH;
  return table[key].replace(/\{(\d+)\}/g, (_m, i: string) => {
    const value = args[Number(i)];
    return value === undefined ? '' : String(value);
  });
}
