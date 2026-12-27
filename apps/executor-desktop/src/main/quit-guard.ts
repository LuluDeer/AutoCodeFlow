/**
 * R9 #8: Active-Runtime Quit Confirmation Coordinator.
 *
 * Design discipline:
 *  - Pure injectable coordinator with zero top-level Electron imports so bare-Node selftests
 *    can exercise every state transition deterministically.
 *  - Intercepts `before-quit` ONLY when active runtime work exists (running executions, live
 *    agent streams, pending local workspace writes/tasks, or active file triggers).
 *  - Coalesces concurrent `before-quit` events while a confirmation dialog is already open so
 *    multiple Cmd+Q / menu clicks never stack duplicate native dialogs.
 *  - Supports three user decisions:
 *      - `'cancel'`: stay alive (and cancel graceful drain if previously armed).
 *      - `'quit_now'`: mark confirmed and invoke `onForceQuit()` immediately.
 *      - `'wait_and_quit'`: arm graceful drain mode (`isDraining() === true`) so `notifyWorkDrained()`
 *        automatically invokes `onForceQuit()` once all active work reaches 0 (also re-checks
 *        immediately after dialog resolution in case work already finished while prompting).
 *  - Fail-safe: unexpected errors from `getActiveWork()` never trap the user in an unquittable
 *    app, and unexpected errors from `confirmQuit()` default safely to `'cancel'`.
 */

export type QuitGuardLocale = 'zh' | 'en';

export type QuitGuardDecision = 'cancel' | 'quit_now' | 'wait_and_quit';

/** Structural subset of Electron's `before-quit` event. */
export interface QuitGuardEvent {
  preventDefault(): void;
}

export interface ActiveWorkSnapshot {
  /** Currently running executor jobs/tasks. */
  runningExecutions: number;
  /** Live agent / digital-employee SSE or local model streams. */
  activeStreams: number;
  /** Pending local workspace writes, sync operations, or queued tasks. */
  pendingTasks: number;
  /** Optional count of active file-watcher / folder-sync triggers currently executing. */
  activeFileTriggers?: number;
  /** Optional short descriptions of active items for user visibility. */
  details?: string[];
}

export interface NormalizedActiveWork {
  runningExecutions: number;
  activeStreams: number;
  pendingTasks: number;
  activeFileTriggers: number;
  totalActive: number;
  details: string[];
}

export interface QuitGuardLocalizedCopy {
  title: string;
  message: string;
  detail: string;
  items: string[];
  buttons: {
    cancel: string;
    waitAndQuit: string;
    quitNow: string;
  };
}

export interface QuitGuardSummary {
  work: NormalizedActiveWork;
  locale: QuitGuardLocale;
  title: string;
  message: string;
  detail: string;
  items: string[];
  buttons: {
    cancel: string;
    waitAndQuit: string;
    quitNow: string;
  };
  bilingual: Record<QuitGuardLocale, QuitGuardLocalizedCopy>;
  draining: boolean;
}

export interface QuitGuardLogger {
  info?(message: string): void;
  warn?(message: string): void;
}

export interface QuitGuardOptions {
  /** Reads the current active runtime workload snapshot. */
  getActiveWork: () => ActiveWorkSnapshot;
  /** Displays confirmation UI (e.g. Electron dialog) and resolves with user choice. */
  confirmQuit: (summary: QuitGuardSummary) => QuitGuardDecision | Promise<QuitGuardDecision>;
  /** Invoked at most once when quit is confirmed or graceful drain completes (e.g. `app.quit()`). */
  onForceQuit: () => void;
  /** Optional UI locale resolver (defaults to `'zh'`). */
  getLocale?: () => QuitGuardLocale;
  /** Optional hook notified whenever graceful drain mode toggles. */
  onDrainStateChanged?: (draining: boolean) => void;
  /** Optional logger. */
  log?: QuitGuardLogger;
}

export type QuitGuardHandleReason =
  | 'confirmed'
  | 'idle'
  | 'probe_failed'
  | 'prompting'
  | 'draining_prompting'
  | 'coalesced';

export interface QuitGuardHandleResult {
  /** `true` when quit is allowed immediately; `false` when `event.preventDefault()` was called. */
  allowed: boolean;
  /** Reason code describing how `handleBeforeQuit` handled the event. */
  reason: QuitGuardHandleReason;
  /** Present when a confirmation prompt is open or coalesced; settles to the resolved decision. */
  decisionPromise?: Promise<QuitGuardDecision>;
}

export interface QuitGuard {
  /** Synchronous entry point for Electron `app.on('before-quit', ...)`. */
  handleBeforeQuit(event: QuitGuardEvent): QuitGuardHandleResult;
  /**
   * Call whenever active work counts decrease/complete. When graceful drain mode is armed and
   * active work reaches 0, automatically marks confirmed and invokes `onForceQuit()`.
   * Returns `true` iff this call triggered the deferred quit.
   */
  notifyWorkDrained(): boolean;
  /** Whether graceful drain mode (`wait_and_quit`) is currently armed. */
  isDraining(): boolean;
  /** Whether quit has already been confirmed/bypassed. */
  isConfirmed(): boolean;
  /** Whether a confirmation dialog is currently open. */
  isPromptOpen(): boolean;
  /** Cancels graceful drain mode if currently armed; returns `true` if drain mode was active. */
  cancelDrain(): boolean;
  /** Programmatically marks quit as confirmed (e.g. for fatal crash exit or auto-updater install). */
  markConfirmed(): void;
}

const MAX_DETAIL_ITEMS = 5;
const MAX_DETAIL_CHARS = 120;

function normalizeCount(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.floor(raw);
}

function sanitizeDetailLine(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += raw[i];
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      cleaned += ' ';
    }
  }
  const collapsed = cleaned.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length > MAX_DETAIL_CHARS
    ? `${collapsed.slice(0, MAX_DETAIL_CHARS - 1)}…`
    : collapsed;
}

export function normalizeActiveWork(
  raw: Partial<ActiveWorkSnapshot> | null | undefined,
): NormalizedActiveWork {
  const runningExecutions = normalizeCount(raw?.runningExecutions);
  const activeStreams = normalizeCount(raw?.activeStreams);
  const pendingTasks = normalizeCount(raw?.pendingTasks);
  const activeFileTriggers = normalizeCount(raw?.activeFileTriggers);

  const details: string[] = [];
  if (Array.isArray(raw?.details)) {
    for (const item of raw.details) {
      const sanitized = sanitizeDetailLine(item);
      if (sanitized) {
        details.push(sanitized);
        if (details.length >= MAX_DETAIL_ITEMS) break;
      }
    }
  }

  return {
    runningExecutions,
    activeStreams,
    pendingTasks,
    activeFileTriggers,
    totalActive: runningExecutions + activeStreams + pendingTasks + activeFileTriggers,
    details,
  };
}

export function hasActiveWork(work: NormalizedActiveWork): boolean {
  return work.totalActive > 0;
}

function plural(count: number, singular: string, pluralWord: string): string {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

function buildLocalizedCopy(
  locale: QuitGuardLocale,
  work: NormalizedActiveWork,
  draining: boolean,
): QuitGuardLocalizedCopy {
  if (locale === 'en') {
    const items: string[] = [];
    if (work.runningExecutions > 0) {
      items.push(plural(work.runningExecutions, 'running execution', 'running executions'));
    }
    if (work.activeStreams > 0) {
      items.push(plural(work.activeStreams, 'active agent stream', 'active agent streams'));
    }
    if (work.pendingTasks > 0) {
      items.push(
        plural(
          work.pendingTasks,
          'pending local workspace write / task',
          'pending local workspace writes / tasks',
        ),
      );
    }
    if (work.activeFileTriggers > 0) {
      items.push(plural(work.activeFileTriggers, 'active file trigger', 'active file triggers'));
    }
    for (const detail of work.details) {
      items.push(detail);
    }

    const bulletList = items.map((line) => `• ${line}`).join('\n');
    const guidance = draining
      ? 'AutoCodeFlow is already waiting for active work to finish before quitting. You can keep waiting, quit immediately, or cancel the pending exit.'
      : 'Quitting now may interrupt running tasks and lose unsaved progress. Choose "Wait and Quit" to exit automatically once active work finishes.';

    return {
      title: 'Quit AutoCodeFlow?',
      message: draining
        ? 'Waiting for active background work to finish before quitting. Quit immediately instead?'
        : 'Active background work is still running. Are you sure you want to quit?',
      detail: bulletList ? `${bulletList}\n\n${guidance}` : guidance,
      items,
      buttons: {
        cancel: 'Cancel',
        waitAndQuit: 'Wait and Quit',
        quitNow: 'Quit Now',
      },
    };
  }

  const items: string[] = [];
  if (work.runningExecutions > 0) {
    items.push(`${work.runningExecutions} 个正在运行的执行任务`);
  }
  if (work.activeStreams > 0) {
    items.push(`${work.activeStreams} 个进行中的 Agent 实时会话流`);
  }
  if (work.pendingTasks > 0) {
    items.push(`${work.pendingTasks} 个待完成的本地工作区写入 / 挂起任务`);
  }
  if (work.activeFileTriggers > 0) {
    items.push(`${work.activeFileTriggers} 个活跃的文件监听触发任务`);
  }
  for (const detail of work.details) {
    items.push(detail);
  }

  const bulletList = items.map((line) => `• ${line}`).join('\n');
  const guidance = draining
    ? '当前已进入等待退出状态，所有活跃任务结束后将自动退出。你可以继续等待、立即退出，或取消本次退出。'
    : '立即退出可能会中断正在进行的任务并导致未落盘进度丢失；选择「等待完成后退出」将在全部活跃任务结束后自动退出。';

  return {
    title: '确认退出 AutoCodeFlow',
    message: draining
      ? '正在等待后台任务完成并自动退出，是否改为立即退出？'
      : '当前仍有活跃的后台运行任务，确定要退出吗？',
    detail: bulletList ? `${bulletList}\n\n${guidance}` : guidance,
    items,
    buttons: {
      cancel: '取消',
      waitAndQuit: '等待完成后退出',
      quitNow: '立即退出',
    },
  };
}

export function buildQuitGuardSummary(
  work: NormalizedActiveWork,
  opts: { locale?: QuitGuardLocale; draining?: boolean } = {},
): QuitGuardSummary {
  const locale: QuitGuardLocale = opts.locale === 'en' ? 'en' : 'zh';
  const draining = opts.draining === true;
  const zh = buildLocalizedCopy('zh', work, draining);
  const en = buildLocalizedCopy('en', work, draining);
  const active = locale === 'en' ? en : zh;

  return {
    work: {
      ...work,
      details: [...work.details],
    },
    locale,
    title: active.title,
    message: active.message,
    detail: active.detail,
    items: [...active.items],
    buttons: { ...active.buttons },
    bilingual: { zh, en },
    draining,
  };
}

function normalizeDecision(raw: unknown): QuitGuardDecision {
  if (raw === 'quit_now' || raw === 'wait_and_quit' || raw === 'cancel') {
    return raw;
  }
  return 'cancel';
}

export function createQuitGuard(options: QuitGuardOptions): QuitGuard {
  const { getActiveWork, confirmQuit, onForceQuit, getLocale, onDrainStateChanged, log } = options;

  let confirmed = false;
  let draining = false;
  let forceQuitInvoked = false;
  let inFlightPrompt: Promise<QuitGuardDecision> | null = null;

  const setDraining = (next: boolean): void => {
    if (draining === next) return;
    draining = next;
    try {
      onDrainStateChanged?.(next);
    } catch (err: unknown) {
      log?.warn?.(
        `quit-guard: onDrainStateChanged failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const triggerForceQuitOnce = (reason: string): void => {
    confirmed = true;
    setDraining(false);
    if (forceQuitInvoked) return;
    forceQuitInvoked = true;
    log?.info?.(`quit-guard: proceeding with quit (${reason})`);
    try {
      onForceQuit();
    } catch (err: unknown) {
      log?.warn?.(
        `quit-guard: onForceQuit failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const safeReadWork = (): { ok: true; work: NormalizedActiveWork } | { ok: false } => {
    try {
      const snapshot = getActiveWork();
      return { ok: true, work: normalizeActiveWork(snapshot) };
    } catch (err: unknown) {
      log?.warn?.(
        `quit-guard: getActiveWork failed, allowing quit: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ok: false };
    }
  };

  const resolveLocale = (): QuitGuardLocale => {
    try {
      return getLocale?.() === 'en' ? 'en' : 'zh';
    } catch {
      return 'zh';
    }
  };

  const guard: QuitGuard = {
    handleBeforeQuit(event: QuitGuardEvent): QuitGuardHandleResult {
      if (confirmed) {
        return { allowed: true, reason: 'confirmed' };
      }

      // Re-entrancy guard: coalesce concurrent before-quit signals while dialog is open.
      if (inFlightPrompt !== null) {
        event.preventDefault();
        return {
          allowed: false,
          reason: 'coalesced',
          decisionPromise: inFlightPrompt,
        };
      }

      const probe = safeReadWork();
      if (!probe.ok) {
        setDraining(false);
        return { allowed: true, reason: 'probe_failed' };
      }

      if (!hasActiveWork(probe.work)) {
        setDraining(false);
        return { allowed: true, reason: 'idle' };
      }

      // Active work exists: synchronously prevent default quit and ask user.
      event.preventDefault();
      const wasDraining = draining;
      const summary = buildQuitGuardSummary(probe.work, {
        locale: resolveLocale(),
        draining: wasDraining,
      });

      let resolvePrompt!: (decision: QuitGuardDecision) => void;
      const promptPromise = new Promise<QuitGuardDecision>((resolve) => {
        resolvePrompt = resolve;
      });
      // Set re-entrancy guard BEFORE invoking confirmQuit so even synchronous re-entrant
      // before-quit events coalesce cleanly onto the exact same promptPromise.
      inFlightPrompt = promptPromise;

      let rawResult: QuitGuardDecision | Promise<QuitGuardDecision>;
      try {
        rawResult = confirmQuit(summary);
      } catch (err: unknown) {
        log?.warn?.(
          `quit-guard: confirmQuit failed, staying alive: ${err instanceof Error ? err.message : String(err)}`,
        );
        rawResult = 'cancel';
      }

      void Promise.resolve(rawResult)
        .then((rawDecision) => normalizeDecision(rawDecision))
        .catch((err: unknown): QuitGuardDecision => {
          log?.warn?.(
            `quit-guard: confirmQuit failed, staying alive: ${err instanceof Error ? err.message : String(err)}`,
          );
          return 'cancel';
        })
        .then((decision) => {
          inFlightPrompt = null;

          if (!confirmed) {
            if (decision === 'quit_now') {
              triggerForceQuitOnce('user confirmed quit_now');
            } else if (decision === 'wait_and_quit') {
              setDraining(true);
              // Re-check immediately in case all active work completed while the dialog was open.
              const after = safeReadWork();
              if (!after.ok || !hasActiveWork(after.work)) {
                triggerForceQuitOnce('active work already drained during prompt');
              } else {
                log?.info?.(
                  `quit-guard: armed graceful drain (${after.work.totalActive} active work item(s) remaining)`,
                );
              }
            } else {
              // 'cancel' — stay alive and abort pending drain if previously armed.
              setDraining(false);
              log?.info?.('quit-guard: quit cancelled by user');
            }
          }

          resolvePrompt(decision);
        });

      return {
        allowed: false,
        reason: wasDraining ? 'draining_prompting' : 'prompting',
        decisionPromise: promptPromise,
      };
    },

    notifyWorkDrained(): boolean {
      if (confirmed || !draining || inFlightPrompt !== null) {
        return false;
      }

      const probe = safeReadWork();
      if (!probe.ok || !hasActiveWork(probe.work)) {
        triggerForceQuitOnce('all active work drained');
        return true;
      }
      return false;
    },

    isDraining(): boolean {
      return draining;
    },

    isConfirmed(): boolean {
      return confirmed;
    },

    isPromptOpen(): boolean {
      return inFlightPrompt !== null;
    },

    cancelDrain(): boolean {
      if (!draining) return false;
      setDraining(false);
      log?.info?.('quit-guard: graceful drain cancelled');
      return true;
    },

    markConfirmed(): void {
      confirmed = true;
      setDraining(false);
    },
  };

  return guard;
}
