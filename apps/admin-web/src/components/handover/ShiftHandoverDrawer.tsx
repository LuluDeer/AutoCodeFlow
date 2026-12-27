// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1964 > 900、ShiftHandoverDrawer@L539 函数体 1534 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 企业运维「一键值班交接单」抽屉（INNOV-6，对接 `POST /api/shift-handover/generate`）。
 *
 * 核心能力：
 * 1. 顶部交接参数条：班次窗口分段（8h / 12h / 24h）+ 交班人备注输入框 + 「生成交接单」按钮；
 * 2. 醒目 Kill-Switch 熔断警示条 + SHA-256 防篡改摘要微标（支持点击复制完整哈希）；
 * 3. 交互式「接班人逐项核对清单」：勾选进度条（如 `3 / 5 已确认`），点击条目直达对应治理页；
 * 4. 分区折叠卡展示：未结数字员工会话、待处理审批、未恢复失败任务、近期入站触发与 Markdown 原文预览；
 * 5. 底部固定操作栏：「一键复制 Markdown 交接单」+「下载 .md 档案」。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Collapse,
  Drawer,
  Empty,
  Input,
  Progress,
  Segmented,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { CollapseProps } from 'antd';
import {
  AuditOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  FileMarkdownOutlined,
  FileTextOutlined,
  ReloadOutlined,
  RightOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  ThunderboltOutlined,
  UserOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import {
  SHIFT_HANDOVER_DEFAULT_WINDOW_HOURS,
  SHIFT_HANDOVER_NOTE_MAX_LENGTH,
  SHIFT_HANDOVER_WINDOW_PRESETS,
  generateShiftHandover,
} from '../../api/shiftHandover';
import StateError from '../StateError';
import { useReducedMotion } from '../feedback/useReducedMotion';
import { useIsMobile } from '../../hooks/useIsMobile';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text, Paragraph } = Typography;

/* ── 后端契约类型（与 INNOV-5 `ShiftHandoverDossierDto` 严格对齐，由 api/shiftHandover.ts 重导出） ── */

export type ShiftHandoverWindowHours = 8 | 12 | 24;
export type ShiftHandoverLang = 'zh' | 'en';
export type ShiftHandoverSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info' | string;

export interface ShiftHandoverGenerateRequest {
  windowHours?: number;
  outgoingNote?: string;
  lang?: ShiftHandoverLang;
  includeCompletedSummary?: boolean;
}

export interface ShiftHandoverGeneratedByUser {
  id?: string;
  username?: string;
  displayName?: string | null;
  email?: string | null;
}

export type ShiftHandoverGeneratedBy = string | ShiftHandoverGeneratedByUser;

export interface ShiftHandoverKillSwitchDetail {
  globalPaused?: boolean;
  globalReason?: string | null;
  activeProjectCount?: number;
  reason?: string | null;
  summary?: string | null;
}

export type ShiftHandoverKillSwitchSummary = string | ShiftHandoverKillSwitchDetail | null;

export interface ShiftHandoverActiveSession {
  sessionId: string;
  title: string;
  status: string;
  employeeName?: string | null;
  updatedAt: string;
  id?: string;
  projectName?: string | null;
  currentStep?: string | null;
  route?: string | null;
}

export interface ShiftHandoverPendingApproval {
  approvalId: string;
  toolName: string;
  sessionId: string;
  waitingMinutes: number;
  riskHint?: string | null;
  id?: string;
  title?: string | null;
  kind?: string | null;
  severity?: ShiftHandoverSeverity | null;
  requesterName?: string | null;
  createdAt?: string | null;
  route?: string | null;
}

export interface ShiftHandoverUnresolvedFailure {
  taskId: string;
  taskName: string;
  executionId: string;
  exitCode?: number | null;
  failedAt: string;
  errorPreview?: string | null;
  id?: string;
  status?: string | null;
  failCount?: number | null;
  errorSummary?: string | null;
  projectName?: string | null;
  route?: string | null;
}

export interface ShiftHandoverRecentTrigger {
  triggerId: string;
  name: string;
  recentCount: number;
  failedCount: number;
  id?: string;
  source?: string | null;
  status?: string | null;
  summary?: string | null;
  triggeredAt?: string | null;
  route?: string | null;
}

export interface ShiftHandoverChecklistItem {
  id: string;
  severity: ShiftHandoverSeverity;
  textZh: string;
  textEn: string;
  route?: string | null;
  title?: string | null;
  detailZh?: string | null;
  detailEn?: string | null;
  detail?: string | null;
  category?: string | null;
  count?: number | null;
  checked?: boolean;
  completed?: boolean;
}

export interface ShiftHandoverCompletedSummary {
  succeededExecutions: number;
  failedExecutions: number;
  succeededSessions: number;
  failedSessions: number;
}

export interface ShiftHandoverPacket {
  generatedAt: string;
  windowHours: number;
  generatedBy: ShiftHandoverGeneratedBy;
  integritySha256: string;
  killSwitchActive: boolean;
  killSwitchSummary?: ShiftHandoverKillSwitchSummary;
  activeSessions: ShiftHandoverActiveSession[];
  pendingApprovals: ShiftHandoverPendingApproval[];
  unresolvedFailures: ShiftHandoverUnresolvedFailure[];
  recentTriggers: ShiftHandoverRecentTrigger[];
  checklist: ShiftHandoverChecklistItem[];
  outgoingNote?: string | null;
  completedSummary?: ShiftHandoverCompletedSummary;
  markdown: string;
  degradedSections: string[];
}

export type ShiftHandoverDossier = ShiftHandoverPacket;

export interface ShiftHandoverDrawerProps {
  /** 是否打开交接单抽屉。 */
  open: boolean;
  /** 关闭抽屉回调。 */
  onClose: () => void;
  /** 默认班次统计窗口（8 / 12 / 24 小时），默认 12 小时（与后端一致）。 */
  defaultWindowHours?: ShiftHandoverWindowHours;
  /** 预设交班人备注（可选）。 */
  defaultOutgoingNote?: string;
  /** 首次打开抽屉时是否自动拉取当前班次交接单，默认 true。 */
  autoGenerateOnOpen?: boolean;
  /** 交接单生成成功回调（可选）。 */
  onGenerated?: (packet: ShiftHandoverPacket) => void;
}

/* ── 内部纯辅助函数（不导出，保持 react-refresh 边界干净） ───────────────── */

type BiFn = (zh: string, en: string) => string;

const DEFAULT_EXPANDED_SECTION_KEYS = [
  'activeSessions',
  'pendingApprovals',
  'unresolvedFailures',
] as const;

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveSafeRoute(route: string | null | undefined, fallback = '/ops-briefing'): string {
  const trimmed = nonEmptyString(route);
  if (trimmed && trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  return fallback;
}

function formatGeneratedBy(generatedBy: ShiftHandoverGeneratedBy | undefined, bi: BiFn): string {
  if (!generatedBy) return bi('未知操作人', 'Unknown operator');
  if (typeof generatedBy === 'string') {
    return nonEmptyString(generatedBy) ?? bi('未知操作人', 'Unknown operator');
  }
  return (
    nonEmptyString(generatedBy.displayName) ??
    nonEmptyString(generatedBy.username) ??
    nonEmptyString(generatedBy.email) ??
    nonEmptyString(generatedBy.id) ??
    bi('未知操作人', 'Unknown operator')
  );
}

function formatKillSwitchSummary(
  summary: ShiftHandoverKillSwitchSummary | undefined,
  bi: BiFn,
): string {
  if (!summary) {
    return bi(
      '当前存在生效中的紧急停机闸，接班人请先确认停机原因、受影响范围与预计解冻窗口。',
      'An emergency Kill-Switch is currently active. Verify halt reason, impact scope, and planned resume window before taking over.',
    );
  }
  if (typeof summary === 'string') {
    return (
      nonEmptyString(summary) ??
      bi(
        '当前存在生效中的紧急停机闸，请接班人优先核查。',
        'Emergency Kill-Switch active; verify impact before takeover.',
      )
    );
  }
  const direct = nonEmptyString(summary.summary) ?? nonEmptyString(summary.reason);
  if (direct) return direct;

  const parts: string[] = [];
  if (summary.globalPaused) {
    const globalReason = nonEmptyString(summary.globalReason);
    parts.push(
      globalReason
        ? bi(`全局停机：${globalReason}`, `Global halt: ${globalReason}`)
        : bi('全局执行已暂停', 'Global execution paused'),
    );
  }
  if (typeof summary.activeProjectCount === 'number' && summary.activeProjectCount > 0) {
    parts.push(
      bi(
        `${summary.activeProjectCount} 个项目级熔断生效`,
        `${summary.activeProjectCount} project-level kill-switches active`,
      ),
    );
  }
  if (parts.length > 0) {
    const sep = bi('；', '; ');
    return parts.join(sep);
  }
  return bi(
    '当前存在生效中的紧急停机闸，请接班人优先核查。',
    'Emergency Kill-Switch active; verify impact before takeover.',
  );
}

function formatShortSha256(digest: string | null | undefined): string {
  const clean = nonEmptyString(digest);
  if (!clean) return '—';
  if (clean.length <= 20) return clean;
  return `${clean.slice(0, 12)}…${clean.slice(-8)}`;
}

function formatWindowLabel(windowHours: number, bi: BiFn): string {
  return bi(`近 ${windowHours} 小时`, `Last ${windowHours}h`);
}

function formatWaitMinutes(minutes: number | null | undefined, bi: BiFn): string | null {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) {
    return null;
  }
  const rounded = Math.round(minutes);
  if (rounded < 1) return bi('不足 1 分钟', '< 1 min');
  if (rounded < 60) return bi(`已等 ${rounded} 分钟`, `Waiting ${rounded}m`);
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  return mins > 0
    ? bi(`已等 ${hours} 小时 ${mins} 分`, `Waiting ${hours}h ${mins}m`)
    : bi(`已等 ${hours} 小时`, `Waiting ${hours}h`);
}

function resolveDegradedSectionLabel(section: string, bi: BiFn): string {
  switch (section.toLowerCase()) {
    case 'kill_switch':
    case 'killswitch':
    case 'kill-switch':
      return bi('紧急停机闸', 'Kill-Switch');
    case 'sessions':
    case 'activesessions':
    case 'active_sessions':
    case 'active-sessions':
      return bi('未结数字员工会话', 'Active Employee Sessions');
    case 'approvals':
    case 'pendingapprovals':
    case 'pending_approvals':
    case 'pending-approvals':
      return bi('待处理审批', 'Pending Approvals');
    case 'failures':
    case 'executions':
    case 'unresolvedfailures':
    case 'unresolved_failures':
    case 'unresolved-failures':
      return bi('未恢复失败任务', 'Unresolved Failed Tasks');
    case 'triggers':
    case 'recenttriggers':
    case 'recent_triggers':
    case 'recent-triggers':
    case 'inbound_triggers':
      return bi('近期入站触发', 'Recent Inbound Triggers');
    case 'completedsummary':
    case 'completed_summary':
      return bi('已完成作业统计', 'Completed Summary');
    default:
      return section;
  }
}

function resolveSeverityTag(
  severity: ShiftHandoverSeverity | null | undefined,
  bi: BiFn,
): { color: string; label: string } | null {
  const normalized = nonEmptyString(severity)?.toLowerCase();
  if (!normalized) return null;
  if (normalized === 'critical' || normalized === 'p0' || normalized === 'blocker') {
    return { color: 'error', label: bi('阻断', 'Critical') };
  }
  if (
    normalized === 'high' ||
    normalized === 'p1' ||
    normalized === 'warning' ||
    normalized === 'warn'
  ) {
    return { color: 'warning', label: bi('高优先', 'High') };
  }
  if (normalized === 'medium' || normalized === 'p2') {
    return { color: 'processing', label: bi('中优先', 'Medium') };
  }
  if (normalized === 'low' || normalized === 'p3' || normalized === 'info') {
    return { color: 'default', label: bi('提示', 'Info') };
  }
  return { color: 'default', label: normalized.toUpperCase() };
}

function resolveSessionStatusTag(
  status: string | null | undefined,
  bi: BiFn,
): { color: string; label: string } {
  const normalized = nonEmptyString(status)?.toLowerCase() ?? '';
  switch (normalized) {
    case 'running':
    case 'in_progress':
    case 'active':
      return { color: 'processing', label: bi('运行中', 'Running') };
    case 'waiting_approval':
    case 'awaiting_approval':
      return { color: 'warning', label: bi('待审批', 'Waiting Approval') };
    case 'waiting_input':
    case 'awaiting_input':
      return { color: 'gold', label: bi('等待输入', 'Waiting Input') };
    case 'paused':
    case 'suspended':
      return { color: 'default', label: bi('已暂停', 'Paused') };
    case 'queued':
    case 'pending':
      return { color: 'blue', label: bi('排队中', 'Pending') };
    case 'failed':
    case 'error':
      return { color: 'error', label: bi('异常', 'Failed') };
    default:
      return {
        color: 'default',
        label: nonEmptyString(status) ?? bi('未结', 'Open'),
      };
  }
}

function resolveChecklistKey(item: ShiftHandoverChecklistItem, index: number): string {
  return nonEmptyString(item.id) ?? `checklist-${index}`;
}

function resolveChecklistText(
  item: ShiftHandoverChecklistItem,
  isZh: boolean,
  bi: BiFn,
): string {
  const localized = isZh
    ? nonEmptyString(item.textZh) ?? nonEmptyString(item.textEn)
    : nonEmptyString(item.textEn) ?? nonEmptyString(item.textZh);
  return (
    localized ??
    nonEmptyString(item.title) ??
    bi('值班核对项', 'Handover check item')
  );
}

function resolveChecklistDetail(
  item: ShiftHandoverChecklistItem,
  isZh: boolean,
): string | null {
  const localized = isZh
    ? nonEmptyString(item.detailZh) ?? nonEmptyString(item.detailEn)
    : nonEmptyString(item.detailEn) ?? nonEmptyString(item.detailZh);
  return localized ?? nonEmptyString(item.detail);
}

function resolveChecklistRoute(item: ShiftHandoverChecklistItem): string {
  const explicit = nonEmptyString(item.route);
  if (explicit) {
    return resolveSafeRoute(explicit, '/ops-briefing');
  }
  const hint = `${item.id ?? ''} ${item.category ?? ''}`.toLowerCase();
  if (hint.includes('kill') || hint.includes('oncall') || hint.includes('switch')) {
    return '/oncall';
  }
  if (hint.includes('approv') || hint.includes('inbox')) {
    return '/inbox';
  }
  if (hint.includes('session') || hint.includes('employee') || hint.includes('workbench')) {
    return '/workbench';
  }
  if (hint.includes('fail') || hint.includes('exec') || hint.includes('task')) {
    return '/executions';
  }
  if (hint.includes('trigger') || hint.includes('webhook')) {
    return '/inbound-triggers';
  }
  return '/ops-briefing';
}

function resolveSessionRoute(session: ShiftHandoverActiveSession): string {
  const explicit = nonEmptyString(session.route);
  if (explicit) return resolveSafeRoute(explicit, '/workbench');
  const sid = nonEmptyString(session.sessionId) ?? nonEmptyString(session.id);
  if (sid) return `/workbench?session=${encodeURIComponent(sid)}`;
  return '/workbench';
}

function resolveApprovalRoute(approval: ShiftHandoverPendingApproval): string {
  const explicit = nonEmptyString(approval.route);
  if (explicit) return resolveSafeRoute(explicit, '/inbox');
  return '/inbox';
}

function resolveFailureRoute(failure: ShiftHandoverUnresolvedFailure): string {
  const explicit = nonEmptyString(failure.route);
  if (explicit) return resolveSafeRoute(explicit, '/executions');
  const execId = nonEmptyString(failure.executionId);
  if (execId) return `/executions/${encodeURIComponent(execId)}`;
  const taskId = nonEmptyString(failure.taskId);
  if (taskId) return `/tasks/${encodeURIComponent(taskId)}`;
  return '/executions';
}

function resolveTriggerRoute(trigger: ShiftHandoverRecentTrigger): string {
  const explicit = nonEmptyString(trigger.route);
  if (explicit) return resolveSafeRoute(explicit, '/inbound-triggers');
  return '/inbound-triggers';
}

function buildHandoverFilename(packet: ShiftHandoverPacket, lang: ShiftHandoverLang): string {
  const parsed = new Date(packet.generatedAt);
  const datePart = Number.isNaN(parsed.getTime())
    ? new Date().toISOString().slice(0, 10)
    : parsed.toISOString().slice(0, 10);
  const shortSha = (nonEmptyString(packet.integritySha256) ?? 'digest')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 8);
  return `shift-handover-${packet.windowHours}h-${lang}-${datePart}-${shortSha || 'snapshot'}.md`;
}

function triggerMarkdownDownload(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

/* ── 主抽屉组件 ───────────────────────────────────────────────────────────── */

export function ShiftHandoverDrawer({
  open,
  onClose,
  defaultWindowHours = SHIFT_HANDOVER_DEFAULT_WINDOW_HOURS,
  defaultOutgoingNote = '',
  autoGenerateOnOpen = true,
  onGenerated,
}: ShiftHandoverDrawerProps) {
  const { token } = theme.useToken();
  const { i18n } = useTranslation();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const reducedMotion = useReducedMotion();

  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const currentLang: ShiftHandoverLang = isZh ? 'zh' : 'en';
  const bi: BiFn = useCallback((zh, en) => (isZh ? zh : en), [isZh]);

  const [windowHours, setWindowHours] = useState<ShiftHandoverWindowHours>(defaultWindowHours);
  const [outgoingNote, setOutgoingNote] = useState<string>(defaultOutgoingNote);
  const [packet, setPacket] = useState<ShiftHandoverPacket | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<unknown>(null);
  const [checkedKeys, setCheckedKeys] = useState<Record<string, boolean>>({});
  const [activeSectionKeys, setActiveSectionKeys] = useState<string[]>([
    ...DEFAULT_EXPANDED_SECTION_KEYS,
  ]);
  const [copiedMarkdown, setCopiedMarkdown] = useState<boolean>(false);
  const [copiedSha, setCopiedSha] = useState<boolean>(false);
  const [lastSubmitted, setLastSubmitted] = useState<{
    windowHours: ShiftHandoverWindowHours;
    outgoingNote: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const hasAutoLoadedRef = useRef<boolean>(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearFeedbackTimers = useCallback(() => {
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    if (shaTimerRef.current) {
      clearTimeout(shaTimerRef.current);
      shaTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      clearFeedbackTimers();
    };
  }, [clearFeedbackTimers]);

  const runGenerate = useCallback(
    async (
      targetWindowHours: ShiftHandoverWindowHours,
      targetNote: string,
      targetLang: ShiftHandoverLang,
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      try {
        const trimmedNote = targetNote.trim();
        const result = await generateShiftHandover(
          {
            windowHours: targetWindowHours,
            ...(trimmedNote ? { outgoingNote: trimmedNote } : {}),
            lang: targetLang,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;

        setPacket(result);
        setLastSubmitted({
          windowHours: targetWindowHours,
          outgoingNote: trimmedNote,
        });
        const initialChecked: Record<string, boolean> = {};
        const items = Array.isArray(result.checklist) ? result.checklist : [];
        items.forEach((item, idx) => {
          const key = resolveChecklistKey(item, idx);
          if (item.checked === true || item.completed === true) {
            initialChecked[key] = true;
          }
        });
        setCheckedKeys(initialChecked);

        const nextExpanded: string[] = [...DEFAULT_EXPANDED_SECTION_KEYS];
        if (Array.isArray(result.recentTriggers) && result.recentTriggers.length > 0) {
          nextExpanded.push('recentTriggers');
        }
        setActiveSectionKeys(nextExpanded);
        onGenerated?.(result);
      } catch (err) {
        if (controller.signal.aborted || isCancel(err)) return;
        setError(err);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [onGenerated],
  );

  // 首次打开抽屉时自动拉取当前班次交接单，减少值班操作步数
  useEffect(() => {
    if (!open) {
      hasAutoLoadedRef.current = false;
      abortRef.current?.abort();
      return;
    }
    if (autoGenerateOnOpen && !hasAutoLoadedRef.current) {
      hasAutoLoadedRef.current = true;
      void runGenerate(windowHours, outgoingNote, currentLang);
    }
  }, [open, autoGenerateOnOpen, runGenerate, windowHours, outgoingNote, currentLang]);

  const handleGenerateClick = useCallback(() => {
    void runGenerate(windowHours, outgoingNote, currentLang);
  }, [runGenerate, windowHours, outgoingNote, currentLang]);

  const handleNavigateAndClose = useCallback(
    (route: string) => {
      const safe = resolveSafeRoute(route, '/ops-briefing');
      onClose();
      navigate(safe);
    },
    [navigate, onClose],
  );

  const checklistItems = useMemo(
    () => (Array.isArray(packet?.checklist) ? packet.checklist : []),
    [packet],
  );
  const activeSessions = useMemo(
    () => (Array.isArray(packet?.activeSessions) ? packet.activeSessions : []),
    [packet],
  );
  const pendingApprovals = useMemo(
    () => (Array.isArray(packet?.pendingApprovals) ? packet.pendingApprovals : []),
    [packet],
  );
  const unresolvedFailures = useMemo(
    () => (Array.isArray(packet?.unresolvedFailures) ? packet.unresolvedFailures : []),
    [packet],
  );
  const recentTriggers = useMemo(
    () => (Array.isArray(packet?.recentTriggers) ? packet.recentTriggers : []),
    [packet],
  );
  const degradedSections = useMemo(
    () => (Array.isArray(packet?.degradedSections) ? packet.degradedSections : []),
    [packet],
  );

  const checklistTotal = checklistItems.length;
  const checklistCheckedCount = useMemo(
    () =>
      checklistItems.reduce((acc, item, idx) => {
        const key = resolveChecklistKey(item, idx);
        return acc + (checkedKeys[key] ? 1 : 0);
      }, 0),
    [checklistItems, checkedKeys],
  );
  const checklistPercent = useMemo(
    () => (checklistTotal === 0 ? 100 : Math.round((checklistCheckedCount / checklistTotal) * 100)),
    [checklistCheckedCount, checklistTotal],
  );
  const allChecklistConfirmed = checklistTotal > 0 && checklistCheckedCount === checklistTotal;

  const toggleChecklistItem = useCallback((key: string) => {
    setCheckedKeys((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }, []);

  const handleToggleAllChecklist = useCallback(() => {
    if (checklistTotal === 0) return;
    if (allChecklistConfirmed) {
      setCheckedKeys({});
      return;
    }
    const all: Record<string, boolean> = {};
    checklistItems.forEach((item, idx) => {
      all[resolveChecklistKey(item, idx)] = true;
    });
    setCheckedKeys(all);
  }, [allChecklistConfirmed, checklistItems, checklistTotal]);

  const handleCopyMarkdown = useCallback(async () => {
    const md = packet?.markdown;
    if (!md) return;
    const ok = await copyText(md);
    if (ok) {
      setCopiedMarkdown(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedMarkdown(false), 2000);
      message.success(
        bi('已复制 Markdown 值班交接单到剪贴板', 'Markdown shift handover copied to clipboard'),
      );
    } else {
      message.error(
        bi(
          '复制失败，请检查剪贴板权限或改用下载 .md 档案',
          'Copy failed. Check clipboard permission or download the .md archive.',
        ),
      );
    }
  }, [bi, packet]);

  const handleDownloadMarkdown = useCallback(() => {
    if (!packet?.markdown) return;
    try {
      const filename = buildHandoverFilename(packet, currentLang);
      triggerMarkdownDownload(packet.markdown, filename);
      message.success(
        bi(`已下载值班交接单档案：${filename}`, `Downloaded handover archive: ${filename}`),
      );
    } catch {
      message.error(bi('下载失败，请稍后重试', 'Download failed. Please try again.'));
    }
  }, [bi, currentLang, packet]);

  const handleCopySha256 = useCallback(async () => {
    const digest = nonEmptyString(packet?.integritySha256);
    if (!digest) return;
    const ok = await copyText(digest);
    if (ok) {
      setCopiedSha(true);
      if (shaTimerRef.current) clearTimeout(shaTimerRef.current);
      shaTimerRef.current = setTimeout(() => setCopiedSha(false), 1800);
      message.success(bi('已复制 SHA-256 防篡改摘要', 'SHA-256 integrity digest copied'));
    } else {
      message.error(bi('复制摘要失败', 'Failed to copy digest'));
    }
  }, [bi, packet]);

  const paramsModifiedSinceSnapshot = useMemo(() => {
    if (!packet || !lastSubmitted) return false;
    return (
      lastSubmitted.windowHours !== windowHours ||
      lastSubmitted.outgoingNote !== outgoingNote.trim()
    );
  }, [lastSubmitted, outgoingNote, packet, windowHours]);

  const degradedSeparator = bi('、', ', ');
  const degradedListText = useMemo(
    () =>
      degradedSections
        .map((section) => resolveDegradedSectionLabel(section, bi))
        .join(degradedSeparator),
    [bi, degradedSections, degradedSeparator],
  );

  const rowHoverTransition = reducedMotion
    ? 'none'
    : 'background-color 150ms ease, border-color 150ms ease';

  const sectionItems: CollapseProps['items'] = useMemo(() => {
    const items: NonNullable<CollapseProps['items']> = [
      {
        key: 'activeSessions',
        label: (
          <div
            data-testid="shift-handover-section-header-sessions"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: token.sizeXS,
              width: '100%',
            }}
          >
            <Space size={8}>
              <RobotOutlined style={{ color: token.colorPrimary }} />
              <Text strong>{bi('未结数字员工会话', 'Active Digital Employee Sessions')}</Text>
            </Space>
            <Badge
              count={activeSessions.length}
              showZero
              color={activeSessions.length > 0 ? token.colorPrimary : token.colorTextQuaternary}
            />
          </div>
        ),
        children:
          activeSessions.length > 0 ? (
            <div
              data-testid="shift-handover-section-sessions"
              style={{ display: 'flex', flexDirection: 'column', gap: token.sizeXS }}
            >
              {activeSessions.map((session, idx) => {
                const sid =
                  nonEmptyString(session.sessionId) ??
                  nonEmptyString(session.id) ??
                  `session-${idx}`;
                const title =
                  nonEmptyString(session.title) ??
                  nonEmptyString(session.employeeName) ??
                  sid;
                const statusMeta = resolveSessionStatusTag(session.status, bi);
                const route = resolveSessionRoute(session);
                return (
                  <div
                    key={sid}
                    data-testid={`shift-handover-session-row-${idx}`}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: token.sizeSM,
                      padding: `${token.paddingXS}px ${token.paddingSM}px`,
                      borderRadius: token.borderRadius,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      background: token.colorBgContainer,
                      transition: rowHoverTransition,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <Space size={6} wrap style={{ marginBottom: 4 }}>
                        <Tag color={statusMeta.color} style={{ marginInlineEnd: 0 }}>
                          {statusMeta.label}
                        </Tag>
                        <Text strong style={{ wordBreak: 'break-word' }}>
                          {title}
                        </Text>
                      </Space>
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: '4px 12px',
                          fontSize: token.fontSizeSM,
                          color: token.colorTextSecondary,
                        }}
                      >
                        {nonEmptyString(session.employeeName) ? (
                          <span>
                            {bi(
                              `数字员工：${session.employeeName}`,
                              `Employee: ${session.employeeName}`,
                            )}
                          </span>
                        ) : null}
                        {nonEmptyString(session.projectName) ? (
                          <span>
                            {bi(`项目：${session.projectName}`, `Project: ${session.projectName}`)}
                          </span>
                        ) : null}
                        {nonEmptyString(session.currentStep) ? (
                          <span>
                            {bi(
                              `当前步骤：${session.currentStep}`,
                              `Step: ${session.currentStep}`,
                            )}
                          </span>
                        ) : null}
                        {session.updatedAt ? (
                          <span>
                            <ClockCircleOutlined style={{ marginInlineEnd: 4 }} />
                            {formatDateTime(session.updatedAt)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <Button
                      type="link"
                      size="small"
                      data-testid={`shift-handover-session-nav-${idx}`}
                      icon={<RightOutlined />}
                      iconPlacement="end"
                      onClick={() => handleNavigateAndClose(route)}
                    >
                      {bi('查看会话', 'Inspect')}
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty
              data-testid="shift-handover-sessions-empty"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi('当前无未结数字员工会话', 'No active digital employee sessions')}
              style={{ margin: `${token.marginXS}px 0` }}
            />
          ),
      },
      {
        key: 'pendingApprovals',
        label: (
          <div
            data-testid="shift-handover-section-header-approvals"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: token.sizeXS,
              width: '100%',
            }}
          >
            <Space size={8}>
              <AuditOutlined style={{ color: token.colorWarning }} />
              <Text strong>{bi('待处理审批', 'Pending Approvals')}</Text>
            </Space>
            <Badge
              count={pendingApprovals.length}
              showZero
              color={pendingApprovals.length > 0 ? token.colorWarning : token.colorTextQuaternary}
            />
          </div>
        ),
        children:
          pendingApprovals.length > 0 ? (
            <div
              data-testid="shift-handover-section-approvals"
              style={{ display: 'flex', flexDirection: 'column', gap: token.sizeXS }}
            >
              {pendingApprovals.map((approval, idx) => {
                const aid =
                  nonEmptyString(approval.approvalId) ??
                  nonEmptyString(approval.id) ??
                  `approval-${idx}`;
                const toolLabel = nonEmptyString(approval.toolName);
                const title = nonEmptyString(approval.title) ?? toolLabel ?? aid;
                const riskMeta = resolveSeverityTag(approval.severity, bi);
                const waitText = formatWaitMinutes(approval.waitingMinutes, bi);
                const route = resolveApprovalRoute(approval);
                const riskHint = nonEmptyString(approval.riskHint);
                const sessionId = nonEmptyString(approval.sessionId);

                return (
                  <div
                    key={aid}
                    data-testid={`shift-handover-approval-row-${idx}`}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: token.sizeSM,
                      padding: `${token.paddingXS}px ${token.paddingSM}px`,
                      borderRadius: token.borderRadius,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      background: token.colorBgContainer,
                      transition: rowHoverTransition,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <Space size={6} wrap style={{ marginBottom: 4 }}>
                        {riskMeta ? (
                          <Tag color={riskMeta.color} style={{ marginInlineEnd: 0 }}>
                            {riskMeta.label}
                          </Tag>
                        ) : null}
                        {toolLabel ? (
                          <Tag
                            color="warning"
                            style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
                          >
                            {toolLabel}
                          </Tag>
                        ) : null}
                        {nonEmptyString(approval.title) && approval.title !== toolLabel ? (
                          <Text strong style={{ wordBreak: 'break-word' }}>
                            {title}
                          </Text>
                        ) : null}
                      </Space>
                      {riskHint ? (
                        <div
                          style={{
                            fontSize: token.fontSizeSM,
                            color: token.colorTextSecondary,
                            marginBottom: 4,
                            wordBreak: 'break-word',
                          }}
                        >
                          {riskHint}
                        </div>
                      ) : null}
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: '4px 12px',
                          fontSize: token.fontSizeSM,
                          color: token.colorTextSecondary,
                        }}
                      >
                        {waitText ? (
                          <span style={{ color: token.colorWarningText }}>
                            <ClockCircleOutlined style={{ marginInlineEnd: 4 }} />
                            {waitText}
                          </span>
                        ) : null}
                        {sessionId ? (
                          <span style={{ fontFamily: FONT_STACKS.mono }}>
                            {bi(`会话 ${sessionId.slice(0, 8)}`, `Session ${sessionId.slice(0, 8)}`)}
                          </span>
                        ) : null}
                        {nonEmptyString(approval.requesterName) ? (
                          <span>
                            {bi(
                              `发起方：${approval.requesterName}`,
                              `Requested by: ${approval.requesterName}`,
                            )}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <Button
                      type="link"
                      size="small"
                      data-testid={`shift-handover-approval-nav-${idx}`}
                      icon={<RightOutlined />}
                      iconPlacement="end"
                      onClick={() => handleNavigateAndClose(route)}
                    >
                      {bi('去审批', 'Review')}
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty
              data-testid="shift-handover-approvals-empty"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi('当前无积压待处理审批', 'No pending approvals in queue')}
              style={{ margin: `${token.marginXS}px 0` }}
            />
          ),
      },
      {
        key: 'unresolvedFailures',
        label: (
          <div
            data-testid="shift-handover-section-header-failures"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: token.sizeXS,
              width: '100%',
            }}
          >
            <Space size={8}>
              <ExclamationCircleOutlined style={{ color: token.colorError }} />
              <Text strong>{bi('未恢复失败任务', 'Unresolved Failed Tasks')}</Text>
            </Space>
            <Badge
              count={unresolvedFailures.length}
              showZero
              color={unresolvedFailures.length > 0 ? token.colorError : token.colorTextQuaternary}
            />
          </div>
        ),
        children:
          unresolvedFailures.length > 0 ? (
            <div
              data-testid="shift-handover-section-failures"
              style={{ display: 'flex', flexDirection: 'column', gap: token.sizeXS }}
            >
              {unresolvedFailures.map((failure, idx) => {
                const fid =
                  nonEmptyString(failure.executionId) ??
                  nonEmptyString(failure.id) ??
                  nonEmptyString(failure.taskId) ??
                  `failure-${idx}`;
                const taskName = nonEmptyString(failure.taskName) ?? fid;
                const errText =
                  nonEmptyString(failure.errorPreview) ?? nonEmptyString(failure.errorSummary);
                const route = resolveFailureRoute(failure);
                return (
                  <div
                    key={fid}
                    data-testid={`shift-handover-failure-row-${idx}`}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: token.sizeSM,
                      padding: `${token.paddingXS}px ${token.paddingSM}px`,
                      borderRadius: token.borderRadius,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      background: token.colorBgContainer,
                      transition: rowHoverTransition,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <Space size={6} wrap style={{ marginBottom: 4 }}>
                        <Tag color="error" style={{ marginInlineEnd: 0 }}>
                          {typeof failure.failCount === 'number' && failure.failCount > 1
                            ? bi(`连续失败 ${failure.failCount} 次`, `${failure.failCount} failures`)
                            : nonEmptyString(failure.status)?.toLowerCase() === 'timeout'
                              ? bi('执行超时', 'Timeout')
                              : bi('未恢复', 'Unresolved')}
                        </Tag>
                        {typeof failure.exitCode === 'number' ? (
                          <Tag
                            style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
                          >
                            {`exit ${failure.exitCode}`}
                          </Tag>
                        ) : null}
                        <Text strong style={{ wordBreak: 'break-word' }}>
                          {taskName}
                        </Text>
                      </Space>
                      {errText ? (
                        <Tooltip title={errText}>
                          <div
                            style={{
                              fontFamily: FONT_STACKS.mono,
                              fontSize: token.fontSizeSM,
                              color: token.colorTextSecondary,
                              background: token.colorFillQuaternary,
                              padding: '4px 8px',
                              borderRadius: token.borderRadiusSM,
                              marginBottom: 4,
                              wordBreak: 'break-word',
                              display: '-webkit-box',
                              WebkitLineClamp: 2,
                              WebkitBoxOrient: 'vertical',
                              overflow: 'hidden',
                            }}
                          >
                            {errText}
                          </div>
                        </Tooltip>
                      ) : null}
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: '4px 12px',
                          fontSize: token.fontSizeSM,
                          color: token.colorTextSecondary,
                        }}
                      >
                        {nonEmptyString(failure.projectName) ? (
                          <span>
                            {bi(`项目：${failure.projectName}`, `Project: ${failure.projectName}`)}
                          </span>
                        ) : null}
                        {failure.failedAt ? (
                          <span>
                            <ClockCircleOutlined style={{ marginInlineEnd: 4 }} />
                            {formatDateTime(failure.failedAt)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <Button
                      type="link"
                      size="small"
                      data-testid={`shift-handover-failure-nav-${idx}`}
                      icon={<RightOutlined />}
                      iconPlacement="end"
                      onClick={() => handleNavigateAndClose(route)}
                    >
                      {bi('排查执行', 'Investigate')}
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty
              data-testid="shift-handover-failures-empty"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi(
                '当前班次窗口内无未恢复失败任务',
                'No unresolved task failures in this window',
              )}
              style={{ margin: `${token.marginXS}px 0` }}
            />
          ),
      },
      {
        key: 'recentTriggers',
        label: (
          <div
            data-testid="shift-handover-section-header-triggers"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: token.sizeXS,
              width: '100%',
            }}
          >
            <Space size={8}>
              <ThunderboltOutlined style={{ color: token.colorInfo }} />
              <Text strong>{bi('近期入站触发', 'Recent Inbound Triggers')}</Text>
            </Space>
            <Badge
              count={recentTriggers.length}
              showZero
              color={recentTriggers.length > 0 ? token.colorInfo : token.colorTextQuaternary}
            />
          </div>
        ),
        children:
          recentTriggers.length > 0 ? (
            <div
              data-testid="shift-handover-section-triggers"
              style={{ display: 'flex', flexDirection: 'column', gap: token.sizeXS }}
            >
              {recentTriggers.map((trigger, idx) => {
                const tid =
                  nonEmptyString(trigger.triggerId) ??
                  nonEmptyString(trigger.id) ??
                  `trigger-${idx}`;
                const title = nonEmptyString(trigger.name) ?? tid;
                const recentCount =
                  typeof trigger.recentCount === 'number' && Number.isFinite(trigger.recentCount)
                    ? trigger.recentCount
                    : 0;
                const failedCount =
                  typeof trigger.failedCount === 'number' && Number.isFinite(trigger.failedCount)
                    ? trigger.failedCount
                    : 0;
                const route = resolveTriggerRoute(trigger);
                return (
                  <div
                    key={tid}
                    data-testid={`shift-handover-trigger-row-${idx}`}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: token.sizeSM,
                      padding: `${token.paddingXS}px ${token.paddingSM}px`,
                      borderRadius: token.borderRadius,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      background: token.colorBgContainer,
                      transition: rowHoverTransition,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <Space size={6} wrap style={{ marginBottom: 4 }}>
                        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                          {bi(`投递 ${recentCount} 次`, `${recentCount} deliveries`)}
                        </Tag>
                        <Tag
                          color={failedCount > 0 ? 'error' : 'success'}
                          style={{ marginInlineEnd: 0 }}
                        >
                          {failedCount > 0
                            ? bi(`失败 ${failedCount} 次`, `${failedCount} failed`)
                            : bi('无失败', '0 failed')}
                        </Tag>
                        <Text strong style={{ wordBreak: 'break-word' }}>
                          {title}
                        </Text>
                      </Space>
                      {nonEmptyString(trigger.summary) ? (
                        <div
                          style={{
                            fontSize: token.fontSizeSM,
                            color: token.colorTextSecondary,
                            wordBreak: 'break-word',
                          }}
                        >
                          {trigger.summary}
                        </div>
                      ) : null}
                    </div>
                    <Button
                      type="link"
                      size="small"
                      data-testid={`shift-handover-trigger-nav-${idx}`}
                      icon={<RightOutlined />}
                      iconPlacement="end"
                      onClick={() => handleNavigateAndClose(route)}
                    >
                      {bi('查看触发器', 'Inspect')}
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty
              data-testid="shift-handover-triggers-empty"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi('当前班次窗口内无入站触发记录', 'No inbound triggers in this window')}
              style={{ margin: `${token.marginXS}px 0` }}
            />
          ),
      },
      {
        key: 'markdownPreview',
        label: (
          <div
            data-testid="shift-handover-section-header-markdown"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: token.sizeXS,
              width: '100%',
            }}
          >
            <Space size={8}>
              <FileMarkdownOutlined style={{ color: token.colorTextSecondary }} />
              <Text strong>{bi('Markdown 交接单原文预览', 'Raw Markdown Handover Preview')}</Text>
            </Space>
            <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
              {packet?.markdown
                ? bi(`${packet.markdown.length} 字符`, `${packet.markdown.length} chars`)
                : '—'}
            </Text>
          </div>
        ),
        children: packet?.markdown ? (
          <pre
            data-testid="shift-handover-markdown-preview"
            style={{
              margin: 0,
              padding: token.paddingSM,
              borderRadius: token.borderRadius,
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorFillAlter,
              color: token.colorText,
              fontFamily: FONT_STACKS.mono,
              fontSize: token.fontSizeSM,
              lineHeight: 1.55,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 280,
              overflowY: 'auto',
            }}
          >
            {packet.markdown}
          </pre>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={bi('暂无 Markdown 内容', 'No Markdown content available')}
            style={{ margin: `${token.marginXS}px 0` }}
          />
        ),
      },
    ];
    return items;
  }, [
    activeSessions,
    bi,
    handleNavigateAndClose,
    packet?.markdown,
    pendingApprovals,
    recentTriggers,
    rowHoverTransition,
    token,
    unresolvedFailures,
  ]);

  const drawerFooter = (
    <div
      data-testid="shift-handover-footer"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: token.sizeSM,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        {packet ? (
          checklistTotal > 0 ? (
            <Tag
              color={allChecklistConfirmed ? 'success' : 'processing'}
              icon={allChecklistConfirmed ? <CheckCircleOutlined /> : <ClockCircleOutlined />}
              style={{ marginInlineEnd: 0 }}
            >
              {bi(
                `${checklistCheckedCount} / ${checklistTotal} 已确认`,
                `${checklistCheckedCount} / ${checklistTotal} confirmed`,
              )}
            </Tag>
          ) : (
            <Tag color="success" icon={<CheckCircleOutlined />} style={{ marginInlineEnd: 0 }}>
              {bi('无待核对风险项', 'All clear')}
            </Tag>
          )
        ) : (
          <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {bi('生成后可一键复制或导出归档', 'Generate to copy or archive Markdown')}
          </Text>
        )}
      </div>

      <Space wrap size="small">
        <Button
          data-testid="shift-handover-copy-markdown"
          icon={copiedMarkdown ? <CheckOutlined /> : <CopyOutlined />}
          disabled={!packet?.markdown || loading}
          onClick={() => void handleCopyMarkdown()}
        >
          {copiedMarkdown
            ? bi('已复制 Markdown', 'Markdown Copied')
            : bi('一键复制 Markdown 交接单', 'Copy Markdown Handover')}
        </Button>
        <Button
          type="primary"
          data-testid="shift-handover-download-markdown"
          icon={<DownloadOutlined />}
          disabled={!packet?.markdown || loading}
          onClick={handleDownloadMarkdown}
        >
          {bi('下载 .md 档案', 'Download .md Archive')}
        </Button>
      </Space>
    </div>
  );

  return (
    <Drawer
      data-testid="shift-handover-drawer"
      open={open}
      onClose={onClose}
      size={isMobile ? '100%' : 760}
      destroyOnHidden
      title={
        <Space size={8} align="center">
          <FileTextOutlined style={{ color: token.colorPrimary }} />
          <span>{bi('一键值班交接单', 'One-Click Shift Handover')}</span>
        </Space>
      }
      footer={drawerFooter}
      styles={{
        header: {
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgContainer,
        },
        body: {
          padding: isMobile ? token.paddingSM : token.paddingMD,
          background: token.colorBgLayout,
        },
        footer: {
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgContainer,
          padding: `${token.paddingSM}px ${isMobile ? token.paddingSM : token.paddingMD}px`,
        },
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: token.sizeMD }}>
        {/* 顶部交接参数条：班次窗口分段（8h / 12h / 24h）+ 交班人备注 + 生成按钮 */}
        <section
          data-testid="shift-handover-controls"
          aria-label={bi('交接单参数配置', 'Shift handover generation controls')}
          style={{
            padding: token.paddingSM,
            borderRadius: token.borderRadiusLG,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorBgContainer,
            display: 'flex',
            flexDirection: 'column',
            gap: token.sizeSM,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: token.sizeXS,
            }}
          >
            <Space size={8} wrap align="center">
              <Text strong style={{ fontSize: token.fontSizeSM }}>
                {bi('班次窗口', 'Shift Window')}
              </Text>
              <Segmented<ShiftHandoverWindowHours>
                data-testid="shift-handover-window-segmented"
                aria-label={bi('班次统计窗口', 'Shift time window')}
                value={windowHours}
                disabled={loading}
                onChange={(val) => setWindowHours(val)}
                options={SHIFT_HANDOVER_WINDOW_PRESETS.map((hours) => ({
                  value: hours,
                  label: `${hours}h`,
                }))}
              />
            </Space>

            <Space size={8} wrap>
              {paramsModifiedSinceSnapshot ? (
                <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                  {bi('参数已更新', 'Params updated')}
                </Tag>
              ) : null}
              <Button
                type="primary"
                data-testid="shift-handover-generate-btn"
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={handleGenerateClick}
              >
                {bi('生成交接单', 'Generate Handover')}
              </Button>
            </Space>
          </div>

          <div>
            <Text
              type="secondary"
              style={{
                display: 'block',
                fontSize: token.fontSizeSM,
                marginBottom: 4,
              }}
            >
              {bi(
                '交班人备注（选填，脱敏后写入 SHA-256 交接单档案）',
                'Outgoing operator note (optional, scrubbed & sealed into SHA-256 archive)',
              )}
            </Text>
            <Input.TextArea
              data-testid="shift-handover-note-input"
              aria-label={bi('交班人备注', 'Outgoing operator note')}
              value={outgoingNote}
              onChange={(e) => setOutgoingNote(e.target.value)}
              maxLength={SHIFT_HANDOVER_NOTE_MAX_LENGTH}
              showCount
              allowClear
              disabled={loading}
              autoSize={{ minRows: 2, maxRows: 4 }}
              placeholder={bi(
                '记录交班提醒、变更冻结窗口、已知上游抖动或需接班人优先跟进的事项…',
                'Add handoff reminders, freeze windows, known upstream flakiness, or follow-ups for the incoming shift…',
              )}
            />
          </div>
        </section>

        {/* 首次加载骨架屏 */}
        {!packet && loading ? (
          <div
            data-testid="shift-handover-loading"
            style={{
              padding: token.paddingMD,
              borderRadius: token.borderRadiusLG,
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorBgContainer,
            }}
          >
            <Skeleton active paragraph={{ rows: 6 }} />
          </div>
        ) : null}

        {/* 首次加载失败态 */}
        {!packet && !loading && error ? (
          <div data-testid="shift-handover-error">
            <StateError
              error={error}
              title={bi('生成值班交接单失败', 'Failed to generate shift handover')}
              onRetry={handleGenerateClick}
            />
          </div>
        ) : null}

        {/* 未生成空态（仅当 autoGenerateOnOpen=false 时出现） */}
        {!packet && !loading && !error ? (
          <div
            data-testid="shift-handover-idle"
            style={{
              padding: token.paddingLG,
              borderRadius: token.borderRadiusLG,
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorBgContainer,
              textAlign: 'center',
            }}
          >
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi(
                '选择班次窗口并点击「生成交接单」聚合当前运维态势',
                'Select a shift window and click Generate Handover to aggregate live ops state',
              )}
            />
          </div>
        ) : null}

        {/* 已有快照但刷新失败时的内联提示 */}
        {packet && error ? (
          <Alert
            type="error"
            showIcon
            data-testid="shift-handover-refresh-error"
            title={bi(
              '最新一次生成交接单失败，以下仍为上次已签发的快照。',
              'Latest generation failed; showing the previously sealed snapshot.',
            )}
            description={getErrMsg(
              error,
              bi('请检查网络或控制面服务状态后重试。', 'Check connectivity and try again.'),
            )}
            action={
              <Button size="small" onClick={handleGenerateClick}>
                {bi('重试', 'Retry')}
              </Button>
            }
          />
        ) : null}

        {packet ? (
          <>
            {/* 醒目 Kill-Switch 熔断警示条 */}
            {packet.killSwitchActive ? (
              <div
                role="alert"
                data-testid="shift-handover-kill-switch-alert"
                style={{
                  padding: token.paddingSM,
                  borderRadius: token.borderRadiusLG,
                  background: token.colorErrorBg,
                  border: `1px solid ${token.colorErrorBorder}`,
                  borderInlineStart: `4px solid ${token.colorError}`,
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: token.sizeSM,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    flex: 1,
                    minWidth: 220,
                  }}
                >
                  <StopOutlined
                    style={{
                      color: token.colorError,
                      fontSize: 20,
                      marginTop: 2,
                      flexShrink: 0,
                    }}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontWeight: 700,
                        color: token.colorErrorText,
                        fontSize: token.fontSize,
                        marginBottom: 4,
                      }}
                    >
                      {bi(
                        '紧急熔断（Kill-Switch）处于激活状态',
                        'Emergency Kill-Switch is ACTIVE',
                      )}
                    </div>
                    <div
                      style={{
                        color: token.colorText,
                        fontSize: token.fontSizeSM,
                        wordBreak: 'break-word',
                      }}
                    >
                      {formatKillSwitchSummary(packet.killSwitchSummary, bi)}
                    </div>
                  </div>
                </div>
                <Button
                  danger
                  size="small"
                  data-testid="shift-handover-kill-switch-nav"
                  icon={<RightOutlined />}
                  iconPlacement="end"
                  onClick={() => handleNavigateAndClose('/oncall')}
                >
                  {bi('前往值班台', 'Open On-Call')}
                </Button>
              </div>
            ) : null}

            {/* 降级分区温和提示 */}
            {degradedSections.length > 0 ? (
              <Alert
                type="warning"
                showIcon
                data-testid="shift-handover-degraded-alert"
                icon={<WarningOutlined />}
                title={bi(
                  '部分交接数据源处于降级状态',
                  'Some handover data sections are degraded',
                )}
                description={bi(
                  `以下分区暂未返回完整数据：${degradedListText}。其余已聚合数据与接班核对项仍可正常核验与归档。`,
                  `Partial data unavailable for: ${degradedListText}. Remaining sections and checklist items are still live and archivable.`,
                )}
              />
            ) : null}

            {/* 元信息与 SHA-256 防篡改摘要微标 */}
            <section
              data-testid="shift-handover-meta-bar"
              style={{
                padding: `${token.paddingXS}px ${token.paddingSM}px`,
                borderRadius: token.borderRadiusLG,
                border: `1px solid ${token.colorBorderSecondary}`,
                background: token.colorBgContainer,
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: token.sizeXS,
              }}
            >
              <Space size={[8, 6]} wrap align="center">
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                  {formatWindowLabel(packet.windowHours, bi)}
                </Tag>
                <Tag
                  color={packet.killSwitchActive ? 'error' : 'success'}
                  icon={packet.killSwitchActive ? <StopOutlined /> : <CheckCircleOutlined />}
                  style={{ marginInlineEnd: 0 }}
                >
                  {packet.killSwitchActive
                    ? bi('熔断激活', 'Kill-Switch Active')
                    : bi('熔断未触发', 'Kill-Switch Idle')}
                </Tag>
                <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                  <UserOutlined style={{ marginInlineEnd: 4 }} />
                  {formatGeneratedBy(packet.generatedBy, bi)}
                </Text>
                <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                  <ClockCircleOutlined style={{ marginInlineEnd: 4 }} />
                  {formatDateTime(packet.generatedAt)}
                </Text>
              </Space>

              <Tooltip
                title={
                  nonEmptyString(packet.integritySha256)
                    ? bi(
                        `防篡改 SHA-256 摘要（点击复制）：${packet.integritySha256}`,
                        `Tamper-evident SHA-256 digest (click to copy): ${packet.integritySha256}`,
                      )
                    : bi('无防篡改摘要', 'No integrity digest')
                }
              >
                <button
                  type="button"
                  data-testid="shift-handover-integrity-badge"
                  aria-label={bi('复制 SHA-256 防篡改摘要', 'Copy SHA-256 integrity digest')}
                  onClick={() => void handleCopySha256()}
                  disabled={!nonEmptyString(packet.integritySha256)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 10px',
                    borderRadius: 999,
                    border: `1px solid ${copiedSha ? token.colorSuccessBorder : token.colorInfoBorder}`,
                    background: copiedSha ? token.colorSuccessBg : token.colorInfoBg,
                    color: copiedSha ? token.colorSuccessText : token.colorInfoText,
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 12,
                    cursor: nonEmptyString(packet.integritySha256) ? 'pointer' : 'default',
                    transition: rowHoverTransition,
                  }}
                >
                  {copiedSha ? <CheckOutlined /> : <SafetyCertificateOutlined />}
                  <span>SHA-256</span>
                  <span>·</span>
                  <span>{formatShortSha256(packet.integritySha256)}</span>
                </button>
              </Tooltip>
            </section>

            {/* 交班单已签发的交班人备注回显 */}
            {nonEmptyString(packet.outgoingNote) ? (
              <div
                data-testid="shift-handover-outgoing-note-box"
                style={{
                  padding: `${token.paddingXS}px ${token.paddingSM}px`,
                  borderRadius: token.borderRadiusLG,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorBgContainer,
                }}
              >
                <Text
                  strong
                  style={{
                    display: 'block',
                    fontSize: token.fontSizeSM,
                    marginBottom: 4,
                  }}
                >
                  {bi('交班人留存备注', 'Recorded Outgoing Note')}
                </Text>
                <Paragraph
                  style={{
                    margin: 0,
                    fontSize: token.fontSizeSM,
                    color: token.colorTextSecondary,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {packet.outgoingNote}
                </Paragraph>
              </div>
            ) : null}

            {/* 交互式「接班人逐项核对清单」 */}
            <section
              data-testid="shift-handover-checklist-card"
              aria-label={bi('接班人逐项核对清单', 'Incoming operator checklist')}
              style={{
                padding: token.paddingSM,
                borderRadius: token.borderRadiusLG,
                border: `1px solid ${allChecklistConfirmed ? token.colorSuccessBorder : token.colorBorderSecondary}`,
                background: token.colorBgContainer,
                display: 'flex',
                flexDirection: 'column',
                gap: token.sizeSM,
                transition: rowHoverTransition,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: token.sizeXS,
                }}
              >
                <Space size={8} align="center">
                  <CheckCircleOutlined
                    style={{
                      color: allChecklistConfirmed ? token.colorSuccess : token.colorPrimary,
                    }}
                  />
                  <Text strong>{bi('接班人逐项核对清单', 'Incoming Operator Checklist')}</Text>
                </Space>

                <Space size={8} align="center">
                  <Tag
                    data-testid="shift-handover-checklist-progress-text"
                    color={allChecklistConfirmed ? 'success' : 'blue'}
                    style={{ marginInlineEnd: 0, fontWeight: 600 }}
                  >
                    {bi(
                      `${checklistCheckedCount} / ${checklistTotal} 已确认`,
                      `${checklistCheckedCount} / ${checklistTotal} confirmed`,
                    )}
                  </Tag>
                  {checklistTotal > 0 ? (
                    <Button
                      type="link"
                      size="small"
                      data-testid="shift-handover-checklist-toggle-all"
                      style={{ paddingInline: 4 }}
                      onClick={handleToggleAllChecklist}
                    >
                      {allChecklistConfirmed
                        ? bi('重置勾选', 'Reset')
                        : bi('全部确认', 'Check all')}
                    </Button>
                  ) : null}
                </Space>
              </div>

              <div data-testid="shift-handover-checklist-progress-bar">
                <Progress
                  percent={checklistPercent}
                  showInfo={false}
                  size="small"
                  strokeColor={allChecklistConfirmed ? token.colorSuccess : token.colorPrimary}
                />
              </div>

              {checklistItems.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: token.sizeXS }}>
                  {checklistItems.map((item, idx) => {
                    const itemKey = resolveChecklistKey(item, idx);
                    const isChecked = Boolean(checkedKeys[itemKey]);
                    const labelText = resolveChecklistText(item, isZh, bi);
                    const detail = resolveChecklistDetail(item, isZh);
                    const severityMeta = resolveSeverityTag(item.severity, bi);
                    const targetRoute = resolveChecklistRoute(item);

                    return (
                      <div
                        key={itemKey}
                        data-testid={`shift-handover-checklist-item-${itemKey}`}
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: token.sizeSM,
                          padding: `${token.paddingXS}px ${token.paddingSM}px`,
                          borderRadius: token.borderRadius,
                          border: `1px solid ${isChecked ? token.colorSuccessBorder : token.colorBorderSecondary}`,
                          background: isChecked ? token.colorSuccessBg : token.colorFillQuaternary,
                          transition: rowHoverTransition,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 10,
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          <Checkbox
                            data-testid={`shift-handover-checklist-checkbox-${itemKey}`}
                            checked={isChecked}
                            aria-label={labelText}
                            onChange={() => toggleChecklistItem(itemKey)}
                            style={{ marginTop: 2 }}
                          />
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <Space size={6} wrap style={{ marginBottom: detail ? 2 : 0 }}>
                              {severityMeta ? (
                                <Tag color={severityMeta.color} style={{ marginInlineEnd: 0 }}>
                                  {severityMeta.label}
                                </Tag>
                              ) : null}
                              {typeof item.count === 'number' && item.count > 0 ? (
                                <Tag style={{ marginInlineEnd: 0 }}>{item.count}</Tag>
                              ) : null}
                              <button
                                type="button"
                                data-testid={`shift-handover-checklist-link-${itemKey}`}
                                onClick={() => handleNavigateAndClose(targetRoute)}
                                style={{
                                  border: 'none',
                                  background: 'transparent',
                                  padding: 0,
                                  textAlign: 'left',
                                  cursor: 'pointer',
                                  color: isChecked ? token.colorTextSecondary : token.colorText,
                                  textDecoration: isChecked ? 'line-through' : 'none',
                                  fontWeight: 600,
                                  fontSize: token.fontSize,
                                  wordBreak: 'break-word',
                                }}
                              >
                                {labelText}
                              </button>
                            </Space>
                            {detail ? (
                              <div
                                style={{
                                  fontSize: token.fontSizeSM,
                                  color: token.colorTextSecondary,
                                  wordBreak: 'break-word',
                                }}
                              >
                                {detail}
                              </div>
                            ) : null}
                          </div>
                        </div>

                        <Button
                          type="link"
                          size="small"
                          data-testid={`shift-handover-checklist-nav-${itemKey}`}
                          icon={<RightOutlined />}
                          iconPlacement="end"
                          onClick={() => handleNavigateAndClose(targetRoute)}
                          style={{ flexShrink: 0 }}
                        >
                          {bi('直达处理', 'Go')}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div
                  data-testid="shift-handover-checklist-empty"
                  style={{
                    padding: `${token.paddingSM}px`,
                    borderRadius: token.borderRadius,
                    background: token.colorSuccessBg,
                    border: `1px solid ${token.colorSuccessBorder}`,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <CheckCircleOutlined style={{ color: token.colorSuccess }} />
                  <Text style={{ fontSize: token.fontSizeSM }}>
                    {bi(
                      '当前班次无额外强制核对项，可安心完成交接归档。',
                      'No mandatory verification items pending for this shift.',
                    )}
                  </Text>
                </div>
              )}
            </section>

            {/* 分区折叠卡：未结数字员工会话、待处理审批、未恢复失败任务、近期入站触发、Markdown 预览 */}
            <Collapse
              data-testid="shift-handover-sections-collapse"
              activeKey={activeSectionKeys}
              onChange={(keys) => {
                const next = Array.isArray(keys) ? keys.map(String) : [String(keys)];
                setActiveSectionKeys(next);
              }}
              items={sectionItems}
              style={{
                background: token.colorBgContainer,
                borderRadius: token.borderRadiusLG,
              }}
            />
          </>
        ) : null}
      </div>
    </Drawer>
  );
}

export default ShiftHandoverDrawer;
