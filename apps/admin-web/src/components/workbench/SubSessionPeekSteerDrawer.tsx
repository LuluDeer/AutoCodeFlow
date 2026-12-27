// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1102 > 900、SubSessionPeekSteerDrawer@L592 函数体 595 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 55 FE-7 — Sub-Session Live Peek & Mid-Flight Steer Drawer.
 *
 * Allows operators to inspect a delegated child/sub-agent session in a slide-over
 * drawer without navigating away from the parent workbench session, toggle live
 * auto-follow over steps & collapsible tool calls, send mid-flight steering
 * instructions (Cmd/Ctrl+Enter + quick-steer presets), or stop/cancel the child
 * session cleanly.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { Alert, Button, Drawer, Empty, Skeleton, Tooltip } from 'antd';
import {
  ArrowDownOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  ExclamationCircleOutlined,
  ExportOutlined,
  ReloadOutlined,
  RightOutlined,
  RobotOutlined,
  SendOutlined,
  StopOutlined,
  ThunderboltOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import type { SubagentTreeNode } from '../../api/memoryAssetBridge';
import type { SubagentSummary } from '../../pages/agent-autonomy/api';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';
import { useIsMobile } from '../../hooks/useIsMobile';
import { getErrMsg } from '../../utils/error';
import {
  formatDateTime,
  formatDurationShort,
  formatRelativeTime,
} from '../../utils/timeFormat';
import { LiveElapsedTimer } from './LiveElapsedTimer';
import './subsession-goal-ux.css';

export type SubSessionPeekStatus =
  | 'running'
  | 'waiting'
  | 'blocked'
  | 'done'
  | 'failed';

export interface SubSessionToolCallItem {
  id: string;
  toolName: string;
  status: string;
  argsPreview?: string | null;
  outputPreview?: string | null;
  errorSummary?: string | null;
  durationMs?: number | null;
  createdAt?: string | null;
}

export interface SubSessionStepEvent {
  id: string;
  seq: number;
  role: string;
  content: string;
  createdAt?: string | null;
  toolCall?: SubSessionToolCallItem | null;
  toolCalls?: SubSessionToolCallItem[];
}

export interface SubSessionTokenUsage {
  input?: number | null;
  output?: number | null;
  total?: number | null;
}

export interface SubSessionPeekData {
  subSessionId: string;
  parentSessionId?: string | null;
  title?: string | null;
  role?: string | null;
  status: SubSessionPeekStatus | string;
  rawStatus?: string | null;
  startedAt?: string | number | Date | null;
  finishedAt?: string | number | Date | null;
  durationMs?: number | null;
  model?: string | null;
  tokens?: SubSessionTokenUsage | null;
  waitingFor?: string | null;
  summary?: string | null;
  errorMessage?: string | null;
  steps: SubSessionStepEvent[];
  toolCalls?: SubSessionToolCallItem[];
  fullSessionHref?: string | null;
}

export interface SubSessionSteerPreset {
  id: string;
  labelZh: string;
  labelEn: string;
  instructionZh: string;
  instructionEn: string;
}

export interface SubSessionPeekSteerDrawerProps {
  open: boolean;
  onClose: () => void;
  subSession: SubSessionPeekData | null;
  loading?: boolean;
  error?: string | null;
  onRefresh?: (subSessionId: string) => void | Promise<void>;
  onSteer?: (subSessionId: string, instruction: string) => void | Promise<void>;
  onCancel?: (subSessionId: string) => void | Promise<void>;
  onOpenFullSession?: (subSessionId: string) => void;
  quickSteerPresets?: readonly SubSessionSteerPreset[];
  /** Default `false` so operators can keep parent workbench visible alongside peek. */
  mask?: boolean;
  /** Optional portal target; pass `false` to render inline inside current container. */
  getContainer?: HTMLElement | (() => HTMLElement) | false;
  className?: string;
  style?: CSSProperties;
}

export const DEFAULT_QUICK_STEER_PRESETS: readonly SubSessionSteerPreset[] = [
  {
    id: 'prioritize-root-cause',
    labelZh: '优先定位根因',
    labelEn: 'Prioritize root cause',
    instructionZh: '请暂停外围排查，优先定位根因并给出证据链。',
    instructionEn: 'Prioritize root cause analysis and share the evidence chain first.',
  },
  {
    id: 'pause-and-report',
    labelZh: '暂停并汇报进度',
    labelEn: 'Pause and report progress',
    instructionZh: '请暂缓后续执行，立即汇报当前进展、已确认发现与阻塞点。',
    instructionEn: 'Pause further execution and report current progress, findings, and blockers.',
  },
  {
    id: 'wrap-up-summarize',
    labelZh: '收敛并总结',
    labelEn: 'Wrap up & summarize',
    instructionZh: '请收敛当前分支工作，输出简明结论与下一步建议。',
    instructionEn: 'Wrap up current work and provide a concise summary with next-step recommendations.',
  },
];

interface PeekCopy {
  drawerAriaLabel: string;
  untitledSubSession: string;
  defaultRole: string;
  openFullSession: string;
  refresh: string;
  close: string;
  autoFollow: string;
  autoFollowOn: string;
  autoFollowOff: string;
  jumpToLatest: string;
  expandAllTools: string;
  collapseAllTools: string;
  emptySteps: string;
  emptySession: string;
  waitingBannerPrefix: string;
  errorBannerPrefix: string;
  stepsCount: (count: number) => string;
  toolsCount: (count: number) => string;
  tokensShort: (total: string) => string;
  tokensBreakdown: (input: string, output: string) => string;
  steerPlaceholder: string;
  steerHint: string;
  sendSteer: string;
  stopCancel: string;
  steerSentAck: string;
  cancelSentAck: string;
  terminalFooter: string;
  argsLabel: string;
  outputLabel: string;
  errorLabel: string;
  noToolDetails: string;
  statusLabels: Record<SubSessionPeekStatus, string>;
  roleLabels: Record<string, string>;
  toolStatusLabels: Record<string, string>;
}

const COPY: Record<'zh' | 'en', PeekCopy> = {
  zh: {
    drawerAriaLabel: '子会话实时透视与在途纠偏',
    untitledSubSession: '未命名子会话',
    defaultRole: '子代理',
    openFullSession: '打开完整会话',
    refresh: '刷新子会话',
    close: '关闭抽屉',
    autoFollow: '自动跟随',
    autoFollowOn: '自动跟随：开',
    autoFollowOff: '自动跟随：关',
    jumpToLatest: '跳至最新动态',
    expandAllTools: '展开全部工具',
    collapseAllTools: '折叠全部工具',
    emptySteps: '暂无步骤事件，等待子会话产生输出。',
    emptySession: '请选择一个子会话以查看实时执行动态。',
    waitingBannerPrefix: '等待中：',
    errorBannerPrefix: '执行异常：',
    stepsCount: (n) => `${n} 条事件`,
    toolsCount: (n) => `${n} 次工具调用`,
    tokensShort: (total) => `${total} tok`,
    tokensBreakdown: (i, o) => `输入 ${i} / 输出 ${o}`,
    steerPlaceholder: '输入在途纠偏指令，立即引导该子会话调整方向…',
    steerHint: 'Cmd/Ctrl+Enter 发送',
    sendSteer: '发送指令',
    stopCancel: '停止子会话',
    steerSentAck: '在途纠偏指令已下发至子会话。',
    cancelSentAck: '已向子会话发送停止请求。',
    terminalFooter: '子会话已结束，可在完整会话中查看归档或继续追问。',
    argsLabel: '输入参数',
    outputLabel: '返回摘要',
    errorLabel: '错误摘要',
    noToolDetails: '暂无更多调用详情。',
    statusLabels: {
      running: '运行中',
      waiting: '等待中',
      blocked: '已阻塞',
      done: '已完成',
      failed: '已失败',
    },
    roleLabels: {
      assistant: '代理输出',
      user: '输入',
      steer: '在途纠偏',
      reasoning: '推理轨迹',
      tool: '工具事件',
      system: '系统',
    },
    toolStatusLabels: {
      running: '运行中',
      waiting: '等待审批',
      done: '成功',
      failed: '失败',
    },
  },
  en: {
    drawerAriaLabel: 'Sub-session live peek and mid-flight steer',
    untitledSubSession: 'Untitled sub-session',
    defaultRole: 'Sub-agent',
    openFullSession: 'Open Full Session',
    refresh: 'Refresh sub-session',
    close: 'Close drawer',
    autoFollow: 'Auto-follow',
    autoFollowOn: 'Auto-follow: On',
    autoFollowOff: 'Auto-follow: Off',
    jumpToLatest: 'Jump to latest',
    expandAllTools: 'Expand all tools',
    collapseAllTools: 'Collapse all tools',
    emptySteps: 'No step events yet. Waiting for sub-session output.',
    emptySession: 'Select a delegated sub-session to peek at its live execution.',
    waitingBannerPrefix: 'Waiting: ',
    errorBannerPrefix: 'Error: ',
    stepsCount: (n) => `${n} ${n === 1 ? 'event' : 'events'}`,
    toolsCount: (n) => `${n} ${n === 1 ? 'tool' : 'tools'}`,
    tokensShort: (total) => `${total} tok`,
    tokensBreakdown: (i, o) => `Input ${i} / Output ${o}`,
    steerPlaceholder: 'Send a mid-flight instruction to steer this sub-session...',
    steerHint: 'Cmd/Ctrl+Enter to send',
    sendSteer: 'Send Steer',
    stopCancel: 'Stop / Cancel',
    steerSentAck: 'Mid-flight steer instruction sent.',
    cancelSentAck: 'Stop signal dispatched to sub-session.',
    terminalFooter: 'Sub-session has ended. Open full session to inspect or continue.',
    argsLabel: 'Arguments',
    outputLabel: 'Output summary',
    errorLabel: 'Error summary',
    noToolDetails: 'No additional tool details available.',
    statusLabels: {
      running: 'Running',
      waiting: 'Waiting',
      blocked: 'Blocked',
      done: 'Done',
      failed: 'Failed',
    },
    roleLabels: {
      assistant: 'Assistant',
      user: 'Input',
      steer: 'Mid-Flight Steer',
      reasoning: 'Reasoning',
      tool: 'Tool Event',
      system: 'System',
    },
    toolStatusLabels: {
      running: 'Running',
      waiting: 'Waiting',
      done: 'Done',
      failed: 'Failed',
    },
  },
};

export function normalizeSubSessionStatus(
  raw: string | null | undefined,
): SubSessionPeekStatus {
  const value = (raw ?? '').trim().toLowerCase();
  if (
    value === 'done'
    || value === 'succeeded'
    || value === 'completed'
    || value === 'success'
  ) {
    return 'done';
  }
  if (
    value === 'failed'
    || value === 'aborted'
    || value === 'cancelled'
    || value === 'canceled'
    || value === 'error'
  ) {
    return 'failed';
  }
  if (
    value === 'blocked'
    || value === 'budget_exceeded'
    || value === 'paused'
    || value === 'timed_out'
    || value === 'timeout'
  ) {
    return 'blocked';
  }
  if (
    value === 'waiting'
    || value === 'waiting_input'
    || value === 'waiting_user'
    || value === 'waiting_approval'
    || value === 'waiting_barrier'
  ) {
    return 'waiting';
  }
  return 'running';
}

function normalizeToolStatus(raw: string | null | undefined): 'running' | 'waiting' | 'done' | 'failed' {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'done' || value === 'succeeded' || value === 'completed' || value === 'ok') {
    return 'done';
  }
  if (value === 'failed' || value === 'error' || value === 'denied' || value === 'aborted') {
    return 'failed';
  }
  if (value === 'waiting' || value === 'pending_approval' || value === 'waiting_approval') {
    return 'waiting';
  }
  return 'running';
}

function formatCompactCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value < 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

function shortSessionId(id: string): string {
  if (id.length <= 12) return id;
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}

function mapWorkbenchDetailToEvents(
  detail: WorkbenchSessionDetail | null | undefined,
): { steps: SubSessionStepEvent[]; toolCalls: SubSessionToolCallItem[] } {
  if (!detail) return { steps: [], toolCalls: [] };
  const steps: SubSessionStepEvent[] = (detail.steps ?? []).map((step) => ({
    id: `step-${step.seq}`,
    seq: step.seq,
    role: step.role,
    content: step.content ?? step.contentPreview ?? '',
    createdAt: step.createdAt ?? null,
  }));
  const toolCalls: SubSessionToolCallItem[] = (detail.toolCalls ?? []).map((call, idx) => ({
    id: call.id ?? call.callId ?? `tool-${idx}-${call.toolName}`,
    toolName: call.toolName,
    status: call.status,
    argsPreview: call.argsPreview ?? null,
    outputPreview: call.outputPreview ?? null,
    errorSummary: call.errorSummary ?? null,
    createdAt: call.createdAt ?? null,
  }));
  return { steps, toolCalls };
}

/** Adapter: convert existing `SubagentTreeNode` (+ optional session detail) to drawer data. */
export function subSessionFromTreeNode(
  node: SubagentTreeNode,
  detail?: WorkbenchSessionDetail | null,
): SubSessionPeekData {
  const mapped = mapWorkbenchDetailToEvents(detail);
  const totalIn = node.totalTokensIn ?? detail?.usage?.input ?? null;
  const totalOut = node.totalTokensOut ?? detail?.usage?.output ?? null;
  const total = detail?.usage?.total ?? (totalIn != null || totalOut != null ? (totalIn ?? 0) + (totalOut ?? 0) : null);

  return {
    subSessionId: node.sessionId,
    parentSessionId: node.parentSessionId,
    title: node.title ?? detail?.title ?? null,
    role: node.kind || null,
    status: normalizeSubSessionStatus(detail?.status ?? node.status),
    rawStatus: detail?.status ?? node.status,
    startedAt: node.startedAt ?? node.createdAt,
    finishedAt: node.finishedAt,
    durationMs: node.durationMs,
    tokens: total != null ? { input: totalIn, output: totalOut, total } : null,
    waitingFor: detail?.waitingFor ?? node.waitingFor,
    summary: node.summary,
    errorMessage: detail?.errorMessage ?? node.errorMessage,
    steps: mapped.steps,
    toolCalls: mapped.toolCalls,
    fullSessionHref: `/workbench?session=${encodeURIComponent(node.sessionId)}`,
  };
}

/** Adapter: convert existing `SubagentSummary` (+ optional session detail) to drawer data. */
export function subSessionFromSummary(
  summary: SubagentSummary,
  detail?: WorkbenchSessionDetail | null,
): SubSessionPeekData {
  const mapped = mapWorkbenchDetailToEvents(detail);
  const totalIn = summary.totalTokensIn ?? detail?.usage?.input ?? null;
  const totalOut = summary.totalTokensOut ?? detail?.usage?.output ?? null;
  const total = detail?.usage?.total ?? (totalIn != null || totalOut != null ? (totalIn ?? 0) + (totalOut ?? 0) : null);

  return {
    subSessionId: summary.id,
    parentSessionId: summary.parentSessionId,
    title: summary.title ?? detail?.title ?? null,
    role: summary.kind || null,
    status: normalizeSubSessionStatus(detail?.status ?? summary.status),
    rawStatus: detail?.status ?? summary.status,
    startedAt: summary.createdAt,
    tokens: total != null ? { input: totalIn, output: totalOut, total } : null,
    waitingFor: detail?.waitingFor ?? summary.waitingFor,
    errorMessage: detail?.errorMessage ?? null,
    steps: mapped.steps,
    toolCalls: mapped.toolCalls,
    fullSessionHref: `/workbench?session=${encodeURIComponent(summary.id)}`,
  };
}

/** Adapter: convert `WorkbenchSessionDetail` directly to drawer data. */
export function subSessionFromDetail(
  detail: WorkbenchSessionDetail,
  meta?: Partial<Omit<SubSessionPeekData, 'subSessionId'>>,
): SubSessionPeekData {
  const mapped = mapWorkbenchDetailToEvents(detail);
  const usage = detail.usage;
  const total = usage?.total ?? (usage?.input != null || usage?.output != null ? (usage.input ?? 0) + (usage.output ?? 0) : null);

  return {
    subSessionId: detail.sessionId,
    title: detail.title ?? null,
    role: detail.kind || null,
    status: normalizeSubSessionStatus(detail.status),
    rawStatus: detail.status,
    startedAt: detail.createdAt ?? null,
    tokens: total != null ? { input: usage?.input ?? null, output: usage?.output ?? null, total } : null,
    waitingFor: detail.waitingFor ?? null,
    errorMessage: detail.errorMessage ?? null,
    steps: mapped.steps,
    toolCalls: mapped.toolCalls,
    fullSessionHref: `/workbench?session=${encodeURIComponent(detail.sessionId)}`,
    ...meta,
  };
}

interface ToolCallCollapsibleProps {
  tool: SubSessionToolCallItem;
  expanded: boolean;
  onToggle: (id: string) => void;
  copy: PeekCopy;
}

function ToolCallCollapsible({
  tool,
  expanded,
  onToggle,
  copy,
}: ToolCallCollapsibleProps) {
  const normStatus = normalizeToolStatus(tool.status);
  const statusText = copy.toolStatusLabels[normStatus] ?? tool.status;
  const panelId = `acf-subpeek-tool-panel-${tool.id}`;

  return (
    <div className="acf-subpeek-tool-card" data-testid={`subpeek-tool-${tool.id}`}>
      <button
        type="button"
        className="acf-subpeek-tool-trigger"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => onToggle(tool.id)}
      >
        <span className="acf-subpeek-tool-left">
          <span className="acf-subpeek-tool-chevron" aria-hidden="true">
            <RightOutlined style={{ fontSize: 10 }} />
          </span>
          <ToolOutlined aria-hidden="true" style={{ fontSize: 12 }} />
          <span className="acf-subpeek-tool-name">{tool.toolName}</span>
        </span>
        <span className="acf-subpeek-tool-right">
          {tool.durationMs != null && Number.isFinite(tool.durationMs) ? (
            <span className="acf-subpeek-mono" style={{ fontSize: 11 }}>
              {formatDurationShort(tool.durationMs)}
            </span>
          ) : null}
          <span className="acf-subpeek-tool-status" data-status={normStatus}>
            {statusText}
          </span>
        </span>
      </button>

      {expanded ? (
        <div id={panelId} className="acf-subpeek-tool-body" role="region" aria-label={tool.toolName}>
          {tool.argsPreview ? (
            <div>
              <div className="acf-subpeek-tool-section-label">{copy.argsLabel}</div>
              <pre className="acf-subpeek-tool-pre">{tool.argsPreview}</pre>
            </div>
          ) : null}
          {tool.outputPreview ? (
            <div>
              <div className="acf-subpeek-tool-section-label">{copy.outputLabel}</div>
              <pre className="acf-subpeek-tool-pre">{tool.outputPreview}</pre>
            </div>
          ) : null}
          {tool.errorSummary ? (
            <div>
              <div className="acf-subpeek-tool-section-label">{copy.errorLabel}</div>
              <pre className="acf-subpeek-tool-pre" data-tone="error">
                {tool.errorSummary}
              </pre>
            </div>
          ) : null}
          {!tool.argsPreview && !tool.outputPreview && !tool.errorSummary ? (
            <div className="acf-subpeek-tool-section-label">{copy.noToolDetails}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface RouterOpenButtonProps {
  href: string;
  label: string;
  onBeforeNavigate?: () => void;
}

function RouterOpenLink({ href, label, onBeforeNavigate }: RouterOpenButtonProps) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="acf-subpeek-open-link"
      data-testid="subpeek-open-full-session"
      onClick={() => {
        onBeforeNavigate?.();
        navigate(href);
      }}
    >
      <span>{label}</span>
      <ExportOutlined aria-hidden="true" style={{ fontSize: 11 }} />
    </button>
  );
}

export function SubSessionPeekSteerDrawer({
  open,
  onClose,
  subSession,
  loading = false,
  error = null,
  onRefresh,
  onSteer,
  onCancel,
  onOpenFullSession,
  quickSteerPresets = DEFAULT_QUICK_STEER_PRESETS,
  mask = false,
  getContainer,
  className,
  style,
}: SubSessionPeekSteerDrawerProps) {
  const { i18n } = useTranslation();
  const lang: 'zh' | 'en' = (i18n.resolvedLanguage || i18n.language || 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = COPY[lang];
  const isMobile = useIsMobile();
  const inRouter = useInRouterContext();

  const [autoFollow, setAutoFollow] = useState(true);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [draft, setDraft] = useState('');
  const [steering, setSteering] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const subSessionId = subSession?.subSessionId ?? null;
  const normalizedStatus: SubSessionPeekStatus = subSession
    ? normalizeSubSessionStatus(subSession.status)
    : 'running';
  const isTerminal = normalizedStatus === 'done' || normalizedStatus === 'failed';
  const isPulsing = normalizedStatus === 'running' || normalizedStatus === 'waiting';

  // Reset per-sub-session transient UI state when switching peek target
  useEffect(() => {
    setAutoFollow(true);
    setExpandedTools({});
    setFeedback(null);
    setDraft('');
  }, [subSessionId]);

  const sortedSteps = useMemo(() => {
    if (!subSession?.steps) return [];
    return [...subSession.steps].sort((a, b) => a.seq - b.seq);
  }, [subSession?.steps]);

  const standaloneToolCalls = useMemo(() => {
    if (!subSession?.toolCalls || subSession.toolCalls.length === 0) return [];
    const attachedIds = new Set<string>();
    for (const step of sortedSteps) {
      if (step.toolCall) attachedIds.add(step.toolCall.id);
      for (const tc of step.toolCalls ?? []) attachedIds.add(tc.id);
    }
    return subSession.toolCalls.filter((tc) => !attachedIds.has(tc.id));
  }, [sortedSteps, subSession?.toolCalls]);

  const allToolIds = useMemo(() => {
    const ids: string[] = [];
    for (const step of sortedSteps) {
      if (step.toolCall) ids.push(step.toolCall.id);
      for (const tc of step.toolCalls ?? []) ids.push(tc.id);
    }
    for (const tc of standaloneToolCalls) ids.push(tc.id);
    return ids;
  }, [sortedSteps, standaloneToolCalls]);

  const allToolsExpanded = allToolIds.length > 0 && allToolIds.every((id) => Boolean(expandedTools[id]));

  const scrollToLatest = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  useEffect(() => {
    if (!open || !autoFollow) return;
    scrollToLatest();
  }, [open, autoFollow, sortedSteps.length, standaloneToolCalls.length, scrollToLatest]);

  const handleFeedScroll = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > 48 && autoFollow) {
      setAutoFollow(false);
    }
  }, [autoFollow]);

  const handleToggleAutoFollow = useCallback(() => {
    setAutoFollow((prev) => {
      const next = !prev;
      if (next) {
        queueMicrotask(scrollToLatest);
      }
      return next;
    });
  }, [scrollToLatest]);

  const handleJumpLatest = useCallback(() => {
    setAutoFollow(true);
    scrollToLatest();
  }, [scrollToLatest]);

  const handleToggleTool = useCallback((toolId: string) => {
    setExpandedTools((prev) => ({ ...prev, [toolId]: !prev[toolId] }));
  }, []);

  const handleToggleAllTools = useCallback(() => {
    setExpandedTools(() => {
      if (allToolsExpanded) return {};
      const next: Record<string, boolean> = {};
      for (const id of allToolIds) next[id] = true;
      return next;
    });
  }, [allToolIds, allToolsExpanded]);

  const handleApplyPreset = useCallback(
    (preset: SubSessionSteerPreset) => {
      const text = lang === 'en' ? preset.instructionEn : preset.instructionZh;
      setDraft(text);
      setFeedback(null);
      textareaRef.current?.focus();
    },
    [lang],
  );

  const handleSubmitSteer = useCallback(async () => {
    if (!subSessionId || !onSteer || isTerminal || steering) return;
    const trimmed = draft.trim();
    if (!trimmed) return;
    setSteering(true);
    setFeedback(null);
    try {
      await onSteer(subSessionId, trimmed);
      setDraft('');
      setFeedback({ tone: 'ok', text: copy.steerSentAck });
    } catch (err) {
      setFeedback({ tone: 'error', text: getErrMsg(err) });
    } finally {
      setSteering(false);
    }
  }, [subSessionId, onSteer, isTerminal, steering, draft, copy.steerSentAck]);

  const handleCancelSubSession = useCallback(async () => {
    if (!subSessionId || !onCancel || isTerminal || cancelling) return;
    setCancelling(true);
    setFeedback(null);
    try {
      await onCancel(subSessionId);
      setFeedback({ tone: 'ok', text: copy.cancelSentAck });
    } catch (err) {
      setFeedback({ tone: 'error', text: getErrMsg(err) });
    } finally {
      setCancelling(false);
    }
  }, [subSessionId, onCancel, isTerminal, cancelling, copy.cancelSentAck]);

  const handleRefresh = useCallback(async () => {
    if (!subSessionId || !onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh(subSessionId);
    } finally {
      setRefreshing(false);
    }
  }, [subSessionId, onRefresh, refreshing]);

  const handleTextareaKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleSubmitSteer();
      }
    },
    [handleSubmitSteer],
  );

  const tokenSummary = useMemo(() => {
    const tokens = subSession?.tokens;
    if (!tokens) return null;
    const total =
      tokens.total
      ?? (tokens.input != null || tokens.output != null
        ? (tokens.input ?? 0) + (tokens.output ?? 0)
        : null);
    if (total == null || !Number.isFinite(total)) return null;
    return {
      totalLabel: copy.tokensShort(formatCompactCount(total)),
      tooltip:
        tokens.input != null || tokens.output != null
          ? copy.tokensBreakdown(
              formatCompactCount(tokens.input ?? 0),
              formatCompactCount(tokens.output ?? 0),
            )
          : null,
    };
  }, [subSession?.tokens, copy]);

  const fullSessionHref = subSession
    ? subSession.fullSessionHref ?? `/workbench?session=${encodeURIComponent(subSession.subSessionId)}`
    : null;

  const renderOpenFullSessionAction = () => {
    if (!subSession || !fullSessionHref) return null;
    if (onOpenFullSession) {
      return (
        <button
          type="button"
          className="acf-subpeek-open-link"
          data-testid="subpeek-open-full-session"
          onClick={() => onOpenFullSession(subSession.subSessionId)}
        >
          <span>{copy.openFullSession}</span>
          <ExportOutlined aria-hidden="true" style={{ fontSize: 11 }} />
        </button>
      );
    }
    if (inRouter) {
      return (
        <RouterOpenLink
          href={fullSessionHref}
          label={copy.openFullSession}
          onBeforeNavigate={onClose}
        />
      );
    }
    return (
      <a
        href={fullSessionHref}
        className="acf-subpeek-open-link"
        data-testid="subpeek-open-full-session"
      >
        <span>{copy.openFullSession}</span>
        <ExportOutlined aria-hidden="true" style={{ fontSize: 11 }} />
      </a>
    );
  };

  const drawerTitle = (
    <div className="acf-subpeek-header" data-testid="subpeek-header">
      <div className="acf-subpeek-header-top">
        <div className="acf-subpeek-title-wrap">
          <h3 className="acf-subpeek-title" title={subSession?.title || copy.untitledSubSession}>
            {subSession?.title || copy.untitledSubSession}
          </h3>
          <span className="acf-subpeek-role-badge" data-testid="subpeek-role-badge">
            <RobotOutlined aria-hidden="true" style={{ fontSize: 11 }} />
            <span>{subSession?.role || copy.defaultRole}</span>
          </span>
        </div>

        <div className="acf-subpeek-header-actions">
          {renderOpenFullSessionAction()}
          {onRefresh && subSessionId ? (
            <Tooltip title={copy.refresh}>
              <Button
                type="text"
                size="small"
                aria-label={copy.refresh}
                icon={<ReloadOutlined spin={refreshing} />}
                onClick={() => void handleRefresh()}
              />
            </Tooltip>
          ) : null}
          <Button
            type="text"
            size="small"
            aria-label={copy.close}
            data-testid="subpeek-close-btn"
            icon={<CloseOutlined />}
            onClick={onClose}
          />
        </div>
      </div>

      {subSession ? (
        <div className="acf-subpeek-meta-row">
          <span
            className="acf-subpeek-status-pill"
            data-status={normalizedStatus}
            data-testid="subpeek-status-pill"
          >
            <span className="acf-subpeek-dot-wrap" data-pulsing={String(isPulsing)} aria-hidden="true">
              <span className="acf-subpeek-dot-ring" />
              <span className="acf-subpeek-dot-core" />
            </span>
            <span>{copy.statusLabels[normalizedStatus]}</span>
          </span>

          <span className="acf-subpeek-meta-chip" data-testid="subpeek-elapsed">
            <ClockCircleOutlined aria-hidden="true" style={{ fontSize: 11 }} />
            {subSession.startedAt ? (
              <LiveElapsedTimer
                startedAt={subSession.startedAt}
                finishedAt={subSession.finishedAt ?? null}
                running={!isTerminal}
                dataTestId="subpeek-elapsed-timer"
              />
            ) : (
              <span className="acf-subpeek-mono">
                {formatDurationShort(subSession.durationMs)}
              </span>
            )}
          </span>

          {subSession.model || tokenSummary ? (
            <Tooltip title={tokenSummary?.tooltip ?? undefined}>
              <span className="acf-subpeek-meta-chip" data-testid="subpeek-model-tokens">
                {subSession.model ? (
                  <span className="acf-subpeek-mono">{subSession.model}</span>
                ) : null}
                {subSession.model && tokenSummary ? <span aria-hidden="true">·</span> : null}
                {tokenSummary ? (
                  <span className="acf-subpeek-mono">{tokenSummary.totalLabel}</span>
                ) : null}
              </span>
            </Tooltip>
          ) : null}

          <span className="acf-subpeek-meta-chip acf-subpeek-mono" title={subSession.subSessionId}>
            {shortSessionId(subSession.subSessionId)}
          </span>
        </div>
      ) : null}
    </div>
  );

  const drawerFooter = subSession ? (
    <div className="acf-subpeek-composer" data-testid="subpeek-steer-composer">
      {feedback ? (
        <div
          className="acf-subpeek-feedback"
          data-tone={feedback.tone}
          role="status"
          aria-live="polite"
          data-testid="subpeek-feedback"
        >
          {feedback.text}
        </div>
      ) : null}

      {isTerminal ? (
        <div className="acf-subpeek-terminal-note" data-testid="subpeek-terminal-note">
          <span>{copy.terminalFooter}</span>
          {renderOpenFullSessionAction()}
        </div>
      ) : (
        <>
          <div className="acf-subpeek-presets" role="group" aria-label="Quick-steer presets">
            {quickSteerPresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="acf-subpeek-preset-chip"
                data-testid={`subpeek-preset-${preset.id}`}
                disabled={steering || cancelling}
                onClick={() => handleApplyPreset(preset)}
              >
                <ThunderboltOutlined aria-hidden="true" style={{ fontSize: 11 }} />
                <span>{lang === 'en' ? preset.labelEn : preset.labelZh}</span>
              </button>
            ))}
          </div>

          <div className="acf-subpeek-input-box">
            <textarea
              ref={textareaRef}
              className="acf-subpeek-textarea"
              data-testid="subpeek-steer-input"
              aria-label={copy.steerPlaceholder}
              placeholder={copy.steerPlaceholder}
              value={draft}
              disabled={steering || cancelling}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleTextareaKeyDown}
            />
            <div className="acf-subpeek-composer-bar">
              <span className="acf-subpeek-kbd-hint">{copy.steerHint}</span>
              <div className="acf-subpeek-composer-actions">
                {onCancel ? (
                  <Button
                    danger
                    size="small"
                    icon={<StopOutlined />}
                    loading={cancelling}
                    disabled={steering}
                    data-testid="subpeek-cancel-btn"
                    onClick={() => void handleCancelSubSession()}
                  >
                    {copy.stopCancel}
                  </Button>
                ) : null}
                <Button
                  type="primary"
                  size="small"
                  icon={<SendOutlined />}
                  loading={steering}
                  disabled={!onSteer || !draft.trim() || cancelling}
                  data-testid="subpeek-steer-send-btn"
                  onClick={() => void handleSubmitSteer()}
                >
                  {copy.sendSteer}
                </Button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  ) : null;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      placement="right"
      size={isMobile ? '100%' : 540}
      closable={false}
      mask={mask}
      keyboard
      getContainer={getContainer}
      title={drawerTitle}
      footer={drawerFooter}
      rootClassName={className ? `acf-subpeek-drawer ${className}` : 'acf-subpeek-drawer'}
      styles={{ wrapper: style }}
      aria-label={copy.drawerAriaLabel}
    >
      {subSession ? (
        <>
          <div className="acf-subpeek-toolbar">
            <div className="acf-subpeek-toolbar-stats">
              <span>{copy.stepsCount(sortedSteps.length)}</span>
              <span aria-hidden="true">·</span>
              <span>{copy.toolsCount(allToolIds.length)}</span>
            </div>

            <div className="acf-subpeek-toolbar-controls">
              {allToolIds.length > 0 ? (
                <button
                  type="button"
                  className="acf-subpeek-follow-btn"
                  data-testid="subpeek-toggle-all-tools"
                  onClick={handleToggleAllTools}
                >
                  {allToolsExpanded ? copy.collapseAllTools : copy.expandAllTools}
                </button>
              ) : null}
              <button
                type="button"
                className="acf-subpeek-follow-btn"
                aria-pressed={autoFollow}
                data-testid="subpeek-autofollow-toggle"
                onClick={handleToggleAutoFollow}
              >
                <span>{autoFollow ? copy.autoFollowOn : copy.autoFollowOff}</span>
              </button>
            </div>
          </div>

          {error ? (
            <div style={{ padding: '10px 16px 0' }}>
              <Alert type="error" showIcon message={error} />
            </div>
          ) : null}

          {subSession.waitingFor ? (
            <div className="acf-subpeek-notice-banner" role="status" data-testid="subpeek-waiting-banner">
              <ExclamationCircleOutlined aria-hidden="true" style={{ marginTop: 2 }} />
              <span>
                {copy.waitingBannerPrefix}
                {subSession.waitingFor}
              </span>
            </div>
          ) : null}

          {subSession.errorMessage ? (
            <div
              className="acf-subpeek-notice-banner"
              data-tone="error"
              role="alert"
              data-testid="subpeek-error-banner"
            >
              <ExclamationCircleOutlined aria-hidden="true" style={{ marginTop: 2 }} />
              <span>
                {copy.errorBannerPrefix}
                {subSession.errorMessage}
              </span>
            </div>
          ) : null}

          <div className="acf-subpeek-feed-shell">
            <div
              ref={feedRef}
              className="acf-subpeek-feed"
              onScroll={handleFeedScroll}
              data-testid="subpeek-feed"
              aria-live="polite"
            >
              {loading && sortedSteps.length === 0 && standaloneToolCalls.length === 0 ? (
                <Skeleton active paragraph={{ rows: 5 }} />
              ) : sortedSteps.length === 0 && standaloneToolCalls.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={copy.emptySteps}
                />
              ) : (
                <>
                  {sortedSteps.map((step) => {
                    const roleKey = (step.role || 'assistant').toLowerCase();
                    const roleLabel = copy.roleLabels[roleKey] ?? step.role;
                    const stepTools: SubSessionToolCallItem[] = [
                      ...(step.toolCall ? [step.toolCall] : []),
                      ...(step.toolCalls ?? []),
                    ];
                    return (
                      <article
                        key={step.id}
                        className="acf-subpeek-step"
                        data-role={roleKey}
                        data-testid={`subpeek-step-${step.seq}`}
                      >
                        <div className="acf-subpeek-step-head">
                          <span className="acf-subpeek-step-role">
                            {roleKey === 'steer' ? (
                              <ThunderboltOutlined aria-hidden="true" />
                            ) : roleKey === 'assistant' ? (
                              <CheckCircleOutlined aria-hidden="true" />
                            ) : null}
                            <span>{roleLabel}</span>
                            <span className="acf-subpeek-mono">#{step.seq}</span>
                          </span>
                          {step.createdAt ? (
                            <Tooltip title={formatDateTime(step.createdAt)}>
                              <span className="acf-subpeek-step-time">
                                {formatRelativeTime(step.createdAt)}
                              </span>
                            </Tooltip>
                          ) : null}
                        </div>

                        {step.content ? (
                          <div className="acf-subpeek-step-body">{step.content}</div>
                        ) : null}

                        {stepTools.length > 0 ? (
                          <div className="acf-subpeek-tool-list">
                            {stepTools.map((tc) => (
                              <ToolCallCollapsible
                                key={tc.id}
                                tool={tc}
                                expanded={Boolean(expandedTools[tc.id])}
                                onToggle={handleToggleTool}
                                copy={copy}
                              />
                            ))}
                          </div>
                        ) : null}
                      </article>
                    );
                  })}

                  {standaloneToolCalls.length > 0 ? (
                    <div className="acf-subpeek-tool-list" data-testid="subpeek-standalone-tools">
                      {standaloneToolCalls.map((tc) => (
                        <ToolCallCollapsible
                          key={tc.id}
                          tool={tc}
                          expanded={Boolean(expandedTools[tc.id])}
                          onToggle={handleToggleTool}
                          copy={copy}
                        />
                      ))}
                    </div>
                  ) : null}
                </>
              )}
            </div>

            {!autoFollow && (sortedSteps.length > 0 || standaloneToolCalls.length > 0) ? (
              <button
                type="button"
                className="acf-subpeek-jump-pill"
                data-testid="subpeek-jump-latest"
                onClick={handleJumpLatest}
              >
                <ArrowDownOutlined aria-hidden="true" />
                <span>{copy.jumpToLatest}</span>
              </button>
            ) : null}
          </div>
        </>
      ) : (
        <div style={{ padding: 24 }}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptySession} />
        </div>
      )}
    </Drawer>
  );
}

export default SubSessionPeekSteerDrawer;
