// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1527 > 900、GitWorktreeSwitcherDrawer@L660 函数体 1026 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Parallel Git Worktree Switcher Drawer (Non-Blocking Workbench Slide-Over).
 *
 * Inspired by R14 + R9 desktop workstation polish:
 *  - Non-blocking docked drawer (`role="complementary"`) so users can keep
 *    watching streaming terminal output and Agent turns while switching
 *    isolated Git worktrees.
 *  - Pure renderer implementation: types mirror main-process `git-worktree.ts`
 *    snapshots 1:1 without importing any `src/main/` module.
 *  - Privacy-first path display: renders only the sanitized path basename
 *    (or localized main/external label), never leaking raw OS paths in copy.
 *  - 1-click Switch Session Workspace, validated Create Isolated Worktree
 *    form (guards against `..`, spaces, control chars, invalid refs, reserved
 *    slugs), and 2-step inline Remove Worktree confirmation with Escape cancel.
 *  - Full keyboard ergonomics (`ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Escape`),
 *    bilingual ZH/EN via `getRendererLocale()`, semantic Tailwind v4 tokens
 *    (Light/Dark AA), targeted GPU transitions + `motion-reduce:transition-none`.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { Badge, cn } from '../../ui';

export const GIT_WORKTREE_DIR = '.worktrees';
export const GIT_WORKTREE_NAME_MAX = 64;
export const GIT_WORKTREE_BRANCH_MAX = 200;
export const GIT_WORKTREE_MAIN_PATH = '<workspace>';
export const GIT_WORKTREE_EXTERNAL_PATH = '<path>';

const MANAGED_WORKTREE_PREFIX = `${GIT_WORKTREE_DIR}/`;

const RESERVED_WORKTREE_NAMES = new Set<string>([
  'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`),
]);

export type GitWorktreeDrawerLocale = 'zh' | 'en';
export type GitWorktreeAction = 'list' | 'create' | 'remove';

/**
 * 1:1 renderer mirror of main-process `GitWorktreeEntry` (`git-worktree.ts`)
 * with optional workspace dirty/active enrichment fields.
 */
export interface GitWorktreeEntrySnapshot {
  /** Sanitized path (`<workspace>`, `.worktrees/<name>`, relative POSIX, or `<path>`). */
  path: string;
  branch: string;
  head: string;
  bare: boolean;
  detached: boolean;
  /** Optional dirty/clean git status (undefined when status was not probed). */
  dirty?: boolean;
  /** Optional count of dirty/untracked files when `dirty === true`. */
  dirtyFileCount?: number;
  /** Optional explicit active indicator (also matched against `activeWorktreePath`). */
  active?: boolean;
}

export interface GitWorktreeCreatePayload {
  sessionId: string;
  name: string;
  branch: string;
}

export interface GitWorktreeRemovePayload {
  sessionId: string;
  name: string;
  path: string;
}

export interface GitWorktreeSwitchPayload {
  entry: GitWorktreeEntrySnapshot;
  basename: string;
  managedName: string | null;
}

export interface GitWorktreeWriteReceipt {
  action?: 'create' | 'remove';
  name?: string;
  path?: string;
  branch?: string;
  summary?: string;
  auditStepId?: string;
  auditOk?: boolean;
}

export type BranchValidationReason =
  | 'empty'
  | 'spaces'
  | 'control_chars'
  | 'dotdot'
  | 'too_long'
  | 'invalid_chars';

export type SlugValidationReason =
  | 'empty'
  | 'control_chars'
  | 'dotdot'
  | 'too_long'
  | 'invalid_chars'
  | 'reserved';

export type WorktreeValidationResult<Reason extends string> =
  | { ok: true; value: string }
  | { ok: false; reason: Reason };

export interface GitWorktreeSwitcherTexts {
  readonly drawerAria: string;
  readonly title: string;
  readonly subtitle: string;
  readonly countBadge: (count: number) => string;
  readonly dirtySummary: (dirtyCount: number) => string;
  readonly closeAria: string;
  readonly refreshAria: string;
  readonly newWorktreeButton: string;
  readonly searchPlaceholder: string;
  readonly searchAria: string;
  readonly clearSearchAria: string;
  readonly listboxAria: string;
  readonly activeBadge: string;
  readonly dirtyBadge: (fileCount?: number) => string;
  readonly cleanBadge: string;
  readonly detachedBadge: string;
  readonly bareBadge: string;
  readonly mainWorkspaceLabel: string;
  readonly externalWorktreeLabel: string;
  readonly switchButton: string;
  readonly switchingButton: string;
  readonly currentWorkspaceButton: string;
  readonly switchAria: (label: string) => string;
  readonly removeAria: (label: string) => string;
  readonly removeUnmanagedTitle: string;
  readonly removeActiveTitle: string;
  readonly writesDisabledTitle: string;
  readonly writesDisabledBanner: string;
  readonly removeConfirmPrompt: (basename: string) => string;
  readonly removeConfirmHint: string;
  readonly removeConfirmButton: string;
  readonly removingButton: string;
  readonly cancelButton: string;
  readonly createSectionTitle: string;
  readonly createBranchLabel: string;
  readonly createBranchPlaceholder: string;
  readonly createSlugLabel: string;
  readonly createSlugPlaceholder: string;
  readonly createSlugPreview: (slug: string) => string;
  readonly createSubmitButton: string;
  readonly creatingButton: string;
  readonly loadingLabel: string;
  readonly emptyTitle: string;
  readonly emptyHint: string;
  readonly noMatchesTitle: string;
  readonly noMatchesHint: string;
  readonly retryButton: string;
  readonly loadErrorFallback: string;
  readonly actionErrorFallback: string;
  readonly switchedNotice: (label: string) => string;
  readonly createdNotice: (branch: string, slug: string) => string;
  readonly removedNotice: (basename: string) => string;
  readonly footerKeyboardHint: string;
  readonly branchErrors: Readonly<Record<BranchValidationReason, string>>;
  readonly slugErrors: Readonly<Record<SlugValidationReason, string>>;
}

export const GIT_WORKTREE_SWITCHER_TEXTS: Readonly<
  Record<GitWorktreeDrawerLocale, GitWorktreeSwitcherTexts>
> = {
  zh: {
    drawerAria: '并行 Git 工作树切换抽屉',
    title: '并行工作树',
    subtitle: '在同一仓库内无阻塞切换隔离分支工作区',
    countBadge: (count: number) => `${count} 个`,
    dirtySummary: (dirtyCount: number) => `${dirtyCount} 个有变更`,
    closeAria: '关闭工作树切换抽屉',
    refreshAria: '刷新工作树列表',
    newWorktreeButton: '新建隔离工作树',
    searchPlaceholder: '按分支、目录名或提交筛选…',
    searchAria: '筛选工作树列表',
    clearSearchAria: '清空筛选关键字',
    listboxAria: 'Git 工作树列表',
    activeBadge: '当前',
    dirtyBadge: (fileCount?: number) =>
      typeof fileCount === 'number' && fileCount > 0 ? `有变更 · ${fileCount}` : '有变更',
    cleanBadge: '干净',
    detachedBadge: '游离 HEAD',
    bareBadge: '裸仓库',
    mainWorkspaceLabel: '主工作区',
    externalWorktreeLabel: '外部工作树',
    switchButton: '切换会话工作区',
    switchingButton: '切换中…',
    currentWorkspaceButton: '当前工作区',
    switchAria: (label: string) => `切换会话工作区至 ${label}`,
    removeAria: (label: string) => `移除隔离工作树 ${label}`,
    removeUnmanagedTitle: '仅支持移除受管的隔离工作树目录',
    removeActiveTitle: '无法移除当前正在使用的工作区',
    writesDisabledTitle: 'Git 写操作已在设置中关闭',
    writesDisabledBanner: 'Git 写操作已在设置中关闭，仅可浏览与切换现有工作树。',
    removeConfirmPrompt: (basename: string) => `确认移除工作树「${basename}」？`,
    removeConfirmHint: '此操作会删除该隔离工作树目录，分支提交记录仍保留在仓库中。',
    removeConfirmButton: '确认移除',
    removingButton: '移除中…',
    cancelButton: '取消',
    createSectionTitle: '创建隔离工作树',
    createBranchLabel: '新分支名',
    createBranchPlaceholder: '例如：feat/parallel-review',
    createSlugLabel: '目录标识（可选）',
    createSlugPlaceholder: '自动根据分支名生成',
    createSlugPreview: (slug: string) => `隔离目录名：${slug}`,
    createSubmitButton: '创建隔离工作树',
    creatingButton: '创建中…',
    loadingLabel: '正在加载工作树列表…',
    emptyTitle: '暂无可用工作树',
    emptyHint: '可点击上方「新建隔离工作树」为并行任务创建独立分支目录。',
    noMatchesTitle: '未找到匹配的工作树',
    noMatchesHint: '请尝试更换分支名、目录名或提交短哈希关键字。',
    retryButton: '重试',
    loadErrorFallback: '无法读取 Git 工作树列表，请稍后重试。',
    actionErrorFallback: '工作树操作失败，请检查仓库状态后重试。',
    switchedNotice: (label: string) => `已切换会话工作区至 ${label}`,
    createdNotice: (branch: string, slug: string) => `已创建隔离工作树「${slug}」（分支 ${branch}）`,
    removedNotice: (basename: string) => `已移除隔离工作树「${basename}」`,
    footerKeyboardHint: '↑↓ 选择 · Enter 切换 · Esc 关闭',
    branchErrors: {
      empty: '请输入有效的 Git 分支名',
      spaces: '分支名不能包含空白字符',
      control_chars: '分支名不能包含控制字符',
      dotdot: '分支名不能包含 ..、空段或 . 路径段',
      too_long: `分支名长度不能超过 ${GIT_WORKTREE_BRANCH_MAX} 个字符`,
      invalid_chars: '分支名仅允许字母、数字及 . _ / -，且不能以 - 或 refs/ 开头',
    },
    slugErrors: {
      empty: '请输入有效的目录标识',
      control_chars: '目录标识不能包含控制字符',
      dotdot: '目录标识不能包含 .. 或路径分隔符',
      too_long: `目录标识长度不能超过 ${GIT_WORKTREE_NAME_MAX} 个字符`,
      invalid_chars: '目录标识仅允许字母、数字、点、下划线和连字符，且须以字母或数字起止',
      reserved: '该名称属于系统保留标识，请更换其他名称',
    },
  },
  en: {
    drawerAria: 'Parallel Git Worktree Switcher Drawer',
    title: 'Git Worktrees',
    subtitle: 'Switch isolated parallel branch workspaces without blocking the workbench',
    countBadge: (count: number) => `${count}`,
    dirtySummary: (dirtyCount: number) => `${dirtyCount} dirty`,
    closeAria: 'Close worktree switcher drawer',
    refreshAria: 'Refresh worktree list',
    newWorktreeButton: 'New Worktree',
    searchPlaceholder: 'Filter by branch, folder name, or SHA…',
    searchAria: 'Filter Git worktrees',
    clearSearchAria: 'Clear filter query',
    listboxAria: 'Git worktrees list',
    activeBadge: 'Active',
    dirtyBadge: (fileCount?: number) =>
      typeof fileCount === 'number' && fileCount > 0 ? `Dirty · ${fileCount}` : 'Dirty',
    cleanBadge: 'Clean',
    detachedBadge: 'Detached HEAD',
    bareBadge: 'Bare',
    mainWorkspaceLabel: 'Main workspace',
    externalWorktreeLabel: 'External worktree',
    switchButton: 'Switch Session Workspace',
    switchingButton: 'Switching…',
    currentWorkspaceButton: 'Current Workspace',
    switchAria: (label: string) => `Switch session workspace to ${label}`,
    removeAria: (label: string) => `Remove isolated worktree ${label}`,
    removeUnmanagedTitle: 'Only managed isolated worktrees can be removed here',
    removeActiveTitle: 'Cannot remove the currently active workspace',
    writesDisabledTitle: 'Git write operations are disabled in settings',
    writesDisabledBanner: 'Git write operations are disabled in settings. Browsing and switching remain available.',
    removeConfirmPrompt: (basename: string) => `Remove worktree "${basename}"?`,
    removeConfirmHint: 'This deletes the isolated working directory; branch commits remain in the repository.',
    removeConfirmButton: 'Confirm Remove',
    removingButton: 'Removing…',
    cancelButton: 'Cancel',
    createSectionTitle: 'Create Isolated Worktree',
    createBranchLabel: 'Branch Name',
    createBranchPlaceholder: 'e.g. feat/parallel-review',
    createSlugLabel: 'Folder Slug (optional)',
    createSlugPlaceholder: 'Auto-derived from branch name',
    createSlugPreview: (slug: string) => `Isolated folder: ${slug}`,
    createSubmitButton: 'Create Isolated Worktree',
    creatingButton: 'Creating…',
    loadingLabel: 'Loading Git worktrees…',
    emptyTitle: 'No Git worktrees found',
    emptyHint: 'Click "New Worktree" above to spin up an isolated parallel branch workspace.',
    noMatchesTitle: 'No matching worktrees',
    noMatchesHint: 'Try a different branch name, folder basename, or short commit SHA.',
    retryButton: 'Retry',
    loadErrorFallback: 'Failed to load Git worktrees. Please retry.',
    actionErrorFallback: 'Git worktree action failed. Check repository status and retry.',
    switchedNotice: (label: string) => `Switched session workspace to ${label}`,
    createdNotice: (branch: string, slug: string) => `Created worktree "${slug}" on branch ${branch}`,
    removedNotice: (basename: string) => `Removed worktree "${basename}"`,
    footerKeyboardHint: '↑↓ Navigate · Enter Switch · Esc Close',
    branchErrors: {
      empty: 'Please enter a Git branch name',
      spaces: 'Branch name cannot contain whitespace',
      control_chars: 'Branch name cannot contain control characters',
      dotdot: 'Branch name cannot contain "..", empty segments, or "." segments',
      too_long: `Branch name must be at most ${GIT_WORKTREE_BRANCH_MAX} characters`,
      invalid_chars: 'Use only letters, digits, ".", "_", "/", or "-" (no leading "-" or "refs/")',
    },
    slugErrors: {
      empty: 'Please enter a valid folder slug',
      control_chars: 'Folder slug cannot contain control characters',
      dotdot: 'Folder slug cannot contain ".." or path separators',
      too_long: `Folder slug must be at most ${GIT_WORKTREE_NAME_MAX} characters`,
      invalid_chars: 'Use letters, digits, ".", "_", or "-" starting and ending with a letter or digit',
      reserved: 'This folder slug is a reserved system name; please choose another',
    },
  },
};

// ── Pure Validation, Sanitization & Navigation Helpers ───────────────────────

/** Checks for ASCII control characters (`0x00..0x1f`, `0x7f`) without control-char regexes. */
export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Strips ASCII control characters from display-only strings. */
function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) out += value[i];
  }
  return out;
}

/**
 * Validates a Git branch name cleanly against spaces, control chars, `..`,
 * invalid segments, protocols, and length limits (1:1 parity with `git-write.ts`).
 */
export function validateWorktreeBranchName(
  raw: unknown,
): WorktreeValidationResult<BranchValidationReason> {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty' };
  if (hasControlChars(raw)) return { ok: false, reason: 'control_chars' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: 'empty' };
  if (/\s/.test(trimmed)) return { ok: false, reason: 'spaces' };
  if (Array.from(trimmed).length > GIT_WORKTREE_BRANCH_MAX) {
    return { ok: false, reason: 'too_long' };
  }
  if (trimmed.includes('..') || trimmed.includes('@{')) {
    return { ok: false, reason: 'dotdot' };
  }
  if (
    trimmed.startsWith('-')
    || trimmed.startsWith('refs/')
    || trimmed.endsWith('/')
    || trimmed.endsWith('.')
    || trimmed.endsWith('.lock')
    || trimmed.includes('://')
    || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)
  ) {
    return { ok: false, reason: 'invalid_chars' };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(trimmed)) {
    return { ok: false, reason: 'invalid_chars' };
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..' || seg.startsWith('.') || seg.endsWith('.lock'))) {
    return { ok: false, reason: 'dotdot' };
  }
  return { ok: true, value: trimmed };
}

/**
 * Validates a managed worktree folder slug (1:1 parity with main-process `validateWorktreeName`).
 */
export function validateWorktreeSlug(
  raw: unknown,
): WorktreeValidationResult<SlugValidationReason> {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty' };
  if (hasControlChars(raw)) return { ok: false, reason: 'control_chars' };
  const name = raw.trim();
  if (!name) return { ok: false, reason: 'empty' };
  if (Array.from(name).length > GIT_WORKTREE_NAME_MAX) {
    return { ok: false, reason: 'too_long' };
  }
  if (name.includes('/') || name.includes('\\') || name.includes('..')) {
    return { ok: false, reason: 'dotdot' };
  }
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(name)) {
    return { ok: false, reason: 'invalid_chars' };
  }
  if (RESERVED_WORKTREE_NAMES.has(name.split('.')[0].toLowerCase())) {
    return { ok: false, reason: 'reserved' };
  }
  return { ok: true, value: name };
}

/** Derives a safe `.worktrees/<slug>` identifier from a validated branch name. */
export function deriveWorktreeSlugFromBranch(branch: string): string {
  const cleaned = stripControlChars(branch)
    .trim()
    .replace(/[/\\]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .replace(/[^A-Za-z0-9]+$/, '');

  let candidate = cleaned.slice(0, GIT_WORKTREE_NAME_MAX).replace(/[^A-Za-z0-9]+$/, '');
  if (!candidate) return '';
  if (RESERVED_WORKTREE_NAMES.has(candidate.split('.')[0].toLowerCase())) {
    const suffix = '-wt';
    candidate = `${candidate.slice(0, GIT_WORKTREE_NAME_MAX - suffix.length)}${suffix}`;
  }
  const check = validateWorktreeSlug(candidate);
  return check.ok ? check.value : '';
}

/**
 * Extracts ONLY the safe path basename from a worktree path so raw OS paths
 * (`/Users/...`, `C:\...`) never leak into UI copy, badges, or tooltips.
 */
export function extractWorktreeBasename(rawPath: string): string {
  const cleaned = stripControlChars(typeof rawPath === 'string' ? rawPath : '').trim();
  if (!cleaned) return GIT_WORKTREE_EXTERNAL_PATH;
  if (cleaned === GIT_WORKTREE_MAIN_PATH || cleaned === GIT_WORKTREE_EXTERNAL_PATH) {
    return cleaned;
  }
  const posix = cleaned.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!posix) return GIT_WORKTREE_EXTERNAL_PATH;
  const parts = posix.split('/').filter((seg) => seg.length > 0);
  const last = parts[parts.length - 1];
  if (!last || last === '.' || last === '..') return GIT_WORKTREE_EXTERNAL_PATH;
  return last;
}

/** Formats a display label for a worktree path without revealing raw parent directories. */
export function formatWorktreePathDisplay(
  rawPath: string,
  locale: GitWorktreeDrawerLocale,
): string {
  const base = extractWorktreeBasename(rawPath);
  const copy = GIT_WORKTREE_SWITCHER_TEXTS[locale];
  if (base === GIT_WORKTREE_MAIN_PATH) return copy.mainWorkspaceLabel;
  if (base === GIT_WORKTREE_EXTERNAL_PATH) return copy.externalWorktreeLabel;
  return base;
}

/** Extracts the managed `.worktrees/<slug>` name when removable; otherwise returns `null`. */
export function managedWorktreeSlug(rawPath: unknown): string | null {
  if (typeof rawPath !== 'string' || !rawPath.startsWith(MANAGED_WORKTREE_PREFIX)) return null;
  const candidate = rawPath.slice(MANAGED_WORKTREE_PREFIX.length);
  const check = validateWorktreeSlug(candidate);
  return check.ok && check.value === candidate ? candidate : null;
}

/** Returns a validated 7-character lowercase short SHA, or `''` when absent/invalid. */
export function formatWorktreeShortSha(head: string): string {
  const trimmed = typeof head === 'string' ? head.trim() : '';
  if (!/^[0-9a-f]{7,64}$/i.test(trimmed)) return '';
  return trimmed.slice(0, 7).toLowerCase();
}

/** Determines whether a worktree entry represents the currently active session workspace. */
export function isWorktreeEntryActive(
  entry: GitWorktreeEntrySnapshot,
  activeWorktreePath?: string | null,
): boolean {
  if (entry.active === true) return true;
  if (typeof activeWorktreePath === 'string' && activeWorktreePath.trim().length > 0) {
    const activeClean = activeWorktreePath.trim();
    if (entry.path === activeClean) return true;
    const entryBase = extractWorktreeBasename(entry.path);
    const activeBase = extractWorktreeBasename(activeClean);
    if (
      entryBase !== GIT_WORKTREE_EXTERNAL_PATH
      && activeBase !== GIT_WORKTREE_EXTERNAL_PATH
      && entryBase === activeBase
      && entry.path.startsWith(MANAGED_WORKTREE_PREFIX) === activeClean.startsWith(MANAGED_WORKTREE_PREFIX)
    ) {
      return true;
    }
    return false;
  }
  return entry.path === GIT_WORKTREE_MAIN_PATH;
}

/** Filters worktrees by branch, path basename, short SHA, or status keyword. */
export function filterWorktreeEntries(
  entries: readonly GitWorktreeEntrySnapshot[],
  query: string,
): GitWorktreeEntrySnapshot[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return entries.slice();
  return entries.filter((entry) => {
    const branch = (entry.branch || '').toLowerCase();
    const basename = extractWorktreeBasename(entry.path).toLowerCase();
    const sha = formatWorktreeShortSha(entry.head);
    const dirtyToken = entry.dirty === true ? 'dirty' : entry.dirty === false ? 'clean' : '';
    const stateToken = entry.detached ? 'detached' : entry.bare ? 'bare' : '';
    return (
      branch.includes(normalized)
      || basename.includes(normalized)
      || (sha !== '' && sha.includes(normalized))
      || (dirtyToken !== '' && dirtyToken.includes(normalized))
      || (stateToken !== '' && stateToken.includes(normalized))
    );
  });
}

/** Clamped keyboard focus index helper for listbox navigation (`ArrowDown`/`ArrowUp`/`Home`/`End`). */
export function nextWorktreeFocusIndex(current: number, key: string, count: number): number {
  if (count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') {
    if (current < 0) return 0;
    return Math.min(count - 1, current + 1);
  }
  if (key === 'ArrowUp') {
    if (current < 0) return count - 1;
    return Math.max(0, current - 1);
  }
  return Math.max(0, Math.min(count - 1, current));
}

/** Normalizes unknown entries from IPC or props into safe snapshots. */
export function normalizeWorktreeSnapshots(raw: unknown): GitWorktreeEntrySnapshot[] {
  if (!Array.isArray(raw)) return [];
  const out: GitWorktreeEntrySnapshot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.path !== 'string' || !rec.path.trim()) continue;
    out.push({
      path: rec.path,
      branch: typeof rec.branch === 'string' ? stripControlChars(rec.branch) : '',
      head: typeof rec.head === 'string' ? rec.head : '',
      bare: rec.bare === true,
      detached: rec.detached === true,
      dirty: typeof rec.dirty === 'boolean' ? rec.dirty : undefined,
      dirtyFileCount:
        typeof rec.dirtyFileCount === 'number' && Number.isFinite(rec.dirtyFileCount) && rec.dirtyFileCount >= 0
          ? Math.floor(rec.dirtyFileCount)
          : undefined,
      active: typeof rec.active === 'boolean' ? rec.active : undefined,
    });
  }
  return out;
}

function readErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const rec = error as { message?: unknown; error?: unknown };
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message.trim();
    if (typeof rec.error === 'string' && rec.error.trim()) return rec.error.trim();
  }
  return fallback;
}

interface ElectronWorktreeBridge {
  gitWorktree?: (input: {
    sessionId: string;
    action: GitWorktreeAction;
    name?: string;
    branch?: string;
    path?: string;
  }) => Promise<{ ok?: boolean; error?: string; data?: unknown }>;
}

function readElectronWorktreeBridge(): ElectronWorktreeBridge['gitWorktree'] | null {
  const g = globalThis as unknown as { electronAPI?: ElectronWorktreeBridge };
  return typeof g.electronAPI?.gitWorktree === 'function' ? g.electronAPI.gitWorktree : null;
}

// ── Component Props & Implementation ─────────────────────────────────────────

export interface GitWorktreeSwitcherDrawerProps {
  /** Whether the non-blocking drawer is open. */
  open: boolean;
  /** Active local-agent session identifier used for IPC calls. */
  sessionId: string;
  /** Optional controlled list of worktrees; falls back to `onLoadWorktrees` or IPC bridge when omitted. */
  worktrees?: readonly GitWorktreeEntrySnapshot[];
  /** Currently active worktree sanitized path (defaults to `<workspace>`). */
  activeWorktreePath?: string | null;
  /** Whether Git write actions (create/remove) are enabled in settings (`false` disables writes). */
  writesEnabled?: boolean;
  /** Optional external loading indicator when parent manages fetching. */
  loading?: boolean;
  /** Optional external error string when parent manages fetching. */
  error?: string | null;
  /** Close drawer callback (`Escape` or close button). */
  onClose?: () => void;
  /** Optional controlled open-state callback (invoked alongside `onClose`). */
  onOpenChange?: (open: boolean) => void;
  /** 1-click Switch Session Workspace handler. */
  onSwitchWorkspace?: (payload: GitWorktreeSwitchPayload) => void | Promise<void>;
  /** Create Isolated Worktree handler; defaults to `window.electronAPI.gitWorktree`. */
  onCreateWorktree?: (
    payload: GitWorktreeCreatePayload,
  ) => GitWorktreeWriteReceipt | void | Promise<GitWorktreeWriteReceipt | void>;
  /** Remove Worktree handler (invoked only after 2-step inline confirmation). */
  onRemoveWorktree?: (
    payload: GitWorktreeRemovePayload,
  ) => GitWorktreeWriteReceipt | void | Promise<GitWorktreeWriteReceipt | void>;
  /** Optional custom list loader; defaults to `window.electronAPI.gitWorktree({ action: 'list' })`. */
  onLoadWorktrees?: (sessionId: string) => Promise<readonly GitWorktreeEntrySnapshot[]>;
  /** Optional refresh callback notified after list refresh or create/remove mutations. */
  onRefresh?: () => void;
  /** Optional locale override; defaults to `getRendererLocale()`. */
  locale?: GitWorktreeDrawerLocale;
  /** Optional visual positioning mode: `'overlay'` (right-docked non-blocking float) or `'inline'`. */
  mode?: 'overlay' | 'inline';
  className?: string;
}

const ACTION_BTN_BASE =
  'inline-flex items-center justify-center gap-1.5 rounded-sm font-medium outline-none '
  + 'transition-[background-color,border-color,color,transform] duration-fast ease-standard '
  + 'motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-focus-ring '
  + 'disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none';

export function GitWorktreeSwitcherDrawer({
  open,
  sessionId,
  worktrees: controlledWorktrees,
  activeWorktreePath,
  writesEnabled = true,
  loading: controlledLoading,
  error: controlledError,
  onClose,
  onOpenChange,
  onSwitchWorkspace,
  onCreateWorktree,
  onRemoveWorktree,
  onLoadWorktrees,
  onRefresh,
  locale,
  mode = 'overlay',
  className,
}: GitWorktreeSwitcherDrawerProps): React.JSX.Element | null {
  const resolvedLocale: GitWorktreeDrawerLocale =
    locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = GIT_WORKTREE_SWITCHER_TEXTS[resolvedLocale];

  const isControlled = Array.isArray(controlledWorktrees);
  const [internalEntries, setInternalEntries] = useState<GitWorktreeEntrySnapshot[]>(() =>
    isControlled ? normalizeWorktreeSnapshots(controlledWorktrees) : [],
  );
  const [internalLoading, setInternalLoading] = useState(false);
  const [internalError, setInternalError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [branchInput, setBranchInput] = useState('');
  const [slugInput, setSlugInput] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [createSubmitted, setCreateSubmitted] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [confirmRemovePath, setConfirmRemovePath] = useState<string | null>(null);
  const [removingPath, setRemovingPath] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const [switchingPath, setSwitchingPath] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const mountedRef = useRef(true);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimerRef.current !== null) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  const showNotice = useCallback((tone: 'success' | 'danger', text: string): void => {
    setNotice({ tone, text });
    if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      if (mountedRef.current) setNotice(null);
    }, 3600);
  }, []);

  const closeDrawer = useCallback((): void => {
    setConfirmRemovePath(null);
    setRemoveError(null);
    onClose?.();
    onOpenChange?.(false);
  }, [onClose, onOpenChange]);

  const loadList = useCallback(async (): Promise<void> => {
    if (isControlled && !onLoadWorktrees) {
      onRefresh?.();
      return;
    }
    const cleanSession = sessionId.trim();
    if (!cleanSession) return;
    const seq = ++loadSeqRef.current;
    setInternalLoading(true);
    setInternalError(null);
    try {
      let nextEntries: GitWorktreeEntrySnapshot[] = [];
      if (typeof onLoadWorktrees === 'function') {
        const loaded = await onLoadWorktrees(cleanSession);
        nextEntries = normalizeWorktreeSnapshots(loaded);
      } else {
        const bridgeCall = readElectronWorktreeBridge();
        if (!bridgeCall) {
          throw new Error(copy.loadErrorFallback);
        }
        const env = await bridgeCall({ sessionId: cleanSession, action: 'list' });
        if (!env || env.ok === false) {
          throw new Error(env?.error || copy.loadErrorFallback);
        }
        const data = env.data as { worktrees?: unknown } | undefined;
        nextEntries = normalizeWorktreeSnapshots(data?.worktrees);
      }
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setInternalEntries(nextEntries);
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setInternalError(readErrorMessage(err, copy.loadErrorFallback));
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setInternalLoading(false);
      }
    }
  }, [copy.loadErrorFallback, isControlled, onLoadWorktrees, onRefresh, sessionId]);

  useEffect(() => {
    if (!open) return;
    if (!isControlled) {
      void loadList();
    }
  }, [open, isControlled, loadList]);

  const entries = useMemo<GitWorktreeEntrySnapshot[]>(
    () => (isControlled ? normalizeWorktreeSnapshots(controlledWorktrees) : internalEntries),
    [controlledWorktrees, internalEntries, isControlled],
  );

  const visibleEntries = useMemo(
    () => filterWorktreeEntries(entries, query),
    [entries, query],
  );

  const clampedHighlight =
    visibleEntries.length === 0
      ? -1
      : Math.max(0, Math.min(visibleEntries.length - 1, highlightedIndex));

  const dirtyCount = useMemo(
    () => entries.filter((item) => item.dirty === true).length,
    [entries],
  );

  const effectiveLoading = controlledLoading ?? internalLoading;
  const effectiveError = controlledError !== undefined ? controlledError : internalError;
  const writesAllowed = writesEnabled !== false;

  // Live validation for Create Isolated Worktree form
  const branchCheck = useMemo(() => validateWorktreeBranchName(branchInput), [branchInput]);
  const derivedSlug = useMemo(
    () => (branchCheck.ok ? deriveWorktreeSlugFromBranch(branchCheck.value) : deriveWorktreeSlugFromBranch(branchInput)),
    [branchCheck, branchInput],
  );
  const effectiveSlugRaw = slugTouched ? slugInput : derivedSlug;
  const slugCheck = useMemo(() => validateWorktreeSlug(effectiveSlugRaw), [effectiveSlugRaw]);

  const showBranchError =
    (createSubmitted || branchInput.length > 0) && !branchCheck.ok
      ? copy.branchErrors[branchCheck.reason]
      : null;
  const showSlugError =
    (createSubmitted || slugTouched) && !slugCheck.ok
      ? copy.slugErrors[slugCheck.reason]
      : null;

  const canSubmitCreate =
    writesAllowed && !creating && branchCheck.ok && slugCheck.ok;

  const handleSwitchEntry = useCallback(
    async (entry: GitWorktreeEntrySnapshot): Promise<void> => {
      if (entry.bare || switchingPath !== null) return;
      if (isWorktreeEntryActive(entry, activeWorktreePath)) return;
      const basename = extractWorktreeBasename(entry.path);
      const displayLabel = entry.branch || formatWorktreePathDisplay(entry.path, resolvedLocale);
      setSwitchingPath(entry.path);
      setConfirmRemovePath(null);
      setRemoveError(null);
      try {
        await onSwitchWorkspace?.({
          entry,
          basename,
          managedName: managedWorktreeSlug(entry.path),
        });
        if (!mountedRef.current) return;
        showNotice('success', copy.switchedNotice(displayLabel));
      } catch (err) {
        if (!mountedRef.current) return;
        showNotice('danger', readErrorMessage(err, copy.actionErrorFallback));
      } finally {
        if (mountedRef.current) setSwitchingPath(null);
      }
    },
    [
      activeWorktreePath,
      copy,
      onSwitchWorkspace,
      resolvedLocale,
      showNotice,
      switchingPath,
    ],
  );

  const handleSubmitCreate = useCallback(
    async (event?: React.FormEvent<HTMLFormElement>): Promise<void> => {
      event?.preventDefault();
      setCreateSubmitted(true);
      setCreateError(null);
      if (!writesAllowed || creating) return;

      const bCheck = validateWorktreeBranchName(branchInput);
      const targetSlug = slugTouched ? slugInput : deriveWorktreeSlugFromBranch(bCheck.ok ? bCheck.value : branchInput);
      const sCheck = validateWorktreeSlug(targetSlug);
      if (!bCheck.ok || !sCheck.ok) return;

      setCreating(true);
      try {
        const payload: GitWorktreeCreatePayload = {
          sessionId: sessionId.trim(),
          name: sCheck.value,
          branch: bCheck.value,
        };
        if (typeof onCreateWorktree === 'function') {
          await onCreateWorktree(payload);
        } else {
          const bridgeCall = readElectronWorktreeBridge();
          if (!bridgeCall) throw new Error(copy.actionErrorFallback);
          const env = await bridgeCall({
            sessionId: payload.sessionId,
            action: 'create',
            name: payload.name,
            branch: payload.branch,
          });
          if (!env || env.ok === false) {
            throw new Error(env?.error || copy.actionErrorFallback);
          }
        }
        if (!mountedRef.current) return;
        setBranchInput('');
        setSlugInput('');
        setSlugTouched(false);
        setCreateSubmitted(false);
        setCreateOpen(false);
        showNotice('success', copy.createdNotice(bCheck.value, sCheck.value));
        if (!isControlled) {
          await loadList();
        }
        onRefresh?.();
      } catch (err) {
        if (!mountedRef.current) return;
        setCreateError(readErrorMessage(err, copy.actionErrorFallback));
      } finally {
        if (mountedRef.current) setCreating(false);
      }
    },
    [
      branchInput,
      copy,
      creating,
      isControlled,
      loadList,
      onCreateWorktree,
      onRefresh,
      sessionId,
      showNotice,
      slugInput,
      slugTouched,
      writesAllowed,
    ],
  );

  const handleConfirmRemove = useCallback(
    async (entry: GitWorktreeEntrySnapshot): Promise<void> => {
      const slug = managedWorktreeSlug(entry.path);
      if (!writesAllowed || !slug || removingPath !== null) return;
      if (isWorktreeEntryActive(entry, activeWorktreePath)) return;

      setRemovingPath(entry.path);
      setRemoveError(null);
      try {
        const payload: GitWorktreeRemovePayload = {
          sessionId: sessionId.trim(),
          name: slug,
          path: `${MANAGED_WORKTREE_PREFIX}${slug}`,
        };
        if (typeof onRemoveWorktree === 'function') {
          await onRemoveWorktree(payload);
        } else {
          const bridgeCall = readElectronWorktreeBridge();
          if (!bridgeCall) throw new Error(copy.actionErrorFallback);
          const env = await bridgeCall({
            sessionId: payload.sessionId,
            action: 'remove',
            name: payload.name,
            path: payload.path,
          });
          if (!env || env.ok === false) {
            throw new Error(env?.error || copy.actionErrorFallback);
          }
        }
        if (!mountedRef.current) return;
        setConfirmRemovePath(null);
        showNotice('success', copy.removedNotice(extractWorktreeBasename(entry.path)));
        if (!isControlled) {
          await loadList();
        }
        onRefresh?.();
      } catch (err) {
        if (!mountedRef.current) return;
        setRemoveError(readErrorMessage(err, copy.actionErrorFallback));
      } finally {
        if (mountedRef.current) setRemovingPath(null);
      }
    },
    [
      activeWorktreePath,
      copy,
      isControlled,
      loadList,
      onRefresh,
      onRemoveWorktree,
      removingPath,
      sessionId,
      showNotice,
      writesAllowed,
    ],
  );

  const handleDrawerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (confirmRemovePath !== null) {
          setConfirmRemovePath(null);
          setRemoveError(null);
          return;
        }
        if (createOpen) {
          setCreateOpen(false);
          setCreateError(null);
          setCreateSubmitted(false);
          return;
        }
        if (query.trim().length > 0) {
          setQuery('');
          setHighlightedIndex(0);
          return;
        }
        closeDrawer();
        return;
      }

      // Do not hijack arrow/Enter navigation while typing inside the create form inputs.
      const targetTag = (event.target as { tagName?: string } | null)?.tagName?.toUpperCase();
      const targetTestId =
        (event.target as { getAttribute?: (k: string) => string | null } | null)?.getAttribute?.(
          'data-testid',
        ) ?? '';
      const insideCreateInput =
        targetTestId === 'worktree-create-branch-input'
        || targetTestId === 'worktree-create-name-input';
      if (insideCreateInput) return;

      if (
        event.key === 'ArrowDown'
        || event.key === 'ArrowUp'
        || event.key === 'Home'
        || event.key === 'End'
      ) {
        if (visibleEntries.length === 0) return;
        event.preventDefault();
        const nextIdx = nextWorktreeFocusIndex(clampedHighlight, event.key, visibleEntries.length);
        setHighlightedIndex(nextIdx);
        return;
      }

      if (event.key === 'Enter' && targetTag !== 'BUTTON') {
        const active = clampedHighlight >= 0 ? visibleEntries[clampedHighlight] : undefined;
        if (active && !active.bare && !isWorktreeEntryActive(active, activeWorktreePath)) {
          event.preventDefault();
          void handleSwitchEntry(active);
        }
      }
    },
    [
      activeWorktreePath,
      clampedHighlight,
      closeDrawer,
      confirmRemovePath,
      createOpen,
      handleSwitchEntry,
      query,
      visibleEntries,
    ],
  );

  if (!open) return null;

  return (
    <aside
      role="complementary"
      aria-label={copy.drawerAria}
      data-testid="git-worktree-switcher-drawer"
      data-open="true"
      data-mode={mode}
      tabIndex={-1}
      onKeyDown={handleDrawerKeyDown}
      className={cn(
        'pointer-events-auto flex min-h-0 w-full max-w-md flex-col border-l border-border-default bg-panel text-fg-primary shadow-lg outline-none',
        'transition-[transform,opacity] duration-slow ease-out motion-reduce:transition-none acf-fade-up',
        mode === 'overlay' && 'fixed inset-y-0 right-0 z-30',
        className,
      )}
    >
      {/* ── Header ── */}
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border-subtle bg-header px-3.5 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <GitFork className="size-4 shrink-0 text-fg-secondary" aria-hidden="true" />
            <h2 className="truncate text-ui-sm font-semibold text-fg-primary">{copy.title}</h2>
            <Badge tone="neutral" size="sm" data-testid="worktree-count-badge">
              {copy.countBadge(entries.length)}
            </Badge>
            {dirtyCount > 0 ? (
              <Badge tone="warning" size="sm" data-testid="worktree-dirty-summary-badge">
                {copy.dirtySummary(dirtyCount)}
              </Badge>
            ) : null}
          </div>
          <p className="mt-0.5 truncate text-ui-xs text-fg-muted">{copy.subtitle}</p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={effectiveLoading}
            aria-label={copy.refreshAria}
            title={copy.refreshAria}
            data-testid="worktree-refresh-btn"
            onClick={() => {
              void loadList();
            }}
            className={cn(
              ACTION_BTN_BASE,
              'size-7 border border-transparent text-fg-muted hover:border-border-subtle hover:bg-subtle hover:text-fg-primary',
            )}
          >
            <RefreshCw
              className={cn(
                'size-3.5',
                effectiveLoading && 'animate-spin motion-reduce:animate-none',
              )}
              aria-hidden="true"
            />
          </button>

          <button
            type="button"
            aria-label={copy.closeAria}
            title={copy.closeAria}
            data-testid="worktree-close-btn"
            onClick={closeDrawer}
            className={cn(
              ACTION_BTN_BASE,
              'size-7 border border-transparent text-fg-muted hover:border-border-subtle hover:bg-subtle hover:text-fg-primary',
            )}
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* ── Search + New Worktree Toolbar ── */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-sidebar/60 px-3.5 py-2">
        <div className="relative flex min-w-0 flex-1 items-center">
          <Search
            className="pointer-events-none absolute left-2.5 size-3.5 text-fg-subtle"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setHighlightedIndex(0);
            }}
            placeholder={copy.searchPlaceholder}
            aria-label={copy.searchAria}
            data-testid="worktree-search-input"
            className="h-7 min-h-[var(--control-h-sm)] w-full rounded-control border border-border-default bg-input pl-8 pr-7 text-ui-xs text-fg-primary placeholder:text-fg-subtle outline-none transition-[border-color,background-color] duration-fast ease-standard motion-reduce:transition-none focus:border-focus-ring focus:bg-input-focused"
          />
          {query.length > 0 ? (
            <button
              type="button"
              aria-label={copy.clearSearchAria}
              data-testid="worktree-search-clear-btn"
              onClick={() => {
                setQuery('');
                setHighlightedIndex(0);
              }}
              className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded-sm text-fg-muted transition-colors duration-fast ease-standard motion-reduce:transition-none hover:bg-subtle hover:text-fg-primary"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <button
          type="button"
          disabled={!writesAllowed}
          title={writesAllowed ? copy.newWorktreeButton : copy.writesDisabledTitle}
          aria-expanded={createOpen}
          data-testid="worktree-new-toggle-btn"
          onClick={() => {
            setCreateOpen((prev) => !prev);
            setCreateError(null);
            setCreateSubmitted(false);
          }}
          className={cn(
            ACTION_BTN_BASE,
            'h-7 min-h-[var(--control-h-sm)] shrink-0 px-2.5 text-ui-xs',
            createOpen
              ? 'border border-border-default bg-subtle text-fg-primary'
              : 'bg-accent text-accent-fg shadow-2xs hover:bg-accent-hover',
          )}
        >
          <Plus className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{copy.newWorktreeButton}</span>
        </button>
      </div>

      {/* ── Writes Disabled Banner ── */}
      {!writesAllowed ? (
        <div
          role="note"
          data-testid="worktree-writes-disabled-banner"
          className="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-warning-soft px-3.5 py-2 text-ui-xs text-warning"
        >
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{copy.writesDisabledBanner}</span>
        </div>
      ) : null}

      {/* ── Transient Status Notice ── */}
      {notice ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="worktree-status-notice"
          data-tone={notice.tone}
          className={cn(
            'flex shrink-0 items-center gap-2 border-b border-border-subtle px-3.5 py-2 text-ui-xs',
            notice.tone === 'success'
              ? 'bg-success-soft text-success'
              : 'bg-danger-soft text-danger',
          )}
        >
          {notice.tone === 'success' ? (
            <Check className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 truncate">{notice.text}</span>
        </div>
      ) : null}

      {/* ── Inline Create Isolated Worktree Form ── */}
      {createOpen ? (
        <form
          onSubmit={(event) => {
            void handleSubmitCreate(event);
          }}
          data-testid="worktree-create-form"
          className="shrink-0 space-y-2.5 border-b border-border-default bg-card px-3.5 py-3 acf-fade-up"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-xs font-semibold text-fg-primary">
              {copy.createSectionTitle}
            </span>
            {derivedSlug && !slugTouched ? (
              <span
                className="truncate font-mono text-ui-xs text-fg-muted"
                data-testid="worktree-create-slug-preview"
              >
                {copy.createSlugPreview(derivedSlug)}
              </span>
            ) : null}
          </div>

          <div className="space-y-1">
            <label
              htmlFor="acf-worktree-branch-input"
              className="block text-ui-xs font-medium text-fg-secondary"
            >
              {copy.createBranchLabel}
            </label>
            <input
              id="acf-worktree-branch-input"
              type="text"
              value={branchInput}
              disabled={!writesAllowed || creating}
              spellCheck={false}
              autoComplete="off"
              placeholder={copy.createBranchPlaceholder}
              aria-invalid={Boolean(showBranchError)}
              data-testid="worktree-create-branch-input"
              onChange={(event) => {
                setBranchInput(event.target.value);
                setCreateError(null);
              }}
              className={cn(
                'h-7 min-h-[var(--control-h-sm)] w-full rounded-control border bg-input px-2.5 font-mono text-ui-xs text-fg-primary placeholder:text-fg-subtle outline-none',
                'transition-[border-color,background-color] duration-fast ease-standard motion-reduce:transition-none',
                showBranchError
                  ? 'border-danger focus:border-danger'
                  : 'border-border-default focus:border-focus-ring focus:bg-input-focused',
              )}
            />
            {showBranchError ? (
              <p
                role="alert"
                data-testid="worktree-create-branch-error"
                className="text-ui-xs text-danger"
              >
                {showBranchError}
              </p>
            ) : null}
          </div>

          <div className="space-y-1">
            <label
              htmlFor="acf-worktree-slug-input"
              className="block text-ui-xs font-medium text-fg-secondary"
            >
              {copy.createSlugLabel}
            </label>
            <input
              id="acf-worktree-slug-input"
              type="text"
              value={slugTouched ? slugInput : derivedSlug}
              disabled={!writesAllowed || creating}
              spellCheck={false}
              autoComplete="off"
              placeholder={copy.createSlugPlaceholder}
              aria-invalid={Boolean(showSlugError)}
              data-testid="worktree-create-name-input"
              onChange={(event) => {
                const val = event.target.value;
                setSlugInput(val);
                setSlugTouched(val.length > 0);
                setCreateError(null);
              }}
              className={cn(
                'h-7 min-h-[var(--control-h-sm)] w-full rounded-control border bg-input px-2.5 font-mono text-ui-xs text-fg-primary placeholder:text-fg-subtle outline-none',
                'transition-[border-color,background-color] duration-fast ease-standard motion-reduce:transition-none',
                showSlugError
                  ? 'border-danger focus:border-danger'
                  : 'border-border-default focus:border-focus-ring focus:bg-input-focused',
              )}
            />
            {showSlugError ? (
              <p
                role="alert"
                data-testid="worktree-create-name-error"
                className="text-ui-xs text-danger"
              >
                {showSlugError}
              </p>
            ) : null}
          </div>

          {createError ? (
            <p
              role="alert"
              data-testid="worktree-create-submit-error"
              className="rounded-sm bg-danger-soft px-2.5 py-1.5 text-ui-xs text-danger"
            >
              {createError}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-0.5">
            <button
              type="button"
              disabled={creating}
              data-testid="worktree-create-cancel-btn"
              onClick={() => {
                setCreateOpen(false);
                setCreateError(null);
                setCreateSubmitted(false);
              }}
              className={cn(
                ACTION_BTN_BASE,
                'h-7 min-h-[var(--control-h-sm)] border border-border-default bg-elevated px-2.5 text-ui-xs text-fg-secondary hover:bg-subtle hover:text-fg-primary',
              )}
            >
              {copy.cancelButton}
            </button>
            <button
              type="submit"
              disabled={!canSubmitCreate}
              data-testid="worktree-create-submit-btn"
              className={cn(
                ACTION_BTN_BASE,
                'h-7 min-h-[var(--control-h-sm)] bg-accent px-3 text-ui-xs text-accent-fg shadow-2xs hover:bg-accent-hover',
              )}
            >
              {creating ? (
                <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Plus className="size-3" aria-hidden="true" />
              )}
              <span>{creating ? copy.creatingButton : copy.createSubmitButton}</span>
            </button>
          </div>
        </form>
      ) : null}

      {/* ── Worktree List Body ── */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {effectiveError ? (
          <div
            role="alert"
            data-testid="worktree-load-error"
            className="flex flex-col items-start gap-2 rounded-card border border-danger/30 bg-danger-soft px-3 py-2.5 text-ui-xs text-danger"
          >
            <div className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{effectiveError}</span>
            </div>
            <button
              type="button"
              data-testid="worktree-retry-btn"
              onClick={() => {
                void loadList();
              }}
              className={cn(
                ACTION_BTN_BASE,
                'h-6 min-h-[var(--control-h-xs)] border border-danger/40 bg-elevated px-2 text-ui-xs text-danger hover:bg-danger-soft',
              )}
            >
              {copy.retryButton}
            </button>
          </div>
        ) : effectiveLoading && entries.length === 0 ? (
          <div
            data-testid="worktree-loading-state"
            className="flex items-center justify-center gap-2 py-8 text-ui-xs text-fg-muted"
          >
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <span>{copy.loadingLabel}</span>
          </div>
        ) : visibleEntries.length === 0 ? (
          <div
            data-testid="worktree-empty-state"
            className="flex flex-col items-center justify-center rounded-card border border-dashed border-border-default bg-card/60 px-4 py-8 text-center"
          >
            <GitFork className="mb-2 size-5 text-fg-subtle" aria-hidden="true" />
            <p className="text-ui-xs font-medium text-fg-secondary">
              {entries.length === 0 ? copy.emptyTitle : copy.noMatchesTitle}
            </p>
            <p className="mt-1 text-ui-xs text-fg-muted">
              {entries.length === 0 ? copy.emptyHint : copy.noMatchesHint}
            </p>
          </div>
        ) : (
          <ul
            role="listbox"
            aria-label={copy.listboxAria}
            data-testid="worktree-listbox"
            className="space-y-2"
          >
            {visibleEntries.map((entry, index) => {
              const isActive = isWorktreeEntryActive(entry, activeWorktreePath);
              const isHighlighted = index === clampedHighlight;
              const basename = formatWorktreePathDisplay(entry.path, resolvedLocale);
              const rawBasename = extractWorktreeBasename(entry.path);
              const shortSha = formatWorktreeShortSha(entry.head);
              const managedSlug = managedWorktreeSlug(entry.path);
              const isConfirmingRemove = confirmRemovePath === entry.path;
              const isRemoving = removingPath === entry.path;
              const isSwitching = switchingPath === entry.path;
              const canRemove = writesAllowed && managedSlug !== null && !isActive && !entry.bare;
              const removeDisabledTitle = !writesAllowed
                ? copy.writesDisabledTitle
                : isActive
                  ? copy.removeActiveTitle
                  : managedSlug === null
                    ? copy.removeUnmanagedTitle
                    : copy.removeAria(basename);

              return (
                <li
                  key={`${entry.path}::${entry.branch || entry.head || index}`}
                  role="option"
                  aria-selected={isHighlighted}
                  data-testid={`worktree-item-${index}`}
                  data-active={String(isActive)}
                  data-highlighted={String(isHighlighted)}
                  data-dirty={
                    entry.dirty === true ? 'dirty' : entry.dirty === false ? 'clean' : 'unknown'
                  }
                  onMouseEnter={() => {
                    setHighlightedIndex(index);
                  }}
                  className={cn(
                    'rounded-card border p-2.5 transition-[background-color,border-color,box-shadow] duration-fast ease-standard motion-reduce:transition-none',
                    isActive
                      ? 'border-focus-ring/50 bg-card-selected shadow-xs'
                      : isHighlighted
                        ? 'border-border-strong bg-elevated shadow-2xs'
                        : 'border-border-subtle bg-card hover:border-border-default hover:bg-elevated',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      {/* Primary line: branch + active / detached / bare badges */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <GitBranch
                          className={cn(
                            'size-3.5 shrink-0',
                            isActive ? 'text-accent' : 'text-fg-muted',
                          )}
                          aria-hidden="true"
                        />
                        <span
                          data-testid={`worktree-branch-${index}`}
                          className="min-w-0 truncate font-mono text-ui-xs font-semibold text-fg-primary"
                          title={entry.branch || basename}
                        >
                          {entry.branch
                            ? entry.branch
                            : entry.detached
                              ? copy.detachedBadge
                              : entry.bare
                                ? copy.bareBadge
                                : basename}
                        </span>

                        {isActive ? (
                          <Badge
                            tone="info"
                            size="sm"
                            data-testid={`worktree-active-badge-${index}`}
                          >
                            {copy.activeBadge}
                          </Badge>
                        ) : null}

                        {entry.detached ? (
                          <Badge tone="warning" size="sm">
                            {copy.detachedBadge}
                          </Badge>
                        ) : null}

                        {entry.bare ? (
                          <Badge tone="neutral" size="sm">
                            {copy.bareBadge}
                          </Badge>
                        ) : null}
                      </div>

                      {/* Secondary metadata line: dirty/clean pill + short SHA + path basename */}
                      <div className="flex flex-wrap items-center gap-1.5 text-ui-xs text-fg-muted">
                        {entry.dirty === true ? (
                          <Badge
                            tone="warning"
                            size="sm"
                            data-testid={`worktree-dirty-badge-${index}`}
                          >
                            {copy.dirtyBadge(entry.dirtyFileCount)}
                          </Badge>
                        ) : entry.dirty === false ? (
                          <Badge
                            tone="success"
                            size="sm"
                            data-testid={`worktree-clean-badge-${index}`}
                          >
                            {copy.cleanBadge}
                          </Badge>
                        ) : null}

                        {shortSha ? (
                          <span
                            data-testid={`worktree-sha-${index}`}
                            className="inline-flex items-center gap-1 rounded-sm bg-subtle px-1.5 py-0.5 font-mono text-ui-xs text-fg-secondary tabular-nums"
                          >
                            <GitCommitHorizontal className="size-3 text-fg-subtle" aria-hidden="true" />
                            <span>{shortSha}</span>
                          </span>
                        ) : null}

                        <span
                          data-testid={`worktree-basename-${index}`}
                          className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-ui-xs text-fg-muted"
                          title={basename}
                        >
                          <FolderGit2 className="size-3 shrink-0 text-fg-subtle" aria-hidden="true" />
                          <span className="truncate">{basename}</span>
                        </span>
                      </div>
                    </div>

                    {/* Right actions: 1-click Switch + Step-1 Remove */}
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={isActive || entry.bare || switchingPath !== null}
                        aria-label={copy.switchAria(entry.branch || basename)}
                        data-testid={`worktree-switch-btn-${index}`}
                        onClick={() => {
                          void handleSwitchEntry(entry);
                        }}
                        className={cn(
                          ACTION_BTN_BASE,
                          'h-7 min-h-[var(--control-h-sm)] px-2 text-ui-xs',
                          isActive
                            ? 'border border-border-subtle bg-subtle text-fg-muted'
                            : 'border border-border-default bg-elevated text-fg-primary hover:border-border-strong hover:bg-subtle',
                        )}
                      >
                        {isSwitching ? (
                          <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                        ) : isActive ? (
                          <Check className="size-3 text-success" aria-hidden="true" />
                        ) : (
                          <ArrowRightLeft className="size-3" aria-hidden="true" />
                        )}
                        <span>
                          {isSwitching
                            ? copy.switchingButton
                            : isActive
                              ? copy.currentWorkspaceButton
                              : copy.switchButton}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={!canRemove || removingPath !== null}
                        title={removeDisabledTitle}
                        aria-label={copy.removeAria(basename)}
                        aria-expanded={isConfirmingRemove}
                        data-testid={`worktree-remove-btn-${index}`}
                        onClick={() => {
                          setRemoveError(null);
                          setConfirmRemovePath((prev) => (prev === entry.path ? null : entry.path));
                        }}
                        className={cn(
                          ACTION_BTN_BASE,
                          'size-7 border border-transparent text-fg-muted hover:border-danger/30 hover:bg-danger-soft hover:text-danger',
                        )}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Step 2: Inline Remove Worktree Confirmation */}
                  {isConfirmingRemove ? (
                    <div
                      role="alertdialog"
                      aria-label={copy.removeConfirmPrompt(rawBasename)}
                      data-testid={`worktree-remove-confirm-${index}`}
                      className="mt-2.5 space-y-2 rounded-control border border-danger/35 bg-danger-soft p-2.5 acf-fade-up"
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <p className="text-ui-xs font-semibold text-danger">
                            {copy.removeConfirmPrompt(basename)}
                          </p>
                          <p className="mt-0.5 text-ui-xs text-fg-secondary">
                            {copy.removeConfirmHint}
                          </p>
                        </div>
                      </div>

                      {removeError ? (
                        <p
                          role="alert"
                          data-testid={`worktree-remove-error-${index}`}
                          className="text-ui-xs font-medium text-danger"
                        >
                          {removeError}
                        </p>
                      ) : null}

                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={isRemoving}
                          data-testid={`worktree-remove-cancel-btn-${index}`}
                          onClick={() => {
                            setConfirmRemovePath(null);
                            setRemoveError(null);
                          }}
                          className={cn(
                            ACTION_BTN_BASE,
                            'h-6 min-h-[var(--control-h-xs)] border border-border-default bg-elevated px-2 text-ui-xs text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                          )}
                        >
                          {copy.cancelButton}
                        </button>
                        <button
                          type="button"
                          disabled={isRemoving}
                          data-testid={`worktree-remove-confirm-btn-${index}`}
                          onClick={() => {
                            void handleConfirmRemove(entry);
                          }}
                          className={cn(
                            ACTION_BTN_BASE,
                            'h-6 min-h-[var(--control-h-xs)] bg-danger px-2.5 text-ui-xs text-on-danger shadow-2xs hover:opacity-90',
                          )}
                        >
                          {isRemoving ? (
                            <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                          ) : (
                            <Trash2 className="size-3" aria-hidden="true" />
                          )}
                          <span>{isRemoving ? copy.removingButton : copy.removeConfirmButton}</span>
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* ── Footer Keyboard Hints ── */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle bg-sidebar/60 px-3.5 py-2 text-ui-xs text-fg-muted">
        <span data-testid="worktree-keyboard-hint">{copy.footerKeyboardHint}</span>
        <kbd className="rounded-sm border border-border-default bg-elevated px-1.5 py-0.5 font-mono text-ui-xs text-fg-secondary">
          Esc
        </kbd>
      </div>
    </aside>
  );
}

export default GitWorktreeSwitcherDrawer;
