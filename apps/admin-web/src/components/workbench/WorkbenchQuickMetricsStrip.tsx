/**
 * Wave 58 FE-9 — WorkbenchQuickMetricsStrip (inspired by R7 + R8 + R10).
 *
 * Ultra-compact, non-intrusive single-line session telemetry micro-strip
 * (`role="status"`):
 *  - Formatted total tokens (`In / Out`) via `groupDigits` (`utils/number-format`)
 *  - Prompt cache hit pill (`%`, tinted emerald AA when `>= 50%`)
 *  - Estimated cost (`$0.0042` from micro-USD or USD)
 *  - Tool calls (`ok/total`)
 *  - Last-turn latency (`ms`/`s`)
 *  - Optional quick-click button to open the Flamegraph Profiler (`onOpenProfiler`)
 *
 * Design invariants:
 *  - Fixed single-line 28px height + `tabular-nums` + `contain: layout style` -> zero CLS.
 *  - Full light + dark WCAG AA parity via `--acf-w58-*` tokens.
 *  - Responsive narrow-width collapse without wrapping.
 *  - Pure `textContent` rendering, zero `toLocaleString`, inline bilingual `zh`/`en`.
 */
import { memo, useMemo, type CSSProperties } from 'react';
import {
  ClockCircleOutlined,
  DatabaseOutlined,
  DollarOutlined,
  FireOutlined,
  ThunderboltOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';
import { groupDigits } from '../../utils/number-format';
import './workbench-ux-wave58.css';

export const CACHE_HIT_EMERALD_THRESHOLD_PCT = 50;

const OK_TOOL_STATUSES = new Set(['ok', 'success', 'succeeded', 'completed']);
const FAILED_TOOL_STATUSES = new Set([
  'failed',
  'error',
  'timeout',
  'denied',
  'circuit_open',
]);

export interface QuickMetricsTraceSummaryLike {
  totalTokensIn?: number | null;
  totalTokensOut?: number | null;
  totalCachedTokens?: number | null;
  overallCacheHitRate?: number | null;
  totalCostMicroUsd?: number | null;
}

export interface WorkbenchQuickMetricsInput {
  /** Optional session detail used to auto-derive tokens, cache, tools, and latency. */
  detail?: WorkbenchSessionDetail | null;
  /** Optional LLM trace summary providing authoritative cost & cache telemetry. */
  traceSummary?: QuickMetricsTraceSummaryLike | null;
  /** Explicit cumulative input tokens override. */
  inputTokens?: number | null;
  /** Explicit cumulative output tokens override. */
  outputTokens?: number | null;
  /** Explicit cached prompt tokens override (used to derive cache hit % if rate omitted). */
  cachedTokens?: number | null;
  /** Explicit prompt cache hit ratio in `[0, 1]`. */
  cacheHitRate?: number | null;
  /** Explicit prompt cache hit percentage in `[0, 100]` (takes precedence over `cacheHitRate`). */
  cacheHitPct?: number | null;
  /** Explicit estimated cost in micro-USD (`4200` -> `$0.0042`). */
  costMicroUsd?: number | null;
  /** Explicit estimated cost in USD (`0.0042` -> `$0.0042`). */
  estimatedCostUsd?: number | null;
  /** Explicit succeeded tool-call count override. */
  toolCallsOk?: number | null;
  /** Explicit total tool-call count override. */
  toolCallsTotal?: number | null;
  /** Explicit failed tool-call count override. */
  toolCallsFailed?: number | null;
  /** Explicit last-turn latency in milliseconds. */
  lastTurnLatencyMs?: number | null;
}

export interface QuickMetricsSnapshot {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cacheHitPct: number | null;
  isCacheHitHigh: boolean;
  costMicroUsd: number | null;
  estimatedCostUsd: number | null;
  toolCallsOk: number | null;
  toolCallsTotal: number | null;
  toolCallsFailed: number;
  lastTurnLatencyMs: number | null;
  hasAnyMetric: boolean;
}

export interface WorkbenchQuickMetricsStripProps extends WorkbenchQuickMetricsInput {
  /** Show subtle GPU-only pulsing dot while the session turn is actively streaming. */
  running?: boolean;
  /** Optional quick-click callback to open the Flamegraph Profiler drawer/modal. */
  onOpenProfiler?: () => void;
  /** Hide the entire strip when all telemetry fields are empty and `onOpenProfiler` is absent. */
  hideWhenEmpty?: boolean;
  /** Collapse the strip completely when no telemetry metrics exist yet and the session is idle (even if `onOpenProfiler` is provided). */
  collapseWhenNoMetrics?: boolean;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: 'zh' | 'en';
  className?: string;
  style?: CSSProperties;
}

interface QuickMetricsCopy {
  readonly statusAria: string;
  readonly tokensLabel: string;
  readonly tokensTip: (input: string, output: string, total: string) => string;
  readonly tokensFallbackTip: (total: string) => string;
  readonly cacheLabel: string;
  readonly cacheTip: (pct: string, high: boolean) => string;
  readonly costLabel: string;
  readonly costTip: (cost: string) => string;
  readonly toolsLabel: string;
  readonly toolsTip: (ok: string, total: string, failed: number) => string;
  readonly latencyLabel: string;
  readonly latencyTip: (latency: string) => string;
  readonly profilerLabel: string;
  readonly profilerTitle: string;
}

const EN_COPY: QuickMetricsCopy = {
  statusAria: 'Live session telemetry metrics',
  tokensLabel: 'Tokens',
  tokensTip: (input, output, total) =>
    `Total tokens: ${total} (In: ${input} / Out: ${output})`,
  tokensFallbackTip: (total) => `Total tokens: ${total}`,
  cacheLabel: 'Cache',
  cacheTip: (pct, high) =>
    high
      ? `Prompt cache hit rate: ${pct} (high efficiency)`
      : `Prompt cache hit rate: ${pct}`,
  costLabel: 'Cost',
  costTip: (cost) => `Estimated session cost: ${cost}`,
  toolsLabel: 'Tools',
  toolsTip: (ok, total, failed) =>
    failed > 0
      ? `Tool calls: ${ok}/${total} succeeded (${groupDigits(failed)} failed)`
      : `Tool calls: ${ok}/${total} succeeded`,
  latencyLabel: 'Turn',
  latencyTip: (latency) => `Last-turn latency: ${latency}`,
  profilerLabel: 'Profiler',
  profilerTitle: 'Open Flamegraph Profiler',
};

const ZH_COPY: QuickMetricsCopy = {
  statusAria: '会话实时遥测指标',
  tokensLabel: 'Token',
  tokensTip: (input, output, total) =>
    `总 Token：${total}（输入 ${input} / 输出 ${output}）`,
  tokensFallbackTip: (total) => `总 Token：${total}`,
  cacheLabel: '缓存命中',
  cacheTip: (pct, high) =>
    high
      ? `提示词缓存命中率：${pct}（高命中）`
      : `提示词缓存命中率：${pct}`,
  costLabel: '估算成本',
  costTip: (cost) => `当前会话估算成本：${cost}`,
  toolsLabel: '工具',
  toolsTip: (ok, total, failed) =>
    failed > 0
      ? `工具调用：${ok}/${total} 成功（${groupDigits(failed)} 次失败）`
      : `工具调用：${ok}/${total} 成功`,
  latencyLabel: '回合耗时',
  latencyTip: (latency) => `上一回合延迟：${latency}`,
  profilerLabel: '火焰图',
  profilerTitle: '打开性能火焰图分析器',
};

function finiteNonNeg(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Pure helper: format estimated cost from micro-USD or USD into compact
 * currency notation (`$0.0042`, `$0.145`, `$12.40`, `<$0.0001`, or `—`).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function formatEstimatedCostUsd(opts: {
  costMicroUsd?: number | null;
  estimatedCostUsd?: number | null;
}): string {
  const directUsd = finiteNonNeg(opts.estimatedCostUsd);
  const microUsd = finiteNonNeg(opts.costMicroUsd);
  const usd = directUsd !== null ? directUsd : microUsd !== null ? microUsd / 1_000_000 : null;
  if (usd === null) return '—';
  if (usd === 0) return '$0.0000';
  if (usd < 0.0001) return '<$0.0001';
  if (usd < 0.1) return `$${usd.toFixed(4)}`;
  if (usd < 10) return `$${usd.toFixed(3)}`;
  const [intPart, decPart] = usd.toFixed(2).split('.');
  return `$${groupDigits(Number(intPart))}.${decPart ?? '00'}`;
}

/**
 * Pure helper: format latency in milliseconds into ultra-compact `ms`/`s`/`m`/`h`
 * text without calling browser-locale-dependent `toLocaleString`.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function formatCompactLatency(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms <= 0) return '0ms';
  if (ms < 1000) return `${groupDigits(Math.round(ms))}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const totalSec = Math.floor(seconds);
  if (totalSec < 3600) {
    const mins = Math.floor(totalSec / 60);
    const remSec = totalSec % 60;
    return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  }
  const hours = Math.floor(totalSec / 3600);
  const remMins = Math.floor((totalSec % 3600) / 60);
  return remMins > 0 ? `${groupDigits(hours)}h ${remMins}m` : `${groupDigits(hours)}h`;
}

/**
 * Pure helper: derive normalized quick-metrics telemetry snapshot from
 * explicit props, optional LLM trace summary, and optional `WorkbenchSessionDetail`.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function deriveQuickMetricsSnapshot(
  input: WorkbenchQuickMetricsInput,
): QuickMetricsSnapshot {
  const detail = input.detail ?? null;
  const trace = input.traceSummary ?? null;
  const usage = detail?.usage ?? null;

  const inputTokens =
    finiteNonNeg(input.inputTokens) ??
    finiteNonNeg(trace?.totalTokensIn) ??
    finiteNonNeg(usage?.input);
  const outputTokens =
    finiteNonNeg(input.outputTokens) ??
    finiteNonNeg(trace?.totalTokensOut) ??
    finiteNonNeg(usage?.output);

  const explicitTotal = finiteNonNeg(usage?.total);
  let totalTokens: number | null = null;
  if (inputTokens !== null || outputTokens !== null) {
    const sum = (inputTokens ?? 0) + (outputTokens ?? 0);
    totalTokens = explicitTotal !== null && explicitTotal > sum ? explicitTotal : sum;
  } else if (explicitTotal !== null) {
    totalTokens = explicitTotal;
  }

  const cachedTokens =
    finiteNonNeg(input.cachedTokens) ??
    finiteNonNeg(trace?.totalCachedTokens) ??
    finiteNonNeg(usage?.cache);

  let cacheHitPct: number | null = null;
  const directPct = finiteNonNeg(input.cacheHitPct);
  const directRate = finiteNonNeg(input.cacheHitRate);
  const traceRate = finiteNonNeg(trace?.overallCacheHitRate);

  if (directPct !== null) {
    cacheHitPct = Math.min(100, Math.round(directPct));
  } else if (directRate !== null) {
    const normalized = directRate <= 1 ? directRate * 100 : directRate;
    cacheHitPct = Math.min(100, Math.round(normalized));
  } else if (traceRate !== null) {
    const normalized = traceRate <= 1 ? traceRate * 100 : traceRate;
    cacheHitPct = Math.min(100, Math.round(normalized));
  } else if (cachedTokens !== null && inputTokens !== null && inputTokens > 0) {
    cacheHitPct = Math.min(100, Math.round((cachedTokens / inputTokens) * 100));
  }

  const costMicroUsd = finiteNonNeg(input.costMicroUsd) ?? finiteNonNeg(trace?.totalCostMicroUsd);
  const estimatedCostUsd = finiteNonNeg(input.estimatedCostUsd);

  const detailCalls = detail?.toolCalls ?? null;
  let derivedOk: number | null = null;
  let derivedTotal: number | null = null;
  let derivedFailed = 0;

  if (detailCalls && detailCalls.length > 0) {
    derivedTotal = Math.max(detailCalls.length, finiteNonNeg(detail?.toolCallCount) ?? 0);
    derivedOk = 0;
    for (const call of detailCalls) {
      const st = (call.status || '').toLowerCase();
      if (OK_TOOL_STATUSES.has(st)) derivedOk += 1;
      else if (FAILED_TOOL_STATUSES.has(st)) derivedFailed += 1;
    }
  } else if (finiteNonNeg(detail?.toolCallCount) !== null && (detail?.toolCallCount ?? 0) > 0) {
    derivedTotal = detail!.toolCallCount!;
    derivedOk = 0;
  }

  const toolCallsTotal = finiteNonNeg(input.toolCallsTotal) ?? derivedTotal;
  const rawOk = finiteNonNeg(input.toolCallsOk) ?? derivedOk;
  const toolCallsOk =
    rawOk !== null && toolCallsTotal !== null ? Math.min(rawOk, toolCallsTotal) : rawOk;
  const toolCallsFailed = finiteNonNeg(input.toolCallsFailed) ?? derivedFailed;

  let derivedLatencyMs: number | null = null;
  if (detail?.steps && detail.steps.length > 0) {
    for (let i = detail.steps.length - 1; i >= 0; i -= 1) {
      const step = detail.steps[i];
      if (step.role !== 'assistant') continue;
      const dur = finiteNonNeg(step.totalDurationMs) ?? finiteNonNeg(step.ttftMs);
      if (dur !== null) {
        derivedLatencyMs = dur;
        break;
      }
    }
  }

  const lastTurnLatencyMs = finiteNonNeg(input.lastTurnLatencyMs) ?? derivedLatencyMs;

  const hasAnyMetric =
    totalTokens !== null ||
    cacheHitPct !== null ||
    costMicroUsd !== null ||
    estimatedCostUsd !== null ||
    toolCallsTotal !== null ||
    lastTurnLatencyMs !== null;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheHitPct,
    isCacheHitHigh: cacheHitPct !== null && cacheHitPct >= CACHE_HIT_EMERALD_THRESHOLD_PCT,
    costMicroUsd,
    estimatedCostUsd,
    toolCallsOk,
    toolCallsTotal,
    toolCallsFailed,
    lastTurnLatencyMs,
    hasAnyMetric,
  };
}

export const WorkbenchQuickMetricsStrip = memo(function WorkbenchQuickMetricsStrip({
  detail,
  traceSummary,
  inputTokens,
  outputTokens,
  cachedTokens,
  cacheHitRate,
  cacheHitPct,
  costMicroUsd,
  estimatedCostUsd,
  toolCallsOk,
  toolCallsTotal,
  toolCallsFailed,
  lastTurnLatencyMs,
  running = false,
  onOpenProfiler,
  hideWhenEmpty = false,
  collapseWhenNoMetrics = false,
  locale,
  className,
  style,
}: WorkbenchQuickMetricsStripProps) {
  const { i18n } = useTranslation();
  const resolvedLang = locale ?? i18n.resolvedLanguage ?? i18n.language ?? 'zh';
  const isEn = resolvedLang.toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const snapshot = useMemo(
    () =>
      deriveQuickMetricsSnapshot({
        detail,
        traceSummary,
        inputTokens,
        outputTokens,
        cachedTokens,
        cacheHitRate,
        cacheHitPct,
        costMicroUsd,
        estimatedCostUsd,
        toolCallsOk,
        toolCallsTotal,
        toolCallsFailed,
        lastTurnLatencyMs,
      }),
    [
      detail,
      traceSummary,
      inputTokens,
      outputTokens,
      cachedTokens,
      cacheHitRate,
      cacheHitPct,
      costMicroUsd,
      estimatedCostUsd,
      toolCallsOk,
      toolCallsTotal,
      toolCallsFailed,
      lastTurnLatencyMs,
    ],
  );

  if (hideWhenEmpty && !snapshot.hasAnyMetric && !onOpenProfiler) {
    return null;
  }

  if (collapseWhenNoMetrics && !snapshot.hasAnyMetric && !running) {
    return null;
  }

  const hasSplitTokens = snapshot.inputTokens !== null || snapshot.outputTokens !== null;
  const formattedIn = snapshot.inputTokens !== null ? groupDigits(snapshot.inputTokens) : '0';
  const formattedOut = snapshot.outputTokens !== null ? groupDigits(snapshot.outputTokens) : '0';
  const formattedTotal = snapshot.totalTokens !== null ? groupDigits(snapshot.totalTokens) : '—';
  const tokensText = hasSplitTokens ? `${formattedIn} / ${formattedOut}` : formattedTotal;
  const tokensTitle = hasSplitTokens
    ? copy.tokensTip(formattedIn, formattedOut, formattedTotal)
    : copy.tokensFallbackTip(formattedTotal);

  const cacheText = snapshot.cacheHitPct !== null ? `${snapshot.cacheHitPct}%` : '—';
  const cacheTier =
    snapshot.cacheHitPct === null ? 'none' : snapshot.isCacheHitHigh ? 'high' : 'normal';
  const costText = formatEstimatedCostUsd({
    costMicroUsd: snapshot.costMicroUsd,
    estimatedCostUsd: snapshot.estimatedCostUsd,
  });

  const formattedToolsOk =
    snapshot.toolCallsOk !== null ? groupDigits(snapshot.toolCallsOk) : '0';
  const formattedToolsTotal =
    snapshot.toolCallsTotal !== null ? groupDigits(snapshot.toolCallsTotal) : '—';
  const toolsText =
    snapshot.toolCallsTotal !== null ? `${formattedToolsOk}/${formattedToolsTotal}` : '—';
  const toolsDegraded =
    snapshot.toolCallsFailed > 0 ||
    (!running &&
      snapshot.toolCallsTotal !== null &&
      snapshot.toolCallsTotal > 0 &&
      snapshot.toolCallsOk !== null &&
      snapshot.toolCallsOk < snapshot.toolCallsTotal);

  const latencyText = formatCompactLatency(snapshot.lastTurnLatencyMs);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="false"
      aria-label={copy.statusAria}
      data-testid="workbench-quick-metrics-strip"
      data-running={running ? 'true' : 'false'}
      className={className ? `acf-w58-metrics ${className}` : 'acf-w58-metrics'}
      style={style}
    >
      <div className="acf-w58-metrics-pills">
        {running ? (
          <span
            className="acf-w58-metrics-live-dot"
            data-testid="workbench-quick-metrics-live-dot"
            aria-hidden="true"
          />
        ) : null}

        <span
          className="acf-w58-metric-pill"
          data-testid="workbench-quick-metrics-tokens"
          title={tokensTitle}
        >
          <span className="acf-w58-metric-icon" aria-hidden="true">
            <ThunderboltOutlined />
          </span>
          <span className="acf-w58-metric-label">{copy.tokensLabel}</span>
          <span className="acf-w58-metric-val">{tokensText}</span>
        </span>

        <span
          className={
            snapshot.isCacheHitHigh
              ? 'acf-w58-metric-pill acf-w58-metric-pill--cache-high'
              : 'acf-w58-metric-pill'
          }
          data-testid="workbench-quick-metrics-cache"
          data-cache-tier={cacheTier}
          title={copy.cacheTip(cacheText, snapshot.isCacheHitHigh)}
        >
          <span className="acf-w58-metric-icon" aria-hidden="true">
            <DatabaseOutlined />
          </span>
          <span className="acf-w58-metric-label">{copy.cacheLabel}</span>
          <span className="acf-w58-metric-val">{cacheText}</span>
        </span>

        <span
          className="acf-w58-metric-pill acf-w58-metric-pill--secondary"
          data-testid="workbench-quick-metrics-cost"
          title={copy.costTip(costText)}
        >
          <span className="acf-w58-metric-icon" aria-hidden="true">
            <DollarOutlined />
          </span>
          <span className="acf-w58-metric-label">{copy.costLabel}</span>
          <span className="acf-w58-metric-val">{costText}</span>
        </span>

        <span
          className={
            toolsDegraded
              ? 'acf-w58-metric-pill acf-w58-metric-pill--tool-warn acf-w58-metric-pill--secondary'
              : 'acf-w58-metric-pill acf-w58-metric-pill--secondary'
          }
          data-testid="workbench-quick-metrics-tools"
          data-tool-degraded={toolsDegraded ? 'true' : 'false'}
          title={copy.toolsTip(formattedToolsOk, formattedToolsTotal, snapshot.toolCallsFailed)}
        >
          <span className="acf-w58-metric-icon" aria-hidden="true">
            <ToolOutlined />
          </span>
          <span className="acf-w58-metric-label">{copy.toolsLabel}</span>
          <span className="acf-w58-metric-val">{toolsText}</span>
        </span>

        <span
          className="acf-w58-metric-pill acf-w58-metric-pill--tertiary"
          data-testid="workbench-quick-metrics-latency"
          title={copy.latencyTip(latencyText)}
        >
          <span className="acf-w58-metric-icon" aria-hidden="true">
            <ClockCircleOutlined />
          </span>
          <span className="acf-w58-metric-label">{copy.latencyLabel}</span>
          <span className="acf-w58-metric-val">{latencyText}</span>
        </span>
      </div>

      {onOpenProfiler ? (
        <button
          type="button"
          className="acf-w58-profiler-btn"
          data-testid="workbench-quick-metrics-profiler-btn"
          title={copy.profilerTitle}
          aria-label={copy.profilerTitle}
          onClick={onOpenProfiler}
        >
          <FireOutlined aria-hidden="true" />
          <span className="acf-w58-profiler-btn-text">{copy.profilerLabel}</span>
        </button>
      ) : null}
    </div>
  );
});

export default WorkbenchQuickMetricsStrip;
