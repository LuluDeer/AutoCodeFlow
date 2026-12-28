// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1022 > 900、LocalBackgroundJobsDrawer@L484 函数体 660 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * AutoCodeFlow Desktop — Detachable Local Background Jobs Pill & Non-Blocking Drawer.
 *
 * Clean-room renderer UI (inspired by R13 #5) for inspecting and controlling
 * detachable `local.job_*` background processes spawned inside a local session:
 * - `LocalBackgroundJobsPill`: compact floating dock pill (`"2 jobs running"`)
 *   with a GPU-composited pulse indicator (`transform` + `opacity` only).
 * - `LocalBackgroundJobsDrawer`: non-blocking right-docked drawer (no modal
 *   backdrop blocking conversation input) displaying running/completed/failed/
 *   stopped jobs, exit codes, live elapsed timers, cursor-based incremental
 *   output tail viewer, copy-output action, and 2-step inline Stop / Force Kill
 *   confirmation.
 *
 * Design-system compliance:
 * - Tailwind v4 semantic tokens from `globals.css` (AA contrast in light & dark).
 * - Zero AntD imports, zero hardcoded hex colors, explicit property transitions only.
 * - Respects `prefers-reduced-motion` (`motion-reduce:transition-none`,
 *   `motion-reduce:animate-none`).
 * - Self-contained bilingual `zh` / `en` copy via `getRendererLocale()`.
 */

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Folder,
  RefreshCw,
  Square,
  Terminal,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  LocalJobReadOutputResult,
  LocalJobSnapshot,
  LocalJobStatus,
} from '../../../main/local-agent/job-registry';
import { getRendererLocale } from '../../i18n';
import { Badge, Button, cn, shouldDismissOnEscape, type StatusTone } from '../../ui';

export type { LocalJobReadOutputResult, LocalJobSnapshot, LocalJobStatus };

export type LocalBackgroundJobsLocale = 'zh' | 'en';
export type LocalJobsFilter = 'all' | 'running' | 'completed' | 'failed';

/** Maximum characters retained in the renderer output viewport per job. */
export const MAX_RENDERER_OUTPUT_CHARS = 256 * 1024;

export interface LocalJobOutputBufferState {
  text: string;
  cursor: number;
  earliestCursor: number;
  totalBytes: number;
  droppedBeforeCursor: boolean;
  eof: boolean;
}

export interface LocalBackgroundJobsPillProps {
  /** Number of currently running background jobs. */
  runningCount: number;
  /** Optional total jobs (running + completed/failed/stopped) in the session. */
  totalCount?: number;
  /** Whether the associated drawer is currently open. */
  open?: boolean;
  /** ID of the drawer controlled by this pill (for `aria-controls`). */
  drawerId?: string;
  /** Hide pill completely when both `runningCount` and `totalCount` are 0. Defaults to `true`. */
  hideWhenEmpty?: boolean;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: LocalBackgroundJobsLocale;
  /** Triggered when user clicks the pill to toggle/open the drawer. */
  onClick: () => void;
  className?: string;
}

export interface LocalBackgroundJobsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  jobs: readonly LocalJobSnapshot[];
  /** Optional controlled initial selected job ID. */
  initialSelectedJobId?: string | null;
  /** Optional pre-populated outputs keyed by `jobId` (useful for cached/SSR state). */
  initialOutputs?: Readonly<Record<string, string>>;
  /** Cursor-based incremental output reader backed by `LocalJobRegistry.readJobOutput`. */
  onReadOutput?: (
    jobId: string,
    cursor: number,
  ) => Promise<LocalJobReadOutputResult> | LocalJobReadOutputResult;
  /** Terminates a running job's process group (`force: false` = SIGTERM, `force: true` = SIGKILL). */
  onStopJob?: (
    jobId: string,
    options?: { force?: boolean },
  ) => Promise<{ stopped: boolean } | void> | { stopped: boolean } | void;
  /** Optional refresh handler to reload the job list from main process. */
  onRefresh?: () => Promise<void> | void;
  /** Optional clipboard override (defaults to `navigator.clipboard.writeText`). */
  onCopyOutput?: (text: string, job: LocalJobSnapshot) => Promise<void> | void;
  /** Polling interval in ms for incremental tail reads while a job is running. Defaults to 1000ms. */
  pollIntervalMs?: number;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: LocalBackgroundJobsLocale;
  /** Optional drawer DOM id matching `LocalBackgroundJobsPill.drawerId`. */
  id?: string;
  className?: string;
}

// ── Bilingual Copy ───────────────────────────────────────────────────────────

interface LocalJobsCopy {
  title: string;
  subtitle: string;
  drawerAria: string;
  closeAria: string;
  refreshAria: string;
  refreshBtn: string;
  pillRunning: (count: number) => string;
  pillIdleWithHistory: (total: number) => string;
  pillEmpty: string;
  pillAria: (running: number, total: number) => string;
  runningBadge: (count: number) => string;
  totalBadge: (count: number) => string;
  filters: Record<LocalJobsFilter, string>;
  statuses: Record<LocalJobStatus, string>;
  emptyTitle: string;
  emptyHint: string;
  emptyFilteredHint: string;
  cwdLabel: string;
  exitCodeLabel: (code: number) => string;
  signalLabel: (signal: string) => string;
  runningExitLabel: string;
  outputHeader: string;
  outputTruncatedNotice: string;
  outputEmpty: string;
  outputLoading: string;
  outputEof: string;
  copyBtn: string;
  copiedBtn: string;
  copyFailed: string;
  followTailBtn: string;
  followingTailBtn: string;
  stopBtn: string;
  stopConfirmPrompt: string;
  confirmStopBtn: string;
  forceKillBtn: string;
  cancelBtn: string;
  stoppingLabel: string;
  stopSucceeded: (label: string) => string;
  stopFailed: string;
  readFailed: string;
  selectJobPrompt: string;
  pidLabel: (pid: number) => string;
}

const LOCAL_BACKGROUND_JOBS_COPY: Record<LocalBackgroundJobsLocale, LocalJobsCopy> = {
  zh: {
    title: '后台任务',
    subtitle: '独立于对话轮次运行的本地后台进程，退出或关闭时自动回收进程组。',
    drawerAria: '本地后台任务抽屉',
    closeAria: '关闭后台任务抽屉',
    refreshAria: '刷新后台任务列表',
    refreshBtn: '刷新',
    pillRunning: (n) => `${n} 个后台任务运行中`,
    pillIdleWithHistory: (total) => `${total} 个后台任务`,
    pillEmpty: '后台任务',
    pillAria: (running, total) =>
      running > 0
        ? `打开后台任务抽屉，当前 ${running} 个运行中，共 ${total} 个任务`
        : `打开后台任务抽屉，共 ${total} 个任务`,
    runningBadge: (n) => `${n} 运行中`,
    totalBadge: (n) => `共 ${n}`,
    filters: {
      all: '全部',
      running: '运行中',
      completed: '已完成',
      failed: '异常/已停',
    },
    statuses: {
      running: '运行中',
      completed: '已完成',
      failed: '失败',
      stopped: '已停止',
    },
    emptyTitle: '暂无后台任务',
    emptyHint: '当本地代理启动开发服务器、监听脚本或测试套件时，任务会在此实时呈现。',
    emptyFilteredHint: '当前筛选条件下没有匹配的后台任务。',
    cwdLabel: '目录',
    exitCodeLabel: (code) => `退出码 ${code}`,
    signalLabel: (signal) => `信号 ${signal}`,
    runningExitLabel: '运行中',
    outputHeader: '实时输出尾览',
    outputTruncatedNotice: '输出已超过 256 KiB 环形缓冲上限，仅保留最新片段（敏感凭据已自动脱敏）。',
    outputEmpty: '暂无输出内容…',
    outputLoading: '正在拉取增量输出…',
    outputEof: '输出流已结束',
    copyBtn: '复制输出',
    copiedBtn: '已复制',
    copyFailed: '复制输出失败，请手动选中复制。',
    followTailBtn: '跳到底部',
    followingTailBtn: '自动跟随',
    stopBtn: '停止',
    stopConfirmPrompt: '确认终止该任务及其子进程组？',
    confirmStopBtn: '确认停止',
    forceKillBtn: '强制终止',
    cancelBtn: '取消',
    stoppingLabel: '正在停止…',
    stopSucceeded: (label) => `已向「${label}」发送终止信号。`,
    stopFailed: '停止任务失败，请稍后重试。',
    readFailed: '读取增量输出失败。',
    selectJobPrompt: '选择上方任意任务以查看实时输出。',
    pidLabel: (pid) => `PID ${pid}`,
  },
  en: {
    title: 'Background Jobs',
    subtitle: 'Local background processes detached from agent turns; process groups are reaped cleanly on stop or quit.',
    drawerAria: 'Local background jobs drawer',
    closeAria: 'Close background jobs drawer',
    refreshAria: 'Refresh background jobs',
    refreshBtn: 'Refresh',
    pillRunning: (n) => (n === 1 ? '1 job running' : `${n} jobs running`),
    pillIdleWithHistory: (total) => (total === 1 ? '1 job' : `${total} jobs`),
    pillEmpty: 'Background jobs',
    pillAria: (running, total) =>
      running > 0
        ? `Open background jobs drawer, ${running} running of ${total} total`
        : `Open background jobs drawer, ${total} total`,
    runningBadge: (n) => `${n} running`,
    totalBadge: (n) => `${n} total`,
    filters: {
      all: 'All',
      running: 'Running',
      completed: 'Completed',
      failed: 'Failed / Stopped',
    },
    statuses: {
      running: 'Running',
      completed: 'Completed',
      failed: 'Failed',
      stopped: 'Stopped',
    },
    emptyTitle: 'No background jobs yet',
    emptyHint: 'Long-running dev servers, file watchers, or test runners started by local tools appear here.',
    emptyFilteredHint: 'No background jobs match the selected filter.',
    cwdLabel: 'cwd',
    exitCodeLabel: (code) => `exit ${code}`,
    signalLabel: (signal) => signal,
    runningExitLabel: 'live',
    outputHeader: 'Live Output Tail',
    outputTruncatedNotice: 'Output exceeded the 256 KiB ring buffer; showing the newest window (secrets redacted).',
    outputEmpty: 'No output yet…',
    outputLoading: 'Reading incremental output…',
    outputEof: 'End of stream',
    copyBtn: 'Copy output',
    copiedBtn: 'Copied',
    copyFailed: 'Failed to copy output to clipboard.',
    followTailBtn: 'Jump to bottom',
    followingTailBtn: 'Following',
    stopBtn: 'Stop',
    stopConfirmPrompt: 'Terminate this job and its process group?',
    confirmStopBtn: 'Confirm Stop',
    forceKillBtn: 'Force Kill',
    cancelBtn: 'Cancel',
    stoppingLabel: 'Stopping…',
    stopSucceeded: (label) => `Termination signal sent to "${label}".`,
    stopFailed: 'Failed to stop background job.',
    readFailed: 'Failed to read incremental output.',
    selectJobPrompt: 'Select a job above to inspect its live output tail.',
    pidLabel: (pid) => `PID ${pid}`,
  },
};

// ── Pure Formatting & Incremental Merge Helpers ──────────────────────────────

export function formatJobElapsedMs(
  elapsedMs: number,
  locale: LocalBackgroundJobsLocale = 'en',
): string {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? Math.floor(elapsedMs) : 0;
  if (safeMs < 1_000) return locale === 'zh' ? '<1秒' : '<1s';
  const totalSec = Math.floor(safeMs / 1_000);
  const hours = Math.floor(totalSec / 3_600);
  const minutes = Math.floor((totalSec % 3_600) / 60);
  const seconds = totalSec % 60;

  if (hours > 0) {
    return locale === 'zh'
      ? `${hours}时${String(minutes).padStart(2, '0')}分`
      : `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes > 0) {
    return locale === 'zh'
      ? `${minutes}分${String(seconds).padStart(2, '0')}秒`
      : `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return locale === 'zh' ? `${seconds}秒` : `${seconds}s`;
}

export function formatJobByteCount(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return `${safe} B`;
  const kib = safe / 1024;
  if (kib < 1024) return `${kib.toFixed(kib >= 100 ? 0 : 1)} KiB`;
  return `${(kib / 1024).toFixed(1)} MiB`;
}

/**
 * Pure cursor merge helper: appends an incremental `LocalJobReadOutputResult`
 * to existing renderer buffer state while bounding retained characters to
 * `maxChars` and resetting cleanly if the cursor jumped over evicted ring bytes.
 */
export function mergeIncrementalJobOutput(
  prev: LocalJobOutputBufferState | undefined,
  update: LocalJobReadOutputResult,
  maxChars: number = MAX_RENDERER_OUTPUT_CHARS,
): LocalJobOutputBufferState {
  const baseText =
    !prev || update.droppedBeforeCursor || update.fromCursor < prev.cursor
      ? ''
      : prev.text;
  let combined = baseText + update.chunk;
  let dropped = Boolean(prev?.droppedBeforeCursor) || update.droppedBeforeCursor || update.earliestCursor > 0;

  if (combined.length > maxChars) {
    combined = combined.slice(combined.length - maxChars);
    dropped = true;
  }

  return {
    text: combined,
    cursor: update.nextCursor,
    earliestCursor: update.earliestCursor,
    totalBytes: update.totalBytes,
    droppedBeforeCursor: dropped,
    eof: update.eof,
  };
}

export function filterLocalJobs(
  jobs: readonly LocalJobSnapshot[],
  filter: LocalJobsFilter,
): LocalJobSnapshot[] {
  if (filter === 'all') return [...jobs];
  if (filter === 'running') return jobs.filter((j) => j.status === 'running');
  if (filter === 'completed') return jobs.filter((j) => j.status === 'completed');
  return jobs.filter((j) => j.status === 'failed' || j.status === 'stopped');
}

function statusToTone(status: LocalJobStatus): StatusTone {
  switch (status) {
    case 'running':
      return 'info';
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'stopped':
      return 'warning';
  }
}

function formatCommandSummary(job: LocalJobSnapshot): string {
  return job.args.length > 0 ? `${job.command} ${job.args.join(' ')}` : job.command;
}

/**
 * GPU-composited pulse indicator using `transform` + `opacity` exclusively
 * (`animate-ping` with `motion-reduce:animate-none`).
 */
function CompositedPulseDot({
  active,
  tone = 'info',
}: {
  active: boolean;
  tone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
}): React.JSX.Element {
  const dotToneClass: Record<typeof tone, string> = {
    info: 'bg-info',
    success: 'bg-success',
    warning: 'bg-warning',
    danger: 'bg-danger',
    neutral: 'bg-fg-subtle',
  };
  return (
    <span
      data-slot="job-pulse-dot"
      className="relative inline-flex size-2 shrink-0 items-center justify-center"
      aria-hidden="true"
    >
      {active ? (
        <span
          className={cn(
            'absolute inset-0 rounded-full opacity-70 will-change-transform animate-ping motion-reduce:animate-none',
            dotToneClass[tone],
          )}
        />
      ) : null}
      <span className={cn('relative inline-flex size-2 rounded-full', dotToneClass[tone])} />
    </span>
  );
}

// ── Floating Dock Pill ───────────────────────────────────────────────────────

export function LocalBackgroundJobsPill({
  runningCount,
  totalCount,
  open = false,
  drawerId,
  hideWhenEmpty = true,
  locale,
  onClick,
  className,
}: LocalBackgroundJobsPillProps): React.JSX.Element | null {
  const effectiveLocale: LocalBackgroundJobsLocale =
    locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = LOCAL_BACKGROUND_JOBS_COPY[effectiveLocale];

  const safeRunning = Number.isFinite(runningCount) && runningCount > 0 ? Math.trunc(runningCount) : 0;
  const safeTotal =
    typeof totalCount === 'number' && Number.isFinite(totalCount) && totalCount >= safeRunning
      ? Math.trunc(totalCount)
      : safeRunning;

  if (hideWhenEmpty && safeRunning === 0 && safeTotal === 0) {
    return null;
  }

  const label =
    safeRunning > 0
      ? copy.pillRunning(safeRunning)
      : safeTotal > 0
        ? copy.pillIdleWithHistory(safeTotal)
        : copy.pillEmpty;

  return (
    <button
      type="button"
      data-testid="local-bg-jobs-pill"
      data-running-count={safeRunning}
      data-total-count={safeTotal}
      aria-expanded={open}
      aria-controls={drawerId}
      aria-label={copy.pillAria(safeRunning, safeTotal)}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-ui-xs font-medium shadow-md',
        'cursor-pointer select-none tabular-nums',
        'transition-colors duration-fast ease-standard motion-reduce:transition-none',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
        safeRunning > 0
          ? 'border-border-default bg-elevated text-fg-primary hover:border-border-strong hover:bg-subtle'
          : 'border-border-subtle bg-elevated text-fg-secondary hover:border-border-default hover:bg-subtle hover:text-fg-primary',
        open && 'border-border-strong bg-card-selected text-fg-primary',
        className,
      )}
    >
      <CompositedPulseDot active={safeRunning > 0} tone={safeRunning > 0 ? 'info' : 'neutral'} />
      <Terminal className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

// ── Non-Blocking Background Jobs Drawer ──────────────────────────────────────

export function LocalBackgroundJobsDrawer({
  open,
  onOpenChange,
  jobs,
  initialSelectedJobId = null,
  initialOutputs,
  onReadOutput,
  onStopJob,
  onRefresh,
  onCopyOutput,
  pollIntervalMs = 1_000,
  locale,
  id,
  className,
}: LocalBackgroundJobsDrawerProps): React.JSX.Element | null {
  const effectiveLocale: LocalBackgroundJobsLocale =
    locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = LOCAL_BACKGROUND_JOBS_COPY[effectiveLocale];
  const generatedId = useId();
  const drawerId = id ?? `local-bg-jobs-drawer-${generatedId}`;
  const titleId = `${drawerId}-title`;

  const [filter, setFilter] = useState<LocalJobsFilter>('all');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(
    () => initialSelectedJobId ?? jobs[0]?.jobId ?? null,
  );
  const [outputBuffers, setOutputBuffers] = useState<Record<string, LocalJobOutputBufferState>>({});
  const [confirmStopJobId, setConfirmStopJobId] = useState<string | null>(null);
  const [stoppingJobIds, setStoppingJobIds] = useState<Record<string, boolean>>({});
  const [copiedJobId, setCopiedJobId] = useState<string | null>(null);
  const [followTail, setFollowTail] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger'; text: string } | null>(
    null,
  );

  const outputBuffersRef = useRef(outputBuffers);
  outputBuffersRef.current = outputBuffers;
  const outputViewportRef = useRef<HTMLPreElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readingRef = useRef(false);

  const showFeedback = useCallback((tone: 'success' | 'danger', text: string): void => {
    setFeedback({ tone, text });
    if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 4_000);
  }, []);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current);
    },
    [],
  );

  // Close non-blocking drawer on Escape if no inner overlay consumed it.
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!shouldDismissOnEscape(event, true)) return;
      onOpenChange(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onOpenChange]);

  const runningCount = useMemo(
    () => jobs.filter((job) => job.status === 'running').length,
    [jobs],
  );
  const completedCount = useMemo(
    () => jobs.filter((job) => job.status === 'completed').length,
    [jobs],
  );
  const failedOrStoppedCount = useMemo(
    () => jobs.filter((job) => job.status === 'failed' || job.status === 'stopped').length,
    [jobs],
  );

  const filteredJobs = useMemo(() => filterLocalJobs(jobs, filter), [jobs, filter]);

  // Keep selected job valid as jobs arrive or get filtered.
  const selectedJob = useMemo<LocalJobSnapshot | null>(() => {
    if (selectedJobId) {
      const exact = filteredJobs.find((j) => j.jobId === selectedJobId);
      if (exact) return exact;
      const inAll = jobs.find((j) => j.jobId === selectedJobId);
      if (inAll && filter === 'all') return inAll;
    }
    return filteredJobs[0] ?? jobs[0] ?? null;
  }, [filteredJobs, jobs, selectedJobId, filter]);

  // Reset pending inline confirmation if drawer closes or selected job becomes terminal.
  useEffect(() => {
    if (!open) {
      setConfirmStopJobId(null);
      return;
    }
    if (confirmStopJobId) {
      const target = jobs.find((j) => j.jobId === confirmStopJobId);
      if (!target || target.status !== 'running') {
        setConfirmStopJobId(null);
      }
    }
  }, [open, confirmStopJobId, jobs]);

  // Live 1s elapsed timer tick ONLY when drawer is open and at least one job is running.
  useEffect(() => {
    if (!open || runningCount === 0) return undefined;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => clearInterval(timer);
  }, [open, runningCount]);

  // Incremental output tail fetcher for the selected job.
  const pollSelectedOutput = useCallback(
    async (jobId: string): Promise<void> => {
      if (!onReadOutput || readingRef.current) return;
      readingRef.current = true;
      try {
        const currentCursor = outputBuffersRef.current[jobId]?.cursor ?? 0;
        const result = await onReadOutput(jobId, currentCursor);
        setOutputBuffers((prev) => ({
          ...prev,
          [jobId]: mergeIncrementalJobOutput(prev[jobId], result),
        }));
      } catch {
        showFeedback('danger', copy.readFailed);
      } finally {
        readingRef.current = false;
      }
    },
    [onReadOutput, showFeedback, copy.readFailed],
  );

  useEffect(() => {
    if (!open || !selectedJob || !onReadOutput) return undefined;
    const jobId = selectedJob.jobId;
    void pollSelectedOutput(jobId);

    if (selectedJob.status !== 'running') return undefined;
    const effectiveInterval =
      Number.isFinite(pollIntervalMs) && pollIntervalMs >= 200 ? pollIntervalMs : 1_000;
    const timer = setInterval(() => {
      void pollSelectedOutput(jobId);
    }, effectiveInterval);
    return () => clearInterval(timer);
  }, [open, selectedJob?.jobId, selectedJob?.status, onReadOutput, pollIntervalMs, pollSelectedOutput]);

  const activeBuffer = selectedJob ? outputBuffers[selectedJob.jobId] : undefined;
  const activeOutputText =
    activeBuffer?.text ?? (selectedJob ? (initialOutputs?.[selectedJob.jobId] ?? '') : '');
  const activeTruncated =
    Boolean(activeBuffer?.droppedBeforeCursor) || Boolean(selectedJob?.outputTruncated);

  // Auto-scroll output tail to bottom when followTail is enabled.
  useEffect(() => {
    if (!open || !followTail || !outputViewportRef.current) return;
    outputViewportRef.current.scrollTop = outputViewportRef.current.scrollHeight;
  }, [open, followTail, activeOutputText, selectedJob?.jobId]);

  const handleViewportScroll = useCallback((): void => {
    const el = outputViewportRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setFollowTail(distanceFromBottom <= 24);
  }, []);

  const handleJumpToBottom = useCallback((): void => {
    setFollowTail(true);
    if (outputViewportRef.current) {
      outputViewportRef.current.scrollTop = outputViewportRef.current.scrollHeight;
    }
  }, []);

  const handleCopyOutput = useCallback(async (): Promise<void> => {
    if (!selectedJob || !activeOutputText) return;
    try {
      if (onCopyOutput) {
        await onCopyOutput(activeOutputText, selectedJob);
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(activeOutputText);
      } else {
        throw new Error('clipboard unavailable');
      }
      setCopiedJobId(selectedJob.jobId);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedJobId(null);
        copyTimerRef.current = null;
      }, 2_000);
    } catch {
      showFeedback('danger', copy.copyFailed);
    }
  }, [selectedJob, activeOutputText, onCopyOutput, showFeedback, copy.copyFailed]);

  const handleConfirmStop = useCallback(
    async (job: LocalJobSnapshot, force: boolean): Promise<void> => {
      if (!onStopJob || stoppingJobIds[job.jobId]) return;
      setStoppingJobIds((prev) => ({ ...prev, [job.jobId]: true }));
      try {
        await onStopJob(job.jobId, { force });
        setConfirmStopJobId(null);
        showFeedback('success', copy.stopSucceeded(job.label));
      } catch {
        showFeedback('danger', copy.stopFailed);
      } finally {
        setStoppingJobIds((prev) => {
          const next = { ...prev };
          delete next[job.jobId];
          return next;
        });
      }
    },
    [onStopJob, stoppingJobIds, showFeedback, copy],
  );

  const handleRefresh = useCallback(async (): Promise<void> => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }, [onRefresh, refreshing]);

  if (!open) return null;

  const filterCounts: Record<LocalJobsFilter, number> = {
    all: jobs.length,
    running: runningCount,
    completed: completedCount,
    failed: failedOrStoppedCount,
  };

  return (
    <aside
      id={drawerId}
      role="complementary"
      aria-labelledby={titleId}
      data-testid="local-bg-jobs-drawer"
      className={cn(
        'fixed right-3 bottom-3 top-14 z-40 flex w-full max-w-xl flex-col overflow-hidden',
        'rounded-card border border-border-default bg-elevated text-fg-primary shadow-lg',
        'transition-transform duration-slow ease-out motion-reduce:transition-none',
        className,
      )}
    >
      {/* ── Header ── */}
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-subtle bg-header px-4 py-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Terminal className="size-4 shrink-0 text-accent" aria-hidden="true" />
            <h2 id={titleId} className="text-ui-lg font-semibold text-fg-primary">
              {copy.title}
            </h2>
            <Badge
              tone={runningCount > 0 ? 'info' : 'neutral'}
              size="sm"
              data-testid="local-bg-jobs-running-badge"
              className="tabular-nums"
            >
              {copy.runningBadge(runningCount)}
            </Badge>
            <Badge
              tone="neutral"
              size="sm"
              data-testid="local-bg-jobs-total-badge"
              className="tabular-nums"
            >
              {copy.totalBadge(jobs.length)}
            </Badge>
          </div>
          <p className="text-ui-xs text-fg-muted">{copy.subtitle}</p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onRefresh ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={copy.refreshAria}
              data-testid="local-bg-jobs-refresh-btn"
              disabled={refreshing}
              onClick={() => {
                void handleRefresh();
              }}
            >
              <RefreshCw
                className={cn('size-3.5', refreshing && 'animate-spin motion-reduce:animate-none')}
                aria-hidden="true"
              />
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={copy.closeAria}
            data-testid="local-bg-jobs-close-btn"
            onClick={() => onOpenChange(false)}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* ── Filter Bar ── */}
      <div
        className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border-subtle bg-surface px-4 py-2"
        role="tablist"
        aria-label={copy.title}
      >
        {(['all', 'running', 'completed', 'failed'] as const).map((key) => {
          const active = filter === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`local-bg-jobs-filter-${key}`}
              onClick={() => setFilter(key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 text-ui-xs font-medium tabular-nums',
                'cursor-pointer transition-colors duration-fast ease-standard motion-reduce:transition-none',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
                active
                  ? 'border-border-strong bg-card-selected text-fg-primary'
                  : 'border-transparent bg-transparent text-fg-muted hover:bg-subtle hover:text-fg-primary',
              )}
            >
              <span>{copy.filters[key]}</span>
              <span className="text-fg-subtle">{filterCounts[key]}</span>
            </button>
          );
        })}
      </div>

      {/* ── Feedback Banner ── */}
      {feedback ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="local-bg-jobs-feedback"
          className={cn(
            'flex shrink-0 items-center gap-2 border-b border-border-subtle px-4 py-2 text-ui-xs',
            feedback.tone === 'success'
              ? 'bg-success-soft text-success'
              : 'bg-danger-soft text-danger',
          )}
        >
          {feedback.tone === 'success' ? (
            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1">{feedback.text}</span>
        </div>
      ) : null}

      {/* ── Body: Job List + Incremental Output Tail ── */}
      {jobs.length === 0 ? (
        <div
          data-testid="local-bg-jobs-empty"
          className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center"
        >
          <Terminal className="size-7 text-fg-subtle" aria-hidden="true" />
          <p className="text-ui-sm font-medium text-fg-primary">{copy.emptyTitle}</p>
          <p className="max-w-sm text-ui-xs text-fg-muted">{copy.emptyHint}</p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Job Cards List */}
          <div
            data-testid="local-bg-jobs-list"
            className="max-h-56 shrink-0 space-y-1.5 overflow-y-auto border-b border-border-subtle bg-surface p-3"
          >
            {filteredJobs.length === 0 ? (
              <p
                data-testid="local-bg-jobs-filtered-empty"
                className="py-6 text-center text-ui-xs text-fg-muted"
              >
                {copy.emptyFilteredHint}
              </p>
            ) : (
              filteredJobs.map((job) => {
                const isSelected = selectedJob?.jobId === job.jobId;
                const isRunning = job.status === 'running';
                const isConfirming = confirmStopJobId === job.jobId;
                const isStopping = Boolean(stoppingJobIds[job.jobId]);
                const liveElapsedMs = isRunning
                  ? Math.max(job.elapsedMs, nowMs - job.startedAt)
                  : job.elapsedMs;
                const cmdSummary = formatCommandSummary(job);

                return (
                  <div
                    key={job.jobId}
                    data-testid={`local-bg-job-card-${job.jobId}`}
                    data-job-status={job.status}
                    className={cn(
                      'rounded-control border p-2.5 transition-colors duration-fast ease-standard motion-reduce:transition-none',
                      isSelected
                        ? 'border-border-strong bg-card-selected'
                        : 'border-border-subtle bg-card hover:border-border-default hover:bg-subtle/60',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        data-testid={`local-bg-job-select-${job.jobId}`}
                        onClick={() => {
                          setSelectedJobId(job.jobId);
                          setFollowTail(true);
                        }}
                        className="min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded-sm"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isRunning ? (
                            <CompositedPulseDot active tone="info" />
                          ) : job.status === 'completed' ? (
                            <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />
                          ) : job.status === 'failed' ? (
                            <XCircle className="size-3.5 shrink-0 text-danger" aria-hidden="true" />
                          ) : (
                            <Square className="size-3 shrink-0 text-warning" aria-hidden="true" />
                          )}
                          <span
                            className="truncate text-ui-sm font-medium text-fg-primary"
                            title={job.label}
                          >
                            {job.label}
                          </span>
                          <Badge tone={statusToTone(job.status)} size="sm">
                            {copy.statuses[job.status]}
                          </Badge>
                        </div>

                        <p
                          className="mt-1 truncate font-mono text-ui-xs text-fg-secondary"
                          title={cmdSummary}
                        >
                          {cmdSummary}
                        </p>

                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-ui-xs tabular-nums text-fg-muted">
                          <span className="inline-flex items-center gap-1">
                            <Folder className="size-3 shrink-0" aria-hidden="true" />
                            <span className="font-mono">{job.cwdRelative}</span>
                          </span>
                          <span className="inline-flex items-center gap-1" data-testid={`local-bg-job-elapsed-${job.jobId}`}>
                            <Clock className="size-3 shrink-0" aria-hidden="true" />
                            <span>{formatJobElapsedMs(liveElapsedMs, effectiveLocale)}</span>
                          </span>
                          {job.exitCode !== null ? (
                            <span
                              data-testid={`local-bg-job-exit-${job.jobId}`}
                              className={cn(
                                'rounded-sm px-1.5 py-0.5 font-mono',
                                job.exitCode === 0
                                  ? 'bg-success-soft text-success'
                                  : 'bg-danger-soft text-danger',
                              )}
                            >
                              {copy.exitCodeLabel(job.exitCode)}
                            </span>
                          ) : job.signal ? (
                            <span
                              data-testid={`local-bg-job-signal-${job.jobId}`}
                              className="rounded-sm bg-warning-soft px-1.5 py-0.5 font-mono text-warning"
                            >
                              {copy.signalLabel(job.signal)}
                            </span>
                          ) : (
                            <span className="font-mono text-fg-subtle">{copy.runningExitLabel}</span>
                          )}
                          {job.pid !== null ? (
                            <span className="font-mono text-fg-subtle">{copy.pidLabel(job.pid)}</span>
                          ) : null}
                          <span className="text-fg-subtle">
                            {formatJobByteCount(job.outputTotalBytes)}
                          </span>
                        </div>
                      </button>

                      {isRunning && onStopJob && !isConfirming ? (
                        <Button
                          type="button"
                          variant="danger-subtle"
                          size="xs"
                          disabled={isStopping}
                          data-testid={`local-bg-job-stop-${job.jobId}`}
                          onClick={() => setConfirmStopJobId(job.jobId)}
                        >
                          <Square className="size-3" aria-hidden="true" />
                          <span>{isStopping ? copy.stoppingLabel : copy.stopBtn}</span>
                        </Button>
                      ) : null}
                    </div>

                    {/* 2-Step Inline Stop / Force Kill Confirmation */}
                    {isRunning && onStopJob && isConfirming ? (
                      <div
                        data-testid={`local-bg-job-stop-confirm-${job.jobId}`}
                        className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border-default bg-danger-soft px-2.5 py-1.5"
                      >
                        <span className="text-ui-xs font-medium text-danger">
                          {copy.stopConfirmPrompt}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="danger-subtle"
                            size="xs"
                            disabled={isStopping}
                            data-testid={`local-bg-job-confirm-stop-${job.jobId}`}
                            onClick={() => {
                              void handleConfirmStop(job, false);
                            }}
                          >
                            {isStopping ? copy.stoppingLabel : copy.confirmStopBtn}
                          </Button>
                          <Button
                            type="button"
                            variant="danger"
                            size="xs"
                            disabled={isStopping}
                            data-testid={`local-bg-job-force-kill-${job.jobId}`}
                            onClick={() => {
                              void handleConfirmStop(job, true);
                            }}
                          >
                            <Zap className="size-3" aria-hidden="true" />
                            <span>{copy.forceKillBtn}</span>
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={isStopping}
                            data-testid={`local-bg-job-cancel-stop-${job.jobId}`}
                            onClick={() => setConfirmStopJobId(null)}
                          >
                            {copy.cancelBtn}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>

          {/* Selected Job Incremental Output Tail Viewer */}
          {selectedJob ? (
            <section
              aria-label={copy.outputHeader}
              data-testid="local-bg-jobs-output-section"
              className="flex min-h-0 flex-1 flex-col bg-elevated"
            >
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-header px-3.5 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-ui-xs font-semibold text-fg-primary">
                      {copy.outputHeader}
                    </span>
                    <span className="truncate font-mono text-ui-xs text-fg-muted">
                      {selectedJob.label}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-testid="local-bg-jobs-follow-btn"
                    onClick={handleJumpToBottom}
                  >
                    <ArrowDownToLine className="size-3" aria-hidden="true" />
                    <span>{followTail ? copy.followingTailBtn : copy.followTailBtn}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    disabled={!activeOutputText}
                    data-testid="local-bg-jobs-copy-btn"
                    onClick={() => {
                      void handleCopyOutput();
                    }}
                  >
                    {copiedJobId === selectedJob.jobId ? (
                      <>
                        <Check className="size-3 text-success" aria-hidden="true" />
                        <span>{copy.copiedBtn}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="size-3" aria-hidden="true" />
                        <span>{copy.copyBtn}</span>
                      </>
                    )}
                  </Button>
                </div>
              </div>

              {selectedJob.errorMessage ? (
                <div
                  data-testid="local-bg-jobs-error-banner"
                  className="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-danger-soft px-3.5 py-1.5 text-ui-xs text-danger"
                >
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate font-mono">{selectedJob.errorMessage}</span>
                </div>
              ) : null}

              {activeTruncated ? (
                <div
                  data-testid="local-bg-jobs-truncated-banner"
                  className="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-warning-soft px-3.5 py-1.5 text-ui-xs text-warning"
                >
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{copy.outputTruncatedNotice}</span>
                </div>
              ) : null}

              <pre
                ref={outputViewportRef}
                onScroll={handleViewportScroll}
                data-testid="local-bg-jobs-output-pre"
                className={cn(
                  'min-h-0 flex-1 overflow-auto bg-[var(--log-bg)] p-3 font-mono text-xs leading-relaxed text-[var(--log-fg)]',
                  'whitespace-pre-wrap break-words selection:bg-info-soft',
                )}
              >
                {activeOutputText ? activeOutputText : copy.outputEmpty}
              </pre>

              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle bg-surface px-3.5 py-1.5 text-ui-xs tabular-nums text-fg-muted">
                <span>
                  {copy.cwdLabel}: <code className="font-mono">{selectedJob.cwdRelative}</code>
                </span>
                <span>
                  {activeBuffer?.eof || selectedJob.status !== 'running'
                    ? copy.outputEof
                    : copy.runningExitLabel}
                  {' · '}
                  {formatJobByteCount(activeBuffer?.totalBytes ?? selectedJob.outputTotalBytes)}
                </span>
              </div>
            </section>
          ) : (
            <div className="flex flex-1 items-center justify-center p-6 text-ui-xs text-fg-muted">
              {copy.selectJobPrompt}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

export default LocalBackgroundJobsDrawer;
