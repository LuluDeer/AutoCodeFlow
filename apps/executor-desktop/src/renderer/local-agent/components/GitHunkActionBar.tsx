/**
 * Compact per-hunk interactive toolbar for desktop diff viewers (`DiffPreviewPane`
 * and `GitChangeReviewPane`).
 *
 * Capabilities:
 *  - `Stage Hunk` / `Unstage Hunk` / `Revert Hunk` (2-click inline confirmation,
 *    zero blocking `window.confirm`) wired directly to main-process
 *    `window.electronAPI.gitWrite` (`stageHunk` / `unstageHunk` / `revertHunk`).
 *  - `Quote to Agent` attaching a bounded, locally secret-redacted
 *    `filePath:Lstart-Lend` snippet chip to the Agent composer.
 *  - Strict design-system tokens (light & dark AA contrast, zero raw hex,
 *    targeted `transition-colors` only, full `motion-reduce` and keyboard a11y).
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Loader2,
  Minus,
  Plus,
  Quote,
  Undo2,
  X,
} from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { cn } from '../../ui';
import { requestWorkbenchPrefill } from '../../components/shell/desktop-workstation-events';
import {
  GIT_HUNK_PATCH_MAX_BYTES,
  buildHunkQuotePayload,
  isValidGitHunkRelPath,
  utf8ByteLength,
  type GitHunkAction,
  type GitHunkUnpatchableReason,
  type HunkQuoteChipPayload,
  type ParsedGitHunk,
} from '../git-hunk-parser';

export type GitHunkBarLocale = 'zh' | 'en';
export type GitHunkDiffSource = 'unstaged' | 'staged' | 'combined';

export interface GitHunkWriteRequest {
  sessionId: string;
  action: GitHunkAction;
  path: string;
  patch: string;
}

export interface GitHunkWriteSuccessData {
  action: string;
  paths?: string[];
  summary: string;
  auditStepId: string;
  auditOk: boolean;
}

export type GitHunkWriteEnvelope =
  | { ok: true; data: GitHunkWriteSuccessData }
  | { ok: false; error: string; retryable?: true };

export type GitHunkWriteBridge = (input: GitHunkWriteRequest) => Promise<GitHunkWriteEnvelope>;

export interface GitHunkMutatedEvent {
  action: GitHunkAction;
  path: string;
  summary: string;
  auditStepId: string;
  auditOk: boolean;
}

export interface GitHunkActionBarProps {
  /** Session ID used by main-process IPC to resolve trusted workspace root. */
  sessionId?: string;
  /** Parsed single hunk from `parseGitDiffHunks`. */
  hunk: ParsedGitHunk;
  /**
   * Controls which Git write actions are shown:
   * - `'unstaged'` (default): Stage Hunk + Revert Hunk + Quote
   * - `'staged'`: Unstage Hunk + Quote
   * - `'combined'`: Stage Hunk + Unstage Hunk + Revert Hunk + Quote
   */
  source?: GitHunkDiffSource;
  /** Called after `stageHunk` / `unstageHunk` / `revertHunk` succeeds so host panes can refresh. */
  onMutated?: (event: GitHunkMutatedEvent) => void;
  /**
   * Called when user clicks `Quote to Agent` with the structured `filePath:Lstart-Lend`
   * snippet-chip payload. Defaults to `requestWorkbenchPrefill` if omitted.
   */
  onQuoteToAgent?: (payload: HunkQuoteChipPayload) => void;
  /** Optional bridge override for dependency injection / tests; defaults to `window.electronAPI?.gitWrite`. */
  gitWriteBridge?: GitHunkWriteBridge | null;
  /** External write-disable flag (e.g. read-only mode or git writes disabled). */
  writeDisabled?: boolean;
  /** Optional locale override; defaults to `getRendererLocale()`. */
  locale?: GitHunkBarLocale;
  className?: string;
}

export interface HunkSnippetChipProps {
  chipLabel: string;
  title?: string;
  onRemove?: () => void;
  locale?: GitHunkBarLocale;
  className?: string;
}

export interface GitHunkActionBarTexts {
  readonly toolbarAria: (citation: string) => string;
  readonly stageLabel: string;
  readonly stageTitle: string;
  readonly unstageLabel: string;
  readonly unstageTitle: string;
  readonly revertLabel: string;
  readonly revertTitle: string;
  readonly revertConfirmPrompt: string;
  readonly revertConfirmLabel: string;
  readonly revertConfirmAria: (citation: string) => string;
  readonly cancelLabel: string;
  readonly quoteLabel: string;
  readonly quoteTitle: (citation: string) => string;
  readonly quotedFeedback: (citation: string) => string;
  readonly stagedFeedback: string;
  readonly unstagedFeedback: string;
  readonly revertedFeedback: string;
  readonly bridgeUnavailable: string;
  readonly sessionRequired: string;
  readonly writeDisabledTitle: string;
  readonly removeChipAria: (chipLabel: string) => string;
  readonly reasons: Readonly<Record<GitHunkUnpatchableReason, string>>;
}

export const GIT_HUNK_ACTION_BAR_TEXTS: Readonly<
  Record<GitHunkBarLocale, GitHunkActionBarTexts>
> = {
  zh: {
    toolbarAria: (citation: string) => `代码块操作：${citation}`,
    stageLabel: '暂存',
    stageTitle: '暂存当前代码块（Stage Hunk）',
    unstageLabel: '取消暂存',
    unstageTitle: '取消暂存当前代码块（Unstage Hunk）',
    revertLabel: '撤销',
    revertTitle: '撤销当前代码块改动（需二次确认）',
    revertConfirmPrompt: '确认撤销此代码块？',
    revertConfirmLabel: '确认撤销',
    revertConfirmAria: (citation: string) => `确认撤销代码块 ${citation}`,
    cancelLabel: '取消',
    quoteLabel: '引用给 Agent',
    quoteTitle: (citation: string) => `附加 ${citation} 代码片段标签到 Agent 对话框`,
    quotedFeedback: (citation: string) => `已附加 ${citation}`,
    stagedFeedback: '已暂存代码块',
    unstagedFeedback: '已取消暂存',
    revertedFeedback: '已撤销代码块',
    bridgeUnavailable: '当前环境未挂载 Git 写入桥',
    sessionRequired: '缺少活动会话，无法执行 Git 操作',
    writeDisabledTitle: 'Git 写操作当前不可用',
    removeChipAria: (chipLabel: string) => `移除引用片段 ${chipLabel}`,
    reasons: {
      invalid_path: '文件路径非法或与补丁头不匹配',
      binary_diff: '二进制文件不支持按代码块操作',
      new_or_deleted_file: '新增或删除文件请使用整文件暂存/取消暂存',
      rename_or_mode_change: '重命名或权限/符号链接变更不支持按代码块操作',
      truncated_diff: '差异内容已被截断，无法安全构建代码块补丁',
      malformed_hunk: '代码块行计数不完整，已拒绝构建补丁',
      no_changes: '该代码块不包含增删改动',
      patch_too_large: '单个代码块补丁超过 64 KB 安全上限',
      null_byte: '差异包含非法控制字节，已拒绝操作',
    },
  },
  en: {
    toolbarAria: (citation: string) => `Diff hunk actions for ${citation}`,
    stageLabel: 'Stage Hunk',
    stageTitle: 'Stage this diff hunk',
    unstageLabel: 'Unstage Hunk',
    unstageTitle: 'Unstage this diff hunk',
    revertLabel: 'Revert Hunk',
    revertTitle: 'Revert this diff hunk (requires inline confirmation)',
    revertConfirmPrompt: 'Revert hunk?',
    revertConfirmLabel: 'Confirm Revert',
    revertConfirmAria: (citation: string) => `Confirm reverting diff hunk ${citation}`,
    cancelLabel: 'Cancel',
    quoteLabel: 'Quote to Agent',
    quoteTitle: (citation: string) => `Attach ${citation} snippet chip to Agent composer`,
    quotedFeedback: (citation: string) => `Attached ${citation}`,
    stagedFeedback: 'Hunk staged',
    unstagedFeedback: 'Hunk unstaged',
    revertedFeedback: 'Hunk reverted',
    bridgeUnavailable: 'Git write bridge is unavailable',
    sessionRequired: 'Active session is required for Git actions',
    writeDisabledTitle: 'Git write actions are disabled',
    removeChipAria: (chipLabel: string) => `Remove snippet chip ${chipLabel}`,
    reasons: {
      invalid_path: 'File path is invalid or does not match diff headers',
      binary_diff: 'Binary files do not support per-hunk actions',
      new_or_deleted_file: 'Use file-level stage/unstage for added or deleted files',
      rename_or_mode_change: 'Renames and mode/symlink changes do not support hunk patching',
      truncated_diff: 'Diff was truncated; cannot build a safe hunk patch',
      malformed_hunk: 'Hunk line counts are incomplete; patch rejected',
      no_changes: 'Hunk contains no added or removed lines',
      patch_too_large: 'Single hunk patch exceeds the 64 KB safety limit',
      null_byte: 'Diff contains an illegal NUL byte',
    },
  },
};

type FeedbackState =
  | { kind: 'success'; text: string }
  | { kind: 'quoted'; chipLabel: string }
  | { kind: 'error'; text: string };

/** Reads `window.electronAPI.gitWrite` defensively without relying on global assumptions. */
export function resolveGitWriteBridge(
  override?: GitHunkWriteBridge | null,
): GitHunkWriteBridge | null {
  if (override !== undefined) {
    return typeof override === 'function' ? override : null;
  }
  const g = globalThis as unknown as {
    electronAPI?: { gitWrite?: unknown };
  };
  const fn = g.electronAPI?.gitWrite;
  return typeof fn === 'function' ? (fn as GitHunkWriteBridge) : null;
}

function safeErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error.trim().slice(0, 240);
  if (error instanceof Error && error.message.trim()) return error.message.trim().slice(0, 240);
  return fallback;
}

/**
 * Pure IPC executor for `stageHunk` / `unstageHunk` / `revertHunk`.
 * Strictly enforces payload shape `{ sessionId, action, path, patch }` (never sends `workspaceRoot`),
 * valid POSIX relative path, `patchable === true`, and UTF-8 size <= 64 KB before touching IPC.
 */
export async function executeGitHunkAction(params: {
  sessionId: string;
  action: GitHunkAction;
  hunk: ParsedGitHunk;
  bridge: GitHunkWriteBridge | null;
  locale?: GitHunkBarLocale;
}): Promise<
  | { ok: true; data: GitHunkMutatedEvent }
  | { ok: false; error: string }
> {
  const copy = GIT_HUNK_ACTION_BAR_TEXTS[params.locale ?? 'zh'];
  const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
  if (!sessionId) {
    return { ok: false, error: copy.sessionRequired };
  }
  if (!params.bridge) {
    return { ok: false, error: copy.bridgeUnavailable };
  }
  const { hunk, action } = params;
  if (!hunk.patchable || typeof hunk.patch !== 'string' || !hunk.patch) {
    const reason = hunk.unpatchableReason ?? 'malformed_hunk';
    return { ok: false, error: copy.reasons[reason] };
  }
  if (!isValidGitHunkRelPath(hunk.path)) {
    return { ok: false, error: copy.reasons.invalid_path };
  }
  if (utf8ByteLength(hunk.patch) > GIT_HUNK_PATCH_MAX_BYTES) {
    return { ok: false, error: copy.reasons.patch_too_large };
  }

  // Strictly send only the 4 whitelisted fields accepted by main-process `parseGitWriteRequest`.
  const payload: GitHunkWriteRequest = {
    sessionId,
    action,
    path: hunk.path,
    patch: hunk.patch,
  };

  try {
    const response = await params.bridge(payload);
    if (!response || typeof response !== 'object' || response.ok !== true) {
      const errText = response && typeof response === 'object' && 'error' in response
        ? safeErrorMessage(response.error, copy.bridgeUnavailable)
        : copy.bridgeUnavailable;
      return { ok: false, error: errText };
    }
    const data = response.data;
    return {
      ok: true,
      data: {
        action,
        path: hunk.path,
        summary: typeof data?.summary === 'string' ? data.summary : '',
        auditStepId: typeof data?.auditStepId === 'string' ? data.auditStepId : '',
        auditOk: data?.auditOk === true,
      },
    };
  } catch (error: unknown) {
    return { ok: false, error: safeErrorMessage(error, copy.bridgeUnavailable) };
  }
}

/**
 * Reusable compact `filePath:Lstart-Lend` snippet chip primitive for composer / feedback badges.
 */
export function HunkSnippetChip({
  chipLabel,
  title,
  onRemove,
  locale,
  className,
}: HunkSnippetChipProps): React.JSX.Element {
  const resolvedLocale: GitHunkBarLocale = locale ?? getRendererLocale();
  const copy = GIT_HUNK_ACTION_BAR_TEXTS[resolvedLocale];

  return (
    <span
      data-testid="git-hunk-snippet-chip"
      data-citation={chipLabel}
      title={title ?? chipLabel}
      className={cn(
        'inline-flex max-w-60 items-center gap-1 rounded-pill border border-border-default bg-elevated px-2 py-0.5 font-mono text-ui-xs text-fg-primary shadow-2xs',
        className,
      )}
    >
      <Quote className="size-3 shrink-0 text-info" aria-hidden="true" />
      <span className="min-w-0 truncate">{chipLabel}</span>
      {onRemove ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          aria-label={copy.removeChipAria(chipLabel)}
          data-testid="git-hunk-snippet-chip-remove"
          className="inline-flex size-4 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] shrink-0 items-center justify-center rounded-pill text-fg-muted transition-colors duration-fast ease-standard motion-reduce:transition-none hover:bg-subtle hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      ) : null}
    </span>
  );
}

const COMPACT_BTN_BASE = [
  'inline-flex h-5 min-h-[var(--control-h-xs)] shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-1.5 font-sans text-ui-xs font-medium leading-none',
  'transition-colors duration-fast ease-standard motion-reduce:transition-none select-none cursor-pointer',
  'disabled:pointer-events-none disabled:opacity-45',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-panel',
].join(' ');

export function GitHunkActionBar({
  sessionId = '',
  hunk,
  source = 'unstaged',
  onMutated,
  onQuoteToAgent,
  gitWriteBridge,
  writeDisabled = false,
  locale,
  className,
}: GitHunkActionBarProps): React.JSX.Element {
  const resolvedLocale: GitHunkBarLocale = locale ?? getRendererLocale();
  const copy = GIT_HUNK_ACTION_BAR_TEXTS[resolvedLocale];

  const [busyAction, setBusyAction] = useState<GitHunkAction | null>(null);
  const [confirmingRevert, setConfirmingRevert] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hunkSignature = `${hunk.path}\u0000${hunk.header}\u0000${hunk.patchBytes}`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (feedbackTimerRef.current !== null) {
        clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
    };
  }, []);

  // Reset inline revert confirmation whenever the underlying hunk changes.
  useEffect(() => {
    setConfirmingRevert(false);
  }, [hunkSignature]);

  const bridge = resolveGitWriteBridge(gitWriteBridge);
  const hasSession = typeof sessionId === 'string' && sessionId.trim().length > 0;
  const writeBlockReason = writeDisabled
    ? copy.writeDisabledTitle
    : !hasSession
      ? copy.sessionRequired
      : !bridge
        ? copy.bridgeUnavailable
        : !hunk.patchable
          ? copy.reasons[hunk.unpatchableReason ?? 'malformed_hunk']
          : null;
  const canWrite = writeBlockReason === null && busyAction === null;

  const showStage = source === 'unstaged' || source === 'combined';
  const showUnstage = source === 'staged' || source === 'combined';
  const showRevert = source === 'unstaged' || source === 'combined';

  function scheduleClearFeedback(): void {
    if (feedbackTimerRef.current !== null) {
      clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = setTimeout(() => {
      feedbackTimerRef.current = null;
      if (mountedRef.current) setFeedback(null);
    }, 2600);
  }

  async function runWriteAction(action: GitHunkAction): Promise<void> {
    if (inFlightRef.current || !canWrite) return;
    inFlightRef.current = true;
    setBusyAction(action);
    setConfirmingRevert(false);
    setFeedback(null);

    try {
      const result = await executeGitHunkAction({
        sessionId,
        action,
        hunk,
        bridge,
        locale: resolvedLocale,
      });
      if (!mountedRef.current) return;
      if (!result.ok) {
        setFeedback({ kind: 'error', text: result.error });
        return;
      }
      const successText = action === 'stageHunk'
        ? copy.stagedFeedback
        : action === 'unstageHunk'
          ? copy.unstagedFeedback
          : copy.revertedFeedback;
      setFeedback({ kind: 'success', text: successText });
      scheduleClearFeedback();
      onMutated?.(result.data);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setBusyAction(null);
    }
  }

  function handleQuote(event: React.MouseEvent<HTMLButtonElement>): void {
    event.stopPropagation();
    const payload = buildHunkQuotePayload(hunk, { locale: resolvedLocale });
    if (typeof onQuoteToAgent === 'function') {
      onQuoteToAgent(payload);
    } else {
      requestWorkbenchPrefill({
        prompt: payload.promptText,
        source: 'git-hunk',
      });
    }
    setFeedback({ kind: 'quoted', chipLabel: payload.chipLabel });
    scheduleClearFeedback();
  }

  function handleToolbarKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' && confirmingRevert) {
      event.stopPropagation();
      setConfirmingRevert(false);
    }
  }

  return (
    <div
      role="toolbar"
      aria-label={copy.toolbarAria(hunk.citation)}
      aria-busy={busyAction !== null}
      data-testid="git-hunk-action-bar"
      data-hunk-index={hunk.index}
      data-citation={hunk.citation}
      data-patchable={String(hunk.patchable)}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={handleToolbarKeyDown}
      className={cn(
        'inline-flex flex-wrap items-center gap-1',
        className,
      )}
    >
      {showStage ? (
        <button
          type="button"
          disabled={!canWrite}
          title={writeBlockReason ?? copy.stageTitle}
          aria-label={copy.stageTitle}
          data-testid="git-hunk-stage-btn"
          onClick={(event) => {
            event.stopPropagation();
            void runWriteAction('stageHunk');
          }}
          className={cn(
            COMPACT_BTN_BASE,
            'border border-border-subtle bg-elevated text-success hover:border-border-default hover:bg-success-soft',
          )}
        >
          {busyAction === 'stageHunk' ? (
            <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Plus className="size-3" aria-hidden="true" />
          )}
          <span>{copy.stageLabel}</span>
        </button>
      ) : null}

      {showUnstage ? (
        <button
          type="button"
          disabled={!canWrite}
          title={writeBlockReason ?? copy.unstageTitle}
          aria-label={copy.unstageTitle}
          data-testid="git-hunk-unstage-btn"
          onClick={(event) => {
            event.stopPropagation();
            void runWriteAction('unstageHunk');
          }}
          className={cn(
            COMPACT_BTN_BASE,
            'border border-border-subtle bg-elevated text-fg-primary hover:border-border-default hover:bg-subtle',
          )}
        >
          {busyAction === 'unstageHunk' ? (
            <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Minus className="size-3" aria-hidden="true" />
          )}
          <span>{copy.unstageLabel}</span>
        </button>
      ) : null}

      {showRevert ? (
        confirmingRevert ? (
          <span
            role="group"
            aria-label={copy.revertConfirmPrompt}
            data-testid="git-hunk-revert-confirm-group"
            className="inline-flex items-center gap-1 rounded-sm border border-danger/30 bg-danger-soft px-1 py-0.5"
          >
            <button
              type="button"
              disabled={!canWrite}
              aria-label={copy.revertConfirmAria(hunk.citation)}
              data-testid="git-hunk-revert-confirm-btn"
              onClick={(event) => {
                event.stopPropagation();
                void runWriteAction('revertHunk');
              }}
              className={cn(
                COMPACT_BTN_BASE,
                'h-4 bg-danger px-1.5 text-on-danger hover:opacity-90',
              )}
            >
              {busyAction === 'revertHunk' ? (
                <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Undo2 className="size-3" aria-hidden="true" />
              )}
              <span>{copy.revertConfirmLabel}</span>
            </button>
            <button
              type="button"
              data-testid="git-hunk-revert-cancel-btn"
              onClick={(event) => {
                event.stopPropagation();
                setConfirmingRevert(false);
              }}
              className={cn(
                COMPACT_BTN_BASE,
                'h-4 bg-elevated px-1.5 text-fg-secondary hover:bg-subtle hover:text-fg-primary',
              )}
            >
              <span>{copy.cancelLabel}</span>
            </button>
          </span>
        ) : (
          <button
            type="button"
            disabled={!canWrite}
            title={writeBlockReason ?? copy.revertTitle}
            aria-label={copy.revertTitle}
            data-testid="git-hunk-revert-btn"
            onClick={(event) => {
              event.stopPropagation();
              setFeedback(null);
              setConfirmingRevert(true);
            }}
            className={cn(
              COMPACT_BTN_BASE,
              'border border-border-subtle bg-elevated text-danger hover:border-danger/40 hover:bg-danger-soft',
            )}
          >
            {busyAction === 'revertHunk' ? (
              <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <Undo2 className="size-3" aria-hidden="true" />
            )}
            <span>{copy.revertLabel}</span>
          </button>
        )
      ) : null}

      <button
        type="button"
        title={copy.quoteTitle(hunk.citation)}
        aria-label={copy.quoteTitle(hunk.citation)}
        data-testid="git-hunk-quote-btn"
        onClick={handleQuote}
        className={cn(
          COMPACT_BTN_BASE,
          'border border-border-subtle bg-elevated text-fg-secondary hover:border-border-default hover:bg-subtle hover:text-fg-primary',
        )}
      >
        <Quote className="size-3 text-info" aria-hidden="true" />
        <span>{copy.quoteLabel}</span>
      </button>

      {feedback?.kind === 'quoted' ? (
        <span
          role="status"
          aria-live="polite"
          data-testid="git-hunk-quoted-chip"
          data-citation={feedback.chipLabel}
          className="inline-flex max-w-48 items-center gap-1 rounded-pill border border-border-subtle bg-success-soft px-1.5 py-0.5 font-mono text-ui-xs font-medium text-success"
          title={copy.quotedFeedback(feedback.chipLabel)}
        >
          <Check className="size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">{feedback.chipLabel}</span>
        </span>
      ) : feedback?.kind === 'success' ? (
        <span
          role="status"
          aria-live="polite"
          data-testid="git-hunk-status"
          className="inline-flex items-center gap-1 rounded-pill bg-success-soft px-1.5 py-0.5 font-sans text-ui-xs font-medium text-success"
        >
          <Check className="size-3 shrink-0" aria-hidden="true" />
          <span>{feedback.text}</span>
        </span>
      ) : feedback?.kind === 'error' ? (
        <span
          role="alert"
          data-testid="git-hunk-error"
          title={feedback.text}
          className="inline-flex max-w-56 items-center gap-1 truncate rounded-sm bg-danger-soft px-1.5 py-0.5 font-sans text-ui-xs text-danger"
        >
          <span className="min-w-0 truncate">{feedback.text}</span>
        </span>
      ) : null}
    </div>
  );
}

export default GitHunkActionBar;
