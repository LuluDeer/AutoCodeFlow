// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1837 > 900、RunSwimlaneTimeline@L316 函数体 1607 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Visual Multi-Agent Swimlane Timeline & Redacted Replay Exporter.
 *
 * Pure lightweight SVG + CSS Grid horizontal swimlane renderer (zero charting
 * libraries) backed by:
 * - `GET /orchestrations/runs/:runId/swimlane`
 * - `GET /orchestrations/runs/:runId/replay`
 *
 * Features:
 * - Top 4-KPI telemetry strip (Total Duration, Critical Path, Node Runs, Replans / Failed)
 * - "Highlight Critical Path" toggle dimming non-critical bars & accentuating critical edges
 * - "Export Redacted Replay (.md)" safe local Markdown download
 * - Horizontal time ruler with milestone markers + per-lane color-coded execution bars
 * - Hover/click detail Popover showing exact attempt, state, durationMs, and errorPreview
 * - Interactive handoff arrow summary list synchronized with bar selection
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  Popover,
  Space,
  Spin,
  Switch,
  Tooltip,
  Typography,
} from 'antd';
import {
  ArrowRightOutlined,
  ClockCircleOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  FlagOutlined,
  NodeIndexOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  downloadRunReplayMarkdown,
  getOrchestrationRunReplay,
  getOrchestrationRunSwimlane,
} from '../../../api/orchestrationBlueprints';
import { getErrMsg } from '../../../utils/error';
import { prefersReducedMotion } from '../../../utils/scroll-reduced';
import { formatDateTime } from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';
import {
  buildSwimlaneRulerTicks,
  computeSwimlaneBarPlacement,
  formatSwimlaneDuration,
  getSwimlaneStateTokens,
  resolveSwimlaneMetrics,
  type RunSwimlaneResponse,
  type SwimlaneBar,
  type SwimlaneHandoffArrow,
  type SwimlaneMilestone,
} from '../orchestrationBlueprintsTypes';

const { Text } = Typography;

const LANE_ROW_HEIGHT = 56;
const SVG_TRACK_VIEWBOX_WIDTH = 1000;

export interface RunSwimlaneTimelineProps {
  runId: string;
  /** Optional preloaded swimlane payload (useful for SSR/tests or parent-cached views). */
  initialData?: RunSwimlaneResponse | null;
  /** Optional callback fired when a user clicks an execution bar or handoff link. */
  onSelectNodeRun?: (nodeRunId: string, bar?: SwimlaneBar) => void;
  /** Optional highlighted nodeRunId (for deep-link focus). */
  highlightedNodeRunId?: string;
  className?: string;
}

interface SwimlaneCopy {
  sectionTitle: string;
  runLabel: string;
  highlightCriticalLabel: string;
  exportReplayBtn: string;
  exportingReplayBtn: string;
  refreshTooltip: string;
  kpiTotalDuration: string;
  kpiCriticalPath: string;
  kpiNodeRuns: string;
  kpiReplansFailed: string;
  kpiCriticalShare: (pct: number, count: number) => string;
  kpiLaneCount: (lanes: number) => string;
  kpiReplansFailedSub: (replans: number, failed: number) => string;
  laneHeaderCol: string;
  timelineHeaderCol: string;
  emptyLanes: string;
  loadErrorFallback: string;
  exportErrorFallback: string;
  exportSuccessToast: (filename: string, scrubbed: boolean) => string;
  lastExportBadge: (filename: string, generatedAt: string, scrubbed: boolean) => string;
  retryBtn: string;
  attemptLabel: string;
  stateLabel: string;
  durationLabel: string;
  windowLabel: string;
  startedAtLabel: string;
  finishedAtLabel: string;
  employeeLabel: string;
  errorPreviewLabel: string;
  criticalPathBadge: string;
  replanBadge: string;
  handoffsTitle: string;
  handoffsCount: (count: number) => string;
  handoffsEmpty: string;
  milestonesTitle: string;
  stateLabels: Record<string, string>;
  handoffKindLabels: Record<string, string>;
  barAriaLabel: (
    nodeKey: string,
    attempt: number,
    state: string,
    durationMs: number,
  ) => string;
  timelineWindowCaption: (start: string, end: string) => string;
}

const ZH_COPY: SwimlaneCopy = {
  sectionTitle: '多智能体执行泳道与关键路径',
  runLabel: '运行实例',
  highlightCriticalLabel: '高亮关键路径',
  exportReplayBtn: '导出脱敏复盘 (.md)',
  exportingReplayBtn: '导出中...',
  refreshTooltip: '刷新泳道时间线',
  kpiTotalDuration: '总耗时',
  kpiCriticalPath: '关键路径耗时',
  kpiNodeRuns: '节点执行数',
  kpiReplansFailed: '重规划 / 失败',
  kpiCriticalShare: (pct, count) => `占总时长 ${pct}% · ${count} 个关键节点`,
  kpiLaneCount: (lanes) => `分布在 ${lanes} 条执行泳道`,
  kpiReplansFailedSub: (replans, failed) => `重规划 ${replans} 次 · 失败 ${failed} 次`,
  laneHeaderCol: '角色 / 泳道',
  timelineHeaderCol: '执行时间标尺',
  emptyLanes: '该运行实例暂无泳道执行记录。',
  loadErrorFallback: '加载执行泳道时间线失败',
  exportErrorFallback: '导出脱敏复盘 Markdown 失败',
  exportSuccessToast: (filename, scrubbed) =>
    scrubbed
      ? `已导出脱敏复盘文件：${filename}`
      : `已导出复盘文件：${filename}`,
  lastExportBadge: (filename, generatedAt, scrubbed) =>
    `${scrubbed ? '已脱敏' : '已导出'} · ${filename} · ${generatedAt}`,
  retryBtn: '重试',
  attemptLabel: '尝试次数',
  stateLabel: '执行状态',
  durationLabel: '精确耗时',
  windowLabel: '相对时间窗',
  startedAtLabel: '开始时间',
  finishedAtLabel: '结束时间',
  employeeLabel: '执行员工',
  errorPreviewLabel: '错误摘要',
  criticalPathBadge: '关键路径',
  replanBadge: '触发重规划',
  handoffsTitle: '跨泳道交接链路',
  handoffsCount: (count) => `${count} 次交接`,
  handoffsEmpty: '当前运行暂无跨节点交接箭头。',
  milestonesTitle: '关键里程碑',
  stateLabels: {
    created: '已创建',
    queued: '排队中',
    running: '运行中',
    paused: '已暂停',
    blocked: '已阻塞',
    escalated: '已升级',
    taken_over: '已人工接管',
    succeeded: '已成功',
    failed: '已失败',
    cancelled: '已取消',
  },
  handoffKindLabels: {
    handoff: '任务交接',
    replan: '重规划跳转',
    escalation: '升级移交',
    join: '并行汇合',
    fallback: '回退分支',
    succeeded: '成功交接',
    always: '总是交接',
  },
  barAriaLabel: (nodeKey, attempt, state, durationMs) =>
    `节点 ${nodeKey} 第 ${attempt} 次尝试，状态 ${state}，耗时 ${durationMs}ms`,
  timelineWindowCaption: (start, end) => `${start} -> ${end}`,
};

const EN_COPY: SwimlaneCopy = {
  sectionTitle: 'Multi-Agent Execution Swimlane & Critical Path',
  runLabel: 'Run',
  highlightCriticalLabel: 'Highlight Critical Path',
  exportReplayBtn: 'Export Redacted Replay (.md)',
  exportingReplayBtn: 'Exporting...',
  refreshTooltip: 'Refresh swimlane timeline',
  kpiTotalDuration: 'Total Duration',
  kpiCriticalPath: 'Critical Path',
  kpiNodeRuns: 'Node Runs',
  kpiReplansFailed: 'Replans / Failed',
  kpiCriticalShare: (pct, count) => `${pct}% of wall time · ${count} critical bars`,
  kpiLaneCount: (lanes) => `Across ${lanes} execution lanes`,
  kpiReplansFailedSub: (replans, failed) => `${replans} replans · ${failed} failed`,
  laneHeaderCol: 'Role / Lane',
  timelineHeaderCol: 'Execution Time Ruler',
  emptyLanes: 'No swimlane execution records found for this run.',
  loadErrorFallback: 'Failed to load run swimlane timeline',
  exportErrorFallback: 'Failed to export redacted replay Markdown',
  exportSuccessToast: (filename, scrubbed) =>
    scrubbed
      ? `Exported redacted replay: ${filename}`
      : `Exported replay: ${filename}`,
  lastExportBadge: (filename, generatedAt, scrubbed) =>
    `${scrubbed ? 'Scrubbed' : 'Exported'} · ${filename} · ${generatedAt}`,
  retryBtn: 'Retry',
  attemptLabel: 'Attempt',
  stateLabel: 'State',
  durationLabel: 'Duration',
  windowLabel: 'Relative Window',
  startedAtLabel: 'Started At',
  finishedAtLabel: 'Finished At',
  employeeLabel: 'Employee',
  errorPreviewLabel: 'Error Preview',
  criticalPathBadge: 'Critical Path',
  replanBadge: 'Replan Triggered',
  handoffsTitle: 'Cross-Lane Handoff Arrows',
  handoffsCount: (count) => `${count} handoffs`,
  handoffsEmpty: 'No handoff transitions recorded for this run.',
  milestonesTitle: 'Run Milestones',
  stateLabels: {
    created: 'Created',
    queued: 'Queued',
    running: 'Running',
    paused: 'Paused',
    blocked: 'Blocked',
    escalated: 'Escalated',
    taken_over: 'Taken Over',
    succeeded: 'Succeeded',
    failed: 'Failed',
    cancelled: 'Cancelled',
  },
  handoffKindLabels: {
    handoff: 'Handoff',
    replan: 'Replan',
    escalation: 'Escalation',
    join: 'Join',
    fallback: 'Fallback',
    succeeded: 'On Success',
    always: 'Always',
  },
  barAriaLabel: (nodeKey, attempt, state, durationMs) =>
    `Node ${nodeKey} attempt #${attempt}, state ${state}, duration ${durationMs}ms`,
  timelineWindowCaption: (start, end) => `${start} -> ${end}`,
};

function milestoneColor(severity?: SwimlaneMilestone['severity']): string {
  switch (severity) {
    case 'success':
      return 'var(--acf-color-success)';
    case 'warning':
      return 'var(--acf-color-warning)';
    case 'danger':
      return 'var(--acf-color-danger)';
    case 'info':
    default:
      return 'var(--acf-color-info)';
  }
}

function handoffKindPalette(kind?: string): {
  bg: string;
  border: string;
  text: string;
} {
  switch (kind) {
    case 'replan':
    case 'escalation':
    case 'fallback':
      return {
        bg: 'var(--acf-color-warning-bg)',
        border: 'var(--acf-color-warning-border)',
        text: 'var(--acf-color-warning-text)',
      };
    case 'join':
      return {
        bg: 'var(--acf-color-success-bg)',
        border: 'var(--acf-color-success-border)',
        text: 'var(--acf-color-success-text)',
      };
    default:
      return {
        bg: 'var(--acf-color-info-bg)',
        border: 'var(--acf-color-info-border)',
        text: 'var(--acf-color-info-text)',
      };
  }
}

interface PositionedBarMeta {
  bar: SwimlaneBar;
  laneIndex: number;
  leftPct: number;
  widthPct: number;
  offsetMs: number;
  endMs: number;
  isCritical: boolean;
}

export function RunSwimlaneTimeline({
  runId,
  initialData = null,
  onSelectNodeRun,
  highlightedNodeRunId,
  className,
}: RunSwimlaneTimelineProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const copy = isZh ? ZH_COPY : EN_COPY;
  const reducedMotion = prefersReducedMotion();
  const arrowMarkerId = useId();
  const arrowCriticalMarkerId = useId();

  const [data, setData] = useState<RunSwimlaneResponse | null>(initialData);
  const [loading, setLoading] = useState<boolean>(initialData === null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const [highlightCriticalPath, setHighlightCriticalPath] = useState(true);
  const [selectedNodeRunId, setSelectedNodeRunId] = useState<string | null>(
    highlightedNodeRunId ?? null,
  );

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lastExportMeta, setLastExportMeta] = useState<{
    filename: string;
    generatedAt: string;
    scrubbed: boolean;
  } | null>(null);
  const exportingRef = useRef(false);

  useEffect(() => {
    if (highlightedNodeRunId !== undefined) {
      setSelectedNodeRunId(highlightedNodeRunId);
    }
  }, [highlightedNodeRunId]);

  useEffect(() => {
    if (initialData !== null && refreshTick === 0) {
      setData(initialData);
      setLoading(false);
      setLoadError(null);
      return;
    }
    if (!runId.trim()) {
      setData(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);

    void (async () => {
      try {
        const res = await getOrchestrationRunSwimlane(runId, controller.signal);
        if (controller.signal.aborted) return;
        setData(res);
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setLoadError(getErrMsg(err, copy.loadErrorFallback));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [runId, initialData, refreshTick, copy.loadErrorFallback]);

  const handleExportReplay = useCallback(async () => {
    if (!runId.trim() || exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    setExportError(null);

    try {
      const replay = await getOrchestrationRunReplay(runId);
      const savedFilename = downloadRunReplayMarkdown(replay);
      setLastExportMeta({
        filename: savedFilename,
        generatedAt: replay.generatedAt,
        scrubbed: Boolean(replay.scrubbed),
      });
      message.success(
        copy.exportSuccessToast(savedFilename, Boolean(replay.scrubbed)),
      );
    } catch (err: unknown) {
      setExportError(getErrMsg(err, copy.exportErrorFallback));
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  }, [copy, runId]);

  const metrics = useMemo(
    () => (data ? resolveSwimlaneMetrics(data) : null),
    [data],
  );

  const rulerTicks = useMemo(
    () => (metrics ? buildSwimlaneRulerTicks(metrics.totalDurationMs, 4) : []),
    [metrics],
  );

  const { barIndexMap, barByNodeKeyMap } = useMemo(() => {
    const byRunId = new Map<string, PositionedBarMeta>();
    const byNodeKey = new Map<string, PositionedBarMeta>();
    if (!data || !metrics) return { barIndexMap: byRunId, barByNodeKeyMap: byNodeKey };
    data.lanes.forEach((lane, laneIndex) => {
      lane.bars.forEach((bar) => {
        const placement = computeSwimlaneBarPlacement(
          bar,
          metrics.timelineStartMs,
          metrics.totalDurationMs,
        );
        const meta: PositionedBarMeta = {
          bar,
          laneIndex,
          ...placement,
          isCritical: metrics.criticalPathIds.has(bar.nodeRunId),
        };
        byRunId.set(bar.nodeRunId, meta);
        const existing = byNodeKey.get(bar.nodeKey);
        if (
          !existing ||
          (meta.isCritical && !existing.isCritical) ||
          (meta.isCritical === existing.isCritical && bar.attempt >= existing.bar.attempt)
        ) {
          byNodeKey.set(bar.nodeKey, meta);
        }
      });
    });
    return { barIndexMap: byRunId, barByNodeKeyMap: byNodeKey };
  }, [data, metrics]);

  const svgArrowPaths = useMemo(() => {
    if (!data) return [];
    const results: Array<{
      key: string;
      path: string;
      isCritical: boolean;
      highlighted: boolean;
    }> = [];

    data.handoffArrows.forEach((arrow, index) => {
      const fromMeta =
        (arrow.fromNodeRunId ? barIndexMap.get(arrow.fromNodeRunId) : undefined) ??
        barByNodeKeyMap.get(arrow.fromNodeKey);
      const toMeta =
        (arrow.toNodeRunId ? barIndexMap.get(arrow.toNodeRunId) : undefined) ??
        barByNodeKeyMap.get(arrow.toNodeKey);
      if (!fromMeta || !toMeta) return;

      const x1 =
        ((fromMeta.leftPct + fromMeta.widthPct) / 100) *
        SVG_TRACK_VIEWBOX_WIDTH;
      const y1 = fromMeta.laneIndex * LANE_ROW_HEIGHT + LANE_ROW_HEIGHT / 2;
      const x2 = (toMeta.leftPct / 100) * SVG_TRACK_VIEWBOX_WIDTH;
      const y2 = toMeta.laneIndex * LANE_ROW_HEIGHT + LANE_ROW_HEIGHT / 2;

      const dx = Math.max(24, Math.abs(x2 - x1) * 0.45);
      const c1x = Math.min(SVG_TRACK_VIEWBOX_WIDTH - 4, x1 + dx);
      const c2x = Math.max(4, x2 - dx);
      const path = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${c1x.toFixed(1)} ${y1.toFixed(1)}, ${c2x.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;

      const isCritical =
        Boolean(arrow.isCriticalPath) ||
        (fromMeta.isCritical && toMeta.isCritical);
      const fromId = arrow.fromNodeRunId ?? fromMeta.bar.nodeRunId;
      const toId = arrow.toNodeRunId ?? toMeta.bar.nodeRunId;
      const highlighted =
        selectedNodeRunId !== null &&
        (selectedNodeRunId === fromId || selectedNodeRunId === toId);

      results.push({
        key: arrow.id ?? `${fromId}->${toId}-${index}`,
        path,
        isCritical,
        highlighted,
      });
    });

    return results;
  }, [barByNodeKeyMap, barIndexMap, data, selectedNodeRunId]);

  const barTransition = reducedMotion
    ? 'none'
    : 'opacity var(--acf-dur-fast) var(--acf-ease), box-shadow var(--acf-dur-fast) var(--acf-ease), border-color var(--acf-dur-fast) var(--acf-ease)';

  const handleBarSelect = useCallback(
    (bar: SwimlaneBar) => {
      setSelectedNodeRunId(bar.nodeRunId);
      onSelectNodeRun?.(bar.nodeRunId, bar);
    },
    [onSelectNodeRun],
  );

  const handleHandoffClick = useCallback(
    (arrow: SwimlaneHandoffArrow) => {
      const targetMeta =
        (arrow.toNodeRunId ? barIndexMap.get(arrow.toNodeRunId) : undefined) ??
        barByNodeKeyMap.get(arrow.toNodeKey) ??
        (arrow.fromNodeRunId ? barIndexMap.get(arrow.fromNodeRunId) : undefined) ??
        barByNodeKeyMap.get(arrow.fromNodeKey);
      const targetBar = targetMeta?.bar;
      const targetId = targetBar?.nodeRunId ?? arrow.toNodeRunId ?? arrow.fromNodeRunId;
      if (!targetId) return;
      setSelectedNodeRunId(targetId);
      onSelectNodeRun?.(targetId, targetBar);
    },
    [barByNodeKeyMap, barIndexMap, onSelectNodeRun],
  );

  const renderBarPopoverContent = (meta: PositionedBarMeta) => {
    const { bar, offsetMs, endMs, isCritical } = meta;
    const stateTokens = getSwimlaneStateTokens(bar.state);
    const stateText = copy.stateLabels[bar.state] ?? bar.state;

    return (
      <div
        data-testid={`swimlane-popover-${bar.nodeRunId}`}
        style={{
          maxWidth: 340,
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--acf-space-2)',
          color: 'var(--acf-color-text)',
        }}
      >
        {/* Title & badges */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
            borderBottom: '1px solid var(--acf-color-border)',
            paddingBottom: 'var(--acf-space-2)',
          }}
        >
          <span style={{ fontWeight: 600, fontSize: 'var(--acf-font-sm)' }}>
            {bar.nodeLabel || bar.nodeKey}
          </span>
          <code
            style={{
              fontSize: 11,
              fontFamily: 'var(--acf-font-family-mono)',
              padding: '1px 5px',
              borderRadius: 'var(--acf-radius-sm)',
              background: 'var(--acf-color-surface-raised)',
              color: 'var(--acf-color-text-secondary)',
            }}
          >
            {bar.nodeKey}
          </code>
          {isCritical ? (
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: '1px 6px',
                borderRadius: '999px',
                background: 'var(--acf-color-accent-soft)',
                border: '1px solid var(--acf-color-accent-line)',
                color: 'var(--acf-color-primary)',
              }}
            >
              {copy.criticalPathBadge}
            </span>
          ) : null}
          {bar.replanTriggered ? (
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: '1px 6px',
                borderRadius: '999px',
                background: 'var(--acf-color-warning-bg)',
                border: '1px solid var(--acf-color-warning-border)',
                color: 'var(--acf-color-warning-text)',
              }}
            >
              {copy.replanBadge}
            </span>
          ) : null}
        </div>

        {/* Exact metrics grid */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '92px minmax(0, 1fr)',
            rowGap: 6,
            columnGap: 8,
            fontSize: 'var(--acf-font-xs)',
          }}
        >
          <span style={{ color: 'var(--acf-color-text-tertiary)' }}>
            {copy.stateLabel}
          </span>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontWeight: 600,
              color: stateTokens.text,
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: stateTokens.accent,
                display: 'inline-block',
              }}
            />
            {stateText} ({bar.state})
          </span>

          <span style={{ color: 'var(--acf-color-text-tertiary)' }}>
            {copy.attemptLabel}
          </span>
          <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
            #{bar.attempt}
          </span>

          <span style={{ color: 'var(--acf-color-text-tertiary)' }}>
            {copy.durationLabel}
          </span>
          <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
            {bar.durationMs}ms ({formatSwimlaneDuration(bar.durationMs)})
          </span>

          <span style={{ color: 'var(--acf-color-text-tertiary)' }}>
            {copy.windowLabel}
          </span>
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
            +{formatSwimlaneDuration(offsetMs)} -&gt; +{formatSwimlaneDuration(endMs)}
          </span>

          {bar.startedAt ? (
            <>
              <span style={{ color: 'var(--acf-color-text-tertiary)' }}>
                {copy.startedAtLabel}
              </span>
              <span>{formatDateTime(bar.startedAt)}</span>
            </>
          ) : null}

          {bar.finishedAt ? (
            <>
              <span style={{ color: 'var(--acf-color-text-tertiary)' }}>
                {copy.finishedAtLabel}
              </span>
              <span>{formatDateTime(bar.finishedAt)}</span>
            </>
          ) : null}

          {bar.employeeName || bar.employeeId ? (
            <>
              <span style={{ color: 'var(--acf-color-text-tertiary)' }}>
                {copy.employeeLabel}
              </span>
              <span style={{ fontFamily: bar.employeeName ? 'inherit' : 'var(--acf-font-family-mono)' }}>
                {bar.employeeName || bar.employeeId}
              </span>
            </>
          ) : null}
        </div>

        {/* Error preview callout */}
        {bar.errorPreview || bar.errorCode ? (
          <div
            data-testid={`swimlane-error-preview-${bar.nodeRunId}`}
            style={{
              padding: 'var(--acf-space-2)',
              borderRadius: 'var(--acf-radius-sm)',
              border: '1px solid var(--acf-color-danger-border)',
              background: 'var(--acf-color-danger-bg)',
              color: 'var(--acf-color-danger-text)',
              fontSize: 'var(--acf-font-xs)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontWeight: 600,
                marginBottom: 4,
              }}
            >
              <ExclamationCircleOutlined />
              <span>{copy.errorPreviewLabel}</span>
              {bar.errorCode ? (
                <code style={{ fontFamily: 'var(--acf-font-family-mono)' }}>
                  {bar.errorCode}
                </code>
              ) : null}
            </div>
            {bar.errorPreview ? (
              <div
                style={{
                  fontFamily: 'var(--acf-font-family-mono)',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {bar.errorPreview}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const criticalSharePct =
    metrics && metrics.totalDurationMs > 0
      ? Math.min(
          100,
          Math.round((metrics.criticalPathMs / metrics.totalDurationMs) * 100),
        )
      : 0;

  return (
    <section
      className={className}
      data-testid="run-swimlane-timeline"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--acf-space-4)',
        padding: 'var(--acf-space-5)',
        borderRadius: 'var(--acf-radius-lg)',
        border: '1px solid var(--acf-color-border)',
        background: 'var(--acf-color-surface)',
        color: 'var(--acf-color-text)',
        minWidth: 0,
      }}
    >
      {/* Header & actions bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 'var(--acf-space-3)',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--acf-space-2)',
              flexWrap: 'wrap',
            }}
          >
            <NodeIndexOutlined style={{ color: 'var(--acf-color-primary)' }} />
            <h3
              style={{
                margin: 0,
                fontSize: 'var(--acf-font-lg)',
                fontWeight: 600,
                color: 'var(--acf-color-text)',
              }}
            >
              {copy.sectionTitle}
            </h3>
            {data?.summary.graphName ? (
              <span
                style={{
                  fontSize: 'var(--acf-font-xs)',
                  padding: '2px 8px',
                  borderRadius: '999px',
                  background: 'var(--acf-color-neutral-bg)',
                  border: '1px solid var(--acf-color-neutral-border)',
                  color: 'var(--acf-color-neutral-text)',
                }}
              >
                {data.summary.graphName}
              </span>
            ) : null}
          </div>
          {data?.summary.startedAt ? (
            <div
              style={{
                marginTop: 4,
                fontSize: 'var(--acf-font-xs)',
                color: 'var(--acf-color-text-tertiary)',
              }}
            >
              {copy.timelineWindowCaption(
                formatDateTime(data.summary.startedAt),
                data.summary.finishedAt
                  ? formatDateTime(data.summary.finishedAt)
                  : '...',
              )}
            </div>
          ) : null}
        </div>

        <Space wrap size={10}>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '4px 10px',
              borderRadius: 'var(--acf-radius-sm)',
              border: '1px solid var(--acf-color-border)',
              background: 'var(--acf-color-surface-raised)',
              fontSize: 'var(--acf-font-xs)',
              fontWeight: 500,
              color: 'var(--acf-color-text)',
              cursor: 'pointer',
            }}
          >
            <ThunderboltOutlined
              style={{
                color: highlightCriticalPath
                  ? 'var(--acf-color-primary)'
                  : 'var(--acf-color-text-tertiary)',
              }}
            />
            <span>{copy.highlightCriticalLabel}</span>
            <Switch
              size="small"
              checked={highlightCriticalPath}
              onChange={(checked) => setHighlightCriticalPath(checked)}
              aria-label={copy.highlightCriticalLabel}
              data-testid="swimlane-critical-path-toggle"
            />
          </label>

          <Button
            icon={<DownloadOutlined />}
            loading={exporting}
            disabled={exporting || !runId.trim()}
            onClick={() => void handleExportReplay()}
            data-testid="swimlane-export-replay-btn"
          >
            {exporting ? copy.exportingReplayBtn : copy.exportReplayBtn}
          </Button>

          <Tooltip title={copy.refreshTooltip}>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => setRefreshTick((t) => t + 1)}
              aria-label={copy.refreshTooltip}
              data-testid="swimlane-refresh-btn"
            />
          </Tooltip>
        </Space>
      </div>

      {/* Export feedback / errors */}
      {exportError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          closable
          onClose={() => setExportError(null)}
          title={exportError}
          data-testid="swimlane-export-error"
        />
      ) : null}

      {lastExportMeta ? (
        <div
          data-testid="swimlane-export-meta"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            alignSelf: 'flex-start',
            padding: '4px 10px',
            borderRadius: 'var(--acf-radius-sm)',
            border: '1px solid var(--acf-color-success-border)',
            background: 'var(--acf-color-success-bg)',
            color: 'var(--acf-color-success-text)',
            fontSize: 'var(--acf-font-xs)',
          }}
        >
          <SafetyCertificateOutlined />
          <span>
            {copy.lastExportBadge(
              lastExportMeta.filename,
              formatDateTime(lastExportMeta.generatedAt),
              lastExportMeta.scrubbed,
            )}
          </span>
        </div>
      ) : null}

      {loadError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          title={loadError}
          action={
            <Button size="small" onClick={() => setRefreshTick((t) => t + 1)}>
              {copy.retryBtn}
            </Button>
          }
          data-testid="swimlane-load-error"
        />
      ) : loading && data === null ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'center',
            padding: 'var(--acf-space-7) 0',
          }}
          data-testid="swimlane-loading"
        >
          <Spin />
        </div>
      ) : !data || !metrics ? (
        <Empty
          description={copy.emptyLanes}
          data-testid="swimlane-empty"
        />
      ) : (
        <>
          {/* Top 4-KPI telemetry strip */}
          <div
            data-testid="swimlane-kpi-strip"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
              gap: 'var(--acf-space-3)',
            }}
          >
            {/* KPI 1: Total Duration */}
            <div
              data-testid="swimlane-kpi-total-duration"
              style={{
                padding: 'var(--acf-space-3)',
                borderRadius: 'var(--acf-radius-md)',
                border: '1px solid var(--acf-color-border)',
                background: 'var(--acf-color-surface-raised)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 'var(--acf-font-xs)',
                  color: 'var(--acf-color-text-secondary)',
                }}
              >
                <ClockCircleOutlined />
                <span>{copy.kpiTotalDuration}</span>
              </div>
              <div
                style={{
                  marginTop: 4,
                  fontSize: 'var(--acf-font-xl)',
                  fontWeight: 700,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--acf-color-text)',
                }}
              >
                {formatSwimlaneDuration(metrics.totalDurationMs)}
              </div>
              <div
                style={{
                  marginTop: 2,
                  fontSize: 11,
                  color: 'var(--acf-color-text-tertiary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {metrics.totalDurationMs}ms
              </div>
            </div>

            {/* KPI 2: Critical Path */}
            <div
              data-testid="swimlane-kpi-critical-path"
              style={{
                padding: 'var(--acf-space-3)',
                borderRadius: 'var(--acf-radius-md)',
                border: highlightCriticalPath
                  ? '1px solid var(--acf-color-accent-line)'
                  : '1px solid var(--acf-color-border)',
                background: highlightCriticalPath
                  ? 'var(--acf-color-accent-soft)'
                  : 'var(--acf-color-surface-raised)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 'var(--acf-font-xs)',
                  color: highlightCriticalPath
                    ? 'var(--acf-color-primary)'
                    : 'var(--acf-color-text-secondary)',
                  fontWeight: 600,
                }}
              >
                <ThunderboltOutlined />
                <span>{copy.kpiCriticalPath}</span>
              </div>
              <div
                style={{
                  marginTop: 4,
                  fontSize: 'var(--acf-font-xl)',
                  fontWeight: 700,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--acf-color-text)',
                }}
              >
                {formatSwimlaneDuration(metrics.criticalPathMs)}
              </div>
              <div
                style={{
                  marginTop: 2,
                  fontSize: 11,
                  color: 'var(--acf-color-text-secondary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {copy.kpiCriticalShare(
                  criticalSharePct,
                  metrics.criticalPathIds.size,
                )}
              </div>
            </div>

            {/* KPI 3: Node Runs */}
            <div
              data-testid="swimlane-kpi-node-runs"
              style={{
                padding: 'var(--acf-space-3)',
                borderRadius: 'var(--acf-radius-md)',
                border: '1px solid var(--acf-color-border)',
                background: 'var(--acf-color-surface-raised)',
              }}
            >
              <div
                style={{
                  fontSize: 'var(--acf-font-xs)',
                  color: 'var(--acf-color-text-secondary)',
                }}
              >
                {copy.kpiNodeRuns}
              </div>
              <div
                style={{
                  marginTop: 4,
                  fontSize: 'var(--acf-font-xl)',
                  fontWeight: 700,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--acf-color-text)',
                }}
              >
                {metrics.nodeRunCount}
              </div>
              <div
                style={{
                  marginTop: 2,
                  fontSize: 11,
                  color: 'var(--acf-color-text-tertiary)',
                }}
              >
                {copy.kpiLaneCount(data.lanes.length)}
              </div>
            </div>

            {/* KPI 4: Replans / Failed */}
            <div
              data-testid="swimlane-kpi-replans-failed"
              style={{
                padding: 'var(--acf-space-3)',
                borderRadius: 'var(--acf-radius-md)',
                border:
                  metrics.failedCount > 0
                    ? '1px solid var(--acf-color-danger-border)'
                    : metrics.replanCount > 0
                      ? '1px solid var(--acf-color-warning-border)'
                      : '1px solid var(--acf-color-border)',
                background:
                  metrics.failedCount > 0
                    ? 'var(--acf-color-danger-bg)'
                    : metrics.replanCount > 0
                      ? 'var(--acf-color-warning-bg)'
                      : 'var(--acf-color-surface-raised)',
              }}
            >
              <div
                style={{
                  fontSize: 'var(--acf-font-xs)',
                  color:
                    metrics.failedCount > 0
                      ? 'var(--acf-color-danger-text)'
                      : metrics.replanCount > 0
                        ? 'var(--acf-color-warning-text)'
                        : 'var(--acf-color-text-secondary)',
                  fontWeight: 600,
                }}
              >
                {copy.kpiReplansFailed}
              </div>
              <div
                style={{
                  marginTop: 4,
                  fontSize: 'var(--acf-font-xl)',
                  fontWeight: 700,
                  fontVariantNumeric: 'tabular-nums',
                  color:
                    metrics.failedCount > 0
                      ? 'var(--acf-color-danger-text)'
                      : 'var(--acf-color-text)',
                }}
              >
                {metrics.replanCount} / {metrics.failedCount}
              </div>
              <div
                style={{
                  marginTop: 2,
                  fontSize: 11,
                  color: 'var(--acf-color-text-secondary)',
                }}
              >
                {copy.kpiReplansFailedSub(
                  metrics.replanCount,
                  metrics.failedCount,
                )}
              </div>
            </div>
          </div>

          {/* Horizontal Swimlane Grid (Time Ruler + Lanes + SVG Handoff Arrows) */}
          {data.lanes.length === 0 ? (
            <Empty description={copy.emptyLanes} data-testid="swimlane-empty" />
          ) : (
            <div
              style={{
                overflowX: 'auto',
                borderRadius: 'var(--acf-radius-md)',
                border: '1px solid var(--acf-color-border)',
                background: 'var(--acf-color-surface)',
              }}
            >
              <div style={{ minWidth: 660 }}>
                {/* Top horizontal time ruler row */}
                <div
                  data-testid="swimlane-time-ruler"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '210px minmax(420px, 1fr)',
                    alignItems: 'center',
                    borderBottom: '1px solid var(--acf-color-border)',
                    background: 'var(--acf-color-table-head)',
                    minHeight: 38,
                  }}
                >
                  <div
                    style={{
                      padding: '8px 12px',
                      fontSize: 'var(--acf-font-xs)',
                      fontWeight: 600,
                      color: 'var(--acf-color-text-secondary)',
                      borderRight: '1px solid var(--acf-color-border)',
                    }}
                  >
                    {copy.laneHeaderCol}
                  </div>
                  <div
                    style={{
                      position: 'relative',
                      height: 38,
                      padding: '0 12px',
                    }}
                  >
                    {rulerTicks.map((tick, idx) => (
                      <div
                        key={tick.pct}
                        style={{
                          position: 'absolute',
                          left: `${tick.pct}%`,
                          top: 0,
                          bottom: 0,
                          transform:
                            idx === 0
                              ? 'translateX(0)'
                              : idx === rulerTicks.length - 1
                                ? 'translateX(-100%)'
                                : 'translateX(-50%)',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'center',
                          pointerEvents: 'none',
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11,
                            fontFamily: 'var(--acf-font-family-mono)',
                            color: 'var(--acf-color-text-tertiary)',
                            fontVariantNumeric: 'tabular-nums',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {tick.label}
                        </span>
                      </div>
                    ))}

                    {/* Milestone markers along the time ruler */}
                    {data.milestones.map((milestone, mIdx) => {
                      const milestoneOffset = milestone.offsetMs ?? milestone.atMs;
                      const atMs =
                        typeof milestoneOffset === 'number' &&
                        Number.isFinite(milestoneOffset)
                          ? milestoneOffset
                          : milestone.timestamp &&
                              metrics.timelineStartMs !== null
                            ? Math.max(
                                0,
                                Date.parse(milestone.timestamp) -
                                  metrics.timelineStartMs,
                              )
                            : 0;
                      const pct = Math.min(
                        98,
                        Math.max(
                          2,
                          (atMs / Math.max(1, metrics.totalDurationMs)) * 100,
                        ),
                      );
                      const tip = `${milestone.label}${milestone.timestamp ? ` (${formatDateTime(milestone.timestamp)})` : ''}`;
                      return (
                        <Tooltip key={milestone.id ?? `${milestone.kind}-${mIdx}`} title={tip}>
                          <span
                            data-testid={`swimlane-milestone-${milestone.id ?? mIdx}`}
                            style={{
                              position: 'absolute',
                              left: `${pct}%`,
                              bottom: 2,
                              transform: 'translateX(-50%) rotate(45deg)',
                              width: 8,
                              height: 8,
                              background: milestoneColor(milestone.severity),
                              border: '1px solid var(--acf-color-surface)',
                              cursor: 'help',
                            }}
                          />
                        </Tooltip>
                      );
                    })}
                  </div>
                </div>

                {/* Lanes + SVG overlay body */}
                <div
                  style={{
                    position: 'relative',
                    display: 'grid',
                    gridTemplateColumns: '210px minmax(420px, 1fr)',
                  }}
                >
                  {/* Left column: lane labels */}
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      borderRight: '1px solid var(--acf-color-border)',
                    }}
                  >
                    {data.lanes.map((lane, idx) => (
                      <div
                        key={lane.laneId}
                        data-testid={`swimlane-lane-label-${lane.laneId}`}
                        style={{
                          height: LANE_ROW_HEIGHT,
                          padding: '6px 12px',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'center',
                          borderBottom:
                            idx < data.lanes.length - 1
                              ? '1px solid var(--acf-color-border)'
                              : 'none',
                          background:
                            idx % 2 === 1
                              ? 'var(--acf-color-table-zebra)'
                              : 'var(--acf-color-surface)',
                          minWidth: 0,
                        }}
                      >
                        <div
                          style={{
                            fontWeight: 600,
                            fontSize: 'var(--acf-font-sm)',
                            color: 'var(--acf-color-text)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                          title={lane.label}
                        >
                          {lane.label}
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 11,
                            color: 'var(--acf-color-text-tertiary)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {lane.employeeName || lane.subLabel ? (
                            <span>{lane.employeeName || lane.subLabel}</span>
                          ) : null}
                          {lane.cognitiveSlot ? (
                            <code
                              style={{
                                fontFamily: 'var(--acf-font-family-mono)',
                                fontSize: 10,
                                padding: '0 4px',
                                borderRadius: 4,
                                background: 'var(--acf-color-surface-raised)',
                                color: 'var(--acf-color-text-secondary)',
                              }}
                            >
                              {lane.cognitiveSlot}
                            </code>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Right column: track rows + SVG arrows */}
                  <div
                    style={{
                      position: 'relative',
                      minHeight: data.lanes.length * LANE_ROW_HEIGHT,
                    }}
                  >
                    {/* Vertical time ruler guide lines */}
                    {rulerTicks.slice(1, -1).map((tick) => (
                      <div
                        key={`grid-${tick.pct}`}
                        aria-hidden="true"
                        style={{
                          position: 'absolute',
                          left: `${tick.pct}%`,
                          top: 0,
                          bottom: 0,
                          width: 1,
                          background: 'var(--acf-color-chart-grid)',
                          pointerEvents: 'none',
                        }}
                      />
                    ))}

                    {/* Lightweight SVG overlay for cross-lane handoff arrows */}
                    {svgArrowPaths.length > 0 ? (
                      <svg
                        aria-hidden="true"
                        data-testid="swimlane-handoff-svg"
                        viewBox={`0 0 ${SVG_TRACK_VIEWBOX_WIDTH} ${data.lanes.length * LANE_ROW_HEIGHT}`}
                        preserveAspectRatio="none"
                        style={{
                          position: 'absolute',
                          inset: 0,
                          width: '100%',
                          height: '100%',
                          pointerEvents: 'none',
                          zIndex: 2,
                        }}
                      >
                        <defs>
                          <marker
                            id={arrowMarkerId}
                            viewBox="0 0 8 8"
                            refX="6.5"
                            refY="4"
                            markerWidth="5"
                            markerHeight="5"
                            orient="auto"
                          >
                            <path
                              d="M 0 1 L 7 4 L 0 7 z"
                              fill="var(--acf-color-border-strong)"
                            />
                          </marker>
                          <marker
                            id={arrowCriticalMarkerId}
                            viewBox="0 0 8 8"
                            refX="6.5"
                            refY="4"
                            markerWidth="6"
                            markerHeight="6"
                            orient="auto"
                          >
                            <path
                              d="M 0 1 L 7 4 L 0 7 z"
                              fill="var(--acf-color-primary)"
                            />
                          </marker>
                        </defs>
                        {svgArrowPaths.map((seg) => {
                          const emphasized =
                            seg.highlighted ||
                            (highlightCriticalPath && seg.isCritical);
                          const dimmed =
                            highlightCriticalPath &&
                            !seg.isCritical &&
                            !seg.highlighted;
                          return (
                            <path
                              key={seg.key}
                              d={seg.path}
                              fill="none"
                              stroke={
                                emphasized
                                  ? 'var(--acf-color-primary)'
                                  : 'var(--acf-color-border-strong)'
                              }
                              strokeWidth={emphasized ? 2.2 : 1.3}
                              strokeDasharray={seg.isCritical ? undefined : '4 3'}
                              strokeOpacity={dimmed ? 0.3 : 0.85}
                              markerEnd={
                                emphasized
                                  ? `url(#${arrowCriticalMarkerId})`
                                  : `url(#${arrowMarkerId})`
                              }
                            />
                          );
                        })}
                      </svg>
                    ) : null}

                    {/* Lane track rows with positioned execution bars */}
                    {data.lanes.map((lane, laneIndex) => (
                      <div
                        key={lane.laneId}
                        data-testid={`swimlane-lane-track-${lane.laneId}`}
                        style={{
                          position: 'relative',
                          height: LANE_ROW_HEIGHT,
                          borderBottom:
                            laneIndex < data.lanes.length - 1
                              ? '1px solid var(--acf-color-border)'
                              : 'none',
                          background:
                            laneIndex % 2 === 1
                              ? 'var(--acf-color-table-zebra)'
                              : 'transparent',
                        }}
                      >
                        {lane.bars.map((bar) => {
                          const meta = barIndexMap.get(bar.nodeRunId);
                          if (!meta) return null;

                          const stateTokens = getSwimlaneStateTokens(bar.state);
                          const isSelected = selectedNodeRunId === bar.nodeRunId;
                          const isCriticalHighlighted =
                            highlightCriticalPath && meta.isCritical;
                          const isDimmed =
                            highlightCriticalPath &&
                            !meta.isCritical &&
                            !isSelected;
                          const stateText =
                            copy.stateLabels[bar.state] ?? bar.state;

                          return (
                            <Popover
                              key={bar.nodeRunId}
                              trigger={['hover', 'click']}
                              placement="top"
                              content={renderBarPopoverContent(meta)}
                            >
                              <button
                                type="button"
                                onClick={() => handleBarSelect(bar)}
                                aria-label={copy.barAriaLabel(
                                  bar.nodeKey,
                                  bar.attempt,
                                  stateText,
                                  bar.durationMs,
                                )}
                                aria-pressed={isSelected}
                                data-testid={`swimlane-bar-${bar.nodeRunId}`}
                                data-state={bar.state}
                                data-critical-path={
                                  meta.isCritical ? 'true' : 'false'
                                }
                                data-critical-highlighted={
                                  isCriticalHighlighted ? 'true' : 'false'
                                }
                                style={{
                                  position: 'absolute',
                                  left: `${meta.leftPct}%`,
                                  width: `${meta.widthPct}%`,
                                  minWidth: 18,
                                  top: 10,
                                  height: LANE_ROW_HEIGHT - 20,
                                  zIndex: isSelected
                                    ? 4
                                    : isCriticalHighlighted
                                      ? 3
                                      : 1,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 6,
                                  padding: '0 8px',
                                  borderRadius: 'var(--acf-radius-sm)',
                                  background: stateTokens.bg,
                                  borderTop: isCriticalHighlighted
                                    ? '2px solid var(--acf-color-primary)'
                                    : `1px solid ${stateTokens.border}`,
                                  borderRight: isCriticalHighlighted
                                    ? '2px solid var(--acf-color-primary)'
                                    : `1px solid ${stateTokens.border}`,
                                  borderBottom: isCriticalHighlighted
                                    ? '2px solid var(--acf-color-primary)'
                                    : `1px solid ${stateTokens.border}`,
                                  borderLeft: `4px solid ${stateTokens.accent}`,
                                  color: stateTokens.text,
                                  boxShadow: isSelected
                                    ? '0 0 0 2px var(--acf-color-focus-ring)'
                                    : isCriticalHighlighted
                                      ? 'var(--acf-shadow-2)'
                                      : 'none',
                                  opacity: isDimmed ? 0.42 : 1,
                                  cursor: 'pointer',
                                  overflow: 'hidden',
                                  whiteSpace: 'nowrap',
                                  fontSize: 'var(--acf-font-xs)',
                                  fontWeight: 600,
                                  textAlign: 'left',
                                  transition: barTransition,
                                }}
                              >
                                <span
                                  style={{
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    minWidth: 0,
                                  }}
                                >
                                  {isCriticalHighlighted ? (
                                    <ThunderboltOutlined
                                      style={{
                                        fontSize: 11,
                                        color: 'var(--acf-color-primary)',
                                        flexShrink: 0,
                                      }}
                                    />
                                  ) : null}
                                  <span
                                    style={{
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                    }}
                                  >
                                    {bar.nodeLabel || bar.nodeKey}
                                  </span>
                                  {bar.attempt > 1 ? (
                                    <span
                                      style={{
                                        fontSize: 10,
                                        padding: '0 4px',
                                        borderRadius: 4,
                                        background: 'var(--acf-color-surface)',
                                        border: '1px solid var(--acf-color-border)',
                                        color: 'var(--acf-color-text-secondary)',
                                        flexShrink: 0,
                                      }}
                                    >
                                      #{bar.attempt}
                                    </span>
                                  ) : null}
                                </span>
                                <span
                                  style={{
                                    fontSize: 11,
                                    fontFamily: 'var(--acf-font-family-mono)',
                                    fontVariantNumeric: 'tabular-nums',
                                    opacity: 0.9,
                                    flexShrink: 0,
                                  }}
                                >
                                  {formatSwimlaneDuration(bar.durationMs)}
                                </span>
                              </button>
                            </Popover>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Handoff arrow summary list */}
          <div
            data-testid="swimlane-handoff-list"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--acf-space-2)',
              padding: 'var(--acf-space-3)',
              borderRadius: 'var(--acf-radius-md)',
              border: '1px solid var(--acf-color-border)',
              background: 'var(--acf-color-surface-raised)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 'var(--acf-space-2)',
              }}
            >
              <span
                style={{
                  fontWeight: 600,
                  fontSize: 'var(--acf-font-sm)',
                  color: 'var(--acf-color-text)',
                }}
              >
                {copy.handoffsTitle}
              </span>
              <Text
                style={{
                  fontSize: 'var(--acf-font-xs)',
                  color: 'var(--acf-color-text-tertiary)',
                }}
              >
                {copy.handoffsCount(data.handoffArrows.length)}
              </Text>
            </div>

            {data.handoffArrows.length === 0 ? (
              <Text
                style={{
                  fontSize: 'var(--acf-font-xs)',
                  color: 'var(--acf-color-text-tertiary)',
                }}
              >
                {copy.handoffsEmpty}
              </Text>
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                {data.handoffArrows.map((arrow, index) => {
                  const fromMeta =
                    (arrow.fromNodeRunId ? barIndexMap.get(arrow.fromNodeRunId) : undefined) ??
                    barByNodeKeyMap.get(arrow.fromNodeKey);
                  const toMeta =
                    (arrow.toNodeRunId ? barIndexMap.get(arrow.toNodeRunId) : undefined) ??
                    barByNodeKeyMap.get(arrow.toNodeKey);
                  const fromId = arrow.fromNodeRunId ?? fromMeta?.bar.nodeRunId;
                  const toId = arrow.toNodeRunId ?? toMeta?.bar.nodeRunId;
                  const resolvedKind =
                    arrow.kind ??
                    (arrow.triggerOn === 'failed' ? 'replan' : arrow.triggerOn);
                  const palette = handoffKindPalette(resolvedKind);
                  const kindText = resolvedKind
                    ? copy.handoffKindLabels[resolvedKind] ?? resolvedKind
                    : copy.handoffKindLabels.handoff;
                  const isFocused =
                    selectedNodeRunId !== null &&
                    (selectedNodeRunId === fromId ||
                      selectedNodeRunId === toId);
                  const isCritical =
                    Boolean(arrow.isCriticalPath) ||
                    Boolean(fromMeta?.isCritical && toMeta?.isCritical);

                  return (
                    <button
                      key={
                        arrow.id ??
                        `${fromId ?? arrow.fromNodeKey}-${toId ?? arrow.toNodeKey}-${index}`
                      }
                      type="button"
                      onClick={() => handleHandoffClick(arrow)}
                      data-testid={`swimlane-handoff-item-${arrow.id ?? index}`}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 'var(--acf-space-2)',
                        width: '100%',
                        padding: '6px 10px',
                        borderRadius: 'var(--acf-radius-sm)',
                        border: isFocused
                          ? '1px solid var(--acf-color-primary)'
                          : '1px solid var(--acf-color-border)',
                        background: isFocused
                          ? 'var(--acf-color-accent-soft)'
                          : 'var(--acf-color-surface)',
                        color: 'var(--acf-color-text)',
                        textAlign: 'left',
                        cursor: 'pointer',
                        fontSize: 'var(--acf-font-xs)',
                        transition: barTransition,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          gap: 6,
                          minWidth: 0,
                        }}
                      >
                        <code
                          style={{
                            fontFamily: 'var(--acf-font-family-mono)',
                            fontWeight: 600,
                          }}
                        >
                          {arrow.fromNodeKey}
                        </code>
                        <ArrowRightOutlined
                          style={{
                            color: 'var(--acf-color-text-tertiary)',
                            fontSize: 11,
                          }}
                        />
                        <code
                          style={{
                            fontFamily: 'var(--acf-font-family-mono)',
                            fontWeight: 600,
                          }}
                        >
                          {arrow.toNodeKey}
                        </code>
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            padding: '1px 6px',
                            borderRadius: '999px',
                            background: palette.bg,
                            border: `1px solid ${palette.border}`,
                            color: palette.text,
                          }}
                        >
                          {kindText}
                        </span>
                        {arrow.branchKey ? (
                          <code
                            style={{
                              fontSize: 11,
                              fontFamily: 'var(--acf-font-family-mono)',
                              padding: '1px 5px',
                              borderRadius: 4,
                              background: 'var(--acf-color-surface-raised)',
                              color: 'var(--acf-color-text-secondary)',
                            }}
                          >
                            {arrow.branchKey}
                          </code>
                        ) : null}
                        {isCritical ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              color: 'var(--acf-color-primary)',
                            }}
                          >
                            {copy.criticalPathBadge}
                          </span>
                        ) : null}
                        {arrow.summary ? (
                          <span
                            style={{
                              color: 'var(--acf-color-text-secondary)',
                            }}
                          >
                            {arrow.summary}
                          </span>
                        ) : null}
                      </div>

                      <span
                        style={{
                          fontSize: 11,
                          fontFamily: 'var(--acf-font-family-mono)',
                          color: 'var(--acf-color-text-tertiary)',
                          fontVariantNumeric: 'tabular-nums',
                          flexShrink: 0,
                        }}
                      >
                        {arrow.timestamp
                          ? formatDateTime(arrow.timestamp)
                          : arrow.atMs != null
                            ? `+${formatSwimlaneDuration(arrow.atMs)}`
                            : '—'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Milestones legend strip (when present) */}
          {data.milestones.length > 0 ? (
            <div
              data-testid="swimlane-milestones-strip"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 'var(--acf-space-2)',
                fontSize: 'var(--acf-font-xs)',
                color: 'var(--acf-color-text-secondary)',
              }}
            >
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontWeight: 600,
                  color: 'var(--acf-color-text)',
                }}
              >
                <FlagOutlined />
                {copy.milestonesTitle}
              </span>
              {data.milestones.map((m, idx) => (
                <span
                  key={m.id ?? `${m.kind}-${idx}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '2px 8px',
                    borderRadius: '999px',
                    border: '1px solid var(--acf-color-border)',
                    background: 'var(--acf-color-surface-raised)',
                  }}
                >
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      transform: 'rotate(45deg)',
                      background: milestoneColor(m.severity),
                      display: 'inline-block',
                    }}
                  />
                  <span>{m.label}</span>
                  <span
                    style={{
                      color: 'var(--acf-color-text-tertiary)',
                      fontFamily: 'var(--acf-font-family-mono)',
                      fontSize: 11,
                    }}
                  >
                    {(() => {
                      const milestoneOffset = m.offsetMs ?? m.atMs;
                      return m.timestamp
                        ? formatDateTime(m.timestamp)
                        : milestoneOffset != null
                          ? `+${formatSwimlaneDuration(milestoneOffset)}`
                          : '—';
                    })()}
                  </span>
                </span>
              ))}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

export default RunSwimlaneTimeline;
