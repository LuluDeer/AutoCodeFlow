/**
 * SessionInspector「文件与改动」Tab：状态编排 + 三个子视图。
 * 从 SessionInspector.tsx 原样拆出，DOM / data-testid / 行为保持不变。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, FileDiff, FolderTree, GitBranch, RefreshCw } from 'lucide-react';
import { Button, IconButton, cn } from '../../ui';
import { changedPathsOf, completionCountsOf, hasChange } from '../view-model';
import type { LocalSession, LocalStep, WorkspaceFileEntry } from '../types';
import * as api from '../api';
import type { WorkspaceGitStatus } from '../api';
import type { GitWriteInput } from './GitWriteDialog';
import { lt } from '../texts';
import { tResult } from '../texts-result';
import { tCtx } from '../texts-context';
import { tRevert } from '../texts-revert';
import {
  createRefreshGate,
  finishRefresh,
  isRefreshableSubview,
  markRefresh,
  REFRESH_ON_FOCUS_MIN_GAP_MS,
  REFRESH_VISIBLE_POLL_INTERVAL_MS,
  tryBeginRefresh,
} from '../refresh-on-focus';
import GitChangeReviewPane from './GitChangeReviewPane';
import { BinaryPreviewPane, isBinaryPreviewablePath } from './BinaryPreviewPane';
import { CodePreviewPane } from './CodePreviewPane';
import { DiffPreviewPane, type DiffFileEntry } from './DiffPreviewPane';
import { GitStatusPane } from './GitStatusPane';
import { WorkspaceFileTreeView, setInspectorChangedFullListDemand } from './WorkspaceFileTreeView';

export type InspectorFeedback = { tone: 'ok' | 'error'; text: string } | null;

function buildLocalMediaUrlForPreview(
  preview: NonNullable<FilesContentProps['filePreview']>,
): string | undefined {
  if (!preview.path.toLowerCase().endsWith('.svg')) return undefined;
  if (preview.binary || typeof preview.content !== 'string' || !preview.content.trim()) return undefined;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(preview.content)}`;
}

function looksBinaryDiff(text: string): boolean {
  if (!text) return false;
  if (text.includes('\u0000')) return true;
  let bad = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 0xfffd) bad += 1;
  }
  return bad > 0 && bad / text.length >= 0.1;
}

function buildUnifiedDiffFromChange(
  path: string,
  before: string,
  after: string,
  seq: number,
): string {
  const lines: string[] = [`--- a/${path}`, `+++ b/${path}`, `@@ step #${seq} @@`];
  if (before) {
    for (const line of before.split(/\r?\n/)) {
      lines.push(`-${line}`);
    }
  }
  if (after) {
    for (const line of after.split(/\r?\n/)) {
      lines.push(`+${line}`);
    }
  }
  return lines.join('\n');
}

function extractDiffEntries(steps: readonly LocalStep[]): DiffFileEntry[] {
  const active = Array.isArray(steps)
    ? steps.filter((step) => step.toolPart?.status !== 'running')
    : [];
  const byPath = new Map<string, DiffFileEntry>();

  for (const step of active) {
    const part = step.toolPart as (LocalStep['toolPart'] & { diff?: unknown; path?: unknown }) | undefined;
    if (part && typeof part.diff === 'string' && part.diff.trim()) {
      const rawPath = (typeof part.change?.path === 'string' && part.change.path.trim())
        || (typeof part.path === 'string' && part.path.trim())
        || (Array.isArray(step.writtenFiles) && typeof step.writtenFiles[0] === 'string' ? step.writtenFiles[0].trim() : '');
      if (rawPath) {
        const binary = looksBinaryDiff(part.diff);
        const existing = byPath.get(rawPath);
        if (existing) {
          byPath.set(rawPath, {
            path: rawPath,
            diff: binary || existing.binary ? '' : [existing.diff, part.diff].filter(Boolean).join('\n'),
            binary: binary || existing.binary,
          });
        } else {
          byPath.set(rawPath, { path: rawPath, diff: binary ? '' : part.diff, binary });
        }
        continue;
      }
    }

    if (hasChange(step)) {
      const change = step.toolPart?.change;
      const path = change?.path?.trim() ?? '';
      if (path) {
        const before = typeof change?.before === 'string' ? change.before : '';
        const after = typeof change?.after === 'string' ? change.after : '';
        const binary = looksBinaryDiff(before) || looksBinaryDiff(after);
        const hunk = binary ? '' : buildUnifiedDiffFromChange(path, before, after, step.seq);
        const existing = byPath.get(path);
        if (existing) {
          byPath.set(path, {
            path,
            diff: binary || existing.binary ? '' : [existing.diff, hunk].filter(Boolean).join('\n'),
            binary: binary || existing.binary,
          });
        } else {
          byPath.set(path, { path, diff: hunk, binary });
        }
      }
    }
  }

  for (const path of changedPathsOf(active)) {
    if (!byPath.has(path)) {
      byPath.set(path, { path, diff: '' });
    }
  }

  return Array.from(byPath.values());
}

export interface FilesContentProps {
  activeSession: LocalSession;
  workspaceFiles: WorkspaceFileEntry[];
  selectedPaths: string[];
  filesError: string | null;
  filesLoading: boolean;
  filePreview: {
    path: string;
    content: string;
    size: number;
    binary?: boolean;
    truncated?: boolean;
    totalChars?: number;
  } | null;
  previewError: string | null;
  onToggleFile: (path: string) => void;
  onPreviewFile: (path: string) => void;
  onRefreshFiles: () => void;
  /** Git 写操作成功后刷新顶栏分支胶囊（由 LocalWorkbench 经 SessionInspector 透传）。 */
  onGitWritten?: () => void;
  /** R20：隐藏文件开关状态与切换回调；缺省 false，旧调用方行为不变。 */
  showHidden?: boolean;
  onToggleShowHidden?: () => void;
  onReveal: (path: string) => void;
  revealReady: boolean;
  fileFilter: 'all' | 'changed';
  onFileFilterChange: (value: 'all' | 'changed') => void;
  exportFeedback: InspectorFeedback;
  revealFeedback: InspectorFeedback;
  onExportMarkdown: () => void;
  injectedFiles: number;
  injectedChars: number;
}

type FilesSubView = 'tree' | 'diff' | 'git';

interface FilesHeaderProps {
  subView: FilesSubView;
  onSubViewChange: (view: FilesSubView) => void;
  diffCount: number;
  gitDirtyCount: number;
  isGitRepo: boolean;
  loading: boolean;
  onRefresh: () => void;
}

function FilesHeader({
  subView,
  onSubViewChange,
  diffCount,
  gitDirtyCount,
  isGitRepo,
  loading,
  onRefresh,
}: FilesHeaderProps): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
      <h3 className="text-ui-xs font-semibold uppercase tracking-wider text-fg-muted">{lt('localWb2.files.title')}</h3>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <div
          className="inline-flex items-center gap-0.5 rounded-md border border-border-subtle bg-sidebar p-0.5"
          role="group"
          aria-label="文件视图切换"
          data-testid="inspector-files-subview"
        >
          <button
            type="button"
            className={cn(
              'inline-flex h-5 min-h-[var(--control-h-xs)] shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-ui-xs font-medium transition-colors cursor-pointer',
              subView === 'tree'
                ? 'bg-card text-fg-primary shadow-2xs'
                : 'text-fg-muted hover:text-fg-primary',
            )}
            aria-pressed={subView === 'tree'}
            data-testid="inspector-files-view-tree"
            onClick={() => onSubViewChange('tree')}
          >
            <FolderTree className="size-3" aria-hidden="true" />
            <span className="whitespace-nowrap">文件树</span>
          </button>
          <button
            type="button"
            className={cn(
              'inline-flex h-5 min-h-[var(--control-h-xs)] shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-ui-xs font-medium transition-colors cursor-pointer',
              subView === 'diff'
                ? 'bg-card text-fg-primary shadow-2xs'
                : 'text-fg-muted hover:text-fg-primary',
            )}
            aria-pressed={subView === 'diff'}
            data-testid="inspector-files-view-diff"
            onClick={() => onSubViewChange('diff')}
          >
            <FileDiff className="size-3" aria-hidden="true" />
            <span className="whitespace-nowrap">Diff</span>
            {diffCount > 0 ? (
              <span className="rounded-full bg-subtle px-1 text-ui-xs font-semibold leading-tight text-fg-secondary tabular-nums">
                {diffCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            className={cn(
              'inline-flex h-5 min-h-[var(--control-h-xs)] shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-ui-xs font-medium transition-colors cursor-pointer',
              subView === 'git'
                ? 'bg-card text-fg-primary shadow-2xs'
                : 'text-fg-muted hover:text-fg-primary',
            )}
            aria-pressed={subView === 'git'}
            data-testid="inspector-files-view-git"
            onClick={() => onSubViewChange('git')}
          >
            <GitBranch className="size-3" aria-hidden="true" />
            <span className="min-w-[18px] whitespace-nowrap">Git</span>
            {isGitRepo && gitDirtyCount > 0 ? (
              <span className="rounded-full bg-subtle px-1 text-ui-xs font-semibold leading-tight text-fg-secondary tabular-nums">
                {gitDirtyCount}
              </span>
            ) : null}
          </button>
        </div>
        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          onClick={onRefresh}
          label={lt('localWb2.files.refresh')}
          title={lt('localWb2.files.refresh')}
        >
          <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
        </IconButton>
      </div>
    </div>
  );
}

interface FilesTreePanelProps {
  sessionId: string;
  visibleFiles: WorkspaceFileEntry[];
  selectedPaths: string[];
  changedPaths: string[];
  gitEntries: WorkspaceGitStatus['entries'] | undefined;
  filePreview: FilesContentProps['filePreview'];
  filterQuery: string;
  onFilterQueryChange: (value: string) => void;
  onToggleFile: (path: string) => void;
  onPreviewFile: (path: string) => void;
  showHidden?: boolean;
  onToggleShowHidden?: () => void;
  onReveal: (path: string) => void;
  revealReady: boolean;
  fileFilter: 'all' | 'changed';
  onFileFilterChange: (value: 'all' | 'changed') => void;
  filesError: string | null;
  filesLoading: boolean;
  onRefreshFiles: () => void;
  previewError: string | null;
  revealFeedback: InspectorFeedback;
  injectedFiles: number;
  injectedChars: number;
}

function FilesTreePanel({
  sessionId,
  visibleFiles,
  selectedPaths,
  changedPaths,
  gitEntries,
  filePreview,
  filterQuery,
  onFilterQueryChange,
  onToggleFile,
  onPreviewFile,
  showHidden = false,
  onToggleShowHidden,
  onReveal,
  revealReady,
  fileFilter,
  onFileFilterChange,
  filesError,
  filesLoading,
  onRefreshFiles,
  previewError,
  revealFeedback,
  injectedFiles,
  injectedChars,
}: FilesTreePanelProps): React.JSX.Element {
  return (
    <>
      <div className="inline-flex items-center gap-0.5 rounded-md border border-border-subtle bg-sidebar p-0.5" role="group" aria-label={tResult('result.files.changed')}>
        <Button
          type="button"
          variant={fileFilter === 'all' ? 'secondary' : 'ghost'}
          size="xs"
          className={cn(fileFilter === 'all' && 'bg-card shadow-2xs')}
          aria-pressed={fileFilter === 'all'}
          onClick={() => onFileFilterChange('all')}
        >
          {tResult('result.files.all')}
        </Button>
        <Button
          type="button"
          variant={fileFilter === 'changed' ? 'secondary' : 'ghost'}
          size="xs"
          className={cn(fileFilter === 'changed' && 'bg-card shadow-2xs')}
          aria-pressed={fileFilter === 'changed'}
          onClick={() => onFileFilterChange('changed')}
        >
          {tResult('result.files.changed')}
        </Button>
      </div>

      {filesError ? (
        <div className="flex items-start justify-between gap-2 rounded-lg bg-danger-soft/40 px-2.5 py-1.5 text-ui-xs text-danger">
          <p className="min-w-0 flex-1 break-words" role="alert" data-testid="file-tree-error">{filesError}</p>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid="file-tree-retry"
            onClick={onRefreshFiles}
          >
            {lt('localWb4.action.retry')}
          </Button>
        </div>
      ) : null}
      {filesLoading ? (
        <p className="text-ui-xs text-fg-muted" role="status" data-testid="file-tree-loading">{lt('localWb2.files.loading')}</p>
      ) : null}
      {!filesError && !filesLoading && visibleFiles.length === 0 ? (
        <p className="py-2 text-ui-xs text-fg-muted">
          {fileFilter === 'changed' ? tResult('result.files.changedEmpty') : lt('localWb2.files.empty')}
        </p>
      ) : null}

      {!filesError && !filesLoading && visibleFiles.length > 0 ? (
        <div className="max-h-64 overflow-hidden rounded-lg border border-border-subtle">
          <WorkspaceFileTreeView
            entries={visibleFiles}
            selectedPaths={selectedPaths}
            changedPaths={changedPaths}
            gitEntries={gitEntries}
            activePreviewPath={filePreview?.path ?? null}
            filterQuery={filterQuery}
            onFilterQueryChange={onFilterQueryChange}
            onToggleSelect={onToggleFile}
            onPreview={(path) => void onPreviewFile(path)}
            onReveal={(path) => void onReveal(path)}
            revealReady={revealReady}
            showHidden={showHidden}
            onToggleHidden={onToggleShowHidden}
          />
        </div>
      ) : null}

      {revealFeedback ? (
        <p className={cn('text-ui-xs', revealFeedback.tone === 'error' ? 'text-danger' : 'text-success')} role={revealFeedback.tone === 'error' ? 'alert' : 'status'}>
          {revealFeedback.text}
        </p>
      ) : null}
      {injectedFiles > 0 || injectedChars > 0 ? (
        <p className="rounded-md border border-border-subtle bg-sidebar/70 px-2.5 py-1.5 text-ui-xs text-fg-muted tabular-nums">
          {tCtx('ctx.files.pending', injectedFiles, injectedChars)}
        </p>
      ) : null}
      {previewError ? (
        <p className="rounded-lg bg-danger-soft/40 px-2.5 py-1.5 text-ui-xs text-danger" role="alert">{previewError}</p>
      ) : null}

      {filePreview ? (
        <div className="max-h-72 overflow-hidden rounded-lg border border-border-subtle">
          {isBinaryPreviewablePath(filePreview.path) ? (
            <BinaryPreviewPane
              path={filePreview.path}
              size={filePreview.size}
              content={filePreview.content}
              mediaUrl={buildLocalMediaUrlForPreview(filePreview)}
              sessionId={sessionId}
              onReveal={() => void onReveal(filePreview.path)}
              revealReady={revealReady}
            />
          ) : (
            <CodePreviewPane
              path={filePreview.path}
              content={filePreview.content}
              size={filePreview.size}
              binary={filePreview.binary}
              truncated={filePreview.truncated}
              totalChars={filePreview.totalChars}
              sessionId={sessionId}
              onReveal={() => void onReveal(filePreview.path)}
              revealReady={revealReady}
            />
          )}
        </div>
      ) : null}
    </>
  );
}

interface FilesGitPanelProps {
  activeSession: LocalSession;
  gitStatus: WorkspaceGitStatus | null;
  gitLoading: boolean;
  gitError: unknown;
  filePreview: FilesContentProps['filePreview'];
  previewError: string | null;
  revealReady: boolean;
  gitReviewPath: string | null;
  gitReviewStaged: boolean;
  onGitReviewPathChange: (path: string | null) => void;
  onGitReviewStagedChange: (staged: boolean) => void;
  onRefreshGit: () => void;
  onPreviewFile: (path: string) => void;
  onReveal: (path: string) => void;
}

function FilesGitPanel({
  activeSession,
  gitStatus,
  gitLoading,
  gitError,
  filePreview,
  previewError,
  revealReady,
  gitReviewPath,
  gitReviewStaged,
  onGitReviewPathChange,
  onGitReviewStagedChange,
  onRefreshGit,
  onPreviewFile,
  onReveal,
}: FilesGitPanelProps): React.JSX.Element {
  // 缺桥（旧 stub / 旧版 preload）时按钮不出现；写失败由弹窗显示可读错误，不白屏。
  const onGitWrite = typeof api.gitWrite === 'function'
    ? (input: GitWriteInput) => api.gitWrite(input)
    : undefined;
  return (
    <>
      <div className="overflow-hidden rounded-lg border border-border-subtle">
        <GitStatusPane
          status={gitStatus}
          loading={gitLoading}
          error={gitError}
          onRetry={onRefreshGit}
          activePreviewPath={filePreview?.path ?? null}
          onRefresh={onRefreshGit}
          onPreviewFile={(path, staged) => {
            onGitReviewPathChange(path);
            onGitReviewStagedChange(staged === true);
            void onPreviewFile(path);
          }}
          sessionId={activeSession.id}
          onGitWrite={onGitWrite}
          onWritten={onRefreshGit}
        />
      </div>
      {gitReviewPath ? (
        <div className="max-h-96 overflow-hidden rounded-lg border border-border-subtle">
          <GitChangeReviewPane
            sessionId={activeSession?.id ?? ''}
            path={gitReviewPath}
            staged={gitReviewStaged}
            onStagedChange={onGitReviewStagedChange}
            onMutated={onRefreshGit}
            onClose={() => {
              onGitReviewPathChange(null);
              onGitReviewStagedChange(false);
            }}
            onOpenFile={(path) => void onPreviewFile(path)}
          />
        </div>
      ) : null}
      {previewError ? (
        <p className="rounded-lg bg-danger-soft/40 px-2.5 py-1.5 text-ui-xs text-danger" role="alert">{previewError}</p>
      ) : null}
      {filePreview ? (
        <div className="max-h-72 overflow-hidden rounded-lg border border-border-subtle">
          {isBinaryPreviewablePath(filePreview.path) ? (
            <BinaryPreviewPane
              path={filePreview.path}
              size={filePreview.size}
              content={filePreview.content}
              mediaUrl={buildLocalMediaUrlForPreview(filePreview)}
              sessionId={activeSession.id}
              onReveal={() => void onReveal(filePreview.path)}
              revealReady={revealReady}
            />
          ) : (
            <CodePreviewPane
              path={filePreview.path}
              content={filePreview.content}
              size={filePreview.size}
              binary={filePreview.binary}
              truncated={filePreview.truncated}
              totalChars={filePreview.totalChars}
              sessionId={activeSession.id}
              onReveal={() => void onReveal(filePreview.path)}
              revealReady={revealReady}
            />
          )}
        </div>
      ) : null}
    </>
  );
}

export function FilesContent({
  activeSession,
  workspaceFiles,
  selectedPaths,
  filesError,
  filesLoading,
  filePreview,
  previewError,
  onToggleFile,
  onPreviewFile,
  onRefreshFiles,
  onGitWritten,
  showHidden = false,
  onToggleShowHidden,
  onReveal,
  revealReady,
  fileFilter,
  onFileFilterChange,
  exportFeedback,
  revealFeedback,
  onExportMarkdown,
  injectedFiles,
  injectedChars,
}: FilesContentProps): React.JSX.Element {
  const [subView, setSubView] = useState<FilesSubView>('tree');
  const [filterQuery, setFilterQuery] = useState('');
  const [gitStatus, setGitStatus] = useState<WorkspaceGitStatus | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitError, setGitError] = useState<unknown>(null);
  const [gitReviewPath, setGitReviewPath] = useState<string | null>(null);
  const [gitReviewStaged, setGitReviewStaged] = useState(false);
  /** H8/I7 自动刷新用：不因事件回调重建而重挂监听，也不阻塞手动刷新。 */
  const subViewRef = useRef(subView);
  subViewRef.current = subView;
  const onRefreshFilesRef = useRef(onRefreshFiles);
  onRefreshFilesRef.current = onRefreshFiles;
  const filesLoadingRef = useRef(filesLoading);
  filesLoadingRef.current = filesLoading;
  const filesErrorRef = useRef(filesError);
  filesErrorRef.current = filesError;
  const gitLoadingRef = useRef(gitLoading);
  gitLoadingRef.current = gitLoading;
  const autoRefreshGateRef = useRef(createRefreshGate(Date.now()));
  /** Git 请求单飞：自动/手动/子视图切换共用，避免旧响应覆盖新状态。 */
  const gitRefreshingRef = useRef(false);
  const gitRequestSeqRef = useRef(0);

  // R31：外层「仅本次改动」筛选在懒加载下也只过滤已加载条目；必须登记全量需求，
  // 才能命中未加载目录里的变更文件。卸载（切走 files tab）时清掉这个来源。
  useEffect(() => {
    if (typeof setInspectorChangedFullListDemand !== 'function') return undefined;
    setInspectorChangedFullListDemand(fileFilter === 'changed');
    return () => setInspectorChangedFullListDemand(false);
  }, [fileFilter]);

  const loadGitStatus = useCallback(() => {
    if (typeof api.getWorkspaceGitStatus !== 'function') {
      setGitError(null);
      setGitLoading(false);
      setGitStatus({ isGitRepo: false, branch: '', dirtyCount: 0, entries: [] });
      return undefined;
    }
    if (gitRefreshingRef.current) return undefined;
    gitRefreshingRef.current = true;
    const requestId = gitRequestSeqRef.current + 1;
    gitRequestSeqRef.current = requestId;
    setGitLoading(true);
    setGitError(null);
    void api.getWorkspaceGitStatus(activeSession.workspaceRoot, activeSession.id)
      .then((next) => {
        if (gitRequestSeqRef.current !== requestId) return;
        setGitStatus(next);
        setGitError(null);
      })
      .catch((error: unknown) => {
        if (gitRequestSeqRef.current !== requestId) return;
        setGitError(error);
      })
      .finally(() => {
        if (gitRequestSeqRef.current !== requestId) return;
        setGitLoading(false);
        gitRefreshingRef.current = false;
      });
    return () => {
      if (gitRequestSeqRef.current !== requestId) return;
      gitRequestSeqRef.current += 1;
      gitRefreshingRef.current = false;
    };
  }, [activeSession.id, activeSession.workspaceRoot]);

  useEffect(() => {
    // 文件树也要用同一份只读 git entries 显示状态字母；diff 子视图不发起请求。
    if (subView === 'diff') return undefined;
    return loadGitStatus();
  }, [subView, loadGitStatus]);

  // H8/I7：切回窗口 / 重新可见时刷新当前子视图，并每 30s 做一次可见轮询。
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const refreshIfVisible = () => {
      const current = subViewRef.current;
      if (!isRefreshableSubview(current, document.visibilityState)) return;
      if (current === 'tree' && (filesLoadingRef.current || filesErrorRef.current)) return;
      if (current === 'git' && (gitLoadingRef.current || gitRefreshingRef.current)) return;
      if (!tryBeginRefresh(autoRefreshGateRef.current, Date.now(), REFRESH_ON_FOCUS_MIN_GAP_MS)) return;
      try {
        if (current === 'git') loadGitStatus();
        else onRefreshFilesRef.current();
      } finally {
        finishRefresh(autoRefreshGateRef.current);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshIfVisible();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshIfVisible();
    }, REFRESH_VISIBLE_POLL_INTERVAL_MS);
    window.addEventListener('focus', refreshIfVisible);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshIfVisible);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [loadGitStatus]);

  const changedPaths = changedPathsOf(activeSession.steps);
  const completionCounts = completionCountsOf(activeSession.steps);
  const changeSteps = activeSession.steps
    .filter(hasChange)
    .map((step) => ({ step, path: step.toolPart?.change?.path ?? '' }));
  const changedSet = new Set(changedPaths);
  const visibleFiles = fileFilter === 'changed'
    ? workspaceFiles.filter((entry) => changedSet.has(entry.path))
    : workspaceFiles;
  const diffEntries = extractDiffEntries(activeSession.steps);

  const handleRefresh = useCallback(() => {
    // 手动刷新始终保留，只推进防抖窗口，避免 auto 事件紧跟着重复一次。
    markRefresh(autoRefreshGateRef.current, Date.now());
    if (subView === 'git') loadGitStatus();
    else onRefreshFiles();
  }, [subView, loadGitStatus, onRefreshFiles]);

  // Git 写操作成功（onWritten）→ 既有 loadGitStatus 刷新 + 顶栏分支胶囊同步。
  const reloadGitStatus = useCallback(() => {
    loadGitStatus();
    onGitWritten?.();
  }, [loadGitStatus, onGitWritten]);

  return (
    <div className="space-y-2.5 text-ui-sm">
      <section className="rounded-lg border border-border-subtle bg-card p-3 space-y-2.5">
        <FilesHeader
          subView={subView}
          onSubViewChange={setSubView}
          diffCount={diffEntries.length}
          gitDirtyCount={gitStatus?.dirtyCount ?? 0}
          isGitRepo={gitStatus?.isGitRepo === true}
          loading={subView === 'git' ? gitLoading : filesLoading}
          onRefresh={handleRefresh}
        />

        {subView === 'tree' ? (
          <FilesTreePanel
            sessionId={activeSession.id}
            visibleFiles={visibleFiles}
            selectedPaths={selectedPaths}
            changedPaths={changedPaths}
            gitEntries={gitStatus?.entries}
            filePreview={filePreview}
            filterQuery={filterQuery}
            onFilterQueryChange={setFilterQuery}
            onToggleFile={onToggleFile}
            onPreviewFile={onPreviewFile}
            showHidden={showHidden}
            onToggleShowHidden={onToggleShowHidden}
            onReveal={onReveal}
            revealReady={revealReady}
            fileFilter={fileFilter}
            onFileFilterChange={onFileFilterChange}
            filesError={filesError}
            filesLoading={filesLoading}
            onRefreshFiles={onRefreshFiles}
            previewError={previewError}
            revealFeedback={revealFeedback}
            injectedFiles={injectedFiles}
            injectedChars={injectedChars}
          />
        ) : subView === 'diff' ? (
          <div className="max-h-96 overflow-hidden rounded-lg border border-border-subtle">
            <DiffPreviewPane
              entries={diffEntries}
              emptyText={tResult('result.files.changedEmpty')}
              sessionId={activeSession.id}
              allowHunkMutations={false}
            />
          </div>
        ) : (
          <FilesGitPanel
            activeSession={activeSession}
            gitStatus={gitStatus}
            gitLoading={gitLoading}
            gitError={gitError}
            filePreview={filePreview}
            previewError={previewError}
            revealReady={revealReady}
            gitReviewPath={gitReviewPath}
            gitReviewStaged={gitReviewStaged}
            onGitReviewPathChange={setGitReviewPath}
            onGitReviewStagedChange={setGitReviewStaged}
            onRefreshGit={reloadGitStatus}
            onPreviewFile={onPreviewFile}
            onReveal={onReveal}
          />
        )}
      </section>

      <section className="rounded-lg border border-border-subtle bg-card p-3 space-y-2" data-testid="inspector-revert-summary">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-ui-xs font-semibold uppercase tracking-wider text-fg-muted">{tRevert('revert.summary.title')}</h3>
          <span className="text-ui-xs text-fg-muted tabular-nums" data-testid="inspector-change-counts">
            {lt('localWb4.inspector.changeCounts', completionCounts.changedFiles, completionCounts.artifacts)}
          </span>
        </div>
        <p className="text-ui-xs text-fg-muted leading-relaxed">{tRevert('ia.revert.summary.readonly')}</p>
        {changedPaths.length === 0 ? (
          <p className="py-1 text-ui-xs text-fg-muted">{tRevert('revert.summary.empty')}</p>
        ) : (
          <ul className="divide-y divide-border-subtle/60" data-testid="inspector-changed-paths">
            {changedPaths.map((path) => {
              const hit = changeSteps.find((entry) => entry.path === path);
              return (
                <li
                  key={path}
                  className="truncate py-1.5 font-mono text-ui-xs text-fg-primary"
                  data-path={path}
                  data-step-seq={hit?.step.seq}
                  title={path}
                >
                  {hit ? tRevert('revert.summary.seq', hit.step.seq, path) : path}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-card p-3">
        <Button
          type="button"
          variant="secondary"
          size="xs"
          data-testid="inspector-export-markdown"
          onClick={onExportMarkdown}
        >
          <Download className="size-3" />
          {tResult('result.md.button')}
        </Button>
        {exportFeedback ? (
          <span
            className={cn('text-ui-xs', exportFeedback.tone === 'error' ? 'text-danger' : 'text-success')}
            role={exportFeedback.tone === 'error' ? 'alert' : 'status'}
            data-testid="inspector-export-feedback"
          >
            {exportFeedback.text}
          </span>
        ) : null}
      </section>
    </div>
  );
}
