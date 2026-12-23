/**
 * R31 Git worktree 面板的独立 zh/en 文案表。
 * 只服务 GitWorktreePanel：不碰公共 i18n / texts.ts，键名统一 worktree 前缀避免全局撞键。
 *
 * 用法（与同目录 texts 的 createXxxTexts(locale) 模式一致）：
 *   const t = createGitWorktreeTexts(getRendererLocale() === 'en' ? 'en' : 'zh');
 * selftest 可直接用 createGitWorktreeTexts('zh' | 'en') 对两侧逐键验证。
 */
import { getRendererLocale } from '../i18n';

export type GitWorktreeTextKey =
  | 'worktreeTitle'
  | 'worktreeCount'
  | 'worktreeRefreshAria'
  | 'worktreeLoading'
  | 'worktreeLoadErrorTitle'
  | 'worktreeLoadErrorUnknown'
  | 'worktreeLoadErrorInline'
  | 'worktreeRetry'
  | 'worktreeWritesDisabledTitle'
  | 'worktreeWritesDisabledNotice'
  | 'worktreeEmptyTitle'
  | 'worktreeEmptyHint'
  | 'worktreeDetached'
  | 'worktreeBare'
  | 'worktreeNoBranch'
  | 'worktreeRemove'
  | 'worktreeRemoveAria'
  | 'worktreeRemoveTitle'
  | 'worktreeRemoveUnmanagedTitle'
  | 'worktreeRemoveConfirm'
  | 'worktreeRemoveConfirmHint'
  | 'worktreeRemoveConfirmButton'
  | 'worktreeRemoveRetry'
  | 'worktreeCancel'
  | 'worktreeRemoving'
  | 'worktreeRemoveError'
  | 'worktreeCreateTitle'
  | 'worktreeNameLabel'
  | 'worktreeNamePlaceholder'
  | 'worktreeBranchLabel'
  | 'worktreeBranchPlaceholder'
  | 'worktreeCreateHint'
  | 'worktreeCreateButton'
  | 'worktreeCreating'
  | 'worktreeCreateError'
  | 'worktreeDone'
  | 'worktreeAuditStep'
  | 'worktreeAuditFailed'
  | 'worktreeAuditMissing'
  | 'worktreeActionErrorUnknown'
  | 'worktreeResultShapeError'
  | 'worktreeMissingSession'
  | 'worktreeNameErrorEmpty'
  | 'worktreeNameErrorTooLong'
  | 'worktreeNameErrorInvalid'
  | 'worktreeNameErrorReserved'
  | 'worktreeBranchErrorEmpty'
  | 'worktreeBranchErrorTooLong'
  | 'worktreeBranchErrorInvalid';

export const ZH: Record<GitWorktreeTextKey, string> = {
  worktreeTitle: 'Git 工作树',
  worktreeCount: '{0} 个 worktree',
  worktreeRefreshAria: '刷新 Git worktree 列表',
  worktreeLoading: '正在读取 Git worktree…',
  worktreeLoadErrorTitle: 'Git worktree 列表读取失败',
  worktreeLoadErrorUnknown: '未知错误，请重试',
  worktreeLoadErrorInline: '刷新失败：{0}',
  worktreeRetry: '重试',
  worktreeWritesDisabledTitle: 'Git 写操作已在设置中关闭',
  worktreeWritesDisabledNotice: 'Git 写操作已在设置中关闭；新建与移除已禁用，可在「设置 → 常规 → 偏好与通知」中重新开启。',
  worktreeEmptyTitle: '暂无 worktree',
  worktreeEmptyHint: '可在下方新建受管 worktree（.worktrees/<name>）。',
  worktreeDetached: '分离 HEAD',
  worktreeBare: '裸仓库',
  worktreeNoBranch: '无分支',
  worktreeRemove: '移除',
  worktreeRemoveAria: '移除 worktree {0}',
  worktreeRemoveTitle: '移除 worktree {0}',
  worktreeRemoveUnmanagedTitle: '仅可移除受管 worktree（.worktrees/<name>）',
  worktreeRemoveConfirm: '确认移除 worktree「{0}」？',
  worktreeRemoveConfirmHint: '将执行 git worktree remove（不带 --force）；存在未提交更改时 git 会拒绝。',
  worktreeRemoveConfirmButton: '确认移除',
  worktreeRemoveRetry: '重试移除',
  worktreeCancel: '取消',
  worktreeRemoving: '正在移除…',
  worktreeRemoveError: '移除失败：{0}',
  worktreeCreateTitle: '新建 worktree',
  worktreeNameLabel: '名称（slug）',
  worktreeNamePlaceholder: '如 feat-login',
  worktreeBranchLabel: '新分支',
  worktreeBranchPlaceholder: '如 feat/login',
  worktreeCreateHint: '将在 .worktrees/<name> 创建 worktree 并新建分支。',
  worktreeCreateButton: '新建 worktree',
  worktreeCreating: '正在新建…',
  worktreeCreateError: '新建失败：{0}',
  worktreeDone: '操作完成',
  worktreeAuditStep: '审计步骤：{0}',
  worktreeAuditFailed: '审计未完成（步骤：{0}）',
  worktreeAuditMissing: '审计未完成',
  worktreeActionErrorUnknown: '未知错误，请重试',
  worktreeResultShapeError: 'Git worktree 返回格式错误',
  worktreeMissingSession: '当前会话未就绪，无法读取 Git worktree',
  worktreeNameErrorEmpty: '名称不能为空',
  worktreeNameErrorTooLong: '名称不能超过 64 个字符',
  worktreeNameErrorInvalid: '名称仅允许字母、数字、点、下划线和连字符，且须以字母或数字开头和结尾',
  worktreeNameErrorReserved: '名称是系统保留名',
  worktreeBranchErrorEmpty: '分支名不能为空',
  worktreeBranchErrorTooLong: '分支名不能超过 200 个字符',
  worktreeBranchErrorInvalid: '分支名非法：仅允许字母、数字、. _ / -，不能以 - 开头，且不能有空段、. 或 .. 段',
};

export const EN: Record<GitWorktreeTextKey, string> = {
  worktreeTitle: 'Git worktrees',
  worktreeCount: '{0} worktree(s)',
  worktreeRefreshAria: 'Refresh Git worktree list',
  worktreeLoading: 'Loading Git worktrees…',
  worktreeLoadErrorTitle: 'Failed to load Git worktrees',
  worktreeLoadErrorUnknown: 'Unknown error, please try again',
  worktreeLoadErrorInline: 'Refresh failed: {0}',
  worktreeRetry: 'Retry',
  worktreeWritesDisabledTitle: 'Git write operations are disabled in settings',
  worktreeWritesDisabledNotice: 'Git write operations are disabled in settings; create and remove are disabled. Re-enable them in Settings → General → Preferences & Notifications.',
  worktreeEmptyTitle: 'No worktrees yet',
  worktreeEmptyHint: 'Create a managed worktree (.worktrees/<name>) below.',
  worktreeDetached: 'detached HEAD',
  worktreeBare: 'bare',
  worktreeNoBranch: 'no branch',
  worktreeRemove: 'Remove',
  worktreeRemoveAria: 'Remove worktree {0}',
  worktreeRemoveTitle: 'Remove worktree {0}',
  worktreeRemoveUnmanagedTitle: 'Only managed worktrees (.worktrees/<name>) can be removed',
  worktreeRemoveConfirm: 'Remove worktree "{0}"?',
  worktreeRemoveConfirmHint: 'Runs git worktree remove without --force; git refuses when uncommitted changes exist.',
  worktreeRemoveConfirmButton: 'Confirm remove',
  worktreeRemoveRetry: 'Retry remove',
  worktreeCancel: 'Cancel',
  worktreeRemoving: 'Removing…',
  worktreeRemoveError: 'Remove failed: {0}',
  worktreeCreateTitle: 'New worktree',
  worktreeNameLabel: 'Name (slug)',
  worktreeNamePlaceholder: 'e.g. feat-login',
  worktreeBranchLabel: 'New branch',
  worktreeBranchPlaceholder: 'e.g. feat/login',
  worktreeCreateHint: 'Creates a worktree at .worktrees/<name> and a new branch.',
  worktreeCreateButton: 'Create worktree',
  worktreeCreating: 'Creating…',
  worktreeCreateError: 'Create failed: {0}',
  worktreeDone: 'Done',
  worktreeAuditStep: 'Audit step: {0}',
  worktreeAuditFailed: 'Audit incomplete (step: {0})',
  worktreeAuditMissing: 'Audit incomplete',
  worktreeActionErrorUnknown: 'Unknown error, please try again',
  worktreeResultShapeError: 'Unexpected Git worktree response',
  worktreeMissingSession: 'No active session; cannot read Git worktrees',
  worktreeNameErrorEmpty: 'Name is required',
  worktreeNameErrorTooLong: 'Name must be 64 characters or fewer',
  worktreeNameErrorInvalid: 'Name may use letters, digits, dots, underscores and hyphens, and must start and end with a letter or digit',
  worktreeNameErrorReserved: 'Name is a reserved system name',
  worktreeBranchErrorEmpty: 'Branch name is required',
  worktreeBranchErrorTooLong: 'Branch name must be 200 characters or fewer',
  worktreeBranchErrorInvalid: 'Invalid branch name: use letters, digits, . _ / -; no leading -, empty, . or .. segments',
};

export type GitWorktreeTexts = (
  key: GitWorktreeTextKey,
  ...args: Array<string | number>
) => string;

/** createXxxTexts(locale) 模式：按固定 locale 返回取值函数（占位符 {0} 极简替换，缺参留空）。 */
export function createGitWorktreeTexts(locale: 'zh' | 'en'): GitWorktreeTexts {
  const table = locale === 'en' ? EN : ZH;
  return (key, ...args) => table[key].replace(/\{(\d+)\}/g, (_match, index: string) => {
    const value = args[Number(index)];
    return value === undefined ? '' : String(value);
  });
}

/** 跟随当前渲染语言（与 git-write-texts / git-status-texts 同口径）。 */
export function tGitWorktree(
  key: GitWorktreeTextKey,
  ...args: Array<string | number>
): string {
  return createGitWorktreeTexts(getRendererLocale() === 'en' ? 'en' : 'zh')(key, ...args);
}
