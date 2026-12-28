// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1691 > 900、DesktopWorkstationOverlays@L374 函数体 1449 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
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
  ArrowLeftRight,
  BookMarked,
  BookOpen,
  Globe,
  Inbox,
  Play,
  Radio,
  ScanSearch,
  ShieldAlert,
  ShieldCheck,
  Stethoscope,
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
  cn,
} from '../../ui';
import DesktopVaultAndDoctorDrawer, {
  type VaultAndDoctorTab,
} from '../DesktopVaultAndDoctorDrawer';
import FileWatchTriggersDrawer, {
  loadStoredFileWatchTriggers,
  runLocalDryRunPreview,
  saveStoredFileWatchTriggers,
  type FileWatchDryRunPreview,
  type FileWatchRuleRuntimeStatusSummary,
  type FileWatchTargetOption,
} from '../FileWatchTriggersDrawer';
import FocusFilterPill from '../FocusFilterPill';
import LocalWorkspaceRulesDrawer from '../LocalWorkspaceRulesDrawer';
import { LocalBrowserPreviewDrawer } from '../../local-agent/components/LocalBrowserPreviewDrawer';
import MruSessionSwitcherOverlay, {
  extractWorkspaceBasename,
  loadMruStack,
  pushMruEntry,
  saveMruStack,
  toggleMruPin,
  type MruEntry,
  type MruOpenMode,
} from '../MruSessionSwitcherOverlay';
import OfflineRunbookDrawer from '../OfflineRunbookDrawer';
import SmartErrorDetectorBanner from '../SmartErrorDetectorBanner';
import WorkstationPlaybookLauncher from '../WorkstationPlaybookLauncher';
import type {
  FileWatchEventType,
  FileWatchTriggerHistoryEntry,
  FileWatchTriggerRule,
} from '../../../main/local-triggers/file-watch-triggers-pure';
import {
  drainPendingEmployeePopoutOpen,
  queueEmployeePopoutOpen,
} from '../../employee/employee-popout';
import {
  drainPendingWorkbenchFocus,
  requestWorkbenchFocus,
} from '../../local-agent/workbench-focus-pending';
import { openHistoryDeepLink } from '../command-center/history-deep-link';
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
import {
  BUILTIN_WORKSTATION_PLAYBOOKS,
  type PlaybookRunState,
  type WorkstationPlaybook,
} from '../../utils/workstation-playbooks';
import type { IntentMatch } from '../../utils/nl-intent-router';
import { readQuickAskClipboard } from '../../quick-ask-api';
import {
  DESKTOP_ACTIVE_WORKSPACE_CHANGED_EVENT,
  DESKTOP_CYCLE_FOCUS_EVENT,
  DESKTOP_MRU_VISIT_EVENT,
  DESKTOP_NL_INTENT_EVENT,
  DESKTOP_OPEN_FILE_TRIGGERS_EVENT,
  DESKTOP_OPEN_LOCAL_BROWSER_INSPECTOR_EVENT,
  DESKTOP_OPEN_MRU_SWITCHER_EVENT,
  DESKTOP_OPEN_PLAYBOOKS_EVENT,
  DESKTOP_OPEN_RUNBOOKS_EVENT,
  DESKTOP_OPEN_VAULT_DOCTOR_EVENT,
  DESKTOP_OPEN_WORKSPACE_RULES_EVENT,
  DESKTOP_REPORT_ERROR_EVENT,
  DESKTOP_SCAN_ERROR_EVENT,
  DESKTOP_TOGGLE_WORKSTATION_TOOLKIT_EVENT,
  executeDesktopIntent,
  getLatestActiveWorkspacePath,
  notifyActiveWorkspaceChanged,
  notifyWorkstationToolkitState,
  notifyWorkspaceRulesChanged,
  requestEmployeePrefill,
  requestOpenWorkstationPlaybooks,
  requestWorkbenchPrefill,
  type ActiveWorkspaceChangedDetail,
  type MruVisitDetail,
  type OpenLocalBrowserInspectorDetail,
  type OpenMruSwitcherDetail,
  type OpenPlaybooksDetail,
  type OpenVaultDoctorDetail,
  type OpenWorkspaceRulesDetail,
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
    barAria: '工作站工具箱',
    playbooksBtn: '情景剧本',
    playbooksTip: '一键启动工作站情景自动化剧本（值班巡检 / 发布门禁 / 故障止血 / 交班存证）',
    runbooksBtn: '离线 SOP',
    runbooksTip: '打开离线应急 SOP 手册保险箱（本地脱敏镜像 + SHA-256 校验）',
    workspaceRulesBtn: '工作区规则',
    workspaceRulesTip: '管理当前工作区自动附带的本地 Agent 规则与可写边界',
    fileTriggersBtn: '文件触发器',
    fileTriggersTip: '配置本地目录文件监听触发规则（防抖/冷却/小时限流与干跑测试）',
    fileTriggerFiredToast: (ruleName: string, relPath: string) =>
      `文件触发器「${ruleName}」已触发：${relPath}`,
    fileTriggerDispatchedPlaybookToast: (ruleName: string, target: string) =>
      `文件触发器「${ruleName}」已打开情景剧本：${target}`,
    fileTriggerDispatchedEmployeeToast: (ruleName: string, target: string) =>
      `文件触发器「${ruleName}」已派发至数字员工：${target}`,
    fileTriggerDispatchedSopToast: (ruleName: string, target: string) =>
      `文件触发器「${ruleName}」已装填 SOP 任务至工作台：${target}`,
    fileTriggerSopActionOnline: '打开中台 SOP',
    fileTriggerSopActionOffline: '查看离线 SOP',
    playbookTriggerContextLabel: '来自文件触发器的上下文载荷',
    doctorBtn: '工作站体检',
    doctorTip: '运行 7 项本地工作站环境诊断（Node / Python-uv / Git / 磁盘 / 沙箱 / 中台 / 执行器）',
    vaultBtn: '备份保险箱',
    vaultTip: '导出、头校验或恢复 scrypt + AES-256-GCM 加密备份文件（.acfvault）',
    browserInspectorBtn: '本地浏览',
    browserInspectorTip: '打开本地协同浏览检查器（仅本地只读捕获 DOM、控制台与网络异常并本地脱敏）',
    vaultImportedToast: (fileName: string, applied: boolean) =>
      applied
        ? `已从「${fileName}」恢复备份并应用配置`
        : `已解密并读取备份「${fileName}」`,
    mruSwitcherBtn: '快速切换',
    mruSwitcherTip: '快速切换最近会话、工作区、执行记录与情景剧本（Ctrl+Tab / Cmd+Shift+P）',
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
    barAria: 'Workstation tools',
    playbooksBtn: 'Playbooks',
    playbooksTip: 'Launch one-click workstation scenario playbooks (On-Call / Release / Incident / Handover)',
    runbooksBtn: 'Offline SOP',
    runbooksTip: 'Open Offline Emergency Runbook Vault (local redacted mirror + SHA-256 integrity)',
    workspaceRulesBtn: 'Workspace Rules',
    workspaceRulesTip: 'Manage per-workspace auto-attached agent rules and write-boundary globs',
    fileTriggersBtn: 'File Triggers',
    fileTriggersTip: 'Configure local directory file-watch automation triggers with dry-run & rate caps',
    fileTriggerFiredToast: (ruleName: string, relPath: string) =>
      `File trigger "${ruleName}" fired: ${relPath}`,
    fileTriggerDispatchedPlaybookToast: (ruleName: string, target: string) =>
      `File trigger "${ruleName}" launched playbook: ${target}`,
    fileTriggerDispatchedEmployeeToast: (ruleName: string, target: string) =>
      `File trigger "${ruleName}" dispatched to AI Employee: ${target}`,
    fileTriggerDispatchedSopToast: (ruleName: string, target: string) =>
      `File trigger "${ruleName}" prefilled SOP in Workbench: ${target}`,
    fileTriggerSopActionOnline: 'Open Console SOP',
    fileTriggerSopActionOffline: 'Open Offline SOP',
    playbookTriggerContextLabel: 'Triggered Payload Context',
    doctorBtn: 'Doctor',
    doctorTip: 'Run 7-point Local Workstation Doctor (Node / Python-uv / Git / Disk / Sandbox / Control Plane / Executor)',
    vaultBtn: 'Backup Vault',
    vaultTip: 'Export, inspect & restore scrypt + AES-256-GCM encrypted backup vaults (.acfvault)',
    browserInspectorBtn: 'Local Browser',
    browserInspectorTip: 'Open Local Co-Browsing Inspector (read-only localhost DOM, console & network capture with local redaction)',
    vaultImportedToast: (fileName: string, applied: boolean) =>
      applied
        ? `Restored backup "${fileName}" and applied configuration`
        : `Decrypted backup "${fileName}" successfully`,
    mruSwitcherBtn: 'Quick Switch',
    mruSwitcherTip: 'Quick switch recent sessions, workspaces, executions & playbooks (Ctrl+Tab / Cmd+Shift+P)',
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

function syncFocusModeToMain(nextConfig: FocusFilterConfig): void {
  if (typeof window === 'undefined') return;
  try {
    void Promise.resolve(
      window.electronAPI?.setFocusMode?.({
        mode: nextConfig.mode,
        untilMs: nextConfig.expiresAtMs ?? null,
      }),
    ).catch(() => undefined);
  } catch {
    /* ignore bridge failures when syncing main-process OS focus/DND state */
  }
}

export async function copyDoctorReportViaDesktopBridge(
  markdown: string,
  deps?: {
    writeClipboardText?: (text: string) => Promise<unknown>;
    clipboardWriteText?: (text: string) => Promise<void> | void;
  },
): Promise<boolean> {
  const writeClip =
    deps && 'writeClipboardText' in deps
      ? deps.writeClipboardText
      : typeof window === 'undefined'
        ? undefined
        : window.electronAPI?.writeClipboardText;

  if (typeof writeClip === 'function') {
    try {
      const res: unknown = await writeClip(markdown);
      const record = asRecord(res);
      if (record !== null) {
        return record.ok === true;
      }
      if (typeof res === 'boolean') {
        return res;
      }
      // Unhandled/falsy bridge result (e.g. undefined/null): fall back to navigator.clipboard.
    } catch {
      return false;
    }
  }

  const navWrite =
    deps && 'clipboardWriteText' in deps
      ? deps.clipboardWriteText
      : typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function'
        ? (text: string) => navigator.clipboard.writeText(text)
        : undefined;

  if (typeof navWrite === 'function') {
    try {
      await navWrite(markdown);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function DesktopWorkstationOverlays({
  tab: _tab,
  daemonOnline,
  onSelectTab,
  onCycleTheme,
}: DesktopWorkstationOverlaysProps): React.JSX.Element {
  const locale = getRendererLocale();
  const copy = COPY[locale];

  // ── 1. Playbooks & Workstation Toolkit Popover state ───────────────────────
  const [toolkitOpen, setToolkitOpen] = useState(false);
  const toolkitRef = useRef<HTMLDivElement | null>(null);
  const toolkitTrigger = useRef<HTMLElement | null>(null);
  const closeToolkit = useCallback(() => {
    setToolkitOpen(false);
    toolkitTrigger.current?.focus({ preventScroll: true });
  }, []);
  const [playbooksOpen, setPlaybooksOpen] = useState(false);
  const [selectedPlaybookId, setSelectedPlaybookId] = useState<string | undefined>(undefined);
  const [playbookInitialInput, setPlaybookInitialInput] = useState<string | null>(null);
  const [pendingSopTrigger, setPendingSopTrigger] = useState<{
    ruleName: string;
    targetId: string;
    relativePath: string;
  } | null>(null);
  const [vaultDoctorOpen, setVaultDoctorOpen] = useState(false);
  const [vaultDoctorTab, setVaultDoctorTab] = useState<VaultAndDoctorTab>('doctor');
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserInitialUrl, setBrowserInitialUrl] = useState<string | undefined>(undefined);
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

  // ── 2.5. Local Workspace Rules Drawer state ────────────────────────────────
  const [workspaceRulesOpen, setWorkspaceRulesOpen] = useState(false);
  const [workspaceRulesPath, setWorkspaceRulesPath] = useState<string | null>(() =>
    getLatestActiveWorkspacePath(),
  );

  // ── 2.6. Wave 55 DESKTOP-3: File-Watch Triggers Drawer state ───────────────
  const [fileTriggersOpen, setFileTriggersOpen] = useState(false);
  const [fileTriggerRules, setFileTriggerRules] = useState<FileWatchTriggerRule[]>(() =>
    loadStoredFileWatchTriggers(getLatestActiveWorkspacePath()),
  );
  const [fileTriggerStatuses, setFileTriggerStatuses] = useState<
    FileWatchRuleRuntimeStatusSummary[]
  >([]);
  const [fileTriggerHistory, setFileTriggerHistory] = useState<FileWatchTriggerHistoryEntry[]>([]);

  const fileTriggerTargetOptions = useMemo<FileWatchTargetOption[]>(
    () =>
      BUILTIN_WORKSTATION_PLAYBOOKS.map((pb) => ({
        kind: 'local_playbook' as const,
        id: pb.id,
        label: pb.title,
      })),
    [],
  );

  const refreshFileTriggersFromMain = useCallback(async (): Promise<void> => {
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.fileTriggers;
    if (!bridge || typeof bridge.list !== 'function') return;
    try {
      const res = await bridge.list();
      if (!res?.ok) return;
      if (Array.isArray(res.rules)) {
        setFileTriggerRules(res.rules as FileWatchTriggerRule[]);
      }
      if (Array.isArray(res.statuses)) {
        setFileTriggerStatuses(res.statuses as FileWatchRuleRuntimeStatusSummary[]);
      }
      if (Array.isArray(res.history)) {
        setFileTriggerHistory(res.history as FileWatchTriggerHistoryEntry[]);
      }
    } catch {
      /* retain local fallback state */
    }
  }, []);

  useEffect(() => {
    void refreshFileTriggersFromMain();
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.fileTriggers;
    const offFired = bridge?.onFired?.((raw) => {
      const rec = asRecord(raw);
      const ruleName =
        typeof rec?.ruleName === 'string' && rec.ruleName.trim() ? rec.ruleName.trim() : 'Trigger';
      const relPath = typeof rec?.relativePath === 'string' ? rec.relativePath : '';
      const targetKind = typeof rec?.targetKind === 'string' ? rec.targetKind : '';
      const targetId = typeof rec?.targetId === 'string' ? rec.targetId.trim() : '';
      const renderedPayload =
        typeof rec?.renderedPayload === 'string' && rec.renderedPayload.trim()
          ? rec.renderedPayload.trim()
          : `[${ruleName}] ${relPath}`.trim();

      if (targetKind === 'local_playbook') {
        requestOpenWorkstationPlaybooks({
          ...(targetId ? { playbookId: targetId } : {}),
          initialInput: renderedPayload,
        });
        flashNotice(copy.fileTriggerDispatchedPlaybookToast(ruleName, targetId || relPath));
      } else if (targetKind === 'employee') {
        requestEmployeePrefill({
          ...(targetId ? { employeeId: targetId } : {}),
          prompt: renderedPayload,
          source: 'file-watch-trigger',
        });
        onSelectTab('employee');
        flashNotice(copy.fileTriggerDispatchedEmployeeToast(ruleName, targetId || relPath));
      } else if (targetKind === 'sop') {
        const sopPrompt = targetId ? `SOP: ${targetId}\n${renderedPayload}` : renderedPayload;
        requestWorkbenchPrefill({
          prompt: sopPrompt,
          source: 'file-watch-trigger-sop',
        });
        onSelectTab('workbench');
        setPendingSopTrigger({ ruleName, targetId, relativePath: relPath });
        flashNotice(copy.fileTriggerDispatchedSopToast(ruleName, targetId || relPath));
      } else {
        flashNotice(copy.fileTriggerFiredToast(ruleName, relPath));
      }
      void refreshFileTriggersFromMain();
    });
    const offHistory = bridge?.onHistoryUpdated?.((raw) => {
      const entry = asRecord(raw) as FileWatchTriggerHistoryEntry | null;
      if (!entry || typeof entry.id !== 'string') return;
      setFileTriggerHistory((prev) => [entry, ...prev.filter((item) => item.id !== entry.id)].slice(0, 100));
    });
    return () => {
      offFired?.();
      offHistory?.();
    };
  }, [copy, flashNotice, onSelectTab, refreshFileTriggersFromMain]);

  useEffect(() => {
    if (fileTriggersOpen) {
      void refreshFileTriggersFromMain();
    }
  }, [fileTriggersOpen, refreshFileTriggersFromMain]);

  const handleFileTriggersChange = useCallback(
    async (nextRules: FileWatchTriggerRule[]): Promise<void> => {
      const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.fileTriggers;
      if (bridge && typeof bridge.sync === 'function') {
        const res = await bridge.sync(nextRules);
        if (res?.ok) {
          if (Array.isArray(res.rules)) setFileTriggerRules(res.rules as FileWatchTriggerRule[]);
          else setFileTriggerRules(nextRules);
          if (Array.isArray(res.statuses)) {
            setFileTriggerStatuses(res.statuses as FileWatchRuleRuntimeStatusSummary[]);
          }
          if (Array.isArray(res.history)) {
            setFileTriggerHistory(res.history as FileWatchTriggerHistoryEntry[]);
          }
          return;
        }
      }
      const saved = saveStoredFileWatchTriggers(nextRules, workspaceRulesPath);
      setFileTriggerRules(saved);
    },
    [workspaceRulesPath],
  );

  const handleSimulateFileTrigger = useCallback(
    async (input: {
      ruleId: string;
      relativePath: string;
      eventType: FileWatchEventType;
    }): Promise<FileWatchDryRunPreview> => {
      const matchingRule = fileTriggerRules.find((r) => r.id === input.ruleId);
      const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.fileTriggers;
      if (bridge && typeof bridge.simulate === 'function') {
        try {
          const res = await bridge.simulate({
            ruleId: input.ruleId,
            relativePath: input.relativePath,
            eventType: input.eventType,
            ...(matchingRule ? { overrideRule: matchingRule } : {}),
          });
          if (res && typeof res.wouldTrigger === 'boolean') {
            return {
              ok: res.ok === true,
              ruleId: res.ruleId ?? input.ruleId,
              wouldTrigger: res.wouldTrigger,
              reason: res.reason ?? 'matched',
              normalizedPath: res.normalizedPath ?? input.relativePath,
              matchedPattern: res.matchedPattern ?? null,
              ignoredByPattern: res.ignoredByPattern ?? null,
              cooldownRemainingMs: res.cooldownRemainingMs,
              remainingHourlyQuota: res.remainingHourlyQuota,
              renderedPayload: res.renderedPayload ?? null,
            };
          }
        } catch {
          /* fall back to pure local matcher */
        }
      }
      if (matchingRule) {
        return runLocalDryRunPreview(matchingRule, input.relativePath, input.eventType);
      }
      return {
        ok: false,
        ruleId: input.ruleId,
        wouldTrigger: false,
        reason: 'rule_not_found',
        normalizedPath: input.relativePath,
        matchedPattern: null,
        ignoredByPattern: null,
        renderedPayload: null,
      };
    },
    [fileTriggerRules],
  );

  const handleClearFileTriggerHistory = useCallback(async (): Promise<void> => {
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.fileTriggers;
    if (bridge && typeof bridge.clearHistory === 'function') {
      try {
        await bridge.clearHistory();
      } catch {
        /* ignore */
      }
    }
    setFileTriggerHistory([]);
  }, []);

  const handlePickFileTriggerDirectory = useCallback(async (): Promise<string | null> => {
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.fileTriggers;
    if (bridge && typeof bridge.pickDirectory === 'function') {
      try {
        const res = await bridge.pickDirectory();
        if (res?.ok && !res.canceled && typeof res.path === 'string' && res.path.trim()) {
          return res.path.trim();
        }
      } catch {
        /* ignore */
      }
    }
    return null;
  }, []);

  // ── 2.7. Wave 55 DESKTOP-4: MRU Session & Workspace Switcher state ─────────
  const [mruOpen, setMruOpen] = useState(false);
  const [mruOpenMode, setMruOpenMode] = useState<MruOpenMode>('search');
  const [mruEntries, setMruEntries] = useState<MruEntry[]>(() => loadMruStack());
  const mruEntriesRef = useRef<MruEntry[]>(mruEntries);
  mruEntriesRef.current = mruEntries;
  const [activeMruEntryId, setActiveMruEntryId] = useState<string | undefined>(undefined);

  const recordMruEntry = useCallback((entry: MruEntry, markActive = false): void => {
    const next = pushMruEntry(mruEntriesRef.current, entry);
    mruEntriesRef.current = next;
    setMruEntries(next);
    saveMruStack(next);
    if (markActive) setActiveMruEntryId(entry.id);
  }, []);

  const mergeSeededMruEntries = useCallback((candidates: readonly MruEntry[]): void => {
    if (candidates.length === 0) return;
    let next = mruEntriesRef.current;
    let changed = false;
    const existingById = new Map(next.map((item) => [item.id, item]));
    for (const candidate of candidates) {
      const existing = existingById.get(candidate.id);
      if (existing) {
        const updatedStatus = candidate.status ?? existing.status;
        const updatedStreaming = candidate.activeStreaming ?? existing.activeStreaming;
        if (
          updatedStatus !== existing.status
          || updatedStreaming !== existing.activeStreaming
          || (candidate.title && candidate.title !== existing.title)
        ) {
          next = next.map((item) =>
            item.id === candidate.id
              ? {
                  ...item,
                  title: candidate.title || item.title,
                  status: updatedStatus,
                  activeStreaming: updatedStreaming,
                }
              : item,
          );
          changed = true;
        }
      } else if (next.length < 30) {
        next = [...next, candidate];
        existingById.set(candidate.id, candidate);
        changed = true;
      }
    }
    if (changed) {
      mruEntriesRef.current = next;
      setMruEntries(next);
      saveMruStack(next);
    }
  }, []);

  const hydrateMruFromDesktop = useCallback(async (): Promise<void> => {
    const seeds: MruEntry[] = [];
    const seenWorkspaces = new Set<string>();
    const electronApi = typeof window === 'undefined' ? undefined : window.electronAPI;

    if (typeof electronApi?.listSessions === 'function') {
      try {
        const res = await electronApi.listSessions();
        const sessions = res?.ok && Array.isArray(res.data) ? res.data : [];
        for (const item of sessions.slice(0, 10)) {
          const rec = asRecord(item);
          const id = typeof rec?.id === 'string' ? rec.id : '';
          if (!id) continue;
          const ws = typeof rec?.workspaceRoot === 'string' ? rec.workspaceRoot : undefined;
          const title = typeof rec?.title === 'string' && rec.title.trim()
            ? rec.title.trim()
            : (ws ? extractWorkspaceBasename(ws) : id);
          const rawStatus = typeof rec?.status === 'string' ? rec.status : 'idle';
          const status =
            rawStatus === 'running' || rawStatus === 'queued'
              ? 'running'
              : rawStatus === 'waiting_approval'
                ? 'waiting-approval'
                : rawStatus === 'failed'
                  ? 'error'
                  : 'idle';
          const updatedAt = typeof rec?.updatedAt === 'string' ? Date.parse(rec.updatedAt) : undefined;
          seeds.push({
            id: `session:${id}`,
            title,
            kind: 'session',
            status,
            workspacePath: ws,
            activeStreaming: rawStatus === 'running',
            lastUsedAt: Number.isFinite(updatedAt) ? updatedAt : undefined,
            meta: { sessionId: id, target: 'workbench' },
          });
          if (ws && !seenWorkspaces.has(ws)) {
            seenWorkspaces.add(ws);
            seeds.push({
              id: `workspace:${ws}`,
              title: extractWorkspaceBasename(ws) || ws,
              kind: 'workspace',
              status: 'idle',
              workspacePath: ws,
              lastUsedAt: Number.isFinite(updatedAt) ? updatedAt : undefined,
              meta: { workspacePath: ws, sessionId: id },
            });
          }
        }
      } catch {
        /* ignore offline/unavailable bridge */
      }
    }

    if (typeof electronApi?.getHistory === 'function') {
      try {
        const rawHistory = await electronApi.getHistory();
        const items = extractItems(rawHistory);
        for (const item of items.slice(0, 5)) {
          const execId = typeof item.executionId === 'string' ? item.executionId : '';
          if (!execId) continue;
          const taskName =
            typeof item.taskName === 'string' && item.taskName.trim()
              ? item.taskName.trim()
              : execId;
          const rawStatus = typeof item.status === 'string' ? item.status : '';
          const status =
            rawStatus === 'running'
              ? 'running'
              : rawStatus === 'failed'
                ? 'error'
                : 'idle';
          const ts = typeof item.startTime === 'number' ? item.startTime : undefined;
          seeds.push({
            id: `execution:${execId}`,
            title: taskName,
            kind: 'execution',
            status,
            subtitle: execId,
            lastUsedAt: ts,
            meta: { executionId: execId },
          });
        }
      } catch {
        /* ignore */
      }
    }

    for (const pb of BUILTIN_WORKSTATION_PLAYBOOKS) {
      seeds.push({
        id: `playbook:${pb.id}`,
        title: pb.title,
        kind: 'playbook',
        status: 'idle',
        subtitle: pb.subtitle,
        meta: { playbookId: pb.id },
      });
    }

    mergeSeededMruEntries(seeds);
  }, [mergeSeededMruEntries]);

  useEffect(() => {
    if (mruOpen) {
      void hydrateMruFromDesktop();
    }
  }, [mruOpen, hydrateMruFromDesktop]);

  // Global renderer shortcuts for DESKTOP-4 MRU Switcher:
  //   - Ctrl+Tab / Ctrl+Shift+Tab -> quick-switch hold-and-release mode
  //   - Cmd+Shift+P (mac) / Ctrl+Shift+P -> fuzzy search mode
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Tab') {
        if (!mruOpen) {
          event.preventDefault();
          setMruOpenMode('quick-switch');
          setMruOpen(true);
        }
        return;
      }
      if (
        (event.metaKey || event.ctrlKey)
        && event.shiftKey
        && !event.altKey
        && event.key.toLowerCase() === 'p'
      ) {
        event.preventDefault();
        setMruOpenMode('search');
        setMruOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mruOpen]);

  const handleToggleMruPin = useCallback((entry: MruEntry): void => {
    const next = toggleMruPin(mruEntriesRef.current, entry.id);
    mruEntriesRef.current = next;
    setMruEntries(next);
    saveMruStack(next);
  }, []);

  const handleSelectMruEntry = useCallback(
    (entry: MruEntry): void => {
      recordMruEntry({ ...entry, lastUsedAt: Date.now() }, true);
      if (entry.kind === 'session') {
        const sessionId =
          typeof entry.meta?.sessionId === 'string'
            ? entry.meta.sessionId
            : entry.id.replace(/^session:/, '');
        if (entry.meta?.target === 'employee') {
          onSelectTab('employee');
          if (sessionId) {
            queueEmployeePopoutOpen({
              sessionId,
              ...(typeof entry.meta?.employeeId === 'string'
                ? { employeeId: entry.meta.employeeId }
                : {}),
            });
            window.requestAnimationFrame(() => {
              window.requestAnimationFrame(() => drainPendingEmployeePopoutOpen());
            });
          }
          return;
        }
        onSelectTab('workbench');
        if (sessionId) {
          requestWorkbenchFocus(sessionId);
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => drainPendingWorkbenchFocus());
          });
        }
        return;
      }
      if (entry.kind === 'workspace') {
        const ws =
          entry.workspacePath
          ?? (typeof entry.meta?.workspacePath === 'string' ? entry.meta.workspacePath : '');
        if (ws) {
          setWorkspaceRulesPath(ws);
          notifyActiveWorkspaceChanged({ workspacePath: ws });
        }
        onSelectTab('workbench');
        if (typeof entry.meta?.sessionId === 'string' && entry.meta.sessionId) {
          requestWorkbenchFocus(entry.meta.sessionId);
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => drainPendingWorkbenchFocus());
          });
        }
        return;
      }
      if (entry.kind === 'execution') {
        const execId =
          typeof entry.meta?.executionId === 'string'
            ? entry.meta.executionId
            : entry.id.replace(/^execution:/, '');
        if (execId) {
          openHistoryDeepLink(execId);
        } else {
          onSelectTab('history');
        }
        return;
      }
      if (entry.kind === 'playbook') {
        const playbookId =
          typeof entry.meta?.playbookId === 'string'
            ? entry.meta.playbookId
            : entry.id.replace(/^playbook:/, '');
        setSelectedPlaybookId(playbookId || undefined);
        setPlaybooksOpen(true);
      }
    },
    [onSelectTab, recordMruEntry],
  );

  const handleDiagnoseDetectedError = useCallback(
    (prompt: string, _detection: DetectedErrorSnippet): void => {
      setDetectedSourceText(null);
      requestEmployeePrefill({ prompt, source: 'smart-error-detector' });
      onSelectTab('employee');
    },
    [onSelectTab],
  );

  // ── 4. FocusFilterPill + Silent Digest state ───────────────────────────────
  const [focusConfig, setFocusConfig] = useState<FocusFilterConfig>(() =>
    loadFocusFilterConfig(),
  );
  const focusConfigRef = useRef<FocusFilterConfig>(focusConfig);
  focusConfigRef.current = focusConfig;
  const userEditedFocusRef = useRef(false);
  const [digestState, setDigestState] = useState<SilentDigestState>(() =>
    createEmptySilentDigestState(),
  );
  const [digestOpen, setDigestOpen] = useState(false);

  // Hydrate Focus/DND state from main-process Notifier first (preserving tray-enabled DND),
  // and subscribe to live focus-mode pushes from tray toggles / auto-expiry.
  useEffect(() => {
    let alive = true;
    const electronApi = typeof window === 'undefined' ? undefined : window.electronAPI;
    const getFocusMode = electronApi?.getFocusMode;
    if (typeof getFocusMode === 'function') {
      void Promise.resolve(getFocusMode())
        .then((res) => {
          if (!alive || userEditedFocusRef.current) return;
          if (res?.ok && res.mode && res.mode !== 'all') {
            const hydrated: FocusFilterConfig = {
              ...focusConfigRef.current,
              mode: res.mode,
              expiresAtMs: typeof res.untilMs === 'number' ? res.untilMs : null,
              updatedAtMs: Date.now(),
            };
            focusConfigRef.current = hydrated;
            setFocusConfig(hydrated);
            saveFocusFilterConfig(hydrated);
            return;
          }
          if (focusConfigRef.current.mode !== 'all') {
            syncFocusModeToMain(focusConfigRef.current);
          }
        })
        .catch(() => {
          if (alive && !userEditedFocusRef.current && focusConfigRef.current.mode !== 'all') {
            syncFocusModeToMain(focusConfigRef.current);
          }
        });
    } else if (focusConfigRef.current.mode !== 'all') {
      syncFocusModeToMain(focusConfigRef.current);
    }

    const offFocusChanged = electronApi?.onFocusModeChanged?.((state) => {
      if (!alive || !state?.mode) return;
      const next: FocusFilterConfig = {
        ...focusConfigRef.current,
        mode: state.mode,
        expiresAtMs: typeof state.untilMs === 'number' ? state.untilMs : null,
        updatedAtMs: Date.now(),
      };
      focusConfigRef.current = next;
      setFocusConfig(next);
      saveFocusFilterConfig(next);
      if (state.mode === 'all') {
        setDigestState(createEmptySilentDigestState());
      }
    });

    return () => {
      alive = false;
      offFocusChanged?.();
    };
  }, []);

  const handleFocusConfigChange = useCallback((nextConfig: FocusFilterConfig): void => {
    userEditedFocusRef.current = true;
    focusConfigRef.current = nextConfig;
    setFocusConfig(nextConfig);
    saveFocusFilterConfig(nextConfig);
    syncFocusModeToMain(nextConfig);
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
      setPlaybookInitialInput(
        typeof detail?.initialInput === 'string' && detail.initialInput.trim()
          ? detail.initialInput.trim()
          : null,
      );
      setPlaybooksOpen(true);
    };
    const onOpenVaultDoctor = (event: Event): void => {
      const detail = (event as CustomEvent<OpenVaultDoctorDetail | undefined>).detail;
      setVaultDoctorTab(detail?.tab === 'vault' ? 'vault' : 'doctor');
      setVaultDoctorOpen(true);
    };
    const onOpenLocalBrowserInspector = (event: Event): void => {
      const detail = (event as CustomEvent<OpenLocalBrowserInspectorDetail | undefined>).detail;
      if (detail && typeof detail.url === 'string' && detail.url.trim()) {
        setBrowserInitialUrl(detail.url.trim());
      }
      setBrowserOpen(true);
    };
    const onOpenRunbooks = (): void => {
      setRunbookEntries(ensureDefaultOfflineRunbooks());
      setRunbooksOpen(true);
    };
    const onOpenWorkspaceRules = (event: Event): void => {
      const detail = (event as CustomEvent<OpenWorkspaceRulesDetail | undefined>).detail;
      if (detail && typeof detail.workspacePath === 'string' && detail.workspacePath.trim()) {
        setWorkspaceRulesPath(detail.workspacePath.trim());
      }
      setWorkspaceRulesOpen(true);
    };
    const onActiveWorkspaceChanged = (event: Event): void => {
      const detail = (event as CustomEvent<ActiveWorkspaceChangedDetail | undefined>).detail;
      if (!detail) return;
      if (typeof detail.workspacePath === 'string' && detail.workspacePath.trim()) {
        const ws = detail.workspacePath.trim();
        setWorkspaceRulesPath(ws);
        recordMruEntry({
          id: `workspace:${ws}`,
          title: extractWorkspaceBasename(ws) || ws,
          kind: 'workspace',
          status: detail.status ?? 'idle',
          workspacePath: ws,
          lastUsedAt: Date.now(),
          meta: {
            workspacePath: ws,
            ...(detail.sessionId ? { sessionId: detail.sessionId } : {}),
          },
        });
      }
      if (typeof detail.sessionId === 'string' && detail.sessionId.trim()) {
        const sid = detail.sessionId.trim();
        const ws = typeof detail.workspacePath === 'string' && detail.workspacePath.trim()
          ? detail.workspacePath.trim()
          : undefined;
        recordMruEntry(
          {
            id: `session:${sid}`,
            title:
              typeof detail.sessionTitle === 'string' && detail.sessionTitle.trim()
                ? detail.sessionTitle.trim()
                : (ws ? extractWorkspaceBasename(ws) : sid),
            kind: 'session',
            status: detail.status ?? 'idle',
            workspacePath: ws,
            activeStreaming: detail.status === 'running',
            lastUsedAt: Date.now(),
            meta: { sessionId: sid, target: 'workbench' },
          },
          true,
        );
      }
    };
    const onOpenFileTriggers = (): void => {
      setFileTriggersOpen(true);
    };
    const onOpenMruSwitcher = (event: Event): void => {
      const detail = (event as CustomEvent<OpenMruSwitcherDetail | undefined>).detail;
      setMruOpenMode(detail?.mode === 'quick-switch' ? 'quick-switch' : 'search');
      setMruOpen(true);
    };
    const onMruVisit = (event: Event): void => {
      const detail = (event as CustomEvent<MruVisitDetail | undefined>).detail;
      if (!detail?.id) return;
      recordMruEntry({ ...detail, lastUsedAt: Date.now() }, true);
    };
    const onScanError = (): void => {
      void handleManualErrorScan();
    };
    const onReportError = (event: Event): void => {
      const detail = (event as CustomEvent<ReportErrorSnippetDetail | undefined>).detail;
      if (detail?.text) inspectCandidateText(detail.text);
    };
    const onCycleFocus = (): void => {
      const next = cycleFocusMode(focusConfigRef.current, Date.now());
      handleFocusConfigChange(next);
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
    window.addEventListener(DESKTOP_OPEN_VAULT_DOCTOR_EVENT, onOpenVaultDoctor);
    window.addEventListener(DESKTOP_OPEN_LOCAL_BROWSER_INSPECTOR_EVENT, onOpenLocalBrowserInspector);
    window.addEventListener(DESKTOP_OPEN_WORKSPACE_RULES_EVENT, onOpenWorkspaceRules);
    window.addEventListener(DESKTOP_ACTIVE_WORKSPACE_CHANGED_EVENT, onActiveWorkspaceChanged);
    const onToggleToolkit = (): void => {
      setToolkitOpen((prev) => !prev);
    };
    window.addEventListener(DESKTOP_OPEN_FILE_TRIGGERS_EVENT, onOpenFileTriggers);
    window.addEventListener(DESKTOP_OPEN_MRU_SWITCHER_EVENT, onOpenMruSwitcher);
    window.addEventListener(DESKTOP_MRU_VISIT_EVENT, onMruVisit);
    window.addEventListener(DESKTOP_SCAN_ERROR_EVENT, onScanError);
    window.addEventListener(DESKTOP_REPORT_ERROR_EVENT, onReportError);
    window.addEventListener(DESKTOP_CYCLE_FOCUS_EVENT, onCycleFocus);
    window.addEventListener(DESKTOP_NL_INTENT_EVENT, onNlIntent);
    window.addEventListener(DESKTOP_TOGGLE_WORKSTATION_TOOLKIT_EVENT, onToggleToolkit);
    return () => {
      window.removeEventListener(DESKTOP_OPEN_PLAYBOOKS_EVENT, onOpenPlaybooks);
      window.removeEventListener(DESKTOP_OPEN_RUNBOOKS_EVENT, onOpenRunbooks);
      window.removeEventListener(DESKTOP_OPEN_VAULT_DOCTOR_EVENT, onOpenVaultDoctor);
      window.removeEventListener(DESKTOP_OPEN_LOCAL_BROWSER_INSPECTOR_EVENT, onOpenLocalBrowserInspector);
      window.removeEventListener(DESKTOP_OPEN_WORKSPACE_RULES_EVENT, onOpenWorkspaceRules);
      window.removeEventListener(DESKTOP_ACTIVE_WORKSPACE_CHANGED_EVENT, onActiveWorkspaceChanged);
      window.removeEventListener(DESKTOP_OPEN_FILE_TRIGGERS_EVENT, onOpenFileTriggers);
      window.removeEventListener(DESKTOP_OPEN_MRU_SWITCHER_EVENT, onOpenMruSwitcher);
      window.removeEventListener(DESKTOP_MRU_VISIT_EVENT, onMruVisit);
      window.removeEventListener(DESKTOP_SCAN_ERROR_EVENT, onScanError);
      window.removeEventListener(DESKTOP_REPORT_ERROR_EVENT, onReportError);
      window.removeEventListener(DESKTOP_CYCLE_FOCUS_EVENT, onCycleFocus);
      window.removeEventListener(DESKTOP_NL_INTENT_EVENT, onNlIntent);
      window.removeEventListener(DESKTOP_TOGGLE_WORKSTATION_TOOLKIT_EVENT, onToggleToolkit);
    };
  }, [
    handleFocusConfigChange,
    handleManualErrorScan,
    inspectCandidateText,
    onCycleTheme,
    onSelectTab,
    recordMruEntry,
  ]);

  const showOfflinePrompt = isOffline && !offlinePromptDismissed && !runbooksOpen;
  const activeAlertCount =
    (detectedSourceText ? 1 : 0)
    + (showOfflinePrompt ? 1 : 0)
    + (pendingSopTrigger ? 1 : 0);
  const activeAlertKind: 'error' | 'offline' | 'focus' | null = detectedSourceText
    ? 'error'
    : showOfflinePrompt
      ? 'offline'
      : focusConfig.mode !== 'all'
        ? 'focus'
        : null;

  useEffect(() => {
    notifyWorkstationToolkitState({
      open: toolkitOpen,
      hasAlert: activeAlertCount > 0 || focusConfig.mode !== 'all',
      alertCount: activeAlertCount,
      alertKind: activeAlertKind,
    });
  }, [activeAlertCount, activeAlertKind, focusConfig.mode, toolkitOpen]);

  useEffect(() => {
    if (!toolkitOpen || typeof document === 'undefined') return undefined;
    const panel = toolkitRef.current;
    if (!panel) return undefined;
    const trigger = '[data-testid="desktop-workstation-trigger"]';
    toolkitTrigger.current = document.activeElement instanceof HTMLElement
      && document.activeElement.matches(trigger) ? document.activeElement : null;
    panel.focus({ preventScroll: true });
    // 专注模式菜单由 Radix Portal 放在 body 下；通过触发器的 aria-controls
    // 关联子浮层。选项点击或第一层 Esc 不能连同整个工具箱一起关闭。
    const nestedPopover = (): HTMLElement | null => {
      const id = panel.querySelector('[aria-expanded="true"][aria-controls]')?.getAttribute('aria-controls');
      return id ? document.getElementById(id) : null;
    };
    const onOutside = (event: PointerEvent | FocusEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panel.contains(target) || nestedPopover()?.contains(target)) return;
      if (target instanceof Element && target.closest(trigger)) return;
      setToolkitOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || nestedPopover()) return;
      event.preventDefault();
      event.stopPropagation();
      closeToolkit();
    };
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('focusin', onOutside);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('focusin', onOutside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [toolkitOpen, closeToolkit]);

  const enabledTriggerCount = fileTriggerRules.filter((r) => r.enabled).length;
  const hasPopoverNotices = Boolean(
    statusNotice || pendingSopTrigger || showOfflinePrompt || detectedSourceText,
  );
  const toolkitActionBtnClass =
    'inline-flex h-10 w-full items-center justify-between gap-2 rounded-lg border border-border-subtle bg-subtle/50 px-3 text-left text-ui-caption font-medium text-fg-secondary transition-colors duration-fast hover:border-border-default hover:bg-subtle hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring motion-reduce:transition-none cursor-pointer';

  return (
    <>
      {/* On-Demand Workstation Toolkit Popover (0px permanent chrome, 0 floating overlaps!) */}
      {toolkitOpen ? (
        <div
          ref={toolkitRef}
          id="desktop-workstation-popover"
          tabIndex={-1}
          role="dialog"
          aria-label={copy.barAria}
          data-testid="desktop-workstation-popover"
          className="app-no-drag fixed right-3 top-[50px] z-50 max-h-[calc(100vh-64px)] w-[400px] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-xl border border-border-default bg-popover p-3.5 text-fg-primary shadow-xl focus:outline-none"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-border-subtle pb-2">
            <span className="truncate text-sm font-semibold text-fg-primary">
              {copy.barAria}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <FocusFilterPill
                config={focusConfig}
                onConfigChange={handleFocusConfigChange}
                suppressedCount={digestState.totalSuppressed}
                suppressedCriticalCount={digestState.criticalSuppressed}
                onOpenDigest={() => {
                  setToolkitOpen(false);
                  setDigestOpen(true);
                }}
                locale={locale}
              />
              <button
                type="button"
                aria-label={copy.digestClose}
                onClick={closeToolkit}
                className="inline-flex size-8 items-center justify-center rounded-md text-fg-muted transition-colors duration-fast hover:bg-menu-hover hover:text-fg-primary motion-reduce:transition-none cursor-pointer"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div
            role="group"
            aria-label={copy.barAria}
            data-testid="desktop-workstation-bar"
            className="grid grid-cols-2 gap-1.5"
          >
            <button
              type="button"
              data-testid="desktop-playbooks-trigger"
              title={copy.playbooksTip}
              onClick={() => {
                setToolkitOpen(false);
                setSelectedPlaybookId(undefined);
                setPlaybookInitialInput(null);
                setPlaybooksOpen(true);
              }}
              className={toolkitActionBtnClass}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Play className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate">{copy.playbooksBtn}</span>
              </span>
            </button>

            <button
              type="button"
              data-testid="desktop-runbooks-trigger"
              title={copy.runbooksTip}
              onClick={() => {
                setToolkitOpen(false);
                setRunbookEntries(ensureDefaultOfflineRunbooks());
                setRunbooksOpen(true);
              }}
              className={cn(
                toolkitActionBtnClass,
                isOffline && 'border-warning/40 bg-warning-soft text-warning hover:bg-warning-soft/80 hover:text-warning',
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {isOffline ? (
                  <WifiOff className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <BookOpen className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                )}
                <span className="truncate">{copy.runbooksBtn}</span>
              </span>
              <span className="shrink-0 font-mono text-ui-xs tabular-nums text-fg-muted">
                {runbookEntries.length}
              </span>
            </button>

            <button
              type="button"
              data-testid="desktop-workspace-rules-trigger"
              title={copy.workspaceRulesTip}
              onClick={() => {
                setToolkitOpen(false);
                setWorkspaceRulesOpen(true);
              }}
              className={toolkitActionBtnClass}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <BookMarked className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                <span className="truncate">{copy.workspaceRulesBtn}</span>
              </span>
            </button>

            <button
              type="button"
              data-testid="desktop-file-triggers-trigger"
              title={copy.fileTriggersTip}
              onClick={() => {
                setToolkitOpen(false);
                setFileTriggersOpen(true);
              }}
              className={toolkitActionBtnClass}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Radio className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                <span className="truncate">{copy.fileTriggersBtn}</span>
              </span>
              {enabledTriggerCount > 0 ? (
                <span className="shrink-0 font-mono text-ui-xs tabular-nums text-fg-muted">
                  {enabledTriggerCount}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              data-testid="desktop-mru-switcher-trigger"
              title={copy.mruSwitcherTip}
              onClick={() => {
                setToolkitOpen(false);
                setMruOpenMode('search');
                setMruOpen(true);
              }}
              className={toolkitActionBtnClass}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ArrowLeftRight className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                <span className="truncate">{copy.mruSwitcherBtn}</span>
              </span>
            </button>

            <button
              type="button"
              data-testid="desktop-scan-error-trigger"
              title={copy.scanErrorTip}
              onClick={() => {
                void handleManualErrorScan();
              }}
              className={toolkitActionBtnClass}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ScanSearch className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                <span className="truncate">{copy.scanErrorBtn}</span>
              </span>
            </button>

            <button
              type="button"
              data-testid="desktop-doctor-trigger"
              title={copy.doctorTip}
              onClick={() => {
                setToolkitOpen(false);
                setVaultDoctorTab('doctor');
                setVaultDoctorOpen(true);
              }}
              className={toolkitActionBtnClass}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Stethoscope className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                <span className="truncate">{copy.doctorBtn}</span>
              </span>
            </button>

            <button
              type="button"
              data-testid="desktop-vault-trigger"
              title={copy.vaultTip}
              onClick={() => {
                setToolkitOpen(false);
                setVaultDoctorTab('vault');
                setVaultDoctorOpen(true);
              }}
              className={toolkitActionBtnClass}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ShieldCheck className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                <span className="truncate">{copy.vaultBtn}</span>
              </span>
            </button>

            <button
              type="button"
              data-testid="desktop-local-browser-trigger"
              title={copy.browserInspectorTip}
              onClick={() => {
                setToolkitOpen(false);
                setBrowserOpen(true);
              }}
              className={cn(toolkitActionBtnClass, 'col-span-2')}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Globe className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                <span className="truncate">{copy.browserInspectorBtn}</span>
              </span>
            </button>
          </div>

          {hasPopoverNotices ? (
            <div className="mt-2.5 space-y-2 border-t border-border-subtle pt-2.5">
              {statusNotice ? (
                <div
                  role="status"
                  aria-live="polite"
                  data-testid="desktop-workstation-notice"
                  className="rounded-lg border border-border-subtle bg-subtle/70 px-2.5 py-1.5 text-ui-xs text-fg-secondary"
                >
                  {statusNotice}
                </div>
              ) : null}

              {pendingSopTrigger ? (
                <div
                  className="flex items-center justify-between gap-2 rounded-lg border border-accent/35 bg-accent-soft/40 px-2.5 py-1.5 text-ui-xs"
                  data-testid="desktop-file-trigger-sop-cta"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setPendingSopTrigger(null);
                      setToolkitOpen(false);
                      if (isOffline) {
                        setRunbookEntries(ensureDefaultOfflineRunbooks());
                        setRunbooksOpen(true);
                      } else {
                        onSelectTab('console');
                      }
                    }}
                    className="inline-flex h-6 min-h-[var(--control-h-xs)] items-center gap-1 rounded-md border border-accent/40 bg-accent-soft px-2 text-ui-xs font-medium text-accent transition-colors duration-fast hover:bg-accent-soft/80 motion-reduce:transition-none cursor-pointer"
                  >
                    <span>
                      {isOffline ? copy.fileTriggerSopActionOffline : copy.fileTriggerSopActionOnline}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={copy.digestClose}
                    onClick={() => setPendingSopTrigger(null)}
                    className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted transition-colors duration-fast hover:bg-subtle hover:text-fg-primary motion-reduce:transition-none cursor-pointer"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : null}

              {showOfflinePrompt ? (
                <div
                  role="status"
                  aria-live="polite"
                  data-testid="desktop-offline-runbook-prompt"
                  className="flex flex-col gap-2 rounded-lg border border-warning/35 bg-warning-soft/50 px-3 py-2.5 text-ui-caption text-fg-primary"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <WifiOff className="size-[15px] shrink-0 text-warning" aria-hidden="true" />
                    <span className="font-semibold text-warning">{copy.offlinePromptTitle}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid="desktop-offline-runbook-open"
                      onClick={() => {
                        setToolkitOpen(false);
                        setRunbooksOpen(true);
                      }}
                    >
                      <BookOpen className="size-3" aria-hidden="true" />
                      <span>{copy.offlinePromptAction}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="desktop-offline-runbook-dismiss"
                      onClick={() => setOfflinePromptDismissed(true)}
                    >
                      <X className="size-3" aria-hidden="true" />
                      <span>{copy.offlinePromptDismiss}</span>
                    </Button>
                  </div>
                </div>
              ) : null}

              {detectedSourceText ? (
                <SmartErrorDetectorBanner
                  clipboardText={detectedSourceText}
                  onDiagnose={(prompt, detection) => {
                    setToolkitOpen(false);
                    handleDiagnoseDetectedError(prompt, detection);
                  }}
                  onDismiss={() => setDetectedSourceText(null)}
                  locale={locale}
                  className="flex-wrap shadow-none"
                />
              ) : null}
            </div>
          ) : null}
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

      {/* Local Workspace Rules Drawer */}
      <LocalWorkspaceRulesDrawer
        open={workspaceRulesOpen}
        onOpenChange={setWorkspaceRulesOpen}
        workspacePath={workspaceRulesPath}
        locale={locale}
        onConfigChange={(config, addendum) => {
          notifyWorkspaceRulesChanged({
            workspacePath: config.workspacePath,
            ruleCount: addendum.ruleCount,
          });
        }}
      />

      {/* Wave 55 DESKTOP-3: Local File-Watch Automation Triggers Drawer */}
      <FileWatchTriggersDrawer
        open={fileTriggersOpen}
        onOpenChange={setFileTriggersOpen}
        workspacePath={workspaceRulesPath}
        rules={fileTriggerRules}
        statuses={fileTriggerStatuses}
        history={fileTriggerHistory}
        targetOptions={fileTriggerTargetOptions}
        locale={locale}
        onRulesChange={handleFileTriggersChange}
        onSimulateEvent={handleSimulateFileTrigger}
        onClearHistory={handleClearFileTriggerHistory}
        onPickDirectory={handlePickFileTriggerDirectory}
      />

      {/* Wave 55 DESKTOP-4: MRU Session & Workspace Switcher Overlay */}
      <MruSessionSwitcherOverlay
        open={mruOpen}
        onOpenChange={setMruOpen}
        entries={mruEntries}
        activeEntryId={activeMruEntryId}
        openMode={mruOpenMode}
        holdModifier="Control"
        locale={locale}
        onSelect={handleSelectMruEntry}
        onTogglePin={handleToggleMruPin}
      />

      {/* Wave 56 DESKTOP-1: Local Workstation Doctor & Encrypted Backup Vault Drawer */}
      <DesktopVaultAndDoctorDrawer
        open={vaultDoctorOpen}
        onOpenChange={setVaultDoctorOpen}
        defaultTab={vaultDoctorTab}
        locale={locale}
        onCopyReport={(markdown) => copyDoctorReportViaDesktopBridge(markdown)}
        onVaultImported={(res) => {
          flashNotice(copy.vaultImportedToast(res.fileName, res.configApplied));
        }}
      />

      {/* Wave 58 DESKTOP-1: Managed Local Co-Browsing Snapshot & Read-Only Console/DOM Inspector */}
      <LocalBrowserPreviewDrawer
        open={browserOpen}
        onOpenChange={setBrowserOpen}
        initialUrl={browserInitialUrl}
        locale={locale}
        onDiagnoseErrors={(payload) => {
          requestWorkbenchPrefill({
            prompt: payload.promptText,
            source: payload.kind,
          });
          onSelectTab('workbench');
        }}
      />

      {/* Workstation Scenario Playbook Launcher Dialog */}
      <Dialog
        open={playbooksOpen}
        onOpenChange={(nextOpen) => {
          setPlaybooksOpen(nextOpen);
          if (!nextOpen) setPlaybookInitialInput(null);
        }}
      >
        <DialogContent
          className="max-h-[86vh] max-w-4xl overflow-y-auto rounded-2xl border border-border-default bg-panel p-5 shadow-xl"
          data-testid="desktop-playbooks-dialog"
        >
          <DialogTitle className="sr-only">{copy.playbooksDialogTitle}</DialogTitle>
          <DialogDescription className="sr-only">{copy.playbooksDialogDesc}</DialogDescription>
          {playbookInitialInput ? (
            <div
              data-testid="desktop-playbooks-trigger-context"
              className="mb-3 flex items-start justify-between gap-2 rounded-lg border border-info/30 bg-info-soft/60 px-3 py-2 text-ui-xs text-fg-primary"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="font-medium text-info">{copy.playbookTriggerContextLabel}</div>
                <pre className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words font-mono text-ui-xs text-fg-secondary">
                  {playbookInitialInput}
                </pre>
              </div>
              <button
                type="button"
                aria-label={copy.digestClose}
                onClick={() => setPlaybookInitialInput(null)}
                className="inline-flex size-5 shrink-0 items-center justify-center rounded text-fg-muted transition-colors duration-fast hover:bg-subtle hover:text-fg-primary motion-reduce:transition-none cursor-pointer"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}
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
