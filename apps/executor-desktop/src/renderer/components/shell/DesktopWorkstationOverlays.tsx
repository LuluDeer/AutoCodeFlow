/**
 * Desktop Workstation Global Chrome & Overlays (Wave 50 Integration).
 *
 * Mounts in AppWindowShell so every desktop mode (Workbench, Employee, Executor, Settings)
 * has 1-click access to:
 *   1. FocusFilterPill (Do-Not-Disturb P0-passthrough approval/notification filter + silent digest)
 *   2. WorkstationPlaybookLauncher (scenario automation playbooks wired to live desktop IPC)
 *   3. OfflineRunbookDrawer (offline emergency SOP vault + auto-prompt when offline/disconnected)
 *   4. SmartErrorDetectorBanner (live local zero-upload diagnostics from logs, paste & manual scan)
 *   5. Global listener for zero-token NL intent execution events
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Inbox,
  Play,
  ScanSearch,
  ShieldAlert,
  WifiOff,
  X,
} from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  StatusDot,
  cn,
} from '../../ui';
import FocusFilterPill from '../FocusFilterPill';
import OfflineRunbookDrawer from '../OfflineRunbookDrawer';
import SmartErrorDetectorBanner from '../SmartErrorDetectorBanner';
import WorkstationPlaybookLauncher from '../WorkstationPlaybookLauncher';
import {
  appendSilentDigestItem,
  applyFocusMode,
  createEmptySilentDigestState,
  cycleFocusMode,
  evaluateNotificationBreakthrough,
  loadFocusFilterConfig,
  saveFocusFilterConfig,
  type FocusFilterConfig,
  type FocusNotificationEvent,
  type SilentDigestState,
} from '../../utils/approval-focus-filter';
import {
  removeOfflineRunbookFromStorage,
  type ExtractedCodeBlock,
  type OfflineRunbookEntry,
} from '../../utils/offline-runbook-vault';
import { detectErrorSnippet, type DetectedErrorSnippet } from '../../utils/smart-error-detector';
import type { PlaybookRunState, WorkstationPlaybook } from '../../utils/workstation-playbooks';
import type { IntentMatch } from '../../utils/nl-intent-router';
import { readQuickAskClipboard } from '../../quick-ask-api';
import {
  DESKTOP_CYCLE_FOCUS_EVENT,
  DESKTOP_NL_INTENT_EVENT,
  DESKTOP_OPEN_PLAYBOOKS_EVENT,
  DESKTOP_OPEN_RUNBOOKS_EVENT,
  DESKTOP_REPORT_ERROR_EVENT,
  DESKTOP_SCAN_ERROR_EVENT,
  executeDesktopIntent,
  requestEmployeePrefill,
  requestWorkbenchPrefill,
  type OpenPlaybooksDetail,
  type ReportErrorSnippetDetail,
} from './desktop-workstation-events';
import {
  createDesktopPlaybookRunner,
  ensureDefaultOfflineRunbooks,
  syncOfflineRunbooksFromConsole,
} from './desktop-workstation-runners';
import type { Tab } from './nav';

export interface DesktopWorkstationOverlaysProps {
  tab: Tab;
  daemonOnline: boolean | null;
  onSelectTab: (next: Tab) => void;
  onCycleTheme: () => void;
}

const COPY = {
  zh: {
    barAria: '桌面工作站快捷能力栏',
    playbooksBtn: '情景剧本',
    playbooksTip: '一键启动工作站情景自动化剧本（值班巡检 / 发布门禁 / 故障止血 / 交班存证）',
    runbooksBtn: '离线 SOP',
    runbooksTip: '打开离线应急 SOP 手册保险箱（本地脱敏镜像 + SHA-256 校验）',
    scanErrorBtn: '扫描报错',
    scanErrorTip: '纯本地扫描剪贴板与最近执行器报错日志（零上传、自动脱敏）',
    scanNoError: '本地未检测到异常堆栈（剪贴板与最近日志均正常）',
    offlinePromptTitle: '检测到离线或本机执行器未连接',
    offlinePromptDesc: '本地应急 SOP 保险箱已就绪，断网状态下仍可秒查脱敏命令手册。',
    offlinePromptAction: '打开离线 SOP',
    offlinePromptDismiss: '暂不提醒',
    playbooksDialogTitle: '工作站情景自动化剧本',
    playbooksDialogDesc: '一键串联本机执行器健康检查、审批巡检、SOP 门禁与交接存证',
    playbookDoneToast: (title: string, status: string) => `剧本「${title}」已结束（${status}）`,
    digestTitle: '专注模式 · 静默聚合摘要',
    digestDesc: '以下通知在专注防打扰期间被温和收敛；P0 发布、高危工具与临期审批始终实时穿透。',
    digestEmpty: '当前没有被静默聚合的通知。',
    digestOpenConsole: '前往中台审批',
    digestOpenEmployee: '查看数字员工',
    digestResumeAll: '恢复全部提醒',
    digestClose: '关闭',
    criticalTag: '高危',
  },
  en: {
    barAria: 'Desktop workstation quick tools',
    playbooksBtn: 'Playbooks',
    playbooksTip: 'Launch one-click workstation scenario playbooks (On-Call / Release / Incident / Handover)',
    runbooksBtn: 'Offline SOP',
    runbooksTip: 'Open Offline Emergency Runbook Vault (local redacted mirror + SHA-256 integrity)',
    scanErrorBtn: 'Scan Error',
    scanErrorTip: 'Scan clipboard & recent executor logs locally with zero upload and auto-redaction',
    scanNoError: 'No error stack detected locally in clipboard or recent logs',
    offlinePromptTitle: 'Offline or local executor disconnected',
    offlinePromptDesc: 'Your Offline Emergency Runbook Vault is ready locally with redacted commands.',
    offlinePromptAction: 'Open Runbooks',
    offlinePromptDismiss: 'Dismiss',
    playbooksDialogTitle: 'Workstation Automation Playbooks',
    playbooksDialogDesc: 'Orchestrate local executor checks, approvals, SOP gates, and SHA-256 handover digests',
    playbookDoneToast: (title: string, status: string) => `Playbook "${title}" finished (${status})`,
    digestTitle: 'Focus Mode · Silent Digest',
    digestDesc: 'Routine notifications aggregated during focus mode. P0 releases, dangerous tools & expiring approvals always break through.',
    digestEmpty: 'No silently aggregated notifications right now.',
    digestOpenConsole: 'Open Approvals',
    digestOpenEmployee: 'Open AI Employees',
    digestResumeAll: 'Resume All Alerts',
    digestClose: 'Close',
    criticalTag: 'Critical',
  },
} as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractItems(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw.filter((item): item is Record<string, unknown> => asRecord(item) !== null);
  const rec = asRecord(raw);
  if (!rec) return [];
  const data = rec.data;
  if (Array.isArray(data)) return data.filter((item): item is Record<string, unknown> => asRecord(item) !== null);
  const dataRec = asRecord(data);
  if (dataRec && Array.isArray(dataRec.items)) {
    return dataRec.items.filter((item): item is Record<string, unknown> => asRecord(item) !== null);
  }
  if (Array.isArray(rec.items)) {
    return rec.items.filter((item): item is Record<string, unknown> => asRecord(item) !== null);
  }
  return [];
}

function approvalToFocusEvent(raw: Record<string, unknown>, index: number): FocusNotificationEvent {
  const id = typeof raw.id === 'string'
    ? raw.id
    : typeof raw.key === 'string'
      ? raw.key
      : `approval-${index}`;
  const title = typeof raw.title === 'string'
    ? raw.title
    : typeof raw.summary === 'string'
      ? raw.summary
      : typeof raw.toolName === 'string'
        ? raw.toolName
        : id;
  return {
    id,
    kind: 'approval',
    title,
    priority: typeof raw.priority === 'string' ? raw.priority : null,
    environment: typeof raw.environment === 'string' ? raw.environment : null,
    toolTier: typeof raw.toolTier === 'string' ? raw.toolTier : null,
    riskLevel: typeof raw.riskLevel === 'string' ? raw.riskLevel : null,
    expiresAt:
      typeof raw.expiresAt === 'string' || typeof raw.expiresAt === 'number'
        ? raw.expiresAt
        : null,
    status: typeof raw.status === 'string' ? raw.status : 'pending',
  };
}

export function DesktopWorkstationOverlays({
  tab,
  daemonOnline,
  onSelectTab,
  onCycleTheme,
}: DesktopWorkstationOverlaysProps): React.JSX.Element {
  const locale = getRendererLocale();
  const copy = COPY[locale];

  // ── 1. Playbooks modal state ───────────────────────────────────────────────
  const [playbooksOpen, setPlaybooksOpen] = useState(false);
  const [selectedPlaybookId, setSelectedPlaybookId] = useState<string | undefined>(undefined);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashNotice = useCallback((message: string): void => {
    setStatusNotice(message);
    if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setStatusNotice(null);
      noticeTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
  }, []);

  const playbookRunner = useMemo(() => createDesktopPlaybookRunner(locale), [locale]);

  const handlePlaybookComplete = useCallback(
    (runState: PlaybookRunState, playbook: WorkstationPlaybook): void => {
      flashNotice(copy.playbookDoneToast(playbook.title, runState.status));
    },
    [copy, flashNotice],
  );

  // ── 2. Offline Emergency Runbook Vault state + offline auto-prompt ─────────
  const [runbooksOpen, setRunbooksOpen] = useState(false);
  const [runbookEntries, setRunbookEntries] = useState<OfflineRunbookEntry[]>(() =>
    ensureDefaultOfflineRunbooks(),
  );
  const [refreshingRunbookId, setRefreshingRunbookId] = useState<string | null>(null);
  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  );
  const [offlinePromptDismissed, setOfflinePromptDismissed] = useState(false);

  const isOffline = !browserOnline || daemonOnline === false;
  const wasOfflineRef = useRef(isOffline);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onOnline = (): void => setBrowserOnline(true);
    const onOffline = (): void => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Re-arm auto-prompt whenever connectivity transitions from online -> offline.
  useEffect(() => {
    if (isOffline && !wasOfflineRef.current) {
      setOfflinePromptDismissed(false);
    }
    wasOfflineRef.current = isOffline;
  }, [isOffline]);

  const handleRefreshAllRunbooks = useCallback(async (): Promise<void> => {
    if (isOffline) return;
    setRefreshingRunbookId('__all__');
    try {
      const updated = await syncOfflineRunbooksFromConsole(runbookEntries);
      setRunbookEntries(updated);
    } finally {
      setRefreshingRunbookId(null);
    }
  }, [isOffline, runbookEntries]);

  const handleRefreshSingleRunbook = useCallback(
    async (entry: OfflineRunbookEntry): Promise<void> => {
      if (isOffline) return;
      setRefreshingRunbookId(entry.id);
      try {
        const updated = await syncOfflineRunbooksFromConsole(runbookEntries, undefined, entry.id);
        setRunbookEntries(updated);
      } finally {
        setRefreshingRunbookId(null);
      }
    },
    [isOffline, runbookEntries],
  );

  const handleDeleteRunbook = useCallback((entry: OfflineRunbookEntry): void => {
    const res = removeOfflineRunbookFromStorage(entry.id);
    setRunbookEntries(res.entries);
  }, []);

  const handleCopyRunbookCommand = useCallback(
    async (code: string, _block: ExtractedCodeBlock, _entry: OfflineRunbookEntry): Promise<void> => {
      const writeBridge = window.electronAPI?.writeClipboardText;
      if (typeof writeBridge === 'function') {
        await writeBridge(code).catch(() => undefined);
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code).catch(() => undefined);
      }
    },
    [],
  );

  // ── 3. SmartErrorDetectorBanner live local watcher ─────────────────────────
  const [detectedSourceText, setDetectedSourceText] = useState<string | null>(null);
  const logErrorBufferRef = useRef<string[]>([]);

  const inspectCandidateText = useCallback((text: string | null | undefined): boolean => {
    if (!text || !text.trim()) return false;
    const hit = detectErrorSnippet(text);
    if (!hit) return false;
    setDetectedSourceText(text);
    return true;
  }, []);

  // Watch live executor log lines locally (zero network upload) + initial recent log scan.
  useEffect(() => {
    const electronApi = typeof window === 'undefined' ? undefined : window.electronAPI;
    let alive = true;

    if (typeof electronApi?.getTodayLogs === 'function') {
      void Promise.resolve(electronApi.getTodayLogs())
        .then((res) => {
          if (!alive) return;
          const rawLines = asRecord(res)?.lines;
          if (!Array.isArray(rawLines) || rawLines.length === 0) return;
          const tailText = rawLines
            .filter((line): line is string => typeof line === 'string')
            .slice(-25)
            .join('\n');
          inspectCandidateText(tailText);
        })
        .catch(() => undefined);
    }

    const onLogLine = electronApi?.onLogLine;
    const unsubLog = typeof onLogLine === 'function'
      ? onLogLine((line: string) => {
          if (!alive || typeof line !== 'string' || !line.trim()) return;
          const buf = logErrorBufferRef.current;
          buf.push(line);
          if (buf.length > 12) buf.shift();
          if (detectErrorSnippet(line)) {
            setDetectedSourceText(buf.slice(-8).join('\n'));
          }
        })
      : undefined;

    return () => {
      alive = false;
      if (typeof unsubLog === 'function') unsubLog();
    };
  }, [inspectCandidateText]);

  // Watch local paste events (zero upload) so pasting an error stack triggers instant banner.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onPaste = (event: ClipboardEvent): void => {
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (text.trim()) inspectCandidateText(text);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [inspectCandidateText]);

  const handleManualErrorScan = useCallback(async (): Promise<void> => {
    // 1. Check local clipboard via preload bridge or Web Clipboard API
    try {
      const clip = await readQuickAskClipboard();
      if (clip.ok && clip.text.trim() && inspectCandidateText(clip.text)) {
        return;
      }
    } catch {
      /* fallback below */
    }
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function') {
        const text = await navigator.clipboard.readText();
        if (text.trim() && inspectCandidateText(text)) return;
      }
    } catch {
      /* ignore clipboard permission denial */
    }
    // 2. Fallback: scan recent executor logs
    try {
      const getTodayLogs = window.electronAPI?.getTodayLogs;
      if (typeof getTodayLogs === 'function') {
        const res = await getTodayLogs();
        const rawLines = asRecord(res)?.lines;
        if (Array.isArray(rawLines) && rawLines.length > 0) {
          const tail = rawLines
            .filter((line): line is string => typeof line === 'string')
            .slice(-40)
            .join('\n');
          if (inspectCandidateText(tail)) return;
        }
      }
    } catch {
      /* ignore */
    }
    flashNotice(copy.scanNoError);
  }, [copy.scanNoError, flashNotice, inspectCandidateText]);

  const handleDiagnoseDetectedError = useCallback(
    (prompt: string, _detection: DetectedErrorSnippet): void => {
      setDetectedSourceText(null);
      if (tab === 'workbench') {
        requestWorkbenchPrefill({ prompt, source: 'smart-error-detector' });
        requestEmployeePrefill({ prompt, source: 'smart-error-detector' });
        onSelectTab('employee');
        return;
      }
      requestEmployeePrefill({ prompt, source: 'smart-error-detector' });
      onSelectTab('employee');
    },
    [onSelectTab, tab],
  );

  // ── 4. FocusFilterPill + Silent Digest state ───────────────────────────────
  const [focusConfig, setFocusConfig] = useState<FocusFilterConfig>(() =>
    loadFocusFilterConfig(),
  );
  const [digestState, setDigestState] = useState<SilentDigestState>(() =>
    createEmptySilentDigestState(),
  );
  const [digestOpen, setDigestOpen] = useState(false);

  const handleFocusConfigChange = useCallback((nextConfig: FocusFilterConfig): void => {
    setFocusConfig(nextConfig);
    saveFocusFilterConfig(nextConfig);
    if (nextConfig.mode === 'all') {
      setDigestState(createEmptySilentDigestState());
    }
  }, []);

  // Periodically evaluate pending approvals through the P0-passthrough Focus Filter
  // when in critical_only or silent_digest mode so suppressedCount stays live & truthful.
  useEffect(() => {
    if (focusConfig.mode === 'all') {
      setDigestState(createEmptySilentDigestState());
      return undefined;
    }
    let alive = true;
    const evaluatePending = async (): Promise<void> => {
      const listFn = window.electronAPI?.acfConsole?.listPendingApprovals;
      if (typeof listFn !== 'function') return;
      try {
        const raw = await listFn(20);
        if (!alive) return;
        const items = extractItems(raw);
        let nextDigest = createEmptySilentDigestState();
        const nowMs = Date.now();
        items.forEach((item, index) => {
          const event = approvalToFocusEvent(item, index);
          const decision = evaluateNotificationBreakthrough(event, focusConfig, nowMs);
          if (decision.bucket === 'silent_digest') {
            nextDigest = appendSilentDigestItem(nextDigest, event, decision, nowMs);
          }
        });
        setDigestState(nextDigest);
      } catch {
        /* offline / unauthed: keep current digest cleanly */
      }
    };
    void evaluatePending();
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void evaluatePending();
      }
    }, 30_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [focusConfig]);

  // ── 5. Cross-component event subscriptions ─────────────────────────────────
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const onOpenPlaybooks = (event: Event): void => {
      const detail = (event as CustomEvent<OpenPlaybooksDetail | undefined>).detail;
      setSelectedPlaybookId(detail?.playbookId);
      setPlaybooksOpen(true);
    };
    const onOpenRunbooks = (): void => {
      setRunbookEntries(ensureDefaultOfflineRunbooks());
      setRunbooksOpen(true);
    };
    const onScanError = (): void => {
      void handleManualErrorScan();
    };
    const onReportError = (event: Event): void => {
      const detail = (event as CustomEvent<ReportErrorSnippetDetail | undefined>).detail;
      if (detail?.text) inspectCandidateText(detail.text);
    };
    const onCycleFocus = (): void => {
      setFocusConfig((prev) => {
        const next = cycleFocusMode(prev, Date.now());
        saveFocusFilterConfig(next);
        return next;
      });
    };
    const onNlIntent = (event: Event): void => {
      const match = (event as CustomEvent<IntentMatch | undefined>).detail;
      if (!match) return;
      executeDesktopIntent(match, {
        onSelectTab,
        onOpenPlaybooks: (playbookId) => {
          setSelectedPlaybookId(playbookId);
          setPlaybooksOpen(true);
        },
        onOpenRunbooks: () => setRunbooksOpen(true),
        onCycleTheme,
      });
    };

    window.addEventListener(DESKTOP_OPEN_PLAYBOOKS_EVENT, onOpenPlaybooks);
    window.addEventListener(DESKTOP_OPEN_RUNBOOKS_EVENT, onOpenRunbooks);
    window.addEventListener(DESKTOP_SCAN_ERROR_EVENT, onScanError);
    window.addEventListener(DESKTOP_REPORT_ERROR_EVENT, onReportError);
    window.addEventListener(DESKTOP_CYCLE_FOCUS_EVENT, onCycleFocus);
    window.addEventListener(DESKTOP_NL_INTENT_EVENT, onNlIntent);
    return () => {
      window.removeEventListener(DESKTOP_OPEN_PLAYBOOKS_EVENT, onOpenPlaybooks);
      window.removeEventListener(DESKTOP_OPEN_RUNBOOKS_EVENT, onOpenRunbooks);
      window.removeEventListener(DESKTOP_SCAN_ERROR_EVENT, onScanError);
      window.removeEventListener(DESKTOP_REPORT_ERROR_EVENT, onReportError);
      window.removeEventListener(DESKTOP_CYCLE_FOCUS_EVENT, onCycleFocus);
      window.removeEventListener(DESKTOP_NL_INTENT_EVENT, onNlIntent);
    };
  }, [handleManualErrorScan, inspectCandidateText, onCycleTheme, onSelectTab]);

  return (
    <>
      {/* Compact Desktop Workstation Quick-Launch & Focus Utility Strip */}
      <div
        role="toolbar"
        aria-label={copy.barAria}
        data-testid="desktop-workstation-bar"
        className="app-no-drag flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle/70 bg-panel/95 px-3 py-1"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="desktop-playbooks-trigger"
            title={copy.playbooksTip}
            onClick={() => {
              setSelectedPlaybookId(undefined);
              setPlaybooksOpen(true);
            }}
            className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border-subtle bg-subtle/60 px-2.5 text-ui-xs font-medium text-fg-secondary transition-colors duration-fast hover:border-border-default hover:bg-subtle hover:text-fg-primary motion-reduce:transition-none cursor-pointer"
          >
            <Play className="size-3 shrink-0 text-accent" aria-hidden="true" />
            <span>{copy.playbooksBtn}</span>
          </button>

          <button
            type="button"
            data-testid="desktop-runbooks-trigger"
            title={copy.runbooksTip}
            onClick={() => {
              setRunbookEntries(ensureDefaultOfflineRunbooks());
              setRunbooksOpen(true);
            }}
            className={cn(
              'inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-ui-xs font-medium transition-colors duration-fast motion-reduce:transition-none cursor-pointer',
              isOffline
                ? 'border-warning/40 bg-warning-soft text-warning hover:bg-warning-soft/80'
                : 'border-border-subtle bg-subtle/60 text-fg-secondary hover:border-border-default hover:bg-subtle hover:text-fg-primary',
            )}
          >
            {isOffline ? (
              <WifiOff className="size-3 shrink-0" aria-hidden="true" />
            ) : (
              <BookOpen className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
            )}
            <span>{copy.runbooksBtn}</span>
            <span className="font-mono text-[10px] tabular-nums opacity-75">
              {runbookEntries.length}
            </span>
          </button>

          <button
            type="button"
            data-testid="desktop-scan-error-trigger"
            title={copy.scanErrorTip}
            onClick={() => void handleManualErrorScan()}
            className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border-subtle bg-subtle/60 px-2.5 text-ui-xs font-medium text-fg-secondary transition-colors duration-fast hover:border-border-default hover:bg-subtle hover:text-fg-primary motion-reduce:transition-none cursor-pointer"
          >
            <ScanSearch className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
            <span>{copy.scanErrorBtn}</span>
          </button>

          {statusNotice ? (
            <span
              role="status"
              aria-live="polite"
              data-testid="desktop-workstation-notice"
              className="truncate text-ui-xs text-fg-muted"
            >
              {statusNotice}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <FocusFilterPill
            config={focusConfig}
            onConfigChange={handleFocusConfigChange}
            suppressedCount={digestState.totalSuppressed}
            suppressedCriticalCount={digestState.criticalSuppressed}
            onOpenDigest={() => setDigestOpen(true)}
            locale={locale}
          />
        </div>
      </div>

      {/* Auto-Prompt Banner when Offline / Executor Disconnected */}
      {isOffline && !offlinePromptDismissed && !runbooksOpen ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="desktop-offline-runbook-prompt"
          className="app-no-drag flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warning/30 bg-warning-soft/75 px-3.5 py-2 text-ui-xs text-fg-primary"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <StatusDot tone="warning" className="shrink-0" />
            <WifiOff className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
            <span className="font-semibold text-warning">{copy.offlinePromptTitle}</span>
            <span className="hidden truncate text-fg-secondary sm:inline">
              {copy.offlinePromptDesc}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="primary"
              size="xs"
              data-testid="desktop-offline-runbook-open"
              onClick={() => setRunbooksOpen(true)}
            >
              <BookOpen className="size-3" aria-hidden="true" />
              <span>{copy.offlinePromptAction}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="desktop-offline-runbook-dismiss"
              onClick={() => setOfflinePromptDismissed(true)}
            >
              <X className="size-3" aria-hidden="true" />
              <span>{copy.offlinePromptDismiss}</span>
            </Button>
          </div>
        </div>
      ) : null}

      {/* Live Local SmartErrorDetectorBanner (Zero Upload, Auto-Redacted) */}
      {detectedSourceText ? (
        <div className="app-no-drag shrink-0 border-b border-border-subtle/70 bg-panel px-3 py-2">
          <SmartErrorDetectorBanner
            clipboardText={detectedSourceText}
            onDiagnose={handleDiagnoseDetectedError}
            onDismiss={() => setDetectedSourceText(null)}
            locale={locale}
          />
        </div>
      ) : null}

      {/* Offline Emergency SOP Runbook Vault Drawer */}
      <OfflineRunbookDrawer
        open={runbooksOpen}
        onOpenChange={setRunbooksOpen}
        entries={runbookEntries}
        isOffline={isOffline}
        locale={locale}
        onRefreshAll={handleRefreshAllRunbooks}
        onRefreshEntry={handleRefreshSingleRunbook}
        onDeleteEntry={handleDeleteRunbook}
        onCopyCommand={handleCopyRunbookCommand}
        refreshingId={refreshingRunbookId}
      />

      {/* Workstation Scenario Playbook Launcher Dialog */}
      <Dialog open={playbooksOpen} onOpenChange={setPlaybooksOpen}>
        <DialogContent
          className="max-h-[86vh] max-w-4xl overflow-y-auto rounded-2xl border border-border-default bg-panel p-5 shadow-xl"
          data-testid="desktop-playbooks-dialog"
        >
          <DialogTitle className="sr-only">{copy.playbooksDialogTitle}</DialogTitle>
          <DialogDescription className="sr-only">{copy.playbooksDialogDesc}</DialogDescription>
          <WorkstationPlaybookLauncher
            key={selectedPlaybookId ?? 'default'}
            defaultSelectedPlaybookId={selectedPlaybookId}
            onRunStep={playbookRunner}
            onRunComplete={handlePlaybookComplete}
          />
        </DialogContent>
      </Dialog>

      {/* Focus Filter Silent Digest Dialog */}
      <Dialog open={digestOpen} onOpenChange={setDigestOpen}>
        <DialogContent
          className="max-w-lg rounded-2xl border border-border-default bg-elevated p-5 shadow-xl"
          data-testid="desktop-focus-digest-dialog"
        >
          <div className="space-y-1">
            <DialogTitle className="flex items-center gap-2 text-ui-base font-semibold text-fg-primary">
              <Inbox className="size-4 text-accent" aria-hidden="true" />
              <span>{copy.digestTitle}</span>
            </DialogTitle>
            <DialogDescription className="text-ui-xs text-fg-muted">
              {copy.digestDesc}
            </DialogDescription>
          </div>

          <div className="mt-3 max-h-64 space-y-1.5 overflow-y-auto">
            {digestState.items.length === 0 ? (
              <p className="rounded-lg border border-border-subtle bg-subtle/50 px-3 py-4 text-center text-ui-xs text-fg-muted">
                {copy.digestEmpty}
              </p>
            ) : (
              digestState.items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface px-3 py-2 text-ui-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {item.critical ? (
                      <ShieldAlert className="size-3.5 shrink-0 text-danger" aria-hidden="true" />
                    ) : (
                      <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
                    )}
                    <span className="truncate font-medium text-fg-primary">{item.title}</span>
                  </div>
                  {item.critical ? (
                    <Badge tone="danger" size="sm">{copy.criticalTag}</Badge>
                  ) : null}
                </div>
              ))
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3">
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => {
                  setDigestOpen(false);
                  onSelectTab('console');
                }}
              >
                {copy.digestOpenConsole}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setDigestOpen(false);
                  onSelectTab('employee');
                }}
              >
                {copy.digestOpenEmployee}
              </Button>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                const next = applyFocusMode(focusConfig, 'all', { nowMs: Date.now() });
                handleFocusConfigChange(next);
                setDigestOpen(false);
              }}
            >
              {copy.digestResumeAll}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default DesktopWorkstationOverlays;
