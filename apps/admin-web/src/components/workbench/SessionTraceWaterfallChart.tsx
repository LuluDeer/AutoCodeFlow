// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1860 > 900、SessionTraceWaterfallChart@L605 函数体 1350 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import {
  Alert,
  Button,
  Empty,
  Segmented,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  ApiOutlined,
  AuditOutlined,
  CloseOutlined,
  ExperimentOutlined,
  FireOutlined,
  ForkOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  formatCacheHitPercent,
  formatProviderModelRef,
  formatTraceCostMicroUsd,
  formatTraceLatencyMs,
  formatTraceTps,
} from '../../api/sessionDiagnostics';
import { getSessionTraceWaterfall } from '../../api/sessionTraceWaterfall';
import { useIsMobile } from '../../hooks/useIsMobile';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { formatShortTime } from '../../utils/timeFormat';

const { Text } = Typography;

// ── 契约类型定义（供 src/api/sessionTraceWaterfall.ts 重导出） ────────────────

export type TraceWaterfallSpanKind = 'llm' | 'tool' | 'approval' | 'subagent';

export type TraceWaterfallSpanStatus =
  | 'ok'
  | 'error'
  | 'timeout'
  | 'denied'
  | 'waiting'
  | 'running';

export type TraceWaterfallLlmSegmentKind = 'llm_ttft' | 'llm_generation';

export interface TraceWaterfallBreakdown {
  llmTtftMs: number;
  llmGenerationMs: number;
  toolExecMs: number;
  approvalWaitMs: number;
  subagentMs: number;
  overheadMs: number;
}

export interface TraceWaterfallSegment {
  kind: TraceWaterfallLlmSegmentKind;
  offsetMs: number;
  durationMs: number;
}

export interface TraceWaterfallLlmDetail {
  ledgerId: string;
  purpose: string;
  providerId: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  cacheHitRate: number | null;
  ttftMs: number | null;
  generationDurationMs: number | null;
  ttftSegmentMs: number;
  generationSegmentMs: number;
  outputTps: number | null;
  attemptCount: number;
  retries: number;
  fallbackHops: number;
  keyFingerprint: string | null;
  errorKind: string | null;
  isSlowOrFailed: boolean;
}

export interface TraceWaterfallToolDetail {
  toolCallRowId: string;
  toolCallId: string | null;
  toolName: string;
  tier: string;
  isMcp: boolean;
  mcpRemoteToolName: string | null;
  approvalId: string | null;
  resultTruncated: boolean;
  errorMessage: string | null;
}

export interface TraceWaterfallApprovalDetail {
  approvalRowId: string;
  approvalKey: string;
  toolName: string;
  reason: string;
  decidedBy: string | null;
  decidedAt: string | null;
  consumedAt: string | null;
  decisionWaitMs: number | null;
  resumeWaitMs: number | null;
  requiredApprovers: number;
  cosignStatus: string;
}

export interface TraceWaterfallSubagentDetail {
  childSessionId: string;
  kind: string;
  title: string | null;
  summary: string | null;
  errorMessage: string | null;
  totalSteps: number;
  totalToolCalls: number;
  totalTokensIn: number;
  totalTokensOut: number;
}

export interface TraceWaterfallSpan {
  id: string;
  parentSpanId: string | null;
  kind: TraceWaterfallSpanKind;
  label: string;
  status: TraceWaterfallSpanStatus;
  rawStatus: string;
  depth: number;
  stepSeq: number | null;
  startedAt: string;
  finishedAt: string;
  offsetMs: number;
  durationMs: number;
  durationShare: number;
  isCriticalPath: boolean;
  isBottleneck: boolean;
  costMicroUsd: number | null;
  segments: TraceWaterfallSegment[];
  llm: TraceWaterfallLlmDetail | null;
  tool: TraceWaterfallToolDetail | null;
  approval: TraceWaterfallApprovalDetail | null;
  subagent: TraceWaterfallSubagentDetail | null;
}

export interface SessionTraceWaterfallResponse {
  sessionId: string;
  sessionKind: string;
  sessionStatus: string;
  startedAt: string | null;
  finishedAt: string | null;
  totalDurationMs: number;
  breakdownMs: TraceWaterfallBreakdown;
  totalCostMicroUsd: number | null;
  pricedCallCount: number;
  unpricedCallCount: number;
  bottleneckSpanId: string | null;
  spans: TraceWaterfallSpan[];
}

export interface SessionTraceWaterfallChartProps {
  /** 当前分析的 Agent 会话 ID（UUID）；null 时展示未选中引导态。 */
  sessionId: string | null;
  /** 可选：直接注入瀑布数据（传入时跳过自动网络请求，适合复用或单测）。 */
  data?: SessionTraceWaterfallResponse | null;
  /** 点击慢/失败或可回放 LLM Span 时的 What-If 回放回调。 */
  onReplayStep?: (stepSeq: number, span: TraceWaterfallSpan) => void;
  /** 可选：瀑布列表最大滚动高度（px）。 */
  maxChartHeight?: number;
}

// ── 常量与辅助函数 ────────────────────────────────────────────────────────────

type SpanFilterKey = 'all' | 'critical' | TraceWaterfallSpanKind;
type BreakdownBucketKey = keyof TraceWaterfallBreakdown;

const ZOOM_LEVELS = [1, 2, 4, 8] as const;
const SVG_VIEWBOX_WIDTH = 1000;
const SVG_BAR_HEIGHT = 24;
const MIN_BAR_VIEWBOX_WIDTH = 6;

const EXPLICIT_COLOR_TRANSITION =
  'background-color 150ms ease, border-color 150ms ease, color 150ms ease, opacity 150ms ease, box-shadow 150ms ease';

interface WaterfallCopy {
  title: string;
  refresh: string;
  retry: string;
  loadFailed: string;
  noSession: string;
  emptySpans: string;
  emptyFiltered: string;
  totalWallClock: string;
  totalCost: string;
  unpriced: string;
  spanCount: (n: number) => string;
  bottleneckPill: (label: string, duration: string) => string;
  bottleneckBadge: string;
  criticalPathBadge: string;
  concurrencyNote: string;
  breakdownHeading: string;
  bucketLlmTtft: string;
  bucketLlmGen: string;
  bucketTool: string;
  bucketApproval: string;
  bucketSubagent: string;
  bucketOverhead: string;
  filterAll: (n: number) => string;
  filterCritical: (n: number) => string;
  filterLlm: (n: number) => string;
  filterTool: (n: number) => string;
  filterApproval: (n: number) => string;
  filterSubagent: (n: number) => string;
  zoomIn: string;
  zoomOut: string;
  zoomReset: string;
  colOperation: string;
  colTimeline: string;
  kindLlm: string;
  kindTool: string;
  kindMcp: string;
  kindApproval: string;
  kindSubagent: string;
  statusOk: string;
  statusError: string;
  statusTimeout: string;
  statusDenied: string;
  statusWaiting: string;
  statusRunning: string;
  detailHeading: string;
  detailClose: string;
  detailOffset: string;
  detailDuration: string;
  detailShare: string;
  detailWindow: string;
  detailRawStatus: string;
  detailStepSeq: string;
  detailProviderModel: string;
  detailTtft: string;
  detailGeneration: string;
  detailTps: string;
  detailTokens: string;
  detailCacheHit: string;
  detailRetryFallback: string;
  detailKeyFingerprint: string;
  detailCost: string;
  detailErrorKind: string;
  detailToolName: string;
  detailMcpRemote: string;
  detailTier: string;
  detailToolCallId: string;
  detailApprovalKey: string;
  detailResultTruncated: string;
  detailErrorMsg: string;
  detailApprover: string;
  detailDecisionWait: string;
  detailResumeWait: string;
  detailCosign: string;
  detailReason: string;
  detailChildSession: string;
  detailChildKind: string;
  detailChildStats: string;
  detailSummary: string;
  replayBtn: string;
  replayWithStep: (seq: number) => string;
  slowLlmHint: string;
  failedLlmHint: string;
  noStepForReplay: string;
  yesLabel: string;
  noLabel: string;
  stepTag: (seq: number) => string;
  retrySummary: (retries: number, attempts: number, hops: number) => string;
  childStatsSummary: (steps: number, tools: number, tokIn: number, tokOut: number) => string;
}

function getWaterfallCopy(isEn: boolean): WaterfallCopy {
  if (isEn) {
    return {
      title: 'Execution Waterfall & Bottleneck Profiler',
      refresh: 'Refresh',
      retry: 'Retry',
      loadFailed: 'Failed to load execution waterfall',
      noSession: 'Select a session to inspect its end-to-end execution waterfall.',
      emptySpans: 'No LLM, tool, approval, or subagent spans recorded for this session yet.',
      emptyFiltered: 'No spans match the current filter.',
      totalWallClock: 'Wall-clock',
      totalCost: 'Est. Cost',
      unpriced: 'Unpriced',
      spanCount: (n) => `${n} spans`,
      bottleneckPill: (label, duration) => `Bottleneck · ${label} (${duration})`,
      bottleneckBadge: 'Bottleneck',
      criticalPathBadge: 'Critical Path',
      concurrencyNote: 'Includes concurrent spans (bucket sum exceeds wall-clock)',
      breakdownHeading: 'Phase Duration Breakdown',
      bucketLlmTtft: 'LLM TTFT',
      bucketLlmGen: 'LLM Generation',
      bucketTool: 'Tools / MCP',
      bucketApproval: 'Approval Wait',
      bucketSubagent: 'Subagents',
      bucketOverhead: 'Overhead',
      filterAll: (n) => `All (${n})`,
      filterCritical: (n) => `Critical (${n})`,
      filterLlm: (n) => `LLM (${n})`,
      filterTool: (n) => `Tools (${n})`,
      filterApproval: (n) => `Approvals (${n})`,
      filterSubagent: (n) => `Subagents (${n})`,
      zoomIn: 'Zoom in',
      zoomOut: 'Zoom out',
      zoomReset: 'Reset zoom',
      colOperation: 'Span / Operation',
      colTimeline: 'Timeline',
      kindLlm: 'LLM',
      kindTool: 'Tool',
      kindMcp: 'MCP',
      kindApproval: 'Approval',
      kindSubagent: 'Subagent',
      statusOk: 'OK',
      statusError: 'Failed',
      statusTimeout: 'Timeout',
      statusDenied: 'Denied',
      statusWaiting: 'Waiting',
      statusRunning: 'Running',
      detailHeading: 'Span Inspector',
      detailClose: 'Close detail panel',
      detailOffset: 'Start Offset',
      detailDuration: 'Duration',
      detailShare: 'Session Share',
      detailWindow: 'Time Window',
      detailRawStatus: 'Raw Status',
      detailStepSeq: 'Step Seq',
      detailProviderModel: 'Provider / Model',
      detailTtft: 'TTFT Segment',
      detailGeneration: 'Generation Segment',
      detailTps: 'Output TPS',
      detailTokens: 'Tokens (In / Out / Cached)',
      detailCacheHit: 'Cache Hit',
      detailRetryFallback: 'Retries / Fallbacks',
      detailKeyFingerprint: 'Key Fingerprint',
      detailCost: 'Estimated Cost',
      detailErrorKind: 'Error Kind',
      detailToolName: 'Tool Name',
      detailMcpRemote: 'Remote MCP Tool',
      detailTier: 'Risk Tier',
      detailToolCallId: 'Tool Call ID',
      detailApprovalKey: 'Approval Key',
      detailResultTruncated: 'Result Truncated',
      detailErrorMsg: 'Error Detail',
      detailApprover: 'Decided By',
      detailDecisionWait: 'Human Decision Wait',
      detailResumeWait: 'Resume Queue Wait',
      detailCosign: 'Approvers / Cosign',
      detailReason: 'Approval Reason',
      detailChildSession: 'Child Session',
      detailChildKind: 'Child Kind',
      detailChildStats: 'Subagent Activity',
      detailSummary: 'Summary',
      replayBtn: 'What-If Replay',
      replayWithStep: (seq) => `What-If Replay (Step #${seq})`,
      slowLlmHint: 'Slow LLM span detected. Replay this step with a faster model or tighter prompt.',
      failedLlmHint: 'Failed LLM span detected. Replay this step to verify an alternate provider or model.',
      noStepForReplay: 'Unlinked step — cannot launch replay',
      yesLabel: 'Yes',
      noLabel: 'No',
      stepTag: (seq) => `#${seq}`,
      retrySummary: (retries, attempts, hops) =>
        `${retries} retries (${attempts} attempts) · ${hops} fallbacks`,
      childStatsSummary: (steps, tools, tokIn, tokOut) =>
        `${steps} steps · ${tools} tools · ${groupDigits(tokIn)}/${groupDigits(tokOut)} tok`,
    };
  }

  return {
    title: '端到端执行瀑布图与瓶颈剖析',
    refresh: '刷新',
    retry: '重试',
    loadFailed: '加载会话执行瀑布图失败',
    noSession: '请选择一个会话以查看端到端执行瀑布图。',
    emptySpans: '当前会话尚无 LLM、工具、审批或子代理执行 Span 记录。',
    emptyFiltered: '当前筛选条件下没有匹配的 Span。',
    totalWallClock: '墙钟耗时',
    totalCost: '估算费用',
    unpriced: '未计价',
    spanCount: (n) => `${n} 个 Span`,
    bottleneckPill: (label, duration) => `头号瓶颈 · ${label} (${duration})`,
    bottleneckBadge: '瓶颈',
    criticalPathBadge: '关键路径',
    concurrencyNote: '含并发执行 Span，各阶段累计高于墙钟时长',
    breakdownHeading: '阶段耗时占比拆解',
    bucketLlmTtft: 'LLM 首字等待',
    bucketLlmGen: 'LLM 流式生成',
    bucketTool: '工具 / MCP',
    bucketApproval: '审批等待',
    bucketSubagent: '子代理委派',
    bucketOverhead: '调度间隙',
    filterAll: (n) => `全部 (${n})`,
    filterCritical: (n) => `关键路径 (${n})`,
    filterLlm: (n) => `LLM (${n})`,
    filterTool: (n) => `工具 (${n})`,
    filterApproval: (n) => `审批 (${n})`,
    filterSubagent: (n) => `子代理 (${n})`,
    zoomIn: '放大时间轴',
    zoomOut: '缩小时间轴',
    zoomReset: '重置缩放',
    colOperation: '阶段 / 操作',
    colTimeline: '时间轴',
    kindLlm: 'LLM',
    kindTool: '工具',
    kindMcp: 'MCP',
    kindApproval: '审批',
    kindSubagent: '子代理',
    statusOk: '成功',
    statusError: '失败',
    statusTimeout: '超时',
    statusDenied: '拒绝',
    statusWaiting: '等待中',
    statusRunning: '运行中',
    detailHeading: 'Span 剖析详情',
    detailClose: '关闭详情卡片',
    detailOffset: '起始偏移',
    detailDuration: '持续耗时',
    detailShare: '会话占比',
    detailWindow: '起止时刻',
    detailRawStatus: '原始状态',
    detailStepSeq: '关联步骤',
    detailProviderModel: '模型路由',
    detailTtft: '首字等待 TTFT',
    detailGeneration: '流式生成',
    detailTps: '输出吞吐 TPS',
    detailTokens: 'Token (入 / 出 / 缓存)',
    detailCacheHit: '缓存命中率',
    detailRetryFallback: '重试 / 降级',
    detailKeyFingerprint: 'Key 指纹',
    detailCost: '估算费用',
    detailErrorKind: '错误分类',
    detailToolName: '工具名称',
    detailMcpRemote: '远端 MCP 工具',
    detailTier: '风险分级',
    detailToolCallId: '调用标识',
    detailApprovalKey: '审批键',
    detailResultTruncated: '结果已截断',
    detailErrorMsg: '错误详情',
    detailApprover: '审批人',
    detailDecisionWait: '人工审批等待',
    detailResumeWait: '恢复排队耗时',
    detailCosign: '会签要求 / 进度',
    detailReason: '审批原因',
    detailChildSession: '子代理会话',
    detailChildKind: '子会话类型',
    detailChildStats: '子代理执行统计',
    detailSummary: '结论摘要',
    replayBtn: 'What-If 回放',
    replayWithStep: (seq) => `一键 What-If 回放 (步骤 #${seq})`,
    slowLlmHint: '该 LLM 调用为慢段或瓶颈，建议一键进入 What-If 对比更快的模型或精简提示词。',
    failedLlmHint: '该 LLM 调用执行失败，建议一键进入 What-If 验证备用模型或路由。',
    noStepForReplay: '未关联具体步骤，无法发起回放',
    yesLabel: '是',
    noLabel: '否',
    stepTag: (seq) => `#${seq}`,
    retrySummary: (retries, attempts, hops) =>
      `重试 ${retries} 次 (${attempts} 尝试) · 降级 ${hops} 跳`,
    childStatsSummary: (steps, tools, tokIn, tokOut) =>
      `${steps} 步 · ${tools} 工具 · ${groupDigits(tokIn)}/${groupDigits(tokOut)} tok`,
  };
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    setReduced(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  return reduced;
}

function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%';
  const pct = Math.min(100, Math.max(0, ratio * 100));
  return pct < 1 ? '<1%' : `${pct.toFixed(1)}%`;
}

function statusTagColor(status: TraceWaterfallSpanStatus): string {
  switch (status) {
    case 'ok':
      return 'success';
    case 'error':
      return 'error';
    case 'timeout':
      return 'volcano';
    case 'denied':
      return 'magenta';
    case 'waiting':
      return 'gold';
    case 'running':
      return 'processing';
    default:
      return 'default';
  }
}

function statusLabel(status: TraceWaterfallSpanStatus, copy: WaterfallCopy): string {
  switch (status) {
    case 'ok':
      return copy.statusOk;
    case 'error':
      return copy.statusError;
    case 'timeout':
      return copy.statusTimeout;
    case 'denied':
      return copy.statusDenied;
    case 'waiting':
      return copy.statusWaiting;
    case 'running':
      return copy.statusRunning;
    default:
      return status;
  }
}

function computeBarGeometry(
  offsetMs: number,
  durationMs: number,
  totalDurationMs: number,
): { x: number; width: number } {
  if (totalDurationMs <= 0) {
    return { x: 0, width: MIN_BAR_VIEWBOX_WIDTH };
  }
  const rawX = (Math.max(0, offsetMs) / totalDurationMs) * SVG_VIEWBOX_WIDTH;
  const x = Math.min(SVG_VIEWBOX_WIDTH - MIN_BAR_VIEWBOX_WIDTH, Math.max(0, rawX));
  const rawW = (Math.max(0, durationMs) / totalDurationMs) * SVG_VIEWBOX_WIDTH;
  const width = Math.min(SVG_VIEWBOX_WIDTH - x, Math.max(MIN_BAR_VIEWBOX_WIDTH, rawW));
  return { x, width };
}

function renderMetricRow(label: string, value: string, mono = false) {
  return (
    <div
      key={label}
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        gap: 12,
        paddingBlock: 4,
      }}
    >
      <Text type="secondary" style={{ fontSize: 12, flexShrink: 0 }}>
        {label}
      </Text>
      <Text
        style={{
          fontSize: 12,
          textAlign: 'right',
          wordBreak: 'break-word',
          fontFamily: mono ? 'var(--font-mono, ui-monospace, monospace)' : undefined,
          fontVariantNumeric: mono ? 'tabular-nums' : undefined,
        }}
      >
        {value}
      </Text>
    </div>
  );
}

// ── 主组件 ────────────────────────────────────────────────────────────────────

export function SessionTraceWaterfallChart({
  sessionId,
  data: injectedData,
  onReplayStep,
  maxChartHeight = 420,
}: SessionTraceWaterfallChartProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = useMemo(() => getWaterfallCopy(isEn), [isEn]);
  const isMobile = useIsMobile();
  const reducedMotion = usePrefersReducedMotion();
  const { token } = theme.useToken();

  const [fetchedData, setFetchedData] = useState<SessionTraceWaterfallResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<SpanFilterKey>('all');
  const [zoomIdx, setZoomIdx] = useState(0);
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const isControlled = injectedData !== undefined;
  const activeData = isControlled ? injectedData : fetchedData;
  const zoom = ZOOM_LEVELS[zoomIdx] ?? 1;

  const loadWaterfall = useCallback(
    async (targetSessionId: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);
      try {
        const res = await getSessionTraceWaterfall(targetSessionId, controller.signal);
        if (controller.signal.aborted) return;
        setFetchedData(res);
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setError(getErrMsg(err, copy.loadFailed));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setLoading(false);
        }
      }
    },
    [copy.loadFailed],
  );

  useEffect(() => {
    setSelectedSpanId(null);
    setFilter('all');
    setZoomIdx(0);
    if (isControlled) {
      setLoading(false);
      setError(null);
      return undefined;
    }
    if (!sessionId) {
      setFetchedData(null);
      setError(null);
      setLoading(false);
      return undefined;
    }
    void loadWaterfall(sessionId);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [sessionId, isControlled, loadWaterfall]);

  const colors = useMemo(
    () => ({
      llmTtft: token.colorInfo,
      llmGen: token.colorPrimary,
      tool: token.colorSuccess,
      approval: token.colorWarning,
      subagent: token.purple6 ?? token.colorPrimaryActive,
      overhead: token.colorFillSecondary,
      bottleneck: token.colorError,
      critical: token.colorWarningActive,
    }),
    [token],
  );

  const spans = useMemo(() => activeData?.spans ?? [], [activeData]);

  const spanCounts = useMemo(() => {
    let critical = 0;
    let llm = 0;
    let tool = 0;
    let approval = 0;
    let subagent = 0;
    for (const s of spans) {
      if (s.isCriticalPath) critical += 1;
      if (s.kind === 'llm') llm += 1;
      else if (s.kind === 'tool') tool += 1;
      else if (s.kind === 'approval') approval += 1;
      else if (s.kind === 'subagent') subagent += 1;
    }
    return { all: spans.length, critical, llm, tool, approval, subagent };
  }, [spans]);

  const filteredSpans = useMemo(() => {
    if (filter === 'all') return spans;
    if (filter === 'critical') return spans.filter((s) => s.isCriticalPath);
    return spans.filter((s) => s.kind === filter);
  }, [spans, filter]);

  const bottleneckSpan = useMemo(() => {
    if (!activeData?.bottleneckSpanId) return null;
    return spans.find((s) => s.id === activeData.bottleneckSpanId) ?? null;
  }, [activeData?.bottleneckSpanId, spans]);

  const selectedSpan = useMemo(() => {
    if (!selectedSpanId) return null;
    return spans.find((s) => s.id === selectedSpanId) ?? null;
  }, [selectedSpanId, spans]);

  const breakdownItems = useMemo(() => {
    const bd = activeData?.breakdownMs;
    if (!bd) return [];
    const entries: Array<{
      key: BreakdownBucketKey;
      label: string;
      ms: number;
      color: string;
      filterTarget?: SpanFilterKey;
    }> = [
      {
        key: 'llmTtftMs',
        label: copy.bucketLlmTtft,
        ms: bd.llmTtftMs,
        color: colors.llmTtft,
        filterTarget: 'llm',
      },
      {
        key: 'llmGenerationMs',
        label: copy.bucketLlmGen,
        ms: bd.llmGenerationMs,
        color: colors.llmGen,
        filterTarget: 'llm',
      },
      {
        key: 'toolExecMs',
        label: copy.bucketTool,
        ms: bd.toolExecMs,
        color: colors.tool,
        filterTarget: 'tool',
      },
      {
        key: 'approvalWaitMs',
        label: copy.bucketApproval,
        ms: bd.approvalWaitMs,
        color: colors.approval,
        filterTarget: 'approval',
      },
      {
        key: 'subagentMs',
        label: copy.bucketSubagent,
        ms: bd.subagentMs,
        color: colors.subagent,
        filterTarget: 'subagent',
      },
      {
        key: 'overheadMs',
        label: copy.bucketOverhead,
        ms: bd.overheadMs,
        color: colors.overhead,
      },
    ];
    const sumMs = entries.reduce((acc, item) => acc + Math.max(0, item.ms), 0);
    return entries.map((item) => ({
      ...item,
      ratio: sumMs > 0 ? Math.max(0, item.ms) / sumMs : 0,
    }));
  }, [activeData?.breakdownMs, colors, copy]);

  const breakdownSumMs = useMemo(
    () => breakdownItems.reduce((acc, item) => acc + item.ms, 0),
    [breakdownItems],
  );
  const hasConcurrency =
    activeData !== null &&
    activeData !== undefined &&
    activeData.totalDurationMs > 0 &&
    breakdownSumMs > activeData.totalDurationMs + 1;

  const axisTicks = useMemo(() => {
    const total = activeData?.totalDurationMs ?? 0;
    const tickCount = zoom >= 4 ? 8 : 4;
    const result: Array<{ pct: number; ms: number }> = [];
    for (let i = 0; i <= tickCount; i += 1) {
      const ratio = i / tickCount;
      result.push({ pct: ratio * 100, ms: Math.round(total * ratio) });
    }
    return result;
  }, [activeData?.totalDurationMs, zoom]);

  const transitionStyle: CSSProperties = {
    transition: reducedMotion ? 'none' : EXPLICIT_COLOR_TRANSITION,
  };

  const handleRowKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>, spanId: string) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        setSelectedSpanId((prev) => (prev === spanId ? null : spanId));
      } else if (event.key === 'Escape') {
        setSelectedSpanId(null);
      }
    },
    [],
  );

  const handleZoomOut = useCallback(() => {
    setZoomIdx((prev) => Math.max(0, prev - 1));
  }, []);

  const handleZoomIn = useCallback(() => {
    setZoomIdx((prev) => Math.min(ZOOM_LEVELS.length - 1, prev + 1));
  }, []);

  const handleZoomReset = useCallback(() => {
    setZoomIdx(0);
  }, []);

  const renderKindIcon = (span: TraceWaterfallSpan) => {
    switch (span.kind) {
      case 'llm':
        return <ThunderboltOutlined style={{ color: colors.llmGen }} />;
      case 'tool':
        return span.tool?.isMcp ? (
          <ApiOutlined style={{ color: colors.tool }} />
        ) : (
          <ToolOutlined style={{ color: colors.tool }} />
        );
      case 'approval':
        return <AuditOutlined style={{ color: colors.approval }} />;
      case 'subagent':
        return <ForkOutlined style={{ color: colors.subagent }} />;
    }
  };

  const getKindBadgeLabel = (span: TraceWaterfallSpan): string => {
    if (span.kind === 'tool' && span.tool?.isMcp) return copy.kindMcp;
    switch (span.kind) {
      case 'llm':
        return copy.kindLlm;
      case 'tool':
        return copy.kindTool;
      case 'approval':
        return copy.kindApproval;
      case 'subagent':
        return copy.kindSubagent;
    }
  };

  if (!sessionId && !activeData) {
    return (
      <div
        data-testid="session-trace-waterfall-empty-session"
        style={{
          padding: 24,
          borderRadius: token.borderRadiusLG,
          border: `1px solid ${token.colorBorderSecondary}`,
          backgroundColor: token.colorBgContainer,
        }}
      >
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.noSession} />
      </div>
    );
  }

  return (
    <section
      data-testid="session-trace-waterfall"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: isMobile ? 12 : 16,
        borderRadius: token.borderRadiusLG,
        border: `1px solid ${token.colorBorderSecondary}`,
        backgroundColor: token.colorBgContainer,
      }}
    >
      {/* ── 顶部标题栏与缩放/刷新控制 ── */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <Space size={8} wrap>
          <Text strong style={{ fontSize: 14 }}>
            {copy.title}
          </Text>
          {activeData ? (
            <>
              <Tag
                data-testid="waterfall-total-duration"
                style={{
                  marginInlineEnd: 0,
                  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {copy.totalWallClock} · {formatTraceLatencyMs(activeData.totalDurationMs)}
              </Tag>
              <Tag
                data-testid="waterfall-total-cost"
                style={{
                  marginInlineEnd: 0,
                  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {copy.totalCost} ·{' '}
                {formatTraceCostMicroUsd(activeData.totalCostMicroUsd, copy.unpriced)}
              </Tag>
              <Tag style={{ marginInlineEnd: 0 }}>{copy.spanCount(spans.length)}</Tag>
              {bottleneckSpan ? (
                <Button
                  size="small"
                  danger
                  type="default"
                  icon={<FireOutlined />}
                  data-testid="waterfall-bottleneck-jump"
                  style={transitionStyle}
                  onClick={() => {
                    setFilter('all');
                    setSelectedSpanId(bottleneckSpan.id);
                  }}
                >
                  {copy.bottleneckPill(
                    bottleneckSpan.label,
                    formatTraceLatencyMs(bottleneckSpan.durationMs),
                  )}
                </Button>
              ) : null}
            </>
          ) : null}
        </Space>

        <Space size={6} wrap>
          <Space.Compact size="small">
            <Tooltip title={copy.zoomOut}>
              <Button
                aria-label={copy.zoomOut}
                data-testid="waterfall-zoom-out"
                icon={<ZoomOutOutlined />}
                disabled={zoomIdx === 0}
                style={transitionStyle}
                onClick={handleZoomOut}
              />
            </Tooltip>
            <Tooltip title={copy.zoomReset}>
              <Button
                data-testid="waterfall-zoom-label"
                style={{
                  minWidth: 44,
                  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                  ...transitionStyle,
                }}
                onClick={handleZoomReset}
              >
                {zoom}x
              </Button>
            </Tooltip>
            <Tooltip title={copy.zoomIn}>
              <Button
                aria-label={copy.zoomIn}
                data-testid="waterfall-zoom-in"
                icon={<ZoomInOutlined />}
                disabled={zoomIdx >= ZOOM_LEVELS.length - 1}
                style={transitionStyle}
                onClick={handleZoomIn}
              />
            </Tooltip>
          </Space.Compact>

          {!isControlled && sessionId ? (
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              data-testid="waterfall-refresh"
              style={transitionStyle}
              onClick={() => void loadWaterfall(sessionId)}
            >
              {copy.refresh}
            </Button>
          ) : null}
        </Space>
      </div>

      {/* ── 错误态 ── */}
      {error ? (
        <Alert
          type="error"
          showIcon
          title={copy.loadFailed}
          description={error}
          action={
            !isControlled && sessionId ? (
              <Button size="small" onClick={() => void loadWaterfall(sessionId)}>
                {copy.retry}
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {/* ── 加载态 ── */}
      {loading && !activeData ? (
        <div
          data-testid="waterfall-loading"
          style={{ display: 'flex', justifyContent: 'center', padding: 36 }}
        >
          <Spin />
        </div>
      ) : null}

      {/* ── 空数据态 ── */}
      {!loading && !error && activeData && spans.length === 0 ? (
        <div data-testid="waterfall-empty-spans" style={{ padding: 20 }}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptySpans} />
        </div>
      ) : null}

      {/* ── 主体：耗时堆叠条 + 甘特瀑布 + 详情侧卡 ── */}
      {activeData && spans.length > 0 ? (
        <>
          {/* 1. 顶部耗时堆叠占比条 */}
          <div
            data-testid="waterfall-breakdown-bar"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: 12,
              borderRadius: token.borderRadius,
              backgroundColor: token.colorBgLayout,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 6,
              }}
            >
              <Text strong style={{ fontSize: 12 }}>
                {copy.breakdownHeading}
              </Text>
              {hasConcurrency ? (
                <Text type="secondary" style={{ fontSize: 11.5 }}>
                  {copy.concurrencyNote}
                </Text>
              ) : null}
            </div>

            <div
              role="img"
              aria-label={copy.breakdownHeading}
              style={{
                display: 'flex',
                width: '100%',
                height: 12,
                borderRadius: 6,
                overflow: 'hidden',
                backgroundColor: token.colorFillQuaternary,
              }}
            >
              {breakdownItems
                .filter((item) => item.ms > 0)
                .map((item) => (
                  <Tooltip
                    key={item.key}
                    title={`${item.label} · ${formatTraceLatencyMs(item.ms)} (${formatPercent(item.ratio)})`}
                  >
                    <div
                      data-testid={`waterfall-breakdown-seg-${item.key}`}
                      style={{
                        flexGrow: item.ms,
                        flexShrink: 1,
                        flexBasis: 0,
                        minWidth: 3,
                        height: '100%',
                        backgroundColor: item.color,
                        ...transitionStyle,
                      }}
                    />
                  </Tooltip>
                ))}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {breakdownItems.map((item) => {
                const interactive = Boolean(item.filterTarget);
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-testid={`waterfall-legend-${item.key}`}
                    disabled={!interactive}
                    onClick={() => {
                      if (!item.filterTarget) return;
                      setFilter((prev) =>
                        prev === item.filterTarget ? 'all' : item.filterTarget!,
                      );
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '2px 6px',
                      borderRadius: token.borderRadiusSM,
                      border: `1px solid ${
                        interactive && filter === item.filterTarget
                          ? item.color
                          : 'transparent'
                      }`,
                      backgroundColor:
                        interactive && filter === item.filterTarget
                          ? token.colorBgContainer
                          : 'transparent',
                      cursor: interactive ? 'pointer' : 'default',
                      color: token.colorText,
                      fontSize: 12,
                      ...transitionStyle,
                    }}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 2,
                        backgroundColor: item.color,
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ color: token.colorTextSecondary }}>{item.label}</span>
                    <span
                      style={{
                        fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                        fontVariantNumeric: 'tabular-nums',
                        fontWeight: 500,
                      }}
                    >
                      {formatTraceLatencyMs(item.ms)}
                    </span>
                    <span style={{ color: token.colorTextTertiary, fontSize: 11 }}>
                      {formatPercent(item.ratio)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. 筛选条 */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <Segmented
              size="small"
              value={filter}
              onChange={(val) => setFilter(val as SpanFilterKey)}
              options={[
                { label: copy.filterAll(spanCounts.all), value: 'all' },
                { label: copy.filterCritical(spanCounts.critical), value: 'critical' },
                { label: copy.filterLlm(spanCounts.llm), value: 'llm' },
                { label: copy.filterTool(spanCounts.tool), value: 'tool' },
                ...(spanCounts.approval > 0
                  ? [{ label: copy.filterApproval(spanCounts.approval), value: 'approval' }]
                  : []),
                ...(spanCounts.subagent > 0
                  ? [{ label: copy.filterSubagent(spanCounts.subagent), value: 'subagent' }]
                  : []),
              ]}
            />
          </div>

          {/* 3. 瀑布主体 + 详情侧卡 */}
          <div
            style={{
              display: 'flex',
              flexDirection: isMobile ? 'column' : 'row',
              alignItems: 'stretch',
              gap: 12,
            }}
          >
            {/* 左侧 / 主甘特表 */}
            <div
              style={{
                flex: 1,
                minWidth: 0,
                borderRadius: token.borderRadius,
                border: `1px solid ${token.colorBorderSecondary}`,
                overflow: 'hidden',
                backgroundColor: token.colorBgContainer,
              }}
            >
              {/* 甘特表头 + 刻度尺 */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  borderBottom: `1px solid ${token.colorBorderSecondary}`,
                  backgroundColor: token.colorBgLayout,
                  fontSize: 11.5,
                  color: token.colorTextSecondary,
                }}
              >
                <div
                  style={{
                    width: isMobile ? 156 : 240,
                    flexShrink: 0,
                    padding: '6px 10px',
                    borderRight: `1px solid ${token.colorBorderSecondary}`,
                    fontWeight: 600,
                  }}
                >
                  {copy.colOperation}
                </div>
                <div style={{ flex: 1, overflowX: 'auto' }}>
                  <div
                    data-testid="waterfall-ruler"
                    style={{
                      position: 'relative',
                      width: `${zoom * 100}%`,
                      minWidth: '100%',
                      height: 28,
                    }}
                  >
                    {axisTicks.map((tick, idx) => (
                      <span
                        key={tick.pct}
                        style={{
                          position: 'absolute',
                          left: `${tick.pct}%`,
                          top: 6,
                          transform:
                            idx === 0
                              ? 'translateX(4px)'
                              : idx === axisTicks.length - 1
                                ? 'translateX(calc(-100% - 4px))'
                                : 'translateX(-50%)',
                          fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                          fontVariantNumeric: 'tabular-nums',
                          fontSize: 11,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {formatTraceLatencyMs(tick.ms)}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* 甘特行列表 */}
              {filteredSpans.length === 0 ? (
                <div style={{ padding: 20 }}>
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyFiltered} />
                </div>
              ) : (
                <div
                  style={{
                    maxHeight: maxChartHeight,
                    overflowY: 'auto',
                  }}
                >
                  {filteredSpans.map((span) => {
                    const isSelected = span.id === selectedSpanId;
                    const geom = computeBarGeometry(
                      span.offsetMs,
                      span.durationMs,
                      activeData.totalDurationMs,
                    );
                    const isSlowOrFailedLlm =
                      span.kind === 'llm' && Boolean(span.llm?.isSlowOrFailed);
                    const canQuickReplay =
                      isSlowOrFailedLlm &&
                      span.stepSeq !== null &&
                      typeof onReplayStep === 'function';

                    const barPrimaryColor =
                      span.kind === 'llm'
                        ? colors.llmGen
                        : span.kind === 'tool'
                          ? colors.tool
                          : span.kind === 'approval'
                            ? colors.approval
                            : colors.subagent;

                    const rowBackground = isSelected
                      ? token.colorPrimaryBg
                      : span.isBottleneck
                        ? token.colorErrorBg
                        : 'transparent';

                    return (
                      <div
                        key={span.id}
                        role="button"
                        tabIndex={0}
                        data-testid={`waterfall-span-row-${span.id}`}
                        data-span-kind={span.kind}
                        data-bottleneck={span.isBottleneck ? 'true' : undefined}
                        data-critical-path={span.isCriticalPath ? 'true' : undefined}
                        data-selected={isSelected ? 'true' : undefined}
                        onClick={() => setSelectedSpanId(span.id)}
                        onKeyDown={(e) => handleRowKeyDown(e, span.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          borderBottom: `1px solid ${token.colorBorderSecondary}`,
                          backgroundColor: rowBackground,
                          cursor: 'pointer',
                          outline: 'none',
                          ...transitionStyle,
                        }}
                      >
                        {/* 左列：操作名称 + 缩进 + 状态/瓶颈/快捷回放 */}
                        <div
                          style={{
                            width: isMobile ? 156 : 240,
                            flexShrink: 0,
                            padding: '6px 10px',
                            paddingLeft: 10 + span.depth * 12,
                            borderRight: `1px solid ${token.colorBorderSecondary}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 6,
                            minWidth: 0,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              minWidth: 0,
                              flex: 1,
                            }}
                          >
                            {renderKindIcon(span)}
                            <Tooltip title={span.label}>
                              <Text
                                ellipsis
                                strong={span.isBottleneck || isSelected}
                                style={{ fontSize: 12.5, minWidth: 0 }}
                              >
                                {span.label}
                              </Text>
                            </Tooltip>
                          </div>

                          <Space size={4} style={{ flexShrink: 0 }}>
                            {span.stepSeq !== null ? (
                              <Tag
                                style={{
                                  marginInlineEnd: 0,
                                  fontSize: 10.5,
                                  lineHeight: '16px',
                                  paddingInline: 4,
                                }}
                              >
                                {copy.stepTag(span.stepSeq)}
                              </Tag>
                            ) : null}
                            {span.isBottleneck ? (
                              <Tag
                                color="error"
                                icon={<FireOutlined />}
                                style={{
                                  marginInlineEnd: 0,
                                  fontSize: 10.5,
                                  lineHeight: '16px',
                                  paddingInline: 4,
                                }}
                              >
                                {copy.bottleneckBadge}
                              </Tag>
                            ) : null}
                            {span.status !== 'ok' ? (
                              <Tag
                                color={statusTagColor(span.status)}
                                style={{
                                  marginInlineEnd: 0,
                                  fontSize: 10.5,
                                  lineHeight: '16px',
                                  paddingInline: 4,
                                }}
                              >
                                {statusLabel(span.status, copy)}
                              </Tag>
                            ) : null}
                            {canQuickReplay ? (
                              <Tooltip title={copy.replayWithStep(span.stepSeq!)}>
                                <Button
                                  size="small"
                                  type="link"
                                  icon={<ExperimentOutlined />}
                                  aria-label={copy.replayWithStep(span.stepSeq!)}
                                  data-testid={`waterfall-row-replay-${span.id}`}
                                  style={{
                                    paddingInline: 4,
                                    height: 20,
                                    fontSize: 12,
                                    ...transitionStyle,
                                  }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onReplayStep(span.stepSeq!, span);
                                  }}
                                />
                              </Tooltip>
                            ) : null}
                          </Space>
                        </div>

                        {/* 右列：可缩放 SVG 甘特轨道 */}
                        <div style={{ flex: 1, overflowX: 'auto', minWidth: 0 }}>
                          <div
                            style={{
                              position: 'relative',
                              width: `${zoom * 100}%`,
                              minWidth: '100%',
                              height: 32,
                              display: 'flex',
                              alignItems: 'center',
                            }}
                          >
                            <svg
                              width="100%"
                              height={SVG_BAR_HEIGHT}
                              viewBox={`0 0 ${SVG_VIEWBOX_WIDTH} ${SVG_BAR_HEIGHT}`}
                              preserveAspectRatio="none"
                              aria-hidden="true"
                              style={{ display: 'block', width: '100%', height: SVG_BAR_HEIGHT }}
                            >
                              {/* 垂直刻度网格线 */}
                              {axisTicks.slice(1, -1).map((tick) => {
                                const gx = (tick.pct / 100) * SVG_VIEWBOX_WIDTH;
                                return (
                                  <line
                                    key={tick.pct}
                                    x1={gx}
                                    y1={0}
                                    x2={gx}
                                    y2={SVG_BAR_HEIGHT}
                                    stroke={token.colorBorderSecondary}
                                    strokeWidth={1}
                                    strokeDasharray="3 3"
                                    vectorEffect="non-scaling-stroke"
                                  />
                                );
                              })}

                              {/* 关键路径底轨标识 */}
                              {span.isCriticalPath ? (
                                <rect
                                  x={geom.x}
                                  y={SVG_BAR_HEIGHT - 2}
                                  width={geom.width}
                                  height={2}
                                  fill={
                                    span.isBottleneck
                                      ? colors.bottleneck
                                      : colors.critical
                                  }
                                />
                              ) : null}

                              {/* Span 主甘特条（LLM 分 TTFT + 流式生成两段） */}
                              {span.kind === 'llm' && span.segments.length > 0 ? (
                                span.segments.map((seg) => {
                                  const segGeom = computeBarGeometry(
                                    seg.offsetMs,
                                    seg.durationMs,
                                    activeData.totalDurationMs,
                                  );
                                  return (
                                    <rect
                                      key={seg.kind}
                                      data-segment={seg.kind}
                                      x={segGeom.x}
                                      y={4}
                                      width={segGeom.width}
                                      height={14}
                                      rx={2}
                                      fill={
                                        seg.kind === 'llm_ttft'
                                          ? colors.llmTtft
                                          : colors.llmGen
                                      }
                                      fillOpacity={span.status === 'ok' ? 0.92 : 0.72}
                                    />
                                  );
                                })
                              ) : (
                                <rect
                                  data-segment={span.kind}
                                  x={geom.x}
                                  y={4}
                                  width={geom.width}
                                  height={14}
                                  rx={3}
                                  fill={barPrimaryColor}
                                  fillOpacity={
                                    span.status === 'waiting'
                                      ? 0.55
                                      : span.status === 'ok'
                                        ? 0.9
                                        : 0.75
                                  }
                                />
                              )}

                              {/* 瓶颈/异常外框高亮 */}
                              {span.isBottleneck || span.status === 'error' || span.status === 'timeout' ? (
                                <rect
                                  x={geom.x}
                                  y={3}
                                  width={geom.width}
                                  height={16}
                                  rx={3}
                                  fill="none"
                                  stroke={colors.bottleneck}
                                  strokeWidth={span.isBottleneck ? 2 : 1.5}
                                  strokeDasharray={span.isBottleneck ? undefined : '4 2'}
                                  vectorEffect="non-scaling-stroke"
                                />
                              ) : null}
                            </svg>

                            {/* 耗时文字标签（独立 HTML 避免随 SVG 拉伸变形） */}
                            <span
                              style={{
                                position: 'absolute',
                                right: 8,
                                top: '50%',
                                transform: 'translateY(-50%)',
                                fontSize: 11,
                                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                                fontVariantNumeric: 'tabular-nums',
                                color: span.isBottleneck
                                  ? colors.bottleneck
                                  : token.colorTextSecondary,
                                backgroundColor: token.colorBgContainer,
                                paddingInline: 4,
                                borderRadius: 3,
                                opacity: 0.92,
                                pointerEvents: 'none',
                              }}
                            >
                              {formatTraceLatencyMs(span.durationMs)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 4. 右侧详情侧卡（点击任意 Span 展开） */}
            {selectedSpan ? (
              <aside
                data-testid="waterfall-span-detail"
                aria-label={copy.detailHeading}
                style={{
                  width: isMobile ? '100%' : 320,
                  flexShrink: 0,
                  padding: 14,
                  borderRadius: token.borderRadius,
                  border: `1px solid ${
                    selectedSpan.isBottleneck
                      ? colors.bottleneck
                      : token.colorBorderSecondary
                  }`,
                  backgroundColor: token.colorBgLayout,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 8,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <Text type="secondary" style={{ fontSize: 11.5 }}>
                      {copy.detailHeading}
                    </Text>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        marginTop: 2,
                      }}
                    >
                      {renderKindIcon(selectedSpan)}
                      <Text strong style={{ fontSize: 13.5, wordBreak: 'break-word' }}>
                        {selectedSpan.label}
                      </Text>
                    </div>
                  </div>
                  <Button
                    size="small"
                    type="text"
                    aria-label={copy.detailClose}
                    data-testid="waterfall-detail-close"
                    icon={<CloseOutlined />}
                    style={transitionStyle}
                    onClick={() => setSelectedSpanId(null)}
                  />
                </div>

                <Space size={6} wrap>
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {getKindBadgeLabel(selectedSpan)}
                  </Tag>
                  <Tag
                    color={statusTagColor(selectedSpan.status)}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {statusLabel(selectedSpan.status, copy)}
                  </Tag>
                  {selectedSpan.isBottleneck ? (
                    <Tag
                      color="error"
                      icon={<FireOutlined />}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {copy.bottleneckBadge}
                    </Tag>
                  ) : null}
                  {selectedSpan.isCriticalPath ? (
                    <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                      {copy.criticalPathBadge}
                    </Tag>
                  ) : null}
                </Space>

                {/* 通用时序指标 */}
                <div
                  style={{
                    paddingTop: 6,
                    borderTop: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  {renderMetricRow(
                    copy.detailOffset,
                    `+${formatTraceLatencyMs(selectedSpan.offsetMs)}`,
                    true,
                  )}
                  {renderMetricRow(
                    copy.detailDuration,
                    formatTraceLatencyMs(selectedSpan.durationMs),
                    true,
                  )}
                  {renderMetricRow(
                    copy.detailShare,
                    formatPercent(selectedSpan.durationShare),
                    true,
                  )}
                  {renderMetricRow(
                    copy.detailWindow,
                    `${formatShortTime(selectedSpan.startedAt)} — ${formatShortTime(selectedSpan.finishedAt)}`,
                    true,
                  )}
                  {renderMetricRow(copy.detailRawStatus, selectedSpan.rawStatus, true)}
                  {selectedSpan.stepSeq !== null
                    ? renderMetricRow(
                        copy.detailStepSeq,
                        copy.stepTag(selectedSpan.stepSeq),
                        true,
                      )
                    : null}
                </div>

                {/* LLM 专属遥测 + 一键 What-If 回放 */}
                {selectedSpan.llm ? (
                  <div
                    style={{
                      paddingTop: 8,
                      borderTop: `1px solid ${token.colorBorderSecondary}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    {renderMetricRow(
                      copy.detailProviderModel,
                      formatProviderModelRef(
                        selectedSpan.llm.providerId,
                        selectedSpan.llm.model,
                      ),
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailTtft,
                      formatTraceLatencyMs(selectedSpan.llm.ttftSegmentMs),
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailGeneration,
                      formatTraceLatencyMs(selectedSpan.llm.generationSegmentMs),
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailTps,
                      formatTraceTps(selectedSpan.llm.outputTps),
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailTokens,
                      `${groupDigits(selectedSpan.llm.tokensIn)} / ${groupDigits(selectedSpan.llm.tokensOut)} / ${groupDigits(selectedSpan.llm.cachedTokens)}`,
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailCacheHit,
                      formatCacheHitPercent(selectedSpan.llm.cacheHitRate),
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailRetryFallback,
                      copy.retrySummary(
                        selectedSpan.llm.retries,
                        selectedSpan.llm.attemptCount,
                        selectedSpan.llm.fallbackHops,
                      ),
                    )}
                    {selectedSpan.llm.keyFingerprint
                      ? renderMetricRow(
                          copy.detailKeyFingerprint,
                          selectedSpan.llm.keyFingerprint,
                          true,
                        )
                      : null}
                    {renderMetricRow(
                      copy.detailCost,
                      formatTraceCostMicroUsd(
                        selectedSpan.costMicroUsd,
                        copy.unpriced,
                      ),
                      true,
                    )}
                    {selectedSpan.llm.errorKind
                      ? renderMetricRow(
                          copy.detailErrorKind,
                          selectedSpan.llm.errorKind,
                          true,
                        )
                      : null}

                    {selectedSpan.llm.isSlowOrFailed ? (
                      <Alert
                        type={selectedSpan.status === 'ok' ? 'warning' : 'error'}
                        showIcon
                        style={{ marginTop: 6 }}
                        title={
                          selectedSpan.status === 'ok'
                            ? copy.slowLlmHint
                            : copy.failedLlmHint
                        }
                      />
                    ) : null}

                    {typeof onReplayStep === 'function' ? (
                      <Tooltip
                        title={
                          selectedSpan.stepSeq === null
                            ? copy.noStepForReplay
                            : undefined
                        }
                      >
                        <Button
                          type={selectedSpan.llm.isSlowOrFailed ? 'primary' : 'default'}
                          danger={selectedSpan.status !== 'ok'}
                          block
                          icon={<ExperimentOutlined />}
                          disabled={selectedSpan.stepSeq === null}
                          data-testid="waterfall-detail-replay-btn"
                          style={{ marginTop: 8, ...transitionStyle }}
                          onClick={() => {
                            if (selectedSpan.stepSeq !== null) {
                              onReplayStep(selectedSpan.stepSeq, selectedSpan);
                            }
                          }}
                        >
                          {selectedSpan.stepSeq !== null
                            ? copy.replayWithStep(selectedSpan.stepSeq)
                            : copy.replayBtn}
                        </Button>
                      </Tooltip>
                    ) : null}
                  </div>
                ) : null}

                {/* 工具 / MCP 专属明细 */}
                {selectedSpan.tool ? (
                  <div
                    style={{
                      paddingTop: 8,
                      borderTop: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    {renderMetricRow(copy.detailToolName, selectedSpan.tool.toolName, true)}
                    {selectedSpan.tool.mcpRemoteToolName
                      ? renderMetricRow(
                          copy.detailMcpRemote,
                          selectedSpan.tool.mcpRemoteToolName,
                          true,
                        )
                      : null}
                    {renderMetricRow(copy.detailTier, selectedSpan.tool.tier, true)}
                    {selectedSpan.tool.toolCallId
                      ? renderMetricRow(
                          copy.detailToolCallId,
                          selectedSpan.tool.toolCallId,
                          true,
                        )
                      : null}
                    {selectedSpan.tool.approvalId
                      ? renderMetricRow(
                          copy.detailApprovalKey,
                          selectedSpan.tool.approvalId,
                          true,
                        )
                      : null}
                    {renderMetricRow(
                      copy.detailResultTruncated,
                      selectedSpan.tool.resultTruncated
                        ? copy.yesLabel
                        : copy.noLabel,
                    )}
                    {selectedSpan.tool.errorMessage
                      ? renderMetricRow(
                          copy.detailErrorMsg,
                          selectedSpan.tool.errorMessage,
                        )
                      : null}
                  </div>
                ) : null}

                {/* 审批等待专属明细 */}
                {selectedSpan.approval ? (
                  <div
                    style={{
                      paddingTop: 8,
                      borderTop: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    {renderMetricRow(
                      copy.detailToolName,
                      selectedSpan.approval.toolName,
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailApprovalKey,
                      selectedSpan.approval.approvalKey,
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailApprover,
                      selectedSpan.approval.decidedBy ?? '—',
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailDecisionWait,
                      formatTraceLatencyMs(selectedSpan.approval.decisionWaitMs),
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailResumeWait,
                      formatTraceLatencyMs(selectedSpan.approval.resumeWaitMs),
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailCosign,
                      `${selectedSpan.approval.requiredApprovers} · ${selectedSpan.approval.cosignStatus}`,
                    )}
                    {selectedSpan.approval.reason
                      ? renderMetricRow(copy.detailReason, selectedSpan.approval.reason)
                      : null}
                  </div>
                ) : null}

                {/* 子代理委派专属明细 */}
                {selectedSpan.subagent ? (
                  <div
                    style={{
                      paddingTop: 8,
                      borderTop: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    {renderMetricRow(
                      copy.detailChildSession,
                      selectedSpan.subagent.childSessionId,
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailChildKind,
                      selectedSpan.subagent.kind,
                      true,
                    )}
                    {renderMetricRow(
                      copy.detailChildStats,
                      copy.childStatsSummary(
                        selectedSpan.subagent.totalSteps,
                        selectedSpan.subagent.totalToolCalls,
                        selectedSpan.subagent.totalTokensIn,
                        selectedSpan.subagent.totalTokensOut,
                      ),
                    )}
                    {selectedSpan.subagent.summary
                      ? renderMetricRow(
                          copy.detailSummary,
                          selectedSpan.subagent.summary,
                        )
                      : null}
                    {selectedSpan.subagent.errorMessage
                      ? renderMetricRow(
                          copy.detailErrorMsg,
                          selectedSpan.subagent.errorMessage,
                        )
                      : null}
                  </div>
                ) : null}
              </aside>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}

export default SessionTraceWaterfallChart;
