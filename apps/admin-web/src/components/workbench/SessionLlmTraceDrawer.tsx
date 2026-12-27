// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1040 > 900、SessionLlmTraceDrawer@L308 函数体 770 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Drawer,
  Empty,
  Progress,
  Row,
  Segmented,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  DollarOutlined,
  ExperimentOutlined,
  KeyOutlined,
  LineChartOutlined,
  ReloadOutlined,
  RetweetOutlined,
  SwapOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  formatCacheHitPercent,
  formatTraceCostMicroUsd,
  formatTraceLatencyMs,
  formatTraceTps,
  getSessionLlmTrace,
  type LlmTraceCallItem,
  type SessionLlmTraceResponse,
  type TraceStepSummary,
} from '../../api/sessionDiagnostics';
import { useIsMobile } from '../../hooks/useIsMobile';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { AGENT_SESSION_STATUS_COLOR } from '../../utils/status-color';
import { formatDateTime, formatShortTime } from '../../utils/timeFormat';

// PERF-02 Slice 2A：What-If 对比回放弹窗与端到端瀑布图按需懒加载，仅打开/切换时挂载。
const SessionReplayDiffModal = lazy(() => import('./SessionReplayDiffModal'));
const SessionTraceWaterfallChart = lazy(() => import('./SessionTraceWaterfallChart'));

const { Text } = Typography;
const EMPTY_STEPS: readonly TraceStepSummary[] = [];

export interface SessionLlmTraceDrawerProps {
  /** 当前检查的 Agent 会话 ID（UUID）；null 时展示未选中引导态。 */
  sessionId: string | null;
  /** 可选：会话标题，用于在抽屉头部辅助展示。 */
  sessionTitle?: string | null;
  open: boolean;
  onClose: () => void;
}

type CallFilter = 'all' | 'failed' | 'retried';

interface ReplayTargetState {
  stepSeq: number;
  sourceCall: LlmTraceCallItem | null;
}

interface TraceDrawerCopy {
  drawerTitle: string;
  refresh: string;
  headerReplayBtn: string;
  noSessionSelected: string;
  loadFailedTitle: string;
  retry: string;
  kpiTotalCalls: string;
  kpiSucceeded: (n: number) => string;
  kpiFailed: (n: number) => string;
  kpiQuotaRejected: (n: number) => string;
  kpiTotalCost: string;
  kpiUnpricedHint: (unpriced: number, priced: number) => string;
  kpiAllPricedHint: (priced: number) => string;
  kpiAvgTtft: string;
  kpiAvgE2eHint: (e2e: string) => string;
  kpiAvgTps: string;
  kpiTpsFormulaHint: string;
  kpiCacheHit: string;
  kpiCacheTokensHint: (cached: number, tokensIn: number, tokensOut: number) => string;
  kpiRetryFallback: string;
  kpiRetryFallbackClean: string;
  kpiRetryFallbackDetail: (retries: number, hops: number) => string;
  tableHeading: string;
  filterAll: (n: number) => string;
  filterFailed: (n: number) => string;
  filterRetried: (n: number) => string;
  colStep: string;
  colProviderModelKey: string;
  colStatus: string;
  colTtft: string;
  colTps: string;
  colCacheHit: string;
  colRetryFallback: string;
  colCost: string;
  colAction: string;
  unlinkedStep: string;
  statusSucceeded: string;
  statusFailed: string;
  statusQuotaRejected: string;
  e2eShort: string;
  genShort: string;
  retryTag: (retries: number, attempts: number) => string;
  fallbackTag: (hops: number) => string;
  directTag: string;
  unpriced: string;
  whatIfReplayBtn: string;
  noStepsForReplayTip: string;
  unlinkedReplayTip: (fallbackSeq: number) => string;
  emptyCalls: string;
  emptyFilteredCalls: string;
  detailCallId: string;
  detailPurpose: string;
  detailCreatedAt: string;
  detailTokens: string;
  detailTiming: string;
  detailErrorKind: string;
  detailStepPromptVersion: string;
  detailStepTools: string;
  detailStepPreview: string;
  stepFoldedTag: string;
}

function getTraceDrawerCopy(isEn: boolean): TraceDrawerCopy {
  if (isEn) {
    return {
      drawerTitle: 'LLM Call Trace Inspector',
      refresh: 'Refresh',
      headerReplayBtn: 'What-If Replay',
      noSessionSelected: 'Select an active session to inspect its LLM call trace.',
      loadFailedTitle: 'Failed to load session LLM trace',
      retry: 'Retry',
      kpiTotalCalls: 'Total Calls / Failed',
      kpiSucceeded: (n) => `${n} OK`,
      kpiFailed: (n) => `${n} Failed`,
      kpiQuotaRejected: (n) => `${n} Quota`,
      kpiTotalCost: 'Estimated Cost',
      kpiUnpricedHint: (unpriced, priced) => `${unpriced} unpriced · ${priced} priced`,
      kpiAllPricedHint: (priced) => `All ${priced} calls priced`,
      kpiAvgTtft: 'Avg TTFT',
      kpiAvgE2eHint: (e2e) => `Avg E2E ${e2e}`,
      kpiAvgTps: 'Avg Output TPS',
      kpiTpsFormulaHint: 'Strict generation-only denominator',
      kpiCacheHit: 'Prompt Cache Hit Rate',
      kpiCacheTokensHint: (cached, tokensIn, tokensOut) =>
        `${groupDigits(cached)} / ${groupDigits(tokensIn)} in · ${groupDigits(tokensOut)} out`,
      kpiRetryFallback: 'Retries / Fallback Hops',
      kpiRetryFallbackClean: 'No retries or fallback hops',
      kpiRetryFallbackDetail: (retries, hops) => `${retries} retries · ${hops} fallback hops`,
      tableHeading: 'Per-Turn LLM Call Timeline',
      filterAll: (n) => `All (${n})`,
      filterFailed: (n) => `Failed (${n})`,
      filterRetried: (n) => `Retry / Fallback (${n})`,
      colStep: 'Step',
      colProviderModelKey: 'Provider / Model / Key',
      colStatus: 'Status',
      colTtft: 'TTFT / Latency',
      colTps: 'Output TPS',
      colCacheHit: 'Cache Hit',
      colRetryFallback: 'Retry / Fallback',
      colCost: 'Est. Cost',
      colAction: 'Action',
      unlinkedStep: 'Unlinked',
      statusSucceeded: 'Succeeded',
      statusFailed: 'Failed',
      statusQuotaRejected: 'Quota Rejected',
      e2eShort: 'E2E',
      genShort: 'Gen',
      retryTag: (retries, attempts) => `${retries} retry (${attempts} att.)`,
      fallbackTag: (hops) => `${hops} fallback`,
      directTag: 'Direct',
      unpriced: 'Unpriced',
      whatIfReplayBtn: 'What-If Replay',
      noStepsForReplayTip: 'This session has no historical steps available for replay.',
      unlinkedReplayTip: (fallbackSeq) =>
        `Legacy ledger call without step link — will replay from Step #${fallbackSeq}`,
      emptyCalls: 'No underlying LLM call ledger entries recorded for this session yet.',
      emptyFilteredCalls: 'No calls match the selected filter.',
      detailCallId: 'Ledger Call ID',
      detailPurpose: 'Purpose',
      detailCreatedAt: 'Recorded At',
      detailTokens: 'Tokens (in / cached / out)',
      detailTiming: 'Timing (E2E / TTFT / Gen)',
      detailErrorKind: 'Error Kind',
      detailStepPromptVersion: 'Prompt Version',
      detailStepTools: 'Step Tool Calls',
      detailStepPreview: 'Linked Step Preview',
      stepFoldedTag: 'Context Folded',
    };
  }

  return {
    drawerTitle: '会话级 LLM 调用 Trace 检查器',
    refresh: '刷新',
    headerReplayBtn: 'What-If 对比回放',
    noSessionSelected: '请先选择一个会话以查看底层 LLM 调用 Trace。',
    loadFailedTitle: '加载会话 LLM Trace 失败',
    retry: '重试',
    kpiTotalCalls: '总调用 / 失败数',
    kpiSucceeded: (n) => `成功 ${n}`,
    kpiFailed: (n) => `失败 ${n}`,
    kpiQuotaRejected: (n) => `配额拒绝 ${n}`,
    kpiTotalCost: '总估算费用',
    kpiUnpricedHint: (unpriced, priced) => `含 ${unpriced} 条未计价 · 已计价 ${priced}`,
    kpiAllPricedHint: (priced) => `全部 ${priced} 条已计价`,
    kpiAvgTtft: '平均 TTFT',
    kpiAvgE2eHint: (e2e) => `平均端到端 ${e2e}`,
    kpiAvgTps: '平均输出 TPS',
    kpiTpsFormulaHint: '严格按纯生成耗时计算',
    kpiCacheHit: '整体 Prompt Cache 命中率',
    kpiCacheTokensHint: (cached, tokensIn, tokensOut) =>
      `缓存 ${groupDigits(cached)} / 输入 ${groupDigits(tokensIn)} · 输出 ${groupDigits(tokensOut)}`,
    kpiRetryFallback: '总重试 / 回落跳数',
    kpiRetryFallbackClean: '无重试与模型回落',
    kpiRetryFallbackDetail: (retries, hops) => `重试 ${retries} 次 · 回落 ${hops} 跳`,
    tableHeading: '逐轮 LLM 调用时间线',
    filterAll: (n) => `全部 (${n})`,
    filterFailed: (n) => `异常 (${n})`,
    filterRetried: (n) => `重试 / 回落 (${n})`,
    colStep: '步号',
    colProviderModelKey: 'Provider / Model / Key 指纹',
    colStatus: '状态',
    colTtft: 'TTFT / 耗时',
    colTps: '输出 TPS',
    colCacheHit: '缓存命中率',
    colRetryFallback: '重试 / 回落',
    colCost: '估算成本',
    colAction: '操作',
    unlinkedStep: '未关联',
    statusSucceeded: '成功',
    statusFailed: '失败',
    statusQuotaRejected: '配额拒绝',
    e2eShort: '总耗时',
    genShort: '纯生成',
    retryTag: (retries, attempts) => `重试 ${retries} (${attempts}次)`,
    fallbackTag: (hops) => `回落 ${hops} 跳`,
    directTag: '直连',
    unpriced: '未计价',
    whatIfReplayBtn: 'What-If 对比回放',
    noStepsForReplayTip: '当前会话尚无历史步骤，暂不可发起回放。',
    unlinkedReplayTip: (fallbackSeq) =>
      `该存量台账行未绑定步骤号，将默认锚定至步骤 #${fallbackSeq} 回放`,
    emptyCalls: '当前会话尚无底层 LLM 调用台账记录。',
    emptyFilteredCalls: '当前筛选条件下暂无匹配的调用记录。',
    detailCallId: '台账记录 ID',
    detailPurpose: '调用用途',
    detailCreatedAt: '落账时间',
    detailTokens: 'Token 明细（输入 / 缓存 / 输出）',
    detailTiming: '耗时拆解（总耗时 / TTFT / 纯生成）',
    detailErrorKind: '失败分类',
    detailStepPromptVersion: '提示词版本',
    detailStepTools: '步骤工具调用数',
    detailStepPreview: '关联步骤摘要',
    stepFoldedTag: '已折叠摘要',
  };
}

function defaultReplayStepFromTrace(trace: SessionLlmTraceResponse | null): number | null {
  if (!trace || trace.steps.length === 0) return null;
  for (let i = trace.steps.length - 1; i >= 0; i -= 1) {
    if (trace.steps[i].role === 'assistant') return trace.steps[i].seq;
  }
  return trace.steps[trace.steps.length - 1].seq;
}

function callStatusMeta(
  status: string,
  copy: TraceDrawerCopy,
): { color: string; label: string; icon: React.ReactNode } {
  switch (status) {
    case 'succeeded':
      return { color: 'green', label: copy.statusSucceeded, icon: <CheckCircleOutlined /> };
    case 'failed':
      return { color: 'red', label: copy.statusFailed, icon: <CloseCircleOutlined /> };
    case 'quota_rejected':
      return { color: 'volcano', label: copy.statusQuotaRejected, icon: <WarningOutlined /> };
    default:
      return { color: 'default', label: status, icon: null };
  }
}

function cacheRateTagColor(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return 'default';
  if (rate >= 0.5) return 'green';
  if (rate > 0) return 'cyan';
  return 'default';
}

export default function SessionLlmTraceDrawer({
  sessionId,
  sessionTitle,
  open,
  onClose,
}: SessionLlmTraceDrawerProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = useMemo(() => getTraceDrawerCopy(isEn), [isEn]);
  const isMobile = useIsMobile();
  const { token } = theme.useToken();

  const [data, setData] = useState<SessionLlmTraceResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CallFilter>('all');
  const [viewMode, setViewMode] = useState<'calls' | 'waterfall'>('calls');
  const [replayTarget, setReplayTarget] = useState<ReplayTargetState | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadTrace = useCallback(
    async (targetSessionId: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);

      try {
        const res = await getSessionLlmTrace(targetSessionId, controller.signal);
        if (controller.signal.aborted) return;
        setData(res);
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setError(getErrMsg(err, copy.loadFailedTitle));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setLoading(false);
        }
      }
    },
    [copy.loadFailedTitle],
  );

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      setReplayTarget(null);
      return;
    }
    setFilter('all');
    if (!sessionId) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    void loadTrace(sessionId);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [open, sessionId, loadTrace]);

  const fallbackStepSeq = useMemo(() => defaultReplayStepFromTrace(data), [data]);

  const calls = useMemo(() => data?.calls ?? [], [data]);
  const failedCount = useMemo(
    () => calls.filter((c) => c.status !== 'succeeded').length,
    [calls],
  );
  const retriedOrFallbackCount = useMemo(
    () => calls.filter((c) => c.retries > 0 || c.attemptCount > 1 || c.fallbackHops > 0).length,
    [calls],
  );

  const filteredCalls = useMemo(() => {
    if (filter === 'failed') return calls.filter((c) => c.status !== 'succeeded');
    if (filter === 'retried') {
      return calls.filter((c) => c.retries > 0 || c.attemptCount > 1 || c.fallbackHops > 0);
    }
    return calls;
  }, [calls, filter]);

  const openReplayForCall = useCallback(
    (record: LlmTraceCallItem) => {
      const targetSeq = record.stepSeq ?? fallbackStepSeq;
      if (targetSeq == null) return;
      setReplayTarget({ stepSeq: targetSeq, sourceCall: record });
    },
    [fallbackStepSeq],
  );

  const columns: ColumnsType<LlmTraceCallItem> = useMemo(
    () => [
      {
        title: copy.colStep,
        dataIndex: 'stepSeq',
        key: 'stepSeq',
        width: 84,
        render: (stepSeq: number | null, record) => {
          if (stepSeq === null) {
            return (
              <Tag color="default" style={{ marginInlineEnd: 0 }}>
                {copy.unlinkedStep}
              </Tag>
            );
          }
          const preview = record.stepSummary?.contentPreview?.trim();
          const badge = (
            <Tag
              color="blue"
              style={{
                marginInlineEnd: 0,
                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                fontWeight: 600,
              }}
            >
              #{stepSeq}
            </Tag>
          );
          if (!preview) return badge;
          return (
            <Tooltip title={preview.slice(0, 180)}>
              {badge}
            </Tooltip>
          );
        },
      },
      {
        title: copy.colProviderModelKey,
        key: 'providerModelKey',
        width: 240,
        render: (_, record) => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <Space size={6} wrap>
              <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
                {record.providerId}
              </Tag>
              <Text
                strong
                code
                style={{ fontSize: 12, wordBreak: 'break-all' }}
              >
                {record.model}
              </Text>
            </Space>
            <Space size={6} wrap>
              {record.keyFingerprint ? (
                <Tooltip title={`Key: ${record.keyFingerprint}`}>
                  <Tag
                    icon={<KeyOutlined />}
                    style={{
                      marginInlineEnd: 0,
                      fontSize: 11,
                      fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                    }}
                  >
                    {record.keyFingerprint}
                  </Tag>
                </Tooltip>
              ) : null}
              <Tooltip title={formatDateTime(record.createdAt)}>
                <Text type="secondary" style={{ fontSize: 11.5 }}>
                  {formatShortTime(record.createdAt)}
                </Text>
              </Tooltip>
            </Space>
          </div>
        ),
      },
      {
        title: copy.colStatus,
        dataIndex: 'status',
        key: 'status',
        width: 118,
        render: (status: string, record) => {
          const meta = callStatusMeta(status, copy);
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
              <Tag color={meta.color} icon={meta.icon} style={{ marginInlineEnd: 0 }}>
                {meta.label}
              </Tag>
              {record.errorKind ? (
                <Tooltip title={record.errorKind}>
                  <Text
                    type="danger"
                    ellipsis
                    style={{ fontSize: 11, maxWidth: 104, display: 'inline-block' }}
                  >
                    {record.errorKind}
                  </Text>
                </Tooltip>
              ) : null}
            </div>
          );
        },
      },
      {
        title: copy.colTtft,
        dataIndex: 'ttftMs',
        key: 'ttftMs',
        width: 132,
        align: 'right',
        render: (ttftMs: number | null, record) => (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
            <Text strong style={{ fontVariantNumeric: 'tabular-nums', fontSize: 12.5 }}>
              {formatTraceLatencyMs(ttftMs)}
            </Text>
            <Text type="secondary" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
              {copy.e2eShort} {formatTraceLatencyMs(record.latencyMs)}
            </Text>
            {record.generationDurationMs !== null ? (
              <Text type="secondary" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                {copy.genShort} {formatTraceLatencyMs(record.generationDurationMs)}
              </Text>
            ) : null}
          </div>
        ),
      },
      {
        title: copy.colTps,
        dataIndex: 'outputTps',
        key: 'outputTps',
        width: 124,
        align: 'right',
        render: (outputTps: number | null, record) => (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
            <Text strong style={{ fontVariantNumeric: 'tabular-nums', fontSize: 12.5 }}>
              {formatTraceTps(outputTps)}
            </Text>
            <Text type="secondary" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
              {groupDigits(record.tokensIn)} / {groupDigits(record.tokensOut)}
            </Text>
          </div>
        ),
      },
      {
        title: copy.colCacheHit,
        dataIndex: 'cacheHitRate',
        key: 'cacheHitRate',
        width: 110,
        align: 'right',
        render: (cacheHitRate: number | null, record) => (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
            <Tag
              color={cacheRateTagColor(cacheHitRate)}
              style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}
            >
              {formatCacheHitPercent(cacheHitRate)}
            </Tag>
            {record.cachedTokens > 0 ? (
              <Text type="secondary" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                {groupDigits(record.cachedTokens)} tok
              </Text>
            ) : null}
          </div>
        ),
      },
      {
        title: copy.colRetryFallback,
        key: 'retryFallback',
        width: 138,
        render: (_, record) => {
          const effectiveRetries =
            record.retries > 0 ? record.retries : Math.max(0, record.attemptCount - 1);
          const hasRetry = effectiveRetries > 0;
          const hasFallback = record.fallbackHops > 0;
          if (!hasRetry && !hasFallback) {
            return (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.directTag}
              </Text>
            );
          }
          return (
            <Space size={[4, 4]} wrap>
              {hasRetry ? (
                <Tag color="orange" icon={<RetweetOutlined />} style={{ marginInlineEnd: 0 }}>
                  {copy.retryTag(effectiveRetries, Math.max(record.attemptCount, effectiveRetries + 1))}
                </Tag>
              ) : null}
              {hasFallback ? (
                <Tag color="volcano" icon={<SwapOutlined />} style={{ marginInlineEnd: 0 }}>
                  {copy.fallbackTag(record.fallbackHops)}
                </Tag>
              ) : null}
            </Space>
          );
        },
      },
      {
        title: copy.colCost,
        dataIndex: 'estimatedCostMicroUsd',
        key: 'estimatedCostMicroUsd',
        width: 108,
        align: 'right',
        render: (costMicroUsd: number | null) => {
          if (costMicroUsd === null) {
            return (
              <Tag color="default" style={{ marginInlineEnd: 0, fontStyle: 'italic' }}>
                {copy.unpriced}
              </Tag>
            );
          }
          return (
            <Text
              style={{
                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                fontSize: 12.5,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {formatTraceCostMicroUsd(costMicroUsd, copy.unpriced)}
            </Text>
          );
        },
      },
      {
        title: copy.colAction,
        key: 'action',
        width: 148,
        fixed: isMobile ? undefined : 'right',
        render: (_, record) => {
          const targetSeq = record.stepSeq ?? fallbackStepSeq;
          const disabled = targetSeq === null;
          const btn = (
            <Button
              size="small"
              type="primary"
              ghost
              icon={<ExperimentOutlined />}
              disabled={disabled}
              onClick={() => openReplayForCall(record)}
              data-testid={`trace-row-replay-btn-${record.id}`}
            >
              {copy.whatIfReplayBtn}
            </Button>
          );
          if (disabled) {
            return <Tooltip title={copy.noStepsForReplayTip}>{btn}</Tooltip>;
          }
          if (record.stepSeq === null && targetSeq !== null) {
            return <Tooltip title={copy.unlinkedReplayTip(targetSeq)}>{btn}</Tooltip>;
          }
          return btn;
        },
      },
    ],
    [copy, fallbackStepSeq, isMobile, openReplayForCall],
  );

  const summary = data?.summary ?? null;
  const kpiCardBodyStyle: React.CSSProperties = {
    padding: '12px 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minHeight: 92,
  };

  const kpiValueStyle: React.CSSProperties = {
    fontSize: 20,
    fontWeight: 700,
    lineHeight: 1.25,
    fontVariantNumeric: 'tabular-nums',
    color: token.colorText,
  };

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        size={isMobile ? '100%' : 1080}
        destroyOnHidden
        title={
          <Space size={8} wrap>
            <LineChartOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.drawerTitle}</span>
            {sessionTitle?.trim() ? (
              <Text type="secondary" ellipsis style={{ maxWidth: 260, fontWeight: 400, fontSize: 13 }}>
                {sessionTitle.trim()}
              </Text>
            ) : sessionId ? (
              <Text code style={{ fontSize: 12, fontWeight: 400 }}>
                {sessionId.slice(0, 8)}
              </Text>
            ) : null}
            {data?.sessionStatus ? (
              <Tag
                color={AGENT_SESSION_STATUS_COLOR[data.sessionStatus] ?? 'default'}
                style={{ marginInlineEnd: 0 }}
              >
                {data.sessionStatus}
              </Tag>
            ) : null}
          </Space>
        }
        extra={
          <Space size={8}>
            {sessionId && fallbackStepSeq !== null ? (
              <Button
                size="small"
                type="primary"
                icon={<ExperimentOutlined />}
                onClick={() => setReplayTarget({ stepSeq: fallbackStepSeq, sourceCall: null })}
                data-testid="trace-header-replay-btn"
              >
                {copy.headerReplayBtn}
              </Button>
            ) : null}
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              disabled={!sessionId}
              onClick={() => {
                if (sessionId) void loadTrace(sessionId);
              }}
              data-testid="trace-refresh-btn"
            >
              {copy.refresh}
            </Button>
          </Space>
        }
      >
        <div
          data-testid="session-llm-trace-drawer"
          style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          {!sessionId ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.noSessionSelected} />
          ) : loading && !data ? (
            <div style={{ padding: '48px 0', textAlign: 'center' }}>
              <Spin size="large" />
            </div>
          ) : error && !data ? (
            <Alert
              type="error"
              showIcon
              title={copy.loadFailedTitle}
              description={error}
              action={
                <Button size="small" onClick={() => void loadTrace(sessionId)}>
                  {copy.retry}
                </Button>
              }
              data-testid="trace-load-error"
            />
          ) : (
            <>
              {error ? (
                <Alert
                  type="error"
                  showIcon
                  title={copy.loadFailedTitle}
                  description={error}
                  action={
                    <Button size="small" onClick={() => void loadTrace(sessionId)}>
                      {copy.retry}
                    </Button>
                  }
                />
              ) : null}

              {/* 顶部 6 项硬核诊断 KPI */}
              {summary ? (
                <Row gutter={[12, 12]} data-testid="trace-kpi-grid">
                  {/* 1. 总调用 / 失败数 */}
                  <Col xs={12} md={8}>
                    <Card size="small" styles={{ body: kpiCardBodyStyle }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.kpiTotalCalls}
                      </Text>
                      <div style={kpiValueStyle} data-testid="trace-kpi-total-calls">
                        {groupDigits(summary.totalCalls)}
                        {summary.failedCalls > 0 ? (
                          <span style={{ color: token.colorError, fontSize: 14, marginLeft: 8 }}>
                            / {groupDigits(summary.failedCalls)}
                          </span>
                        ) : null}
                      </div>
                      <Space size={4} wrap>
                        <Tag color="green" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                          {copy.kpiSucceeded(summary.succeededCalls)}
                        </Tag>
                        {summary.failedCalls > 0 ? (
                          <Tag color="red" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                            {copy.kpiFailed(summary.failedCalls)}
                          </Tag>
                        ) : null}
                        {summary.quotaRejectedCalls > 0 ? (
                          <Tag color="volcano" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                            {copy.kpiQuotaRejected(summary.quotaRejectedCalls)}
                          </Tag>
                        ) : null}
                      </Space>
                    </Card>
                  </Col>

                  {/* 2. 总估算费用（标明未计价条数） */}
                  <Col xs={12} md={8}>
                    <Card size="small" styles={{ body: kpiCardBodyStyle }}>
                      <Space size={4}>
                        <DollarOutlined style={{ color: token.colorPrimary, fontSize: 12 }} />
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {copy.kpiTotalCost}
                        </Text>
                      </Space>
                      <div style={kpiValueStyle} data-testid="trace-kpi-total-cost">
                        {formatTraceCostMicroUsd(summary.totalCostMicroUsd, copy.unpriced)}
                      </div>
                      <div>
                        {summary.unpricedCallCount > 0 ? (
                          <Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                            {copy.kpiUnpricedHint(summary.unpricedCallCount, summary.pricedCallCount)}
                          </Tag>
                        ) : (
                          <Text type="secondary" style={{ fontSize: 11.5 }}>
                            {copy.kpiAllPricedHint(summary.pricedCallCount)}
                          </Text>
                        )}
                      </div>
                    </Card>
                  </Col>

                  {/* 3. 平均 TTFT */}
                  <Col xs={12} md={8}>
                    <Card size="small" styles={{ body: kpiCardBodyStyle }}>
                      <Space size={4}>
                        <ThunderboltOutlined style={{ color: token.colorPrimary, fontSize: 12 }} />
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {copy.kpiAvgTtft}
                        </Text>
                      </Space>
                      <div style={kpiValueStyle} data-testid="trace-kpi-avg-ttft">
                        {formatTraceLatencyMs(summary.avgTtftMs)}
                      </div>
                      <Text type="secondary" style={{ fontSize: 11.5 }}>
                        {copy.kpiAvgE2eHint(formatTraceLatencyMs(summary.avgLatencyMs))}
                      </Text>
                    </Card>
                  </Col>

                  {/* 4. 平均输出 TPS */}
                  <Col xs={12} md={8}>
                    <Card size="small" styles={{ body: kpiCardBodyStyle }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.kpiAvgTps}
                      </Text>
                      <div style={kpiValueStyle} data-testid="trace-kpi-avg-tps">
                        {formatTraceTps(summary.avgOutputTps)}
                      </div>
                      <Text type="secondary" style={{ fontSize: 11.5 }}>
                        {copy.kpiTpsFormulaHint}
                      </Text>
                    </Card>
                  </Col>

                  {/* 5. 整体 Prompt Cache 命中率 */}
                  <Col xs={12} md={8}>
                    <Card size="small" styles={{ body: kpiCardBodyStyle }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.kpiCacheHit}
                      </Text>
                      <div style={kpiValueStyle} data-testid="trace-kpi-cache-hit">
                        {formatCacheHitPercent(summary.overallCacheHitRate)}
                      </div>
                      {summary.overallCacheHitRate !== null ? (
                        <Progress
                          percent={Math.round(
                            Math.max(0, Math.min(1, summary.overallCacheHitRate)) * 100,
                          )}
                          showInfo={false}
                          size="small"
                          strokeColor={
                            summary.overallCacheHitRate >= 0.5
                              ? token.colorSuccess
                              : token.colorPrimary
                          }
                          style={{ margin: 0 }}
                        />
                      ) : null}
                      <Text type="secondary" style={{ fontSize: 11 }}>
                        {copy.kpiCacheTokensHint(
                          summary.totalCachedTokens,
                          summary.totalTokensIn,
                          summary.totalTokensOut,
                        )}
                      </Text>
                    </Card>
                  </Col>

                  {/* 6. 总重试 / 回落跳数 */}
                  <Col xs={12} md={8}>
                    <Card size="small" styles={{ body: kpiCardBodyStyle }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.kpiRetryFallback}
                      </Text>
                      <div
                        style={{
                          ...kpiValueStyle,
                          color:
                            summary.totalRetries > 0 || summary.totalFallbackHops > 0
                              ? token.colorWarningText
                              : token.colorText,
                        }}
                        data-testid="trace-kpi-retry-fallback"
                      >
                        {groupDigits(summary.totalRetries)} / {groupDigits(summary.totalFallbackHops)}
                      </div>
                      <Text type="secondary" style={{ fontSize: 11.5 }}>
                        {summary.totalRetries === 0 && summary.totalFallbackHops === 0
                          ? copy.kpiRetryFallbackClean
                          : copy.kpiRetryFallbackDetail(
                              summary.totalRetries,
                              summary.totalFallbackHops,
                            )}
                      </Text>
                    </Card>
                  </Col>
                </Row>
              ) : null}

              {/* 逐轮调用时间线表格 / 端到端瀑布图切换 */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Segmented<'calls' | 'waterfall'>
                  size="small"
                  value={viewMode}
                  onChange={(val) => setViewMode(val)}
                  data-testid="trace-view-mode-switch"
                  options={[
                    { value: 'calls', label: isEn ? 'LLM Call Ledger' : 'LLM 调用明细' },
                    { value: 'waterfall', label: isEn ? 'Execution Waterfall' : '端到端瀑布图' },
                  ]}
                />
              </div>

              {viewMode === 'waterfall' ? (
                <Suspense fallback={<div style={{ padding: 24, textAlign: 'center' }}><Spin /></div>}>
                  <SessionTraceWaterfallChart sessionId={sessionId} />
                </Suspense>
              ) : (
              <Card
                size="small"
                title={<Text strong>{copy.tableHeading}</Text>}
                extra={
                  calls.length > 0 ? (
                    <Segmented<CallFilter>
                      size="small"
                      value={filter}
                      onChange={(val) => setFilter(val)}
                      options={[
                        { value: 'all', label: copy.filterAll(calls.length) },
                        { value: 'failed', label: copy.filterFailed(failedCount) },
                        { value: 'retried', label: copy.filterRetried(retriedOrFallbackCount) },
                      ]}
                    />
                  ) : null
                }
                styles={{ body: { padding: calls.length === 0 ? 24 : 0 } }}
              >
                {calls.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyCalls} />
                ) : (
                  <Table<LlmTraceCallItem>
                    rowKey="id"
                    size="small"
                    loading={loading}
                    columns={columns}
                    dataSource={filteredCalls}
                    scroll={{ x: 1120 }}
                    pagination={
                      filteredCalls.length > 20 ? { pageSize: 20, showSizeChanger: false } : false
                    }
                    locale={{ emptyText: copy.emptyFilteredCalls }}
                    data-testid="trace-calls-table"
                    expandable={{
                      expandedRowRender: (record) => (
                        <Descriptions
                          size="small"
                          column={isMobile ? 1 : 2}
                          bordered
                          style={{ background: token.colorBgContainer }}
                        >
                          <Descriptions.Item label={copy.detailCallId}>
                            <Text code copyable style={{ fontSize: 12 }}>
                              {record.id}
                            </Text>
                          </Descriptions.Item>
                          <Descriptions.Item label={copy.detailPurpose}>
                            <Tag style={{ marginInlineEnd: 0 }}>{record.purpose}</Tag>
                          </Descriptions.Item>
                          <Descriptions.Item label={copy.detailCreatedAt}>
                            {formatDateTime(record.createdAt)}
                          </Descriptions.Item>
                          <Descriptions.Item label={copy.detailTokens}>
                            {groupDigits(record.tokensIn)} / {groupDigits(record.cachedTokens)} /{' '}
                            {groupDigits(record.tokensOut)}
                          </Descriptions.Item>
                          <Descriptions.Item label={copy.detailTiming}>
                            {formatTraceLatencyMs(record.latencyMs)} /{' '}
                            {formatTraceLatencyMs(record.ttftMs)} /{' '}
                            {formatTraceLatencyMs(record.generationDurationMs)}
                          </Descriptions.Item>
                          <Descriptions.Item label={copy.detailErrorKind}>
                            {record.errorKind ? (
                              <Text type="danger">{record.errorKind}</Text>
                            ) : (
                              '—'
                            )}
                          </Descriptions.Item>
                          {record.stepSummary ? (
                            <>
                              <Descriptions.Item label={copy.detailStepPromptVersion}>
                                <Space size={6}>
                                  <Text code style={{ fontSize: 12 }}>
                                    {record.stepSummary.promptVersion || '—'}
                                  </Text>
                                  {record.stepSummary.hasSummary ? (
                                    <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                                      {copy.stepFoldedTag}
                                    </Tag>
                                  ) : null}
                                </Space>
                              </Descriptions.Item>
                              <Descriptions.Item label={copy.detailStepTools}>
                                {record.stepSummary.toolCallCount}
                              </Descriptions.Item>
                              <Descriptions.Item label={copy.detailStepPreview} span={isMobile ? 1 : 2}>
                                <div
                                  style={{
                                    whiteSpace: 'pre-wrap',
                                    wordBreak: 'break-word',
                                    fontSize: 12,
                                    maxHeight: 140,
                                    overflowY: 'auto',
                                  }}
                                >
                                  {record.stepSummary.contentPreview || '—'}
                                </div>
                              </Descriptions.Item>
                            </>
                          ) : null}
                        </Descriptions>
                      ),
                    }}
                  />
                )}
              </Card>
              )}
            </>
          )}
        </div>
      </Drawer>

      {replayTarget !== null ? (
        <Suspense fallback={null}>
          <SessionReplayDiffModal
            sessionId={sessionId}
            open
            onClose={() => setReplayTarget(null)}
            initialStepSeq={replayTarget.stepSeq}
            steps={data?.steps ?? EMPTY_STEPS}
            sourceCall={replayTarget.sourceCall}
          />
        </Suspense>
      ) : null}
    </>
  );
}
