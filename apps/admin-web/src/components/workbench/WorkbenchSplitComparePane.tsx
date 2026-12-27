// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1040 > 900、SecondarySessionPane@L489 函数体 567 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { Alert, Button, Collapse, Select, Tag, Tooltip, Typography } from 'antd';
import {
  ArrowDownOutlined,
  ArrowLeftOutlined,
  BulbOutlined,
  CheckCircleOutlined,
  CloseOutlined,
  MessageOutlined,
  ReloadOutlined,
  RightOutlined,
  RobotOutlined,
  SettingOutlined,
  SplitCellsOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  UserOutlined,
} from '@ant-design/icons';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import { client } from '../../api/client';
import MarkdownView from '../MarkdownView';
import { LiveStatusPulse, type LiveStatusTone } from '../ux/LiveStatusPulse';
import { SplitPaneContainer } from '../ux/SplitPaneContainer';
import {
  clip,
  formatSessionTime,
  formatTime,
  statusTone,
  stripActorPrefix,
} from '../../pages/workbench/format';
import { isTerminalStatus } from '../../pages/workbench/session-status';
import { getErrMsg } from '../../utils/error';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { sessionStatusLabel, toolStatusLabel } from './statusLabel';
import './workbench-split-compare.css';

const { Text } = Typography;

export const SPLIT_COMPARE_STORAGE_KEY = 'acf.workbench.splitCompareRatio';
const DEFAULT_LIVE_POLL_INTERVAL_MS = 4000;
const MAX_RENDERED_COMPARE_TOOL_CALLS = 30;
const NEAR_BOTTOM_THRESHOLD_PX = 96;

export interface SplitCompareSessionOption {
  id: string;
  title?: string | null;
  status?: string | null;
}

export interface WorkbenchSplitComparePaneProps {
  primaryContent: ReactNode;
  secondarySessionId: string | null;
  availableSessions: Array<SplitCompareSessionOption>;
  onSelectSecondarySession: (id: string) => void;
  onPromoteSecondaryToPrimary?: (id: string) => void;
  onCloseSplit: () => void;
  /** Optional primary session ID for subtle indicator badge inside the switcher dropdown. */
  primarySessionId?: string | null;
  /** Optional root className applied to SplitPaneContainer when split compare is active. */
  className?: string;
  /** Lightweight polling interval (ms) while secondary session is active; 0 disables auto-poll. */
  livePollIntervalMs?: number;
}

interface CompareStep {
  seq: number;
  role: string;
  content: string;
  createdAt: string | null;
}

interface CompareToolCall {
  key: string;
  toolName: string;
  status: string;
  argsPreview: string | null;
  outputPreview: string | null;
  errorSummary: string | null;
}

interface CompareSessionDetail {
  sessionId: string;
  title: string | null;
  status: string;
  conclusion: unknown;
  errorMessage: string | null;
  waitingFor: string | null;
  updatedAt: string | null;
  stepCount: number;
  steps: CompareStep[];
  toolCallCount: number;
  toolCalls: CompareToolCall[];
}

interface RawStepRow {
  seq?: unknown;
  role?: unknown;
  content?: unknown;
  contentPreview?: unknown;
  createdAt?: unknown;
}

interface RawToolCallRow {
  id?: unknown;
  toolName?: unknown;
  status?: unknown;
  argsPreview?: unknown;
  outputPreview?: unknown;
  errorSummary?: unknown;
  errorMessage?: unknown;
}

interface RawSessionEnvelope {
  sessionId?: unknown;
  id?: unknown;
  title?: unknown;
  status?: unknown;
  conclusion?: unknown;
  errorMessage?: unknown;
  waitingFor?: unknown;
  updatedAt?: unknown;
  stepCount?: unknown;
  steps?: unknown;
  toolCallCount?: unknown;
  toolCalls?: unknown;
  session?: {
    id?: unknown;
    title?: unknown;
    status?: unknown;
    errorMessage?: unknown;
    waitingFor?: unknown;
    updatedAt?: unknown;
    summary?: unknown;
  } | null;
}

const ZH_COPY = {
  promoteToPrimary: '切换到主视图',
  promoteTooltip: '在主会话区打开此会话',
  switcherPlaceholder: '选择对比会话',
  switcherAria: '切换右侧对比会话',
  secondaryRegionAria: '右侧分屏对比会话视图',
  resizerAria: '拖动调整分屏对比宽度',
  collapsePane: '收起右侧对比视图',
  expandPane: '展开右侧对比视图',
  doubleClickReset: '拖动调整比例 · 双击重置为 55/45',
  primaryBadge: '主视图',
  noSessions: '暂无可选会话',
  waitingPrefix: '等待外部输入',
  updatedLabel: '更新',
};

const EN_COPY = {
  promoteToPrimary: 'Open as Primary',
  promoteTooltip: 'Open this session in the primary pane',
  switcherPlaceholder: 'Select session to compare',
  switcherAria: 'Switch secondary comparison session',
  secondaryRegionAria: 'Secondary comparison session pane',
  resizerAria: 'Resize split compare panes',
  collapsePane: 'Collapse comparison pane',
  expandPane: 'Expand comparison pane',
  doubleClickReset: 'Drag to resize · Double-click to reset to 55/45',
  primaryBadge: 'Primary',
  noSessions: 'No sessions available',
  waitingPrefix: 'Waiting for input',
  updatedLabel: 'Updated',
};

function asIsoString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  return null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function isAbortError(err: unknown): boolean {
  if (axios.isCancel(err)) return true;
  if (typeof err === 'object' && err !== null) {
    const record = err as { code?: unknown; name?: unknown };
    if (record.code === 'ERR_CANCELED') return true;
    if (record.name === 'AbortError' || record.name === 'CanceledError') return true;
  }
  return false;
}

function normalizeCompareDetail(
  requestedId: string,
  raw: RawSessionEnvelope | null | undefined,
): CompareSessionDetail {
  const nested = raw?.session && typeof raw.session === 'object' ? raw.session : null;
  const sessionId =
    asNonEmptyString(raw?.sessionId) ??
    asNonEmptyString(raw?.id) ??
    asNonEmptyString(nested?.id) ??
    requestedId;
  const title = asNonEmptyString(raw?.title) ?? asNonEmptyString(nested?.title) ?? null;
  const status = asNonEmptyString(raw?.status) ?? asNonEmptyString(nested?.status) ?? 'pending';
  const errorMessage =
    asNonEmptyString(raw?.errorMessage) ?? asNonEmptyString(nested?.errorMessage) ?? null;
  const waitingFor =
    asNonEmptyString(raw?.waitingFor) ?? asNonEmptyString(nested?.waitingFor) ?? null;
  const updatedAt = asIsoString(raw?.updatedAt) ?? asIsoString(nested?.updatedAt) ?? null;
  const conclusion = raw?.conclusion ?? nested?.summary ?? null;

  const rawSteps = Array.isArray(raw?.steps) ? (raw.steps as RawStepRow[]) : [];
  const steps: CompareStep[] = rawSteps
    .map((row, index) => {
      const role = asNonEmptyString(row?.role) ?? 'assistant';
      const seq =
        typeof row?.seq === 'number' && Number.isFinite(row.seq) ? row.seq : index + 1;
      const bodyRaw =
        typeof row?.content === 'string'
          ? row.content
          : typeof row?.contentPreview === 'string'
            ? row.contentPreview
            : '';
      return {
        seq,
        role,
        content: stripActorPrefix(role, bodyRaw),
        createdAt: asIsoString(row?.createdAt),
      };
    })
    .sort((a, b) => a.seq - b.seq);

  const rawToolCalls = Array.isArray(raw?.toolCalls) ? (raw.toolCalls as RawToolCallRow[]) : [];
  const toolCalls: CompareToolCall[] = rawToolCalls.map((row, idx) => ({
    key: asNonEmptyString(row?.id) ?? `tool-${idx}`,
    toolName: asNonEmptyString(row?.toolName) ?? 'tool',
    status: asNonEmptyString(row?.status) ?? 'unknown',
    argsPreview: typeof row?.argsPreview === 'string' ? row.argsPreview : null,
    outputPreview: typeof row?.outputPreview === 'string' ? row.outputPreview : null,
    errorSummary:
      asNonEmptyString(row?.errorSummary) ?? asNonEmptyString(row?.errorMessage) ?? null,
  }));

  const stepCount =
    typeof raw?.stepCount === 'number' && Number.isFinite(raw.stepCount)
      ? raw.stepCount
      : steps.length;
  const toolCallCount =
    typeof raw?.toolCallCount === 'number' && Number.isFinite(raw.toolCallCount)
      ? raw.toolCallCount
      : toolCalls.length;

  return {
    sessionId,
    title,
    status,
    conclusion,
    errorMessage,
    waitingFor,
    updatedAt,
    stepCount,
    steps,
    toolCallCount,
    toolCalls,
  };
}

function mapStatusToPulse(status: string | null | undefined): {
  tone: LiveStatusTone;
  animate: boolean;
} {
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : '';
  switch (normalized) {
    case 'running':
    case 'started':
    case 'queued':
    case 'streaming':
    case 'pending':
      return { tone: 'running', animate: true };
    case 'waiting_input':
    case 'waiting_approval':
      return { tone: 'warning', animate: true };
    case 'succeeded':
    case 'completed':
      return { tone: 'online', animate: false };
    case 'failed':
    case 'error':
    case 'aborted':
    case 'budget_exceeded':
      return { tone: 'error', animate: false };
    default:
      return { tone: 'idle', animate: false };
  }
}

function formatConclusionMarkdown(conclusion: unknown): string {
  if (typeof conclusion === 'string') return conclusion.trim();
  if (!conclusion || typeof conclusion !== 'object') return '';
  const record = conclusion as Record<string, unknown>;
  for (const key of ['markdown', 'summary', 'text', 'message'] as const) {
    if (typeof record[key] === 'string' && record[key].trim().length > 0) {
      return record[key].trim();
    }
  }
  try {
    return `\`\`\`json\n${JSON.stringify(conclusion, null, 2)}\n\`\`\``;
  } catch {
    return String(conclusion);
  }
}

function roleIcon(role: string): ReactNode {
  switch (role) {
    case 'user':
      return <UserOutlined aria-hidden="true" />;
    case 'assistant':
      return <ThunderboltOutlined aria-hidden="true" />;
    case 'reasoning':
      return <BulbOutlined aria-hidden="true" />;
    case 'tool':
      return <ToolOutlined aria-hidden="true" />;
    case 'system':
      return <SettingOutlined aria-hidden="true" />;
    default:
      return <RobotOutlined aria-hidden="true" />;
  }
}

function toolTagColor(status: string): string | undefined {
  switch (statusTone(status)) {
    case 'success':
      return 'success';
    case 'processing':
      return 'processing';
    case 'warning':
      return 'warning';
    case 'error':
      return 'error';
    default:
      return undefined;
  }
}

interface CompareStepItemProps {
  step: CompareStep;
  index: number;
  animate: boolean;
}

const CompareStepItem = memo(function CompareStepItem({
  step,
  index,
  animate,
}: CompareStepItemProps) {
  const { t } = useTranslation();
  const [reasoningOpen, setReasoningOpen] = useState(false);

  const roleLabel = (() => {
    switch (step.role) {
      case 'user':
        return t('workbench.role.user');
      case 'assistant':
        return t('workbench.role.assistant');
      case 'reasoning':
        return t('workbench.role.reasoning');
      case 'tool':
        return t('workbench.role.tool');
      case 'system':
        return t('workbench.role.system');
      default:
        return step.role;
    }
  })();

  const roleModifier =
    step.role === 'user' ||
    step.role === 'assistant' ||
    step.role === 'reasoning' ||
    step.role === 'tool' ||
    step.role === 'system'
      ? `acf-wb-split-step--${step.role}`
      : 'acf-wb-split-step--assistant';

  const cardStyle = animate
    ? ({ '--split-step-index': index } as CSSProperties)
    : undefined;

  return (
    <article
      className={[
        'acf-wb-split-step',
        roleModifier,
        animate ? 'acf-wb-split-step--animated' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={cardStyle}
      data-testid="split-compare-step"
      data-role={step.role}
    >
      <header className="acf-wb-split-step__head">
        <div className="acf-wb-split-step__role-wrap">
          <span className="acf-wb-split-step__avatar" aria-hidden="true">
            {roleIcon(step.role)}
          </span>
          <span className="acf-wb-split-step__role">{roleLabel}</span>
          <span className="acf-wb-split-step__seq">#{step.seq}</span>
        </div>
        {step.createdAt ? (
          <time className="acf-wb-split-step__time" dateTime={step.createdAt}>
            {formatTime(step.createdAt)}
          </time>
        ) : null}
      </header>

      {step.role === 'reasoning' ? (
        <div className="acf-wb-split-step__body">
          <button
            type="button"
            className="acf-wb-split-reasoning-toggle"
            aria-expanded={reasoningOpen}
            onClick={() => setReasoningOpen((open) => !open)}
          >
            <span
              className={[
                'acf-wb-split-reasoning-chevron',
                reasoningOpen ? 'acf-wb-split-reasoning-chevron--open' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-hidden="true"
            >
              <RightOutlined />
            </span>
            <span>
              {reasoningOpen
                ? t('workbench.timeline.reasoningCollapse')
                : t('workbench.timeline.reasoningExpand')}
            </span>
          </button>
          {reasoningOpen ? (
            <div style={{ marginTop: 6 }}>
              {step.content ? (
                <MarkdownView source={step.content} />
              ) : (
                <Text type="secondary">{t('workbench.timeline.emptyStep')}</Text>
              )}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="acf-wb-split-step__body">
          {step.content ? (
            <MarkdownView source={step.content} />
          ) : (
            <Text type="secondary">{t('workbench.timeline.emptyStep')}</Text>
          )}
        </div>
      )}
    </article>
  );
});
CompareStepItem.displayName = 'CompareStepItem';

interface SecondarySessionPaneProps {
  secondarySessionId: string;
  availableSessions: Array<SplitCompareSessionOption>;
  primarySessionId?: string | null;
  livePollIntervalMs: number;
  onSelectSecondarySession: (id: string) => void;
  onPromoteSecondaryToPrimary?: (id: string) => void;
  onCloseSplit: () => void;
}

function SecondarySessionPane({
  secondarySessionId,
  availableSessions,
  primarySessionId,
  livePollIntervalMs,
  onSelectSecondarySession,
  onPromoteSecondaryToPrimary,
  onCloseSplit,
}: SecondarySessionPaneProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n?.resolvedLanguage ?? i18n?.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const [detail, setDetail] = useState<CompareSessionDetail | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [showJumpBottom, setShowJumpBottom] = useState<boolean>(false);
  const [animateSteps, setAnimateSteps] = useState<boolean>(true);

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const prevStepCountRef = useRef<number>(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const fetchSessionDetail = useCallback(
    async (sessionId: string, options?: { silent?: boolean; manual?: boolean }) => {
      const silent = options?.silent === true;
      const manual = options?.manual === true;

      if (silent && inFlightRef.current) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const reqId = ++requestSeqRef.current;
      inFlightRef.current = true;

      if (silent || manual) {
        setRefreshing(true);
      } else {
        setLoading(true);
        setErrorText(null);
        setAnimateSteps(true);
      }

      try {
        const raw = await client.get<RawSessionEnvelope>(
          `/workbench/sessions/${encodeURIComponent(sessionId)}`,
          {
            signal: controller.signal,
            skipGlobalToast: true,
            ...(silent ? { skipRetry: true } : {}),
          },
        );
        if (!mountedRef.current || controller.signal.aborted || reqId !== requestSeqRef.current) {
          return;
        }
        const normalized = normalizeCompareDetail(sessionId, raw);
        setDetail(normalized);
        setErrorText(null);
        if (silent) {
          setAnimateSteps(false);
        }
      } catch (err: unknown) {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          reqId !== requestSeqRef.current ||
          isAbortError(err)
        ) {
          return;
        }
        // Keep last rendered transcript intact during silent background polling blips.
        if (!silent) {
          setErrorText(getErrMsg(err, t('workbench.session.detailLoadFail')));
        }
      } finally {
        if (mountedRef.current && reqId === requestSeqRef.current) {
          inFlightRef.current = false;
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [t],
  );

  // Initial fetch & reset whenever secondarySessionId changes.
  useEffect(() => {
    setDetail(null);
    setErrorText(null);
    setShowJumpBottom(false);
    isNearBottomRef.current = true;
    prevStepCountRef.current = 0;
    void fetchSessionDetail(secondarySessionId, { silent: false });
    return () => {
      abortRef.current?.abort();
    };
  }, [secondarySessionId, fetchSessionDetail]);

  const fallbackMeta = useMemo(
    () => availableSessions.find((s) => s.id === secondarySessionId) ?? null,
    [availableSessions, secondarySessionId],
  );

  const effectiveStatus = detail?.status ?? fallbackMeta?.status ?? 'pending';
  const isActiveSession = !isTerminalStatus(effectiveStatus);
  const pulse = mapStatusToPulse(effectiveStatus);
  const statusText = sessionStatusLabel(t, effectiveStatus);

  // Lightweight live auto-refresh while secondary session is non-terminal.
  useEffect(() => {
    if (!isActiveSession || livePollIntervalMs <= 0 || typeof window === 'undefined') {
      return;
    }
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      void fetchSessionDetail(secondarySessionId, { silent: true });
    }, livePollIntervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [isActiveSession, livePollIntervalMs, secondarySessionId, fetchSessionDetail]);

  // Smoothly follow new steps when user is already near the bottom of the transcript.
  const stepCount = detail?.steps.length ?? 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (stepCount > prevStepCountRef.current && isNearBottomRef.current) {
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({
          top: el.scrollHeight,
          behavior:
            prevStepCountRef.current === 0 || prefersReducedMotion() ? 'auto' : 'smooth',
        });
      } else {
        el.scrollTop = el.scrollHeight;
      }
    }
    prevStepCountRef.current = stepCount;
  }, [stepCount, secondarySessionId]);

  const handleBodyScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_PX;
    isNearBottomRef.current = nearBottom;
    setShowJumpBottom(!nearBottom && el.scrollHeight > el.clientHeight + 80);
  }, []);

  const handleJumpToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    isNearBottomRef.current = true;
    setShowJumpBottom(false);
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  const selectOptions = useMemo(() => {
    const seen = new Set<string>();
    const merged: SplitCompareSessionOption[] = [];

    for (const item of availableSessions) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }

    if (!seen.has(secondarySessionId)) {
      merged.unshift({
        id: secondarySessionId,
        title: detail?.title ?? null,
        status: detail?.status ?? null,
      });
    }

    return merged.map((item) => {
      const cleanTitle = item.title?.trim() || t('workbench.tabs.untitled');
      const shortId = item.id.slice(0, 8);
      const itemStatus =
        item.id === secondarySessionId && detail?.status ? detail.status : item.status;
      const itemPulse = mapStatusToPulse(itemStatus);
      const statusLabel = itemStatus ? sessionStatusLabel(t, itemStatus) : '';
      const isPrimary = Boolean(primarySessionId && item.id === primarySessionId);

      return {
        value: item.id,
        label: `${cleanTitle} (${shortId})`,
        optionNode: (
          <div className="acf-wb-split-option">
            <span className="acf-wb-split-option__main">
              <span
                className={`acf-wb-split-dot acf-wb-split-dot--${itemPulse.tone}`}
                aria-hidden="true"
              />
              <span className="acf-wb-split-option__title" title={cleanTitle}>
                {cleanTitle}
              </span>
            </span>
            <span className="acf-wb-split-option__meta">
              {isPrimary ? (
                <span className="acf-wb-split-option__primary-tag">{copy.primaryBadge}</span>
              ) : null}
              {statusLabel ? <span>{statusLabel}</span> : null}
            </span>
          </div>
        ),
      };
    });
  }, [
    availableSessions,
    secondarySessionId,
    detail?.title,
    detail?.status,
    primarySessionId,
    t,
    copy.primaryBadge,
  ]);

  const renderedToolCalls = useMemo(
    () => (detail ? detail.toolCalls.slice(-MAX_RENDERED_COMPARE_TOOL_CALLS) : []),
    [detail],
  );
  const conclusionMarkdown = useMemo(
    () => (detail ? formatConclusionMarkdown(detail.conclusion) : ''),
    [detail],
  );

  const showShimmer = loading || refreshing || pulse.tone === 'running';

  return (
    <section
      className="acf-wb-split-pane"
      aria-label={copy.secondaryRegionAria}
      data-testid="workbench-split-compare-secondary"
      data-session-id={secondarySessionId}
    >
      <header className="acf-wb-split-header">
        {showShimmer ? (
          <div className="acf-wb-split-shimmer" aria-hidden="true">
            <div className="acf-wb-split-shimmer__bar" />
          </div>
        ) : null}

        <div className="acf-wb-split-header__row">
          <span className="acf-wb-split-badge" title={t('workbench.tabs.splitCompare')}>
            <SplitCellsOutlined aria-hidden="true" />
            <span className="acf-wb-split-badge-text">
              {t('workbench.tabs.secondaryBadge')}
            </span>
          </span>

          <Select
            size="small"
            showSearch
            className="acf-wb-split-switcher"
            value={secondarySessionId}
            placeholder={copy.switcherPlaceholder}
            aria-label={copy.switcherAria}
            data-testid="split-compare-session-select"
            popupMatchSelectWidth={false}
            optionFilterProp="label"
            notFoundContent={copy.noSessions}
            options={selectOptions.map((opt) => ({
              value: opt.value,
              label: opt.label,
              optionNode: opt.optionNode,
            }))}
            optionRender={(option) =>
              (option.data as { optionNode?: ReactNode }).optionNode ?? option.label
            }
            onChange={(nextId: string) => {
              if (nextId && nextId !== secondarySessionId) {
                onSelectSecondarySession(nextId);
              }
            }}
          />

          <div className="acf-wb-split-actions">
            <Tooltip
              title={
                refreshing
                  ? t('workbench.cockpit.refreshing')
                  : t('workbench.cockpit.refresh')
              }
            >
              <Button
                type="text"
                size="small"
                className="acf-wb-split-btn"
                aria-label={t('workbench.cockpit.refresh')}
                data-testid="split-compare-refresh-btn"
                disabled={loading}
                icon={<ReloadOutlined spin={refreshing} aria-hidden="true" />}
                onClick={() => {
                  void fetchSessionDetail(secondarySessionId, { manual: true });
                }}
              />
            </Tooltip>

            {onPromoteSecondaryToPrimary ? (
              <Tooltip title={copy.promoteTooltip}>
                <Button
                  type="default"
                  size="small"
                  className="acf-wb-split-btn"
                  aria-label={copy.promoteToPrimary}
                  data-testid="split-compare-promote-btn"
                  icon={<ArrowLeftOutlined aria-hidden="true" />}
                  onClick={() => onPromoteSecondaryToPrimary(secondarySessionId)}
                >
                  <span className="acf-wb-split-action-label">
                    {copy.promoteToPrimary}
                  </span>
                </Button>
              </Tooltip>
            ) : null}

            <Tooltip title={t('workbench.tabs.splitCompareActive')}>
              <Button
                type="text"
                size="small"
                className="acf-wb-split-btn acf-wb-split-btn--close"
                aria-label={t('workbench.tabs.splitCompareActive')}
                data-testid="split-compare-close-btn"
                icon={<CloseOutlined aria-hidden="true" />}
                onClick={onCloseSplit}
              />
            </Tooltip>
          </div>
        </div>

        <div className="acf-wb-split-subbar">
          <div className="acf-wb-split-subbar__left">
            <LiveStatusPulse
              status={pulse.tone}
              variant="pill"
              size="sm"
              animate={pulse.animate}
              label={statusText}
              live={isActiveSession}
              testId="split-compare-status-pulse"
            />
            {detail ? (
              <>
                <span className="acf-wb-split-stat">
                  {t('workbench.session.steps', { count: detail.stepCount })}
                </span>
                {detail.toolCallCount > 0 ? (
                  <span className="acf-wb-split-stat">
                    {t('workbench.session.toolCalls', { count: detail.toolCallCount })}
                  </span>
                ) : null}
              </>
            ) : null}
          </div>

          <div className="acf-wb-split-subbar__right">
            {isActiveSession && livePollIntervalMs > 0 ? (
              <span className="acf-wb-split-stat" data-testid="split-compare-live-hint">
                {t('workbench.timeline.live')}
              </span>
            ) : null}
            {detail?.updatedAt ? (
              <span
                className="acf-wb-split-stat"
                title={`${copy.updatedLabel}: ${formatTime(detail.updatedAt)}`}
              >
                {formatSessionTime(detail.updatedAt)}
              </span>
            ) : null}
            <span className="acf-wb-split-id-chip" title={secondarySessionId}>
              {secondarySessionId.slice(0, 8)}
            </span>
          </div>
        </div>
      </header>

      <div className="acf-wb-split-body-wrap">
        <div
          ref={scrollRef}
          className="acf-wb-split-body"
          data-testid="split-compare-transcript"
          onScroll={handleBodyScroll}
        >
          {loading && !detail ? (
            <div
              className="acf-wb-split-skeleton-list"
              role="status"
              aria-label={t('workbench.session.loading')}
              data-testid="split-compare-loading"
            >
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="acf-wb-split-skeleton-card">
                  <div className="acf-wb-split-skeleton-line acf-wb-split-skeleton-line--short" />
                  <div className="acf-wb-split-skeleton-line acf-wb-split-skeleton-line--full" />
                  <div className="acf-wb-split-skeleton-line acf-wb-split-skeleton-line--med" />
                </div>
              ))}
            </div>
          ) : null}

          {errorText ? (
            <Alert
              type="error"
              showIcon
              data-testid="split-compare-error"
              title={t('workbench.session.detailLoadFail')}
              description={errorText}
              action={
                <Button
                  size="small"
                  onClick={() => {
                    void fetchSessionDetail(secondarySessionId, { manual: false });
                  }}
                >
                  {t('common.retry')}
                </Button>
              }
            />
          ) : null}

          {detail?.errorMessage ? (
            <Alert
              type="error"
              showIcon
              title={detail.errorMessage}
              data-testid="split-compare-session-error"
            />
          ) : null}

          {detail?.waitingFor ? (
            <Alert
              type="warning"
              showIcon
              title={copy.waitingPrefix}
              description={detail.waitingFor}
              data-testid="split-compare-waiting-banner"
            />
          ) : null}

          {detail && detail.steps.length > 0 ? (
            detail.steps.map((step, idx) => (
              <CompareStepItem
                key={`${detail.sessionId}-step-${step.seq}-${idx}`}
                step={step}
                index={idx}
                animate={animateSteps}
              />
            ))
          ) : null}

          {detail && renderedToolCalls.length > 0 ? (
            <div className="acf-wb-split-tools" data-testid="split-compare-tools">
              <Collapse
                ghost
                size="small"
                items={[
                  {
                    key: 'tools',
                    label: (
                      <Text strong style={{ fontSize: 12 }}>
                        {t('workbench.timeline.tools', { count: detail.toolCallCount })}
                      </Text>
                    ),
                    children: (
                      <div className="acf-wb-split-tool-list">
                        {renderedToolCalls.map((call) => (
                          <div key={call.key} className="acf-wb-split-tool-item">
                            <div className="acf-wb-split-tool-item__head">
                              <span className="acf-wb-split-tool-item__name" title={call.toolName}>
                                {call.toolName}
                              </span>
                              <Tag color={toolTagColor(call.status)} style={{ marginInlineEnd: 0 }}>
                                {toolStatusLabel(t, call.status)}
                              </Tag>
                            </div>
                            {call.errorSummary ? (
                              <Text type="danger" style={{ fontSize: 12, display: 'block' }}>
                                {clip(call.errorSummary, 160)}
                              </Text>
                            ) : null}
                            {call.argsPreview ? (
                              <div>
                                <Text type="secondary" style={{ fontSize: 11 }}>
                                  {t('workbench.tool.args')}
                                </Text>
                                <pre className="acf-wb-split-tool-item__pre">
                                  {clip(call.argsPreview, 400)}
                                </pre>
                              </div>
                            ) : null}
                            {call.outputPreview ? (
                              <div style={{ marginTop: 4 }}>
                                <Text type="secondary" style={{ fontSize: 11 }}>
                                  {t('workbench.tool.output')}
                                </Text>
                                <pre className="acf-wb-split-tool-item__pre">
                                  {clip(call.outputPreview, 400)}
                                </pre>
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ),
                  },
                ]}
              />
            </div>
          ) : null}

          {detail && conclusionMarkdown ? (
            <div className="acf-wb-split-conclusion" data-testid="split-compare-conclusion">
              <div className="acf-wb-split-conclusion__title">
                <CheckCircleOutlined aria-hidden="true" />
                <span>{t('workbench.timeline.conclusion')}</span>
              </div>
              <MarkdownView source={conclusionMarkdown} />
            </div>
          ) : null}

          {!loading &&
          !errorText &&
          detail &&
          detail.steps.length === 0 &&
          !conclusionMarkdown &&
          !detail.errorMessage ? (
            <div className="acf-wb-split-empty" data-testid="split-compare-empty">
              <MessageOutlined className="acf-wb-split-empty__icon" aria-hidden="true" />
              <Text type="secondary">{t('workbench.timeline.empty')}</Text>
            </div>
          ) : null}
        </div>

        {showJumpBottom ? (
          <button
            type="button"
            className="acf-wb-split-jump-pill"
            data-testid="split-compare-jump-bottom"
            onClick={handleJumpToBottom}
          >
            <ArrowDownOutlined aria-hidden="true" />
            <span>{t('workbench.timeline.backToBottom')}</span>
          </button>
        ) : null}
      </div>
    </section>
  );
}

interface ActiveSplitCompareLayoutProps
  extends Omit<WorkbenchSplitComparePaneProps, 'secondarySessionId'> {
  secondarySessionId: string;
}

function ActiveSplitCompareLayout({
  primaryContent,
  secondarySessionId,
  availableSessions,
  onSelectSecondarySession,
  onPromoteSecondaryToPrimary,
  onCloseSplit,
  primarySessionId,
  className,
  livePollIntervalMs = DEFAULT_LIVE_POLL_INTERVAL_MS,
}: ActiveSplitCompareLayoutProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n?.resolvedLanguage ?? i18n?.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const rootClassName = ['acf-wb-split-compare', className ?? ''].filter(Boolean).join(' ');

  return (
    <SplitPaneContainer
      direction="horizontal"
      storageKey={SPLIT_COMPARE_STORAGE_KEY}
      defaultRatio={0.55}
      minFirstPx={360}
      minSecondPx={320}
      collapsible="second"
      resizerAriaLabel={copy.resizerAria}
      collapseLabel={copy.collapsePane}
      expandLabel={copy.expandPane}
      doubleClickResetHint={copy.doubleClickReset}
      className={rootClassName}
      firstPaneClassName="acf-wb-split-compare__primary"
      secondPaneClassName="acf-wb-split-compare__secondary-wrap"
      testId="workbench-split-compare"
      first={primaryContent}
      second={
        <SecondarySessionPane
          secondarySessionId={secondarySessionId}
          availableSessions={availableSessions}
          primarySessionId={primarySessionId}
          livePollIntervalMs={livePollIntervalMs}
          onSelectSecondarySession={onSelectSecondarySession}
          onPromoteSecondaryToPrimary={onPromoteSecondaryToPrimary}
          onCloseSplit={onCloseSplit}
        />
      }
    />
  );
}

/**
 * Dual-Pane Resizable Split Compare Workbench Pane.
 *
 * When `secondarySessionId` is `null`, renders `primaryContent` directly with
 * zero extra wrapper DOM nodes and zero network overhead. When active, mounts
 * Wave 51 `SplitPaneContainer` side-by-side with a live secondary session
 * transcript viewer (searchable switcher, `LiveStatusPulse`, manual refresh,
 * lightweight polling while active, promote-to-primary, and close).
 */
export function WorkbenchSplitComparePane(props: WorkbenchSplitComparePaneProps) {
  if (!props.secondarySessionId) {
    return <>{props.primaryContent}</>;
  }

  return (
    <ActiveSplitCompareLayout
      {...props}
      secondarySessionId={props.secondarySessionId}
    />
  );
}

export default WorkbenchSplitComparePane;
