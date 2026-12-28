/**
 * 只读 Git 变更审阅面板（自包含；UI 接线由工作台 lead 完成）。
 * 固定契约见 props；不修改 GitStatusPane / SessionInspector / DiffPreviewPane。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileDiff, FolderTree, Info, RefreshCw, X } from 'lucide-react';
import { cn } from '../../ui';
import { isGitDiffPayload, parseGitDiff } from '../git-diff';
import { parseGitDiffHunks } from '../git-hunk-parser';
import { GitHunkActionBar } from './GitHunkActionBar';
import { tGitDiff } from './git-change-review-texts';

export interface GitChangeReviewPaneProps {
  sessionId: string;
  path: string | null;
  staged?: boolean;
  /** 传入即受控：来源切换只回调，由父级更新 staged prop 后再重新取 diff。 */
  onStagedChange?: (staged: boolean) => void;
  /** Hunk 暂存 / 取消暂存 / 回退成功后触发父级刷新 git 状态。 */
  onMutated?: () => void;
  onClose?: () => void;
  onOpenFile?: (path: string) => void;
}

type DiffEnvelope = {
  ok: boolean;
  data?: { path: string; diff: string; truncated?: boolean; totalLines?: number };
  error?: string;
};

type Bridge = (input: { sessionId: string; path: string; staged?: boolean }) => Promise<DiffEnvelope>;

function getDiffBridge(): Bridge | null {
  const g = globalThis as unknown as { electronAPI?: { getWorkspaceGitDiff?: unknown } };
  const fn = g.electronAPI?.getWorkspaceGitDiff;
  return typeof fn === 'function' ? (fn as Bridge) : null;
}

function errorText(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error.trim().slice(0, 240);
  if (error instanceof Error && error.message.trim()) return error.message.trim().slice(0, 240);
  return 'local_agent_failed';
}

export default function GitChangeReviewPane({
  sessionId,
  path,
  staged = false,
  onStagedChange,
  onMutated,
  onClose,
  onOpenFile,
}: GitChangeReviewPaneProps): React.JSX.Element {
  const [envelope, setEnvelope] = useState<DiffEnvelope | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  const controlled = typeof onStagedChange === 'function';
  const [uncontrolledStaged, setUncontrolledStaged] = useState<boolean>(staged);
  const [seenStagedProp, setSeenStagedProp] = useState<boolean>(staged);
  if (seenStagedProp !== staged) {
    // 非受控调用（旧调用方）以最新 staged prop 为默认值；受控路径同样同步基线。
    setSeenStagedProp(staged);
    setUncontrolledStaged(staged);
  }
  const activeStaged = controlled
    ? staged
    : (seenStagedProp === staged ? uncontrolledStaged : staged);
  const requestRef = useRef(0);

  const hasBridge = useMemo(() => getDiffBridge() !== null, []);
  const pathReady = typeof path === 'string' && path.trim().length > 0;
  const ready = sessionId.trim().length > 0 && pathReady;

  useEffect(() => {
    const id = requestRef.current + 1;
    requestRef.current = id;
    setEnvelope(null);
    if (!ready || !hasBridge) {
      setLoading(false);
      return () => { requestRef.current += 1; };
    }
    const bridge = getDiffBridge();
    if (!bridge) {
      setLoading(false);
      setEnvelope({ ok: false, error: 'bridge_unavailable' });
      return () => { requestRef.current += 1; };
    }
    setLoading(true);
    void bridge({ sessionId, path: path as string, staged: activeStaged })
      .then((res) => {
        if (requestRef.current === id) setEnvelope(res);
      })
      .catch((err: unknown) => {
        if (requestRef.current === id) setEnvelope({ ok: false, error: errorText(err) });
      })
      .finally(() => {
        if (requestRef.current === id) setLoading(false);
      });
    return () => { requestRef.current += 1; };
  }, [sessionId, path, activeStaged, nonce, hasBridge, ready]);

  function switchSource(next: boolean): void {
    if (next === activeStaged) return;
    setEnvelope(null);
    if (ready && hasBridge) setLoading(true);
    if (controlled) {
      onStagedChange?.(next);
      return;
    }
    setUncontrolledStaged(next);
  }

  const parsed = useMemo(() => {
    if (!envelope?.ok) return null;
    return parseGitDiff(isGitDiffPayload(envelope.data));
  }, [envelope]);

  const parsedHunks = useMemo(() => {
    if (!envelope?.ok || !path || !envelope.data?.diff) return null;
    return parseGitDiffHunks(path, envelope.data.diff, {
      truncated: envelope.data.truncated === true,
    });
  }, [envelope, path]);

  const locateAvailable = typeof onOpenFile === 'function' && Boolean(path);
  const openAvailable = typeof onOpenFile === 'function' && Boolean(path);

  return (
    <section
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border-subtle bg-panel text-fg-primary"
      data-testid="git-change-review-pane"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border-subtle bg-card px-2.5 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <FileDiff className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="shrink-0 text-ui-sm font-medium text-fg-primary">{tGitDiff('title')}</span>
          <div
            className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border-subtle bg-sidebar p-0.5"
            role="group"
            aria-label={tGitDiff('sourceLabel')}
            data-testid="git-change-review-source"
          >
            <button
              type="button"
              className={cn(
                'inline-flex h-5 min-h-[var(--control-h-xs)] shrink-0 items-center whitespace-nowrap rounded px-1.5 text-ui-xs font-medium transition-colors cursor-pointer',
                !activeStaged
                  ? 'bg-card text-fg-primary shadow-2xs'
                  : 'text-fg-muted hover:text-fg-primary',
              )}
              aria-pressed={!activeStaged}
              data-testid="git-change-review-source-worktree"
              onClick={() => switchSource(false)}
            >
              {tGitDiff('sourceWorktree')}
            </button>
            <button
              type="button"
              className={cn(
                'inline-flex h-5 min-h-[var(--control-h-xs)] shrink-0 items-center whitespace-nowrap rounded px-1.5 text-ui-xs font-medium transition-colors cursor-pointer',
                activeStaged
                  ? 'bg-card text-fg-primary shadow-2xs'
                  : 'text-fg-muted hover:text-fg-primary',
              )}
              aria-pressed={activeStaged}
              data-testid="git-change-review-source-staged"
              onClick={() => switchSource(true)}
            >
              {tGitDiff('sourceStaged')}
            </button>
          </div>
          {activeStaged ? (
            <span
              className="shrink-0 rounded-full border border-border-subtle bg-sidebar px-1.5 py-0.5 text-ui-xs text-fg-muted"
              data-testid="git-change-review-staged"
            >
              {tGitDiff('staged')}
            </span>
          ) : null}
          <span
            className="min-w-0 truncate font-mono text-ui-xs text-fg-muted"
            title={path ?? ''}
            data-testid="git-change-review-path"
          >
            {path || tGitDiff('emptyPath')}
          </span>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="inline-flex h-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] items-center justify-center gap-1 rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer disabled:pointer-events-none disabled:opacity-45"
            title={tGitDiff('refresh')}
            aria-label={tGitDiff('refresh')}
            data-testid="git-change-review-refresh"
            disabled={!ready || !hasBridge}
            onClick={() => setNonce((n) => n + 1)}
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} aria-hidden="true" />
          </button>
          {locateAvailable ? (
            <button
              type="button"
              className="inline-flex h-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] items-center justify-center gap-1 rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
              title={tGitDiff('locate')}
              data-testid="git-change-review-locate"
              onClick={() => onOpenFile?.(path as string)}
            >
              <FolderTree className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
          {openAvailable ? (
            <button
              type="button"
              className="inline-flex h-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] items-center justify-center gap-1 rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
              title={tGitDiff('open')}
              data-testid="git-change-review-open"
              onClick={() => onOpenFile?.(path as string)}
            >
              <FileDiff className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
          {onClose ? (
            <button
              type="button"
              className="inline-flex h-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] items-center justify-center rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
              title={tGitDiff('close')}
              aria-label={tGitDiff('close')}
              data-testid="git-change-review-close"
              onClick={onClose}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>

      {!ready ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-4 py-8 text-center text-ui-xs text-fg-muted">
          {tGitDiff('emptyPath')}
        </div>
      ) : !hasBridge ? (
        <div
          className="flex min-h-0 flex-1 items-center justify-center gap-2 px-4 py-8 text-center text-ui-xs text-fg-muted"
          data-testid="git-change-review-degraded"
        >
          <Info className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          {tGitDiff('bridgeMissing')}
        </div>
      ) : loading ? (
        <div
          key="git-change-review-loading"
          role="status"
          aria-busy="true"
          className="flex min-h-0 flex-1 items-center justify-center gap-2 py-8 text-ui-xs text-fg-muted"
          data-testid="git-change-review-loading"
        >
          <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
          {tGitDiff('loading')}
        </div>
      ) : envelope && !envelope.ok ? (
        <div
          key="git-change-review-error"
          role="alert"
          className="flex min-h-0 flex-1 items-center justify-center gap-2 px-4 py-8 text-center text-ui-xs text-danger"
          data-testid="git-change-review-error"
        >
          <Info className="size-3.5 shrink-0" aria-hidden="true" />
          {tGitDiff('errorPrefix', errorText(envelope.error))}
        </div>
      ) : parsed?.empty ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-4 py-8 text-center text-ui-xs text-fg-muted">
          {tGitDiff('noChanges')}
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-auto bg-panel" data-testid="git-change-review-body">
            <div className="min-w-full w-max py-1 font-mono text-ui-xs leading-relaxed">
              {parsed?.lines.map((line, idx) => {
                const hunk = line.kind === 'hunk'
                  ? parsedHunks?.hunkByHeaderLine.get(idx) ?? null
                  : null;
                if (hunk) {
                  return (
                    <div
                      key={idx}
                      className="flex flex-wrap items-center justify-between gap-2 bg-info-soft px-3 py-0.5 font-medium text-info"
                      data-testid="git-change-review-hunk-header"
                    >
                      <span className="whitespace-pre">{line.text}</span>
                      <GitHunkActionBar
                        sessionId={sessionId}
                        hunk={hunk}
                        source={activeStaged ? 'staged' : 'unstaged'}
                        onMutated={() => {
                          setNonce((n) => n + 1);
                          onMutated?.();
                        }}
                      />
                    </div>
                  );
                }
                return (
                  <div
                    key={idx}
                    className={cn(
                      'px-3 py-0 whitespace-pre',
                      line.kind === 'hunk' && 'bg-info-soft text-info font-medium',
                      line.kind === 'meta' && 'bg-sidebar/60 text-fg-subtle',
                      line.kind === 'add' && 'bg-success-soft text-fg-primary',
                      line.kind === 'del' && 'bg-danger-soft text-fg-primary',
                      line.kind === 'context' && 'text-fg-secondary',
                    )}
                  >
                    {line.text === '' ? '\u00A0' : line.text}
                  </div>
                );
              })}
            </div>
          </div>
          {parsed?.truncated ? (
            <div
              className="flex shrink-0 items-center gap-2 border-t border-border-subtle bg-warning-soft/50 px-2.5 py-1.5 text-ui-xs text-fg-secondary"
              role="note"
              data-testid="git-change-review-truncated"
            >
              <Info className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
              {tGitDiff('truncated', parsed.lines.length, parsed.totalLines)}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
