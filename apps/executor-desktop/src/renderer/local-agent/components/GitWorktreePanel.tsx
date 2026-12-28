/**
 * R31 Git worktree 面板（独立组件）。
 *
 * 职责：
 *  - 挂载时通过 renderer API `gitWorktree({ sessionId, action: 'list' })` 读取当前会话工作区的
 *    worktree 列表；loading / error / retry 三态完整，失败可重试。
 *  - 展示每个 worktree 的 path / branch / head，并对 detached、bare 明确标注。
 *  - 新建表单（name + branch）：先做本地 slug / 分支名形状校验（与主进程同口径），通过后调用
 *    `gitWorktree({ action: 'create' })`，成功后重新 list 并回调 onRefresh。
 *  - 移除：只允许受管 `.worktrees/<name>`（列表 path 已由主进程脱敏），且必须二次确认后才调用；
 *    失败留在确认区并给出可重试入口。
 *  - writesEnabled === false 时保留全部入口 DOM 但禁用新建/移除并给 title 原因（与 GitStatusPane 同口径）。
 *
 * 边界：本组件只做 UI 与本地形状校验；真正的信任根 / containment / git 调用全部在主进程
 * （renderer 绝不传绝对路径或 workspaceRoot）。本文件不改任何既有文件。
 */
import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, GitBranch, GitFork, RefreshCw, Trash2 } from 'lucide-react';
import { Button, Input, cn } from '../../ui';
import { gitWorktree } from '../refs-api';
import type { GitWorktreeEntry, GitWorktreeWriteData } from '../types';
import { tGitWorktree, type GitWorktreeTextKey } from '../git-worktree-texts';

export const GIT_WORKTREE_NAME_MAX = 64;
export const GIT_WORKTREE_BRANCH_MAX = 200;
const MANAGED_WORKTREE_PREFIX = '.worktrees/';

/** 与主进程 git-worktree.ts 的 WORKTREE_RESERVED_NAMES 同口径（Windows 保留设备名）。 */
const RESERVED_WORKTREE_NAMES = new Set<string>([
  'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`),
]);

export type GitWorktreeNameErrorReason = 'empty' | 'too_long' | 'invalid' | 'reserved';
export type GitWorktreeBranchErrorReason = 'empty' | 'too_long' | 'invalid';

export type WorktreeFieldCheck<Reason extends string> =
  | { ok: true; value: string }
  | { ok: false; reason: Reason };

/** name slug 形状闸：镜像 main/local-agent/git-worktree.ts 的 validateWorktreeName。 */
export function validateGitWorktreeName(raw: unknown): WorktreeFieldCheck<GitWorktreeNameErrorReason> {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty' };
  const name = raw.trim();
  if (!name) return { ok: false, reason: 'empty' };
  if (Array.from(name).length > GIT_WORKTREE_NAME_MAX) return { ok: false, reason: 'too_long' };
  if (/[\u0000-\u001f\u007f]/.test(name)) return { ok: false, reason: 'invalid' };
  if (name.includes('/') || name.includes('\\')) return { ok: false, reason: 'invalid' };
  if (name.includes('..')) return { ok: false, reason: 'invalid' };
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(name)) return { ok: false, reason: 'invalid' };
  if (RESERVED_WORKTREE_NAMES.has(name.split('.')[0].toLowerCase())) {
    return { ok: false, reason: 'reserved' };
  }
  return { ok: true, value: name };
}

/** 分支名形状闸：镜像 main/local-agent/git-write.ts 的 validateGitWriteBranch（不触碰 git）。 */
export function validateGitWorktreeBranch(raw: unknown): WorktreeFieldCheck<GitWorktreeBranchErrorReason> {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty' };
  const branch = raw.trim();
  if (!branch) return { ok: false, reason: 'empty' };
  if (Array.from(branch).length > GIT_WORKTREE_BRANCH_MAX) return { ok: false, reason: 'too_long' };
  if (/[\u0000-\u001f\u007f]/.test(branch)) return { ok: false, reason: 'invalid' };
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)) return { ok: false, reason: 'invalid' };
  if (branch.startsWith('-') || branch.startsWith('refs/')) return { ok: false, reason: 'invalid' };
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(branch) || branch.includes('://')) {
    return { ok: false, reason: 'invalid' };
  }
  const segments = branch.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, value: branch };
}

/**
 * 从主进程脱敏后的列表 path 中取受管 worktree 的 name。
 * 仅接受恰好是 `.worktrees/<合法 slug>` 的路径；`<workspace>`、`<path>` 与外部路径都返回 null。
 */
export function managedWorktreeName(path: unknown): string | null {
  if (typeof path !== 'string' || !path.startsWith(MANAGED_WORKTREE_PREFIX)) return null;
  const name = path.slice(MANAGED_WORKTREE_PREFIX.length);
  const check = validateGitWorktreeName(name);
  return check.ok && check.value === name ? name : null;
}

const NAME_ERROR_KEYS: Record<GitWorktreeNameErrorReason, GitWorktreeTextKey> = {
  empty: 'worktreeNameErrorEmpty',
  too_long: 'worktreeNameErrorTooLong',
  invalid: 'worktreeNameErrorInvalid',
  reserved: 'worktreeNameErrorReserved',
};

const BRANCH_ERROR_KEYS: Record<GitWorktreeBranchErrorReason, GitWorktreeTextKey> = {
  empty: 'worktreeBranchErrorEmpty',
  too_long: 'worktreeBranchErrorTooLong',
  invalid: 'worktreeBranchErrorInvalid',
};

function errorDetail(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message) return message;
  }
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
    const nested = (error as { error?: unknown }).error;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  return '';
}

/** 写操作结果的审计行：只用主进程真实回报的 auditStepId / auditOk，缺字段不伪造。 */
function auditText(data: GitWorktreeWriteData): string | null {
  const stepId = typeof data.auditStepId === 'string' ? data.auditStepId.trim() : '';
  if (stepId) {
    return data.auditOk === false ? tGitWorktree('worktreeAuditFailed', stepId) : tGitWorktree('worktreeAuditStep', stepId);
  }
  if (data.auditOk === false) return tGitWorktree('worktreeAuditMissing');
  return null;
}

/** 把 list 回来的条目收敛成稳定形状；非对象/无 path 的条目直接丢弃，不把异常值丢进 DOM。 */
function normalizeWorktreeEntries(raw: unknown): GitWorktreeEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: GitWorktreeEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.path !== 'string') continue;
    entries.push({
      path: record.path,
      branch: typeof record.branch === 'string' ? record.branch : '',
      head: typeof record.head === 'string' ? record.head : '',
      bare: record.bare === true,
      detached: record.detached === true,
    });
  }
  return entries;
}

export interface GitWorktreePanelProps {
  sessionId: string;
  /** false = 设置里关闭了 Git 写操作：新建/移除入口保留 DOM 但禁用并给 title；undefined 按旧桥兼容视为可用。 */
  writesEnabled?: boolean;
  /** 新建 / 移除成功并重新 list 后回调（由父级接回 Git 状态刷新）。 */
  onRefresh?: () => void;
  /** list 失败或写操作失败时上报可读错误消息。 */
  onError?: (msg: string) => void;
}

interface WorktreeNotice {
  summary: string;
  audit: string | null;
}

interface RemoveTarget {
  name: string;
  path: string;
}

interface WorktreeHeaderProps {
  count: number | null;
  loading: boolean;
  onRefresh: () => void;
}

function WorktreeHeader({ count, loading, onRefresh }: WorktreeHeaderProps): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border-subtle bg-sidebar/70 px-2.5 py-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <GitFork className="size-3.5 text-fg-muted" aria-hidden="true" />
        <h3 className="text-ui-xs font-medium text-fg-secondary">{tGitWorktree('worktreeTitle')}</h3>
        {count !== null ? (
          <span
            className="rounded-full bg-subtle px-1.5 py-0.5 text-ui-xs font-semibold leading-none text-fg-secondary tabular-nums"
            data-testid="wb-worktree-count"
          >
            {tGitWorktree('worktreeCount', count)}
          </span>
        ) : null}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="min-w-[var(--control-h-xs)]"
        data-testid="wb-worktree-refresh"
        aria-label={tGitWorktree('worktreeRefreshAria')}
        title={tGitWorktree('worktreeRefreshAria')}
        disabled={loading}
        onClick={() => {
          if (!loading) onRefresh();
        }}
      >
        <RefreshCw className={cn('size-3', loading && 'animate-spin')} aria-hidden="true" />
      </Button>
    </div>
  );
}

function WorktreeWritesDisabled({ title }: { title: string }): React.JSX.Element {
  return (
    <div
      role="status"
      data-testid="wb-worktree-writes-disabled"
      title={title}
      className="border-b border-border-subtle bg-warning-soft px-2.5 py-1.5 text-ui-xs text-warning"
    >
      {tGitWorktree('worktreeWritesDisabledNotice')}
    </div>
  );
}

function WorktreeLoading(): React.JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="wb-worktree-loading"
      className="flex items-center justify-center gap-2 py-8 text-ui-xs text-fg-muted"
    >
      <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
      <span>{tGitWorktree('worktreeLoading')}</span>
    </div>
  );
}

interface WorktreeLoadErrorProps {
  message: string;
  onRetry: () => void;
}

function WorktreeLoadError({ message, onRetry }: WorktreeLoadErrorProps): React.JSX.Element {
  return (
    <div
      role="alert"
      data-testid="wb-worktree-error"
      className="flex flex-col items-center justify-center gap-2 px-4 py-6 text-center"
    >
      <AlertTriangle className="size-4 text-danger" aria-hidden="true" />
      <p className="text-ui-xs font-medium text-fg-secondary">{tGitWorktree('worktreeLoadErrorTitle')}</p>
      <p className="break-words text-[11px] text-fg-muted leading-relaxed">{message}</p>
      <Button
        type="button"
        variant="secondary"
        size="xs"
        data-testid="wb-worktree-retry"
        onClick={onRetry}
      >
        {tGitWorktree('worktreeRetry')}
      </Button>
    </div>
  );
}

function WorktreeNoticeBanner({ notice }: { notice: WorktreeNotice }): React.JSX.Element {
  return (
    <div
      role="status"
      data-testid="wb-worktree-notice"
      className="border-b border-border-subtle bg-success-soft px-2.5 py-1.5 text-ui-xs text-success"
    >
      <p data-testid="wb-worktree-notice-summary">{notice.summary}</p>
      {notice.audit ? <p data-testid="wb-worktree-notice-audit">{notice.audit}</p> : null}
    </div>
  );
}

interface WorktreeRowProps {
  entry: GitWorktreeEntry;
  index: number;
  writesAllowed: boolean;
  removing: boolean;
  onRemove: (entry: GitWorktreeEntry) => void;
}

function WorktreeRow({
  entry,
  index,
  writesAllowed,
  removing,
  onRemove,
}: WorktreeRowProps): React.JSX.Element {
  const managedName = managedWorktreeName(entry.path);
  const removeDisabled = !writesAllowed || managedName === null || removing;
  const removeTitle = !writesAllowed
    ? tGitWorktree('worktreeWritesDisabledTitle')
    : managedName === null
      ? tGitWorktree('worktreeRemoveUnmanagedTitle')
      : tGitWorktree('worktreeRemoveTitle', managedName);
  return (
    <div
      key={`${entry.path}-${entry.head}-${index}`}
      role="listitem"
      data-testid="wb-worktree-row"
      data-worktree-path={entry.path}
      className="flex items-start justify-between gap-2 px-2.5 py-2"
    >
      <div className="min-w-0 space-y-1">
        <p
          className="break-all font-mono text-ui-xs text-fg-primary"
          data-testid="wb-worktree-row-path"
        >
          {entry.path}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
          <GitBranch className="size-2.5 shrink-0" aria-hidden="true" />
          <span
            className="break-all font-mono text-ui-xs"
            data-testid="wb-worktree-row-branch"
          >
            {entry.detached || !entry.branch
              ? tGitWorktree('worktreeNoBranch')
              : entry.branch}
          </span>
          {entry.detached ? (
            <span
              data-testid="wb-worktree-badge-detached"
              className="rounded bg-warning-soft px-1 py-0.5 text-ui-xs text-warning"
            >
              {tGitWorktree('worktreeDetached')}
            </span>
          ) : null}
          {entry.bare ? (
            <span
              data-testid="wb-worktree-badge-bare"
              className="rounded bg-subtle px-1 py-0.5 text-ui-xs text-fg-secondary"
            >
              {tGitWorktree('worktreeBare')}
            </span>
          ) : null}
        </div>
        <p
          className="break-all font-mono text-ui-xs text-fg-subtle"
          data-testid="wb-worktree-row-head"
        >
          {entry.head || '—'}
        </p>
      </div>
      <Button
        type="button"
        variant="danger-subtle"
        size="xs"
        data-testid="wb-worktree-remove"
        data-worktree-name={managedName ?? ''}
        disabled={removeDisabled}
        title={removeTitle}
        aria-label={managedName ? tGitWorktree('worktreeRemoveAria', managedName) : removeTitle}
        onClick={() => onRemove(entry)}
      >
        <Trash2 className="size-3" aria-hidden="true" />
        {tGitWorktree('worktreeRemove')}
      </Button>
    </div>
  );
}

interface WorktreeListProps {
  entries: GitWorktreeEntry[];
  writesAllowed: boolean;
  removing: boolean;
  onRemove: (entry: GitWorktreeEntry) => void;
}

function WorktreeList({
  entries,
  writesAllowed,
  removing,
  onRemove,
}: WorktreeListProps): React.JSX.Element {
  if (entries.length === 0) {
    return (
      <div
        data-testid="wb-worktree-empty"
        className="flex flex-col items-center justify-center gap-1.5 px-4 py-7 text-center"
      >
        <GitFork className="size-4 text-fg-subtle" aria-hidden="true" />
        <p className="text-ui-xs font-medium text-fg-secondary">{tGitWorktree('worktreeEmptyTitle')}</p>
        <p className="text-[11px] text-fg-muted">{tGitWorktree('worktreeEmptyHint')}</p>
      </div>
    );
  }
  return (
    <div
      role="list"
      data-testid="wb-worktree-list"
      className="max-h-64 divide-y divide-border-subtle/60 overflow-y-auto"
    >
      {entries.map((entry, index) => (
        <WorktreeRow
          key={`${entry.path}-${entry.head}-${index}`}
          entry={entry}
          index={index}
          writesAllowed={writesAllowed}
          removing={removing}
          onRemove={onRemove}
        />
      ))}
    </div>
  );
}

interface WorktreeRemoveConfirmProps {
  target: RemoveTarget;
  removing: boolean;
  writesAllowed: boolean;
  blockedTitle?: string;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

function WorktreeRemoveConfirm({
  target,
  removing,
  writesAllowed,
  blockedTitle,
  error,
  onConfirm,
  onCancel,
}: WorktreeRemoveConfirmProps): React.JSX.Element {
  return (
    <div
      role="group"
      data-testid="wb-worktree-remove-confirm"
      aria-label={tGitWorktree('worktreeRemoveConfirm', target.name)}
      className="space-y-1.5 border-t border-border-subtle bg-danger-soft/40 px-2.5 py-2"
    >
      <p className="text-ui-xs font-medium text-fg-primary">
        {tGitWorktree('worktreeRemoveConfirm', target.name)}
      </p>
      <p className="text-[11px] text-fg-muted leading-relaxed">
        {tGitWorktree('worktreeRemoveConfirmHint')}
      </p>
      {error ? (
        <p role="alert" data-testid="wb-worktree-remove-error" className="text-[11px] text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="danger"
          size="xs"
          data-testid="wb-worktree-remove-confirm-button"
          disabled={!writesAllowed || removing}
          title={blockedTitle}
          onClick={onConfirm}
        >
          {removing ? tGitWorktree('worktreeRemoving') : tGitWorktree('worktreeRemoveConfirmButton')}
        </Button>
        {error ? (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid="wb-worktree-remove-retry"
            disabled={!writesAllowed || removing}
            title={blockedTitle}
            onClick={onConfirm}
          >
            {tGitWorktree('worktreeRemoveRetry')}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="wb-worktree-remove-cancel"
          disabled={removing}
          onClick={onCancel}
        >
          {tGitWorktree('worktreeCancel')}
        </Button>
      </div>
    </div>
  );
}

interface WorktreeCreateFormProps {
  name: string;
  branch: string;
  nameError: string | null;
  branchError: string | null;
  createError: string | null;
  creating: boolean;
  writesAllowed: boolean;
  blockedTitle?: string;
  onNameChange: (value: string) => void;
  onBranchChange: (value: string) => void;
  onCreate: () => void;
}

function WorktreeCreateForm({
  name,
  branch,
  nameError,
  branchError,
  createError,
  creating,
  writesAllowed,
  blockedTitle,
  onNameChange,
  onBranchChange,
  onCreate,
}: WorktreeCreateFormProps): React.JSX.Element {
  return (
    <form
      data-testid="wb-worktree-create"
      className="space-y-1.5 border-t border-border-subtle p-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        onCreate();
      }}
    >
      <h4 className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
        {tGitWorktree('worktreeCreateTitle')}
      </h4>
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1 text-ui-xs text-fg-muted">
          <span>{tGitWorktree('worktreeNameLabel')}</span>
          <Input
            data-testid="wb-worktree-name-input"
            value={name}
            placeholder={tGitWorktree('worktreeNamePlaceholder')}
            disabled={!writesAllowed || creating}
            aria-invalid={nameError ? true : undefined}
            onChange={(event) => onNameChange(event.target.value)}
          />
        </label>
        <label className="space-y-1 text-ui-xs text-fg-muted">
          <span>{tGitWorktree('worktreeBranchLabel')}</span>
          <Input
            data-testid="wb-worktree-branch-input"
            value={branch}
            placeholder={tGitWorktree('worktreeBranchPlaceholder')}
            disabled={!writesAllowed || creating}
            aria-invalid={branchError ? true : undefined}
            onChange={(event) => onBranchChange(event.target.value)}
          />
        </label>
      </div>
      {nameError ? (
        <p role="alert" data-testid="wb-worktree-name-error" className="text-[11px] text-danger">
          {nameError}
        </p>
      ) : null}
      {branchError ? (
        <p role="alert" data-testid="wb-worktree-branch-error" className="text-[11px] text-danger">
          {branchError}
        </p>
      ) : null}
      {createError ? (
        <p role="alert" data-testid="wb-worktree-create-error" className="text-[11px] text-danger">
          {createError}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-fg-muted leading-relaxed">
          {tGitWorktree('worktreeCreateHint')}
        </p>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          data-testid="wb-worktree-create-button"
          disabled={!writesAllowed || creating}
          title={blockedTitle}
          onClick={onCreate}
        >
          {creating ? tGitWorktree('worktreeCreating') : tGitWorktree('worktreeCreateButton')}
        </Button>
      </div>
    </form>
  );
}

export function GitWorktreePanel({
  sessionId,
  writesEnabled,
  onRefresh,
  onError,
}: GitWorktreePanelProps): React.JSX.Element {
  const [entries, setEntries] = useState<GitWorktreeEntry[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [branch, setBranch] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [notice, setNotice] = useState<WorktreeNotice | null>(null);
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const createInFlightRef = useRef(false);
  const removeInFlightRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);
  const onErrorRef = useRef(onError);
  onRefreshRef.current = onRefresh;
  onErrorRef.current = onError;

  const writesAllowed = writesEnabled !== false;
  const writesBlockedTitle = writesAllowed ? undefined : tGitWorktree('worktreeWritesDisabledTitle');

  async function loadList(): Promise<void> {
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    setLoading(true);
    setLoadError(null);
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      const message = tGitWorktree('worktreeMissingSession');
      setEntries(null);
      setLoading(false);
      setLoadError(message);
      onErrorRef.current?.(message);
      return;
    }
    try {
      const data = await gitWorktree({ sessionId, action: 'list' });
      if (seq !== loadSeqRef.current) return;
      if (!data || data.action !== 'list' || !Array.isArray(data.worktrees)) {
        throw new Error(tGitWorktree('worktreeResultShapeError'));
      }
      setEntries(normalizeWorktreeEntries(data.worktrees));
      setLoading(false);
      setLoadError(null);
    } catch (error) {
      if (seq !== loadSeqRef.current) return;
      const message = errorDetail(error) || tGitWorktree('worktreeActionErrorUnknown');
      setEntries(null);
      setLoading(false);
      setLoadError(message);
      onErrorRef.current?.(message);
    }
  }

  useEffect(() => {
    setEntries(null);
    setNotice(null);
    setRemoveTarget(null);
    setRemoveError(null);
    setCreateError(null);
    void loadList();
    return () => {
      // 卸载或 sessionId 变化：让已发出的旧请求结果失效，不写入残留状态。
      loadSeqRef.current += 1;
    };
  }, [sessionId]);

  async function handleCreate(): Promise<void> {
    if (!writesAllowed || createInFlightRef.current) return;
    const nameCheck = validateGitWorktreeName(name);
    const branchCheck = validateGitWorktreeBranch(branch);
    setNameError(nameCheck.ok ? null : tGitWorktree(NAME_ERROR_KEYS[nameCheck.reason]));
    setBranchError(branchCheck.ok ? null : tGitWorktree(BRANCH_ERROR_KEYS[branchCheck.reason]));
    if (!nameCheck.ok || !branchCheck.ok) return;

    createInFlightRef.current = true;
    setCreating(true);
    setCreateError(null);
    setNotice(null);
    try {
      const data = await gitWorktree({
        sessionId,
        action: 'create',
        name: nameCheck.value,
        branch: branchCheck.value,
      });
      if (!data || data.action !== 'create') {
        throw new Error(tGitWorktree('worktreeResultShapeError'));
      }
      setNotice({ summary: data.summary, audit: auditText(data) });
      setName('');
      setBranch('');
      setNameError(null);
      setBranchError(null);
      void loadList();
      onRefreshRef.current?.();
    } catch (error) {
      const detail = errorDetail(error) || tGitWorktree('worktreeActionErrorUnknown');
      const message = tGitWorktree('worktreeCreateError', detail);
      setCreateError(message);
      onErrorRef.current?.(message);
    } finally {
      createInFlightRef.current = false;
      setCreating(false);
    }
  }

  function beginRemove(entry: GitWorktreeEntry): void {
    if (!writesAllowed || removing || removeInFlightRef.current) return;
    const managedName = managedWorktreeName(entry.path);
    if (!managedName) return;
    setRemoveError(null);
    setRemoveTarget({ name: managedName, path: entry.path });
    setNotice(null);
  }

  function cancelRemove(): void {
    if (removing) return;
    setRemoveTarget(null);
    setRemoveError(null);
  }

  async function confirmRemove(): Promise<void> {
    if (!removeTarget || !writesAllowed || removeInFlightRef.current) return;
    const target = removeTarget;
    removeInFlightRef.current = true;
    setRemoving(true);
    setRemoveError(null);
    try {
      const data = await gitWorktree({
        sessionId,
        action: 'remove',
        name: target.name,
        path: target.path,
      });
      if (!data || data.action !== 'remove') {
        throw new Error(tGitWorktree('worktreeResultShapeError'));
      }
      setRemoveTarget(null);
      setRemoveError(null);
      setNotice({ summary: data.summary, audit: auditText(data) });
      void loadList();
      onRefreshRef.current?.();
    } catch (error) {
      const detail = errorDetail(error) || tGitWorktree('worktreeActionErrorUnknown');
      const message = tGitWorktree('worktreeRemoveError', detail);
      setRemoveError(message);
      onErrorRef.current?.(message);
    } finally {
      removeInFlightRef.current = false;
      setRemoving(false);
    }
  }

  const showInitialLoading = loading && entries === null && !loadError;

  return (
    <section
      className="flex flex-col bg-card"
      data-testid="wb-worktree-panel"
      aria-label={tGitWorktree('worktreeTitle')}
    >
      <WorktreeHeader
        count={entries === null ? null : entries.length}
        loading={loading}
        onRefresh={() => { void loadList(); }}
      />

      {writesBlockedTitle ? <WorktreeWritesDisabled title={writesBlockedTitle} /> : null}

      {showInitialLoading ? <WorktreeLoading /> : null}

      {!showInitialLoading && loadError ? (
        <WorktreeLoadError message={loadError} onRetry={() => { void loadList(); }} />
      ) : null}

      {entries !== null && !loadError ? (
        <>
          {notice ? <WorktreeNoticeBanner notice={notice} /> : null}
          <WorktreeList
            entries={entries}
            writesAllowed={writesAllowed}
            removing={removing}
            onRemove={beginRemove}
          />
          {removeTarget ? (
            <WorktreeRemoveConfirm
              target={removeTarget}
              removing={removing}
              writesAllowed={writesAllowed}
              blockedTitle={writesBlockedTitle}
              error={removeError}
              onConfirm={() => { void confirmRemove(); }}
              onCancel={cancelRemove}
            />
          ) : null}
          <WorktreeCreateForm
            name={name}
            branch={branch}
            nameError={nameError}
            branchError={branchError}
            createError={createError}
            creating={creating}
            writesAllowed={writesAllowed}
            blockedTitle={writesBlockedTitle}
            onNameChange={(value) => {
              setName(value);
              if (nameError) setNameError(null);
            }}
            onBranchChange={(value) => {
              setBranch(value);
              if (branchError) setBranchError(null);
            }}
            onCreate={() => { void handleCreate(); }}
          />
        </>
      ) : null}
    </section>
  );
}

export default GitWorktreePanel;
