/**
 * 右侧多功能 Side Pane · 工作区 Git 状态与分支观测面板。
 * 展示当前分支胶囊、已暂存 / 未暂存变更分组、语义色标与等宽路径，
 * 点击文件行联动打开 CodePreviewPane 预览。
 * 仅当同时传入 sessionId + onGitWrite 时才渲染写操作入口（暂存 / 取消暂存 / 提交 / 推送 / 切换分支）；
 * 旧调用（无新 props）保持只读 DOM 与行为完全不变。
 * R14：status.writesEnabled === false（设置页「允许本地 Git 写操作」关闭）时保留入口但全部禁用，
 * 并以 git-write-disabled 提示原因；undefined 按旧桥兼容视为可用。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  Eye,
  GitBranch,
  GitCommitHorizontal,
  RefreshCw,
} from 'lucide-react';
import { Button, cn } from '../../ui';
import { revealWorkspacePath, type WorkspaceGitFileEntry, type WorkspaceGitStatus } from '../api';
import { tGitWrite } from '../git-write-texts';
import { tGitStatus } from '../git-status-texts';
import GitWriteDialog, { type GitWriteAction, type GitWriteInput } from './GitWriteDialog';
import { GitWorktreePanel } from './GitWorktreePanel';
import {
  useGitReviewContextMenu,
  type GitReviewContextTexts,
} from './git-review-context-menu';

function gitReviewContextTexts(): GitReviewContextTexts {
  return {
    menuLabel: tGitStatus('contextMenuLabel'),
    copyLabel: tGitStatus('contextCopyPath'),
    revealLabel: tGitStatus('contextReveal'),
    copySuccess: (path) => tGitStatus('contextCopySuccess', path),
    copyFailed: tGitStatus('contextCopyFailed'),
    copyBridgeMissing: tGitStatus('contextCopyBridgeMissing'),
    revealSuccess: (path) => tGitStatus('contextRevealSuccess', path),
    revealFailed: tGitStatus('contextRevealFailed'),
    revealFailedDetail: (detail) => tGitStatus('contextRevealFailedDetail', detail),
    revealDeleted: tGitStatus('contextRevealDeleted'),
    revealNoSession: tGitStatus('contextRevealNoSession'),
    revealNoPath: tGitStatus('contextRevealNoPath'),
  };
}

/** api.WorkspaceGitStatus 的本地宽化投影：共享契约落地前 also 接受 branches/remotes/writesEnabled。 */
type GitStatusWithBranches = WorkspaceGitStatus & {
  branches?: string[];
  remotes?: string[];
  /** R14：主进程按配置合并；undefined 按旧桥兼容视为可用。 */
  writesEnabled?: boolean;
};

export interface GitStatusPaneProps {
  status: GitStatusWithBranches | null;
  loading?: boolean;
  activePreviewPath?: string | null;
  onRefresh?: () => void;
  onPreviewFile?: (path: string, staged?: boolean) => void;
  /** 当前会话 id；与 onGitWrite 同时存在时才渲染写操作入口。 */
  sessionId?: string;
  /** Git 写操作桥（api.gitWrite）；缺省时保持只读旧 DOM。 */
  onGitWrite?: (input: GitWriteInput) => Promise<unknown>;
  /** 写操作成功后回调（InspectorFilesContent 用于刷新 Git 状态）。 */
  onWritten?: () => void;
  /** 读取 Git 状态失败时的错误；存在时展示可读错误态而不是「不是 Git 仓库」。 */
  error?: unknown;
  /** 错误态重试按钮；由 InspectorFilesContent 接回 loadGitStatus。 */
  onRetry?: () => void;
}

export interface GitWriteNotice {
  summary: string;
  audit: string | null;
  /** push 成功时如实展示主进程返回的 upstream 目标；其它 action 不出现。 */
  target?: string;
}

function fallbackWriteSummary(result: Record<string, unknown>, input: GitWriteInput): string {
  if (input.action === 'switchBranch') {
    const branch = typeof result.target === 'string' ? result.target.trim() : '';
    return branch ? tGitWrite('successSwitchBranch', branch) : tGitWrite('switchBranchTitle');
  }
  if (input.action === 'push') {
    const target = typeof result.target === 'string' ? result.target.trim() : '';
    return target ? tGitWrite('successPush', target) : tGitWrite('successPushDone');
  }
  if (input.action === 'commit') {
    const commit = typeof result.commit === 'string' ? result.commit.trim() : '';
    return commit
      ? tGitWrite('successCommit', commit.slice(0, 7))
      : tGitWrite('successCommitDone');
  }
  const count = input.paths?.length ?? 0;
  return input.action === 'stage'
    ? tGitWrite('successStage', count)
    : tGitWrite('successUnstage', count);
}

/**
 * 从 api.gitWrite 的返回值派生成功摘要：优先使用真实返回的 summary / auditStepId；
 * 缺字段时才按 action + 入参计数（或真实 commit 短 hash）兜底，绝不伪造审计 id。
 */
export function summarizeGitWriteResult(result: unknown, input: GitWriteInput): GitWriteNotice {
  const record = result && typeof result === 'object' && !Array.isArray(result)
    ? (result as Record<string, unknown>)
    : {};
  const rawSummary = typeof record.summary === 'string' ? record.summary.trim() : '';
  const summary = rawSummary || fallbackWriteSummary(record, input);
  const auditStepId = typeof record.auditStepId === 'string' ? record.auditStepId.trim() : '';
  let audit: string | null = null;
  if (auditStepId) {
    audit = record.auditOk === false
      ? tGitWrite('auditFailed', auditStepId)
      : tGitWrite('auditStep', auditStepId);
  } else if (record.auditOk === false) {
    audit = tGitWrite('auditMissing');
  }
  const notice: GitWriteNotice = { summary, audit };
  if (input.action === 'push' || input.action === 'switchBranch') {
    const target = typeof record.target === 'string' ? record.target.trim() : '';
    if (target) notice.target = target;
  }
  return notice;
}

/** 把 api 层抛出的 Error / 字符串 / 错误对象统一成可读文案。 */
export function formatGitWriteError(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message) return message;
  }
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
    const text = (error as { error?: unknown }).error;
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  return tGitWrite('errorUnknown');
}

/** 把 Git 状态读取失败统一成可读文案；空错误回退本地化兜底。 */
export function formatGitStatusError(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message) return message;
  }
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
    const text = (error as { error?: unknown }).error;
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  return tGitStatus('loadErrorUnknown');
}

/** 状态里的分支/远程候选统一 trim、去空、去重；只展示主进程回报的真实值。 */
function normalizeGitNames(raw: readonly string[] | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

interface StatusBadgeMeta {
  code: string;
  label: string;
  className: string;
}

function statusMeta(rawStatus: string): StatusBadgeMeta {
  const code = (rawStatus || '?').trim().slice(0, 1).toUpperCase();
  switch (code) {
    case 'M':
      return {
        code: 'M',
        label: tGitStatus('statusModified'),
        className: 'border-info/30 bg-info-soft text-info',
      };
    case 'A':
      return {
        code: 'A',
        label: tGitStatus('statusAdded'),
        className: 'border-info/20 bg-info-soft/60 text-info',
      };
    case 'D':
      return {
        code: 'D',
        label: tGitStatus('statusDeleted'),
        className: 'border-border-default bg-subtle text-fg-secondary',
      };
    case 'R':
    case 'C':
      return {
        code,
        label: code === 'R' ? tGitStatus('statusRenamed') : tGitStatus('statusCopied'),
        className: 'border-info/25 bg-info-soft/50 text-info',
      };
    case '?':
    default:
      return {
        code: '?',
        label: tGitStatus('statusUntracked'),
        className: 'border-border-subtle bg-subtle text-fg-muted',
      };
  }
}

function splitPathDisplay(filePath: string): { dir: string; name: string } {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  if (idx < 0) return { dir: '', name: normalized };
  return {
    dir: normalized.slice(0, idx + 1),
    name: normalized.slice(idx + 1),
  };
}

interface GitEntryGroupProps {
  title: string;
  entries: readonly WorkspaceGitFileEntry[];
  activePreviewPath?: string | null;
  onPreviewFile?: (path: string, staged?: boolean) => void;
  testId: string;
  writeEnabled?: boolean;
  writeBusy?: boolean;
  writeBlockedReason?: string | null;
  onWriteEntry?: (action: 'stage' | 'unstage', path: string, trigger: HTMLElement | null) => void;
  onOpenContextMenu?: (event: React.MouseEvent<HTMLElement>, entry: WorkspaceGitFileEntry) => void;
}

function GitEntryGroup({
  title,
  entries,
  activePreviewPath,
  onPreviewFile,
  testId,
  writeEnabled = false,
  writeBusy = false,
  writeBlockedReason = null,
  onWriteEntry,
  onOpenContextMenu,
}: GitEntryGroupProps): React.JSX.Element {
  return (
    <div className="space-y-1" data-testid={testId}>
      <div className="flex items-center justify-between px-2 pt-1.5 pb-0.5">
        <span className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
          {title}
        </span>
        <span className="rounded-full bg-subtle px-1.5 py-0.5 text-ui-xs font-semibold leading-none text-fg-secondary tabular-nums">
          {entries.length}
        </span>
      </div>
      <ul className="divide-y divide-border-subtle/50">
        {entries.map((entry) => {
          const meta = statusMeta(entry.status);
          const { dir, name } = splitPathDisplay(entry.path);
          const isActive = activePreviewPath === entry.path;
          const writeAction: 'stage' | 'unstage' | null = writeEnabled
            ? (entry.staged ? 'unstage' : 'stage')
            : null;
          const previewButton = (
            <button
              type="button"
              className={cn(
                writeEnabled
                  ? 'group flex min-h-[var(--control-h-xs)] min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left transition-colors cursor-pointer'
                  : 'group flex min-h-[var(--control-h-xs)] w-full items-center gap-2 px-2 py-1.5 text-left transition-colors cursor-pointer',
                isActive
                  ? 'bg-accent/10 text-fg-primary'
                  : 'hover:bg-sidebar/80 text-fg-secondary',
              )}
              onClick={() => onPreviewFile?.(entry.path, entry.staged)}
              onContextMenu={(event) => onOpenContextMenu?.(event, entry)}
              title={`${meta.label} · ${entry.path}`}
              data-testid="git-status-entry"
              data-path={entry.path}
              data-status={meta.code}
              data-staged={entry.staged ? 'true' : 'false'}
            >
              <span
                className={cn(
                  'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-ui-xs font-semibold leading-none',
                  meta.className,
                )}
                aria-label={meta.label}
              >
                {meta.code}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-ui-xs">
                {dir ? <span className="text-fg-muted">{dir}</span> : null}
                <span className="font-medium text-fg-primary">{name}</span>
              </span>
              {onPreviewFile ? (
                <Eye
                  className={cn(
                    'size-3 shrink-0 transition-opacity',
                    isActive ? 'text-accent opacity-100' : 'text-fg-muted opacity-0 group-hover:opacity-100',
                  )}
                  aria-hidden="true"
                />
              ) : null}
            </button>
          );
          const writeButton = writeAction ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-5 shrink-0 px-1.5 text-[11px]"
              data-testid={writeAction === 'stage' ? 'git-write-stage' : 'git-write-unstage'}
              data-path={entry.path}
              disabled={writeBusy || Boolean(writeBlockedReason)}
              aria-label={writeBlockedReason ?? tGitWrite(
                writeAction === 'stage' ? 'stageAria' : 'unstageAria',
                entry.path,
              )}
              title={writeBlockedReason ?? tGitWrite(
                writeAction === 'stage' ? 'stageAria' : 'unstageAria',
                entry.path,
              )}
              onClick={(event) => onWriteEntry?.(writeAction, entry.path, event.currentTarget)}
            >
              {tGitWrite(writeAction === 'stage' ? 'stageButton' : 'unstageButton')}
            </Button>
          ) : null;
          return (
            <li
              key={`${entry.staged ? 'staged' : 'unstaged'}:${entry.status}:${entry.path}`}
              onContextMenu={(event) => onOpenContextMenu?.(event, entry)}
            >
              {writeButton ? (
                <div className="flex items-center gap-1 pr-1">
                  {previewButton}
                  {writeButton}
                </div>
              ) : previewButton}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

interface BranchSwitchControlProps {
  currentBranch: string;
  writeEnabled: boolean;
  blockedReason?: string | null;
  available: boolean;
  pickerOpen: boolean;
  busy: boolean;
  onToggle: (trigger: HTMLElement) => void;
}

function RefreshButton({
  loading,
  onRefresh,
}: {
  loading: boolean;
  onRefresh?: () => void;
}): React.JSX.Element | null {
  if (!onRefresh) return null;
  return (
    <button
      type="button"
      className="inline-flex h-6 min-h-[var(--control-h-xs)] w-6 min-w-[var(--control-h-xs)] shrink-0 items-center justify-center rounded text-fg-muted transition-colors hover:bg-subtle hover:text-fg-primary cursor-pointer"
      onClick={onRefresh}
      aria-label={tGitStatus('refreshAria')}
      title={tGitStatus('refreshAria')}
      data-testid="git-status-refresh"
    >
      <RefreshCw className={cn('size-3', loading && 'animate-spin')} aria-hidden="true" />
    </button>
  );
}

function WriteNotice({ notice }: { notice: GitWriteNotice }): React.JSX.Element {
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-border-subtle bg-success-soft/40 px-2.5 py-1.5 text-ui-xs text-success"
      role="status"
      data-testid="git-write-feedback"
    >
      <span>{notice.summary}</span>
      {notice.target ? (
        <span
          className="font-mono text-[11px] text-fg-muted"
          data-testid="git-write-feedback-target"
        >
          {tGitWrite('pushFeedbackTarget', notice.target)}
        </span>
      ) : null}
      {notice.audit ? (
        <span className="text-fg-muted" data-testid="git-write-audit">{notice.audit}</span>
      ) : null}
    </div>
  );
}

/** 头部分支胶囊：只读旧调用保持 span；写操作可用时变成分支切换入口。 */
function BranchSwitchControl({
  currentBranch,
  writeEnabled,
  blockedReason = null,
  available,
  pickerOpen,
  busy,
  onToggle,
}: BranchSwitchControlProps): React.JSX.Element {
  const label = currentBranch || 'HEAD';
  if (!writeEnabled) {
    return (
      <span
        className="inline-flex min-h-[var(--control-h-xs)] max-w-[160px] items-center gap-1 rounded-full border border-border-subtle bg-card px-2 py-0.5 font-mono text-ui-xs font-medium text-fg-primary"
        title={label}
        data-testid="git-status-branch"
      >
        <GitBranch className="size-3 shrink-0 text-accent" aria-hidden="true" />
        <span className="truncate">{label}</span>
      </span>
    );
  }
  const hint = blockedReason ?? (available
    ? tGitWrite('switchBranchAria', label)
    : tGitWrite('branchSwitchDisabledTitle'));
  return (
    <button
      type="button"
      className="inline-flex min-h-[var(--control-h-xs)] max-w-[180px] min-w-0 items-center gap-1 whitespace-nowrap rounded-full border border-border-subtle bg-card px-2 py-0.5 font-mono text-ui-xs font-medium text-fg-primary transition-colors hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-70 cursor-pointer"
      data-testid="git-branch-switch"
      disabled={Boolean(blockedReason) || !available || busy}
      aria-haspopup="listbox"
      aria-expanded={pickerOpen}
      aria-label={hint}
      title={hint}
      onClick={(event) => {
        if (blockedReason || !available || busy) return;
        onToggle(event.currentTarget);
      }}
    >
      <span
        className="inline-flex min-w-0 items-center gap-1"
        title={label}
        data-testid="git-status-branch"
      >
        <GitBranch className="size-3 shrink-0 text-accent" aria-hidden="true" />
        <span className="truncate">{label}</span>
      </span>
      <ChevronDown className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
    </button>
  );
}

interface BranchPickerProps {
  branches: readonly string[];
  currentBranch: string;
  busy: boolean;
  onSelect: (branch: string) => void;
  onDismiss: () => void;
}

interface GitWriteControlsProps {
  upstream: string;
  pushAvailable: boolean;
  writeBusy: boolean;
  blockedReason?: string | null;
  stagedCount: number;
  loading: boolean;
  onRefresh?: () => void;
  onPush: (trigger: HTMLElement) => void;
  onCommit: (trigger: HTMLElement) => void;
}

/** 头部写操作条：默认 upstream 目标常驻，无 upstream 但有候选时仍可打开显式目标弹窗。 */
function GitWriteControls({
  upstream,
  pushAvailable,
  writeBusy,
  blockedReason = null,
  stagedCount,
  loading,
  onRefresh,
  onPush,
  onCommit,
}: GitWriteControlsProps): React.JSX.Element {
  const pushHint = blockedReason ?? (upstream
    ? tGitWrite('pushAria', upstream)
    : pushAvailable
      ? tGitWrite('pushSelectTargetTitle')
      : tGitWrite('pushNoOptions'));
  const commitHint = blockedReason ?? (stagedCount > 0
    ? tGitWrite('commitAria', stagedCount)
    : tGitWrite('commitDisabledTitle'));
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      <Button
        type="button"
        variant="secondary"
        size="xs"
        className="h-6 gap-1 px-2 text-[11px]"
        data-testid="git-write-push"
        disabled={Boolean(blockedReason) || !pushAvailable || writeBusy}
        aria-label={pushHint}
        title={pushHint}
        onClick={(event) => {
          if (pushAvailable && !blockedReason) onPush(event.currentTarget);
        }}
      >
        <ArrowUp className="size-3" aria-hidden="true" />
        {tGitWrite('pushButton')}
      </Button>
      {upstream ? (
        <span
          className="max-w-[120px] truncate rounded bg-subtle px-1 py-0.5 font-mono text-ui-xs text-fg-secondary"
          title={upstream}
          data-testid="git-write-push-target"
        >
          {upstream}
        </span>
      ) : null}
      <Button
        type="button"
        variant="secondary"
        size="xs"
        className="h-6 gap-1 px-2 text-[11px]"
        data-testid="git-write-commit"
        disabled={Boolean(blockedReason) || writeBusy || stagedCount === 0}
        aria-label={commitHint}
        title={commitHint}
        onClick={(event) => {
          if (blockedReason) return;
          onCommit(event.currentTarget);
        }}
      >
        <GitCommitHorizontal className="size-3" aria-hidden="true" />
        {tGitWrite('commitButton')}
      </Button>
      <RefreshButton loading={loading} onRefresh={onRefresh} />
    </div>
  );
}

/** 分支列表只消费 status.branches；当前分支标记 aria-current 且不可重复切换。 */
function BranchPicker({
  branches,
  currentBranch,
  busy,
  onSelect,
  onDismiss,
}: BranchPickerProps): React.JSX.Element {
  return (
    <div
      className="space-y-1 border-b border-border-subtle bg-elevated px-2.5 py-2"
      role="listbox"
      aria-label={tGitWrite('branchPickerAria')}
      data-testid="git-branch-picker"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onDismiss();
      }}
    >
      <div className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
        {tGitWrite('branchPickerTitle')}
      </div>
      {branches.map((branch) => {
        const current = branch === currentBranch;
        return (
          <button
            key={branch}
            type="button"
            role="option"
            aria-selected={!current}
            aria-current={current ? 'true' : undefined}
            disabled={current || busy}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left font-mono text-ui-xs transition-colors',
              current
                ? 'bg-subtle text-fg-muted'
                : 'text-fg-secondary hover:bg-subtle hover:text-fg-primary cursor-pointer',
            )}
            data-testid="git-branch-option"
            data-branch={branch}
            title={current
              ? tGitWrite('branchOptionCurrentAria', branch)
              : tGitWrite('branchOptionAria', branch)}
            onClick={() => {
              if (current || busy) return;
              onSelect(branch);
            }}
          >
            <span className="min-w-0 truncate">{branch}</span>
            {current ? (
              <span className="shrink-0 rounded bg-accent/10 px-1 py-0.5 text-ui-xs text-accent">
                {tGitWrite('branchOptionCurrent')}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** Git 状态读取失败态：可读错误 + 重试按钮（不误报「不是 Git 仓库」）。 */
function renderGitStatusError(
  errorMessage: string,
  onRetry?: () => void,
): React.JSX.Element {
  return (
    <div
      className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center"
      data-testid="git-status-error"
    >
      <AlertTriangle className="size-4 text-danger" aria-hidden="true" />
      <div role="alert" className="space-y-1" data-testid="git-status-error-alert">
        <p className="text-ui-xs font-medium text-fg-secondary">{tGitStatus('loadErrorTitle')}</p>
        <p className="break-words text-[11px] text-fg-muted leading-relaxed">{errorMessage}</p>
        <p className="text-[11px] text-fg-muted leading-relaxed">{tGitStatus('loadErrorHint')}</p>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="xs"
        data-testid="git-status-retry"
        disabled={typeof onRetry !== 'function'}
        onClick={() => onRetry?.()}
      >
        {tGitStatus('retryButton')}
      </Button>
    </div>
  );
}

/** Git 状态加载中占位。 */
function renderGitStatusLoading(): React.JSX.Element {
  return (
    <div
      className="flex items-center justify-center gap-2 py-8 text-ui-xs text-fg-muted"
      data-testid="git-status-loading"
    >
      <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
      <span>{tGitStatus('loadingLabel')}</span>
    </div>
  );
}

/** 非 Git 仓库空态。 */
function renderGitStatusNonRepo(): React.JSX.Element {
  return (
    <div
      className="flex flex-col items-center justify-center gap-1.5 px-4 py-8 text-center"
      data-testid="git-status-non-repo"
    >
      <GitBranch className="size-4 text-fg-subtle" aria-hidden="true" />
      <p className="text-ui-xs font-medium text-fg-secondary">{tGitStatus('nonRepoTitle')}</p>
      <p className="text-[11px] text-fg-muted leading-relaxed">
        {tGitStatus('nonRepoHint')}
      </p>
    </div>
  );
}

export function GitStatusPane({
  status,
  loading = false,
  activePreviewPath = null,
  onRefresh,
  onPreviewFile,
  sessionId,
  onGitWrite,
  onWritten,
  error,
  onRetry,
}: GitStatusPaneProps): React.JSX.Element {
  const { stagedEntries, unstagedEntries } = useMemo(() => {
    const entries = status?.entries ?? [];
    const staged: WorkspaceGitFileEntry[] = [];
    const unstaged: WorkspaceGitFileEntry[] = [];
    for (const entry of entries) {
      if (entry.staged) staged.push(entry);
      else unstaged.push(entry);
    }
    return { stagedEntries: staged, unstagedEntries: unstaged };
  }, [status]);

  const [writeRequest, setWriteRequest] = useState<{
    action: GitWriteAction;
    paths: string[];
    target?: string;
  } | null>(null);
  const [writeBusy, setWriteBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [writeNotice, setWriteNotice] = useState<GitWriteNotice | null>(null);
  const [branchPickerOpen, setBranchPickerOpen] = useState(false);
  const writeTriggerRef = useRef<HTMLElement | null>(null);
  const branchTriggerRef = useRef<HTMLElement | null>(null);
  const writeInFlightRef = useRef(false);

  const writeCapable = typeof sessionId === 'string'
    && sessionId.trim().length > 0
    && typeof onGitWrite === 'function';
  // R14：writesEnabled===false 时保留写入口 DOM 但全部禁用并说明原因；undefined 按旧桥兼容视为可用。
  const writesAllowed = status?.writesEnabled !== false;
  const writeEnabled = writeCapable && writesAllowed;
  const writeBlockedReason = writeCapable && !writesAllowed ? tGitWrite('writeDisabledTitle') : null;

  // 设置关闭写权限时收起已打开的写弹窗/分支选择器；重新开启后不残留旧弹窗。
  useEffect(() => {
    if (!writesAllowed) {
      setWriteRequest(null);
      setBranchPickerOpen(false);
    }
  }, [writesAllowed]);

  const upstream = typeof status?.upstream === 'string' ? status.upstream.trim() : '';
  const remotes = normalizeGitNames(status?.remotes);
  const branches = normalizeGitNames(status?.branches);
  const pushAvailable = writeEnabled
    && (upstream.length > 0 || (remotes.length > 0 && branches.length > 0));
  const branchSwitchAvailable = branches.length > 0;

  const reviewContext = useGitReviewContextMenu({
    sessionId,
    reveal: revealWorkspacePath,
    texts: gitReviewContextTexts(),
  });

  function openWrite(
    action: GitWriteAction,
    paths: string[],
    trigger: HTMLElement | null,
    target = '',
  ): void {
    if (!writeEnabled || writeBusy) return;
    writeTriggerRef.current = trigger;
    setBranchPickerOpen(false);
    setWriteError(null);
    setWriteNotice(null);
    setWriteRequest({ action, paths: [...paths], target });
  }

  function closeWrite(): void {
    if (writeBusy) return;
    setWriteRequest(null);
    setWriteError(null);
  }

  async function confirmWrite(input: GitWriteInput): Promise<void> {
    if (!writeEnabled || typeof onGitWrite !== 'function' || writeInFlightRef.current) return;
    writeInFlightRef.current = true;
    setWriteBusy(true);
    setWriteError(null);
    try {
      const result = await onGitWrite(input);
      setWriteBusy(false);
      setWriteRequest(null);
      setWriteNotice(summarizeGitWriteResult(result, input));
      try {
        onWritten?.();
      } catch {
        // 刷新回调失败不影响已成功的写操作反馈。
      }
    } catch (error) {
      setWriteBusy(false);
      setWriteError(formatGitWriteError(error));
    } finally {
      writeInFlightRef.current = false;
    }
  }

  const errorMessage = error === null || error === undefined
    ? null
    : formatGitStatusError(error);

  if (errorMessage) {
    return renderGitStatusError(errorMessage, onRetry);
  }

  if (loading && !status) return renderGitStatusLoading();
  if (!status || !status.isGitRepo) return renderGitStatusNonRepo();

  return (
    <div className="flex flex-col bg-card" data-testid="git-status-pane">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-border-subtle bg-sidebar/70 px-2.5 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <BranchSwitchControl
            currentBranch={status.branch || 'HEAD'}
            writeEnabled={writeCapable}
            blockedReason={writeBlockedReason}
            available={branchSwitchAvailable}
            pickerOpen={branchPickerOpen && branchSwitchAvailable && writesAllowed}
            busy={writeBusy}
            onToggle={(trigger) => {
              branchTriggerRef.current = trigger;
              setBranchPickerOpen((open) => !open);
            }}
          />
          {typeof status.ahead === 'number' && status.ahead > 0 ? (
            <span
              className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded bg-subtle px-1 py-0.5 font-mono text-ui-xs text-fg-secondary tabular-nums"
              title={tGitStatus('aheadTitle', status.ahead)}
            >
              <ArrowUp className="size-2.5" aria-hidden="true" />
              {status.ahead}
            </span>
          ) : null}
          {typeof status.behind === 'number' && status.behind > 0 ? (
            <span
              className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded bg-subtle px-1 py-0.5 font-mono text-ui-xs text-fg-secondary tabular-nums"
              title={tGitStatus('behindTitle', status.behind)}
            >
              <ArrowDown className="size-2.5" aria-hidden="true" />
              {status.behind}
            </span>
          ) : null}
          <span
            className={cn(
              'shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-ui-xs font-semibold leading-none tabular-nums',
              status.dirtyCount > 0
                ? 'bg-warning-soft text-warning'
                : 'bg-success-soft text-success',
            )}
            data-testid="git-status-dirty-count"
          >
            {status.dirtyCount > 0
              ? tGitStatus('dirtyCountLabel', status.dirtyCount)
              : tGitStatus('cleanLabel')}
          </span>
        </div>

        {writeCapable ? (
          <GitWriteControls
            upstream={upstream}
            pushAvailable={pushAvailable}
            writeBusy={writeBusy}
            blockedReason={writeBlockedReason}
            stagedCount={stagedEntries.length}
            loading={loading}
            onRefresh={onRefresh}
            onPush={(trigger) => openWrite('push', [], trigger, upstream)}
            onCommit={(trigger) => openWrite(
              'commit',
              stagedEntries.map((entry) => entry.path),
              trigger,
            )}
          />
        ) : <RefreshButton loading={loading} onRefresh={onRefresh} />}
      </div>

      {reviewContext.feedbackNode}

      {writeBlockedReason ? (
        <div
          role="status"
          data-testid="git-write-disabled"
          title={writeBlockedReason}
          className="border-b border-border-subtle bg-warning-soft px-2.5 py-1.5 text-ui-xs text-warning"
        >
          {tGitWrite('writeDisabledNotice')}
        </div>
      ) : null}

      {branchPickerOpen && branchSwitchAvailable && writesAllowed ? (
        <BranchPicker
          branches={branches}
          currentBranch={status.branch || 'HEAD'}
          busy={writeBusy}
          onSelect={(branch) => {
            setBranchPickerOpen(false);
            openWrite('switchBranch', [], branchTriggerRef.current, branch);
          }}
          onDismiss={() => {
            setBranchPickerOpen(false);
            branchTriggerRef.current?.focus();
          }}
        />
      ) : null}

      {writeNotice ? (
        <WriteNotice notice={writeNotice} />
      ) : null}

      {status.entries.length === 0 ? (
        <div
          className="flex flex-col items-center justify-center gap-1.5 px-4 py-7 text-center"
          data-testid="git-status-clean"
        >
          <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
          <p className="text-ui-xs font-medium text-fg-secondary">{tGitStatus('cleanTitle')}</p>
          <p className="text-[11px] text-fg-muted">{tGitStatus('cleanHint')}</p>
        </div>
      ) : (
        <div className="max-h-64 overflow-y-auto divide-y divide-border-subtle/60">
          {stagedEntries.length > 0 ? (
            <GitEntryGroup
              title={tGitStatus('stagedGroup')}
              entries={stagedEntries}
              activePreviewPath={activePreviewPath}
              onPreviewFile={onPreviewFile}
              testId="git-status-staged-group"
              writeEnabled={writeCapable}
              writeBusy={writeBusy}
              writeBlockedReason={writeBlockedReason}
              onWriteEntry={(action, path, trigger) => openWrite(action, [path], trigger)}
              onOpenContextMenu={reviewContext.open}
            />
          ) : null}
          {unstagedEntries.length > 0 ? (
            <GitEntryGroup
              title={tGitStatus('unstagedGroup')}
              entries={unstagedEntries}
              activePreviewPath={activePreviewPath}
              onPreviewFile={onPreviewFile}
              testId="git-status-unstaged-group"
              writeEnabled={writeCapable}
              writeBusy={writeBusy}
              writeBlockedReason={writeBlockedReason}
              onWriteEntry={(action, path, trigger) => openWrite(action, [path], trigger)}
              onOpenContextMenu={reviewContext.open}
            />
          ) : null}
        </div>
      )}

      {writeEnabled && writeRequest ? (
        <GitWriteDialog
          sessionId={sessionId ?? ''}
          action={writeRequest.action}
          paths={writeRequest.paths}
          target={writeRequest.target ?? ''}
          remotes={remotes}
          branches={branches}
          busy={writeBusy}
          error={writeError}
          onCancel={closeWrite}
          onConfirm={confirmWrite}
          returnFocusRef={writeTriggerRef}
        />
      ) : null}

      {reviewContext.menu}
      {writeCapable ? (
        <GitWorktreePanel sessionId={sessionId ?? ''} writesEnabled={writesAllowed} onRefresh={onRefresh} />
      ) : null}
    </div>
  );
}

export default GitStatusPane;
