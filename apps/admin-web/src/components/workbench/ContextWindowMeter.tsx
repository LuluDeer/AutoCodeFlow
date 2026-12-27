// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 908 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
} from 'react';
import { Button, Divider, Popover, Space, Tag, Tooltip, Typography, theme } from 'antd';
import type { TooltipPlacement } from 'antd/es/tooltip';
import {
  BranchesOutlined,
  CheckCircleOutlined,
  CompressOutlined,
  InfoCircleOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { client } from '../../api/client';
import {
  formatCacheHitPercent,
  formatProviderModelRef,
  formatTraceCostMicroUsd,
  type LlmTraceCallItem,
  type SessionLlmTraceResponse,
} from '../../api/sessionDiagnostics';
import type { AvailableModelItem, AvailableModelsResponse } from '../../api/sessionModelPref';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';
import { groupDigits } from '../../utils/number-format';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { ContextAnatomyWaffle, type ContextAnatomyBreakdownInput } from './ContextAnatomyWaffle';
import './context-anatomy-waffle.css';

const { Text } = Typography;
export type { ContextAnatomyBreakdownInput };

/** 未知模型或未声明窗口上限时的保守默认上下文窗口（128k tokens）。 */
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;

const HIGH_USAGE_ADVISORY_RATIO = 0.75;
const WARNING_THRESHOLD_RATIO = 0.6;
const CRITICAL_THRESHOLD_RATIO = 0.85;
const MANUAL_COMPACTION_THRESHOLD_RATIO = 0.7;

type UsageSeverity = 'normal' | 'warning' | 'critical';
type WindowLimitSource = 'prop' | 'detail' | 'catalog' | 'known-model' | 'estimated';

export interface ContextCompactionPlan {
  needed: boolean;
  startSeq: number | null;
  endSeq: number | null;
  shadowedSeqs: number[];
  tokenBefore: number;
  tokenAfter: number;
  thresholdTokens: number;
  retainedSeqs: number[];
  reason: string | null;
}

export interface ContextCompactionView {
  id: string;
  sessionId: string;
  startSeq: number;
  endSeq: number;
  shadowedSeqs: number[];
  summaryText: string;
  tokenBefore: number;
  tokenAfter: number;
  model: string | null;
  status: string;
  createdBy: string | null;
  createdAt: string;
}

export interface ContextCompactionResult {
  status: 'compacted' | 'skipped' | 'dry_run' | string;
  skipped: boolean;
  reason: string | null;
  plan: ContextCompactionPlan;
  compaction: ContextCompactionView | null;
  dryRun: boolean;
}

export interface ContextWindowMeterProps {
  sessionId?: string | null;
  detail?: WorkbenchSessionDetail | null;
  availableModels?: readonly AvailableModelItem[] | null;
  trace?: SessionLlmTraceResponse | null;
  /** 可选：显式上下文结构拆解（精确遥测时覆盖启发式拆解）。 */
  anatomy?: ContextAnatomyBreakdownInput | null;
  model?: string | null;
  provider?: string | null;
  employeeId?: string | null;
  contextWindow?: number | null;
  running?: boolean;
  refreshKey?: number | string;
  onCompact?: () => void | Promise<void>;
  onCompacted?: (result: ContextCompactionResult) => void;
  onForkSession?: () => void | Promise<void>;
  onOpenTrace?: () => void;
  onOpenCompactionPreview?: () => void;
  showStandby?: boolean;
  compact?: boolean;
  placement?: TooltipPlacement;
  className?: string;
  style?: CSSProperties;
}

const ZH_COPY = {
  popoverTitle: '上下文窗口用量',
  modelRowLabel: '当前模型：',
  unknownModel: '默认模型路由',
  estimatedBadge: '估算',
  estimatedWindowTip: '当前模型未上报精确上下文上限，暂按保守默认值 128k tokens 估算占用比例',
  severityNormal: '充裕',
  severityWarning: '偏高',
  severityCritical: '临界',
  cumulativeCaption: (calls: number, tokensText: string) =>
    `会话累计 ${calls} 次模型调用 · 共计 ${tokensText} tokens`,
  estimatedCostLabel: '会话估算费用',
  unpriced: '未计价',
  cacheHitBadge: (pct: number) => `缓存 ${pct}%`,
  cacheSavingsLabel: '缓存约省',
  cacheHitLabel: 'Prompt Cache 命中',
  advisoryWarning: (pct: number) =>
    `上下文占用已达 ${pct}%，建议压缩早期对话或开启新分支，防止长对话撞墙。`,
  advisoryCritical: (pct: number) =>
    `上下文已逼近窗口上限（${pct}%），继续对话可能触发截断或质量下降，建议立即压缩或开启新分支。`,
  compactBtn: '压缩上下文',
  compactingBtn: '压缩中…',
  compactDisabledRunningTip: '等待当前轮次执行完成后再压缩上下文',
  forkBtn: '开启新分支继续',
  forkingBtn: '创建中…',
  compactSuccess: (beforeText: string, afterText: string, savedText: string) =>
    `已完成上下文压缩：${beforeText} → ${afterText}（释放约 ${savedText} tokens）`,
  compactDoneGeneric: '已完成上下文压缩',
  compactSkippedThreshold: '当前历史长度低于服务端压缩阈值，暂无需压缩。',
  compactSkippedNoCut: '当前可折叠轮次较少，暂无法安全切分压缩窗口。',
  compactSkippedInFlight: '当前会话已有压缩任务正在执行，请稍候。',
  compactSkippedGeneric: '服务端判定当前暂无需压缩。',
  compactFailed: '上下文压缩未能完成，请稍后重试或选择开启新分支。',
  openTrace: '查看 LLM Trace',
  openCompactionPreview: '压缩预览',
  refreshTip: '刷新上下文读数',
  standbyLabel: '上下文待机',
  standbyTip: '尚无本会话的 Token 消耗记录',
  triggerAria: (used: string, limit: string, pct: number, cacheNote: string) =>
    `上下文窗口已用 ${used} / ${limit}（${pct}%）${cacheNote}`,
  progressAria: '上下文窗口占用分布',
};

type MeterCopy = typeof ZH_COPY;

const EN_COPY: MeterCopy = {
  popoverTitle: 'Context Window Usage',
  modelRowLabel: 'Model: ',
  unknownModel: 'Default model route',
  estimatedBadge: 'est.',
  estimatedWindowTip: 'Exact context window is not reported for this model; estimated conservatively using 128k tokens.',
  severityNormal: 'Healthy',
  severityWarning: 'Elevated',
  severityCritical: 'Critical',
  cumulativeCaption: (calls, tokensText) =>
    `${calls} LLM ${calls === 1 ? 'call' : 'calls'} total · ${tokensText} lifetime tokens`,
  estimatedCostLabel: 'Est. session cost',
  unpriced: 'Unpriced',
  cacheHitBadge: (pct) => `Cache ${pct}%`,
  cacheSavingsLabel: 'Cache saved (est.)',
  cacheHitLabel: 'Prompt cache hit',
  advisoryWarning: (pct) =>
    `Context window is ${pct}% full. Consider compacting earlier turns or continuing in a new branch.`,
  advisoryCritical: (pct) =>
    `Context window is nearly full (${pct}%). Compact history or fork a new branch now to avoid truncation.`,
  compactBtn: 'Compact Context',
  compactingBtn: 'Compacting…',
  compactDisabledRunningTip: 'Wait for the active run to finish before compacting',
  forkBtn: 'Continue in New Branch',
  forkingBtn: 'Branching…',
  compactSuccess: (beforeText, afterText, savedText) =>
    `Context compacted: ${beforeText} → ${afterText} (saved ~${savedText} tokens)`,
  compactDoneGeneric: 'Context compaction completed',
  compactSkippedThreshold: 'Below server compaction threshold; no compaction needed yet.',
  compactSkippedNoCut: 'Not enough earlier turns to safely compact while preserving recent context.',
  compactSkippedInFlight: 'A compaction job is already running for this session.',
  compactSkippedGeneric: 'Server skipped compaction for the current context state.',
  compactFailed: 'Could not compact context right now. Try again or fork a new branch.',
  openTrace: 'Open LLM Trace',
  openCompactionPreview: 'Preview Compaction',
  refreshTip: 'Refresh context metrics',
  standbyLabel: 'Context ready',
  standbyTip: 'No token usage recorded for this session yet',
  triggerAria: (used, limit, pct, cacheNote) =>
    `Context window ${used} / ${limit} (${pct}%)${cacheNote}`,
  progressAria: 'Context window token breakdown',
};

const KNOWN_MODEL_CONTEXT_WINDOWS: ReadonlyArray<readonly [RegExp, number]> = [
  [/gemini[-_.\s]?1\.5[-_.\s]?pro/i, 2_000_000],
  [/gemini[-_.\s]?(2\.5|2\.0|1\.5)/i, 1_000_000],
  [/gpt[-_.\s]?4\.1/i, 1_047_576],
  [/gpt[-_.\s]?5/i, 400_000],
  [/llama[-_.\s]?4|minimax[-_.\s]?(m1|text[-_.\s]?01)|qwen[-_.\s]?long|glm[-_.\s]?4[-_.\s]?long/i, 1_000_000],
  [/doubao[-_.\s]?.*256k|grok[-_.\s]?4/i, 256_000],
  [/claude[-_.\s]?(opus|sonnet|haiku)?[-_.\s]?(4(\.\d)?|3(\.\d)?)|(?:^|[/:-])(o1|o3|o4)(?:[-_.\s]|$)/i, 200_000],
  [/gpt[-_.\s]?4o|gpt[-_.\s]?4[-_.\s]?turbo|deepseek[-_.\s]?(r1|v3|chat|reasoner)|qwen[-_.\s]?(3|2\.5|max|plus|turbo|vl)|qwq/i, 128_000],
  [/glm[-_.\s]?4|kimi[-_.\s]?k2|moonshot[-_.\s]?v1[-_.\s]?128k|doubao[-_.\s]?(1\.5|pro[-_.\s]?128k)/i, 128_000],
  [/llama[-_.\s]?3\.[123]|mistral[-_.\s]?large|codestral|pixtral|grok[-_.\s]?[23]/i, 128_000],
  [/gpt[-_.\s]?4[-_.\s]?32k|moonshot[-_.\s]?v1[-_.\s]?32k|doubao[-_.\s]?.*32k|mistral[-_.\s]?small/i, 32_768],
  [/gpt[-_.\s]?3\.5/i, 16_385],
  [/moonshot[-_.\s]?v1[-_.\s]?8k|llama[-_.\s]?3(?:\b|$)|gpt[-_.\s]?4(?:\b|$)/i, 8_192],
];

interface ComputedMeterMetrics {
  hasData: boolean;
  usedTokens: number;
  uncachedInputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  remainingTokens: number;
  windowLimit: { tokens: number; source: WindowLimitSource; estimated: boolean };
  rawRatio: number;
  clampedRatio: number;
  percent: number;
  severity: UsageSeverity;
  activeProvider: string | null;
  activeModel: string | null;
  cacheHitRate: number | null;
  totalCostMicroUsd: number | null;
  estimatedCacheSavingsMicroUsd: number | null;
  totalCalls: number;
  lifetimeTokens: number;
}

interface CompactionFeedbackState {
  tone: 'success' | 'info' | 'warning';
  message: string;
}

interface SeverityPalette {
  ring: string;
  pillBg: string;
  pillBorder: string;
  pillText: string;
  tagColor: 'error' | 'warning' | 'processing';
  label: string;
}

const finitePos = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const finiteNonNeg = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

function formatCompactTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) {
    const m = safe / 1_000_000;
    return `${(m >= 10 || Number.isInteger(m) ? m.toFixed(0) : m.toFixed(1)).replace(/\.0$/, '')}M`;
  }
  if (safe >= 1_000) {
    const k = safe / 1_000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(safe);
}

function formatWindowTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) {
    const m = safe / 1_000_000;
    return Math.abs(m - Math.round(m)) < 0.06 ? `${Math.round(m)}M` : `${m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  return safe >= 1_000 ? `${Math.round(safe / 1_000)}k` : String(safe);
}

function formatCompactCost(microUsd: number): string {
  const abs = Math.abs(microUsd);
  const sign = microUsd < 0 ? '-' : '';
  if (abs === 0) return '$0.00';
  if (abs < 10_000) return `${sign}${formatTraceCostMicroUsd(abs, '—')}`;
  const usd = abs / 1_000_000;
  return usd < 1 ? `${sign}$${usd.toFixed(3).replace(/0$/, '')}` : `${sign}$${usd.toFixed(2)}`;
}

function splitModelRef(rawProvider?: string | null, rawModel?: string | null) {
  const p = rawProvider?.trim() || null;
  const m = rawModel?.trim() || null;
  if (m && !p && m.includes('/')) {
    const idx = m.indexOf('/');
    return { provider: m.slice(0, idx).trim() || null, model: m.slice(idx + 1).trim() || m };
  }
  return { provider: p, model: m };
}

function resolveWindowLimit(
  explicitWindow: number | null | undefined,
  detailWindow: number | null | undefined,
  catalog: readonly AvailableModelItem[] | null | undefined,
  provider: string | null,
  model: string | null,
): ComputedMeterMetrics['windowLimit'] {
  const fromProp = finitePos(explicitWindow);
  if (fromProp !== null) return { tokens: Math.floor(fromProp), source: 'prop', estimated: false };
  const fromDetail = finitePos(detailWindow);
  if (fromDetail !== null) return { tokens: Math.floor(fromDetail), source: 'detail', estimated: false };
  if (catalog?.length && model) {
    const tm = model.trim().toLowerCase();
    const tp = provider?.trim().toLowerCase() ?? null;
    const hit =
      (tp ? catalog.find((i) => i.provider.trim().toLowerCase() === tp && i.model.trim().toLowerCase() === tm) : undefined) ??
      catalog.find((i) => {
        const im = i.model.trim().toLowerCase();
        return im === tm || (im.includes('/') && im.slice(im.indexOf('/') + 1) === tm);
      });
    const ctx = finitePos(hit?.capabilities?.contextWindow);
    if (ctx !== null) return { tokens: Math.floor(ctx), source: 'catalog', estimated: false };
  }
  const norm = model?.trim() ?? '';
  if (norm) {
    const known = KNOWN_MODEL_CONTEXT_WINDOWS.find(([re]) => re.test(norm));
    if (known) return { tokens: known[1], source: 'known-model', estimated: false };
  }
  return { tokens: DEFAULT_CONTEXT_WINDOW_TOKENS, source: 'estimated', estimated: true };
}

function pickLatestTokenCall(calls: readonly LlmTraceCallItem[] | undefined): LlmTraceCallItem | null {
  if (!calls?.length) return null;
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    if (calls[i].status === 'succeeded' && (calls[i].tokensIn > 0 || calls[i].tokensOut > 0)) return calls[i];
  }
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    if (calls[i].tokensIn > 0 || calls[i].tokensOut > 0) return calls[i];
  }
  return null;
}

function estimateCacheSavingsMicroUsd(
  totalCost: number | null,
  totalIn: number,
  totalOut: number,
  totalCached: number,
  model: string | null,
): number | null {
  if (totalCost === null || totalCost <= 0 || totalCached <= 0 || totalIn <= 0) return null;
  const cached = Math.min(totalIn, totalCached);
  const m = (model ?? '').toLowerCase();
  const [disc, outRatio] = /claude/.test(m)
    ? [0.9, 5]
    : /deepseek/.test(m)
      ? [0.9, 4]
      : /gemini/.test(m)
        ? [0.75, 4]
        : /qwen/.test(m)
          ? [0.8, 3]
          : [0.5, 4];
  const paid = totalIn - disc * cached + outRatio * Math.max(0, totalOut);
  if (paid <= 0) return null;
  const savings = Math.round(totalCost * ((disc * cached) / paid));
  return savings > 0 ? savings : null;
}

function extractUsageTotals(
  latestCall: LlmTraceCallItem | null,
  trace: SessionLlmTraceResponse | null,
  detail: WorkbenchSessionDetail | null | undefined,
  anatomy: ContextAnatomyBreakdownInput | null | undefined,
) {
  let inputTotal = 0;
  let cachedTokens = 0;
  let outputTokens = 0;
  let usedTokens = 0;
  if (latestCall) {
    inputTotal = finiteNonNeg(latestCall.tokensIn) ?? 0;
    cachedTokens = Math.min(inputTotal, finiteNonNeg(latestCall.cachedTokens) ?? 0);
    outputTokens = finiteNonNeg(latestCall.tokensOut) ?? 0;
    usedTokens = inputTotal + outputTokens;
  } else if (trace?.summary && ((finiteNonNeg(trace.summary.totalTokensIn) ?? 0) > 0 || (finiteNonNeg(trace.summary.totalTokensOut) ?? 0) > 0)) {
    inputTotal = finiteNonNeg(trace.summary.totalTokensIn) ?? 0;
    cachedTokens = Math.min(inputTotal, finiteNonNeg(trace.summary.totalCachedTokens) ?? 0);
    outputTokens = finiteNonNeg(trace.summary.totalTokensOut) ?? 0;
    usedTokens = inputTotal + outputTokens;
  } else if (detail?.usage) {
    const rawTotal = finiteNonNeg(detail.usage.total);
    const rawIn = finiteNonNeg(detail.usage.input);
    const rawOut = finiteNonNeg(detail.usage.output);
    if ((rawTotal ?? 0) > 0 || (rawIn ?? 0) > 0 || (rawOut ?? 0) > 0) {
      inputTotal = rawIn ?? rawTotal ?? 0;
      cachedTokens = Math.min(inputTotal, finiteNonNeg(detail.usage.cache) ?? 0);
      outputTokens = rawOut ?? 0;
      usedTokens = rawTotal !== null && rawTotal > inputTotal + outputTokens ? rawTotal : inputTotal + outputTokens;
    }
  } else if (anatomy) {
    inputTotal =
      (finiteNonNeg(anatomy.system) ?? 0) +
      (finiteNonNeg(anatomy.tools) ?? 0) +
      (finiteNonNeg(anatomy.attachments) ?? 0) +
      (finiteNonNeg(anatomy.messages) ?? 0) +
      (finiteNonNeg(anatomy.toolResults) ?? 0);
    cachedTokens = Math.min(inputTotal, finiteNonNeg(anatomy.cached) ?? 0);
    outputTokens = (finiteNonNeg(anatomy.output) ?? 0) + (finiteNonNeg(anatomy.reasoning) ?? 0);
    usedTokens = inputTotal + outputTokens;
  }
  return { inputTotal, cachedTokens, outputTokens, usedTokens };
}

function computeMeterMetrics(args: {
  detail: WorkbenchSessionDetail | null | undefined;
  trace: SessionLlmTraceResponse | null;
  anatomy: ContextAnatomyBreakdownInput | null | undefined;
  catalog: readonly AvailableModelItem[] | null | undefined;
  propProvider: string | null | undefined;
  propModel: string | null | undefined;
  propContextWindow: number | null | undefined;
}): ComputedMeterMetrics {
  const { detail, trace, anatomy, catalog, propProvider, propModel, propContextWindow } = args;
  const latestCall = pickLatestTokenCall(trace?.calls);
  const lastAnyCall = trace?.calls?.length ? trace.calls[trace.calls.length - 1] : null;
  const fromProps = splitModelRef(propProvider, propModel);
  const fromTrace = splitModelRef(latestCall?.providerId ?? lastAnyCall?.providerId, latestCall?.model ?? lastAnyCall?.model);
  const activeProvider = fromProps.provider ?? fromTrace.provider;
  const activeModel = fromProps.model ?? fromTrace.model;
  const windowLimit = resolveWindowLimit(finitePos(anatomy?.limit) ?? propContextWindow, detail?.usage?.window, catalog, activeProvider, activeModel);
  const reasoningTokens = finiteNonNeg(detail?.usage?.reasoning) ?? finiteNonNeg(anatomy?.reasoning) ?? 0;
  const { inputTotal, cachedTokens, outputTokens, usedTokens } = extractUsageTotals(latestCall, trace, detail, anatomy);
  const rawRatio = windowLimit.tokens > 0 ? usedTokens / windowLimit.tokens : 0;
  const severity: UsageSeverity = rawRatio > CRITICAL_THRESHOLD_RATIO ? 'critical' : rawRatio >= WARNING_THRESHOLD_RATIO ? 'warning' : 'normal';

  const summary = trace?.summary ?? null;
  let cacheHitRate: number | null = null;
  if (summary && finitePos(summary.overallCacheHitRate) !== null) cacheHitRate = Math.min(1, summary.overallCacheHitRate!);
  else if (latestCall && finitePos(latestCall.cacheHitRate) !== null) cacheHitRate = Math.min(1, latestCall.cacheHitRate!);
  else if (summary && summary.totalTokensIn > 0 && summary.totalCachedTokens > 0) cacheHitRate = Math.min(1, summary.totalCachedTokens / summary.totalTokensIn);
  else if (inputTotal > 0 && cachedTokens > 0) cacheHitRate = Math.min(1, cachedTokens / inputTotal);

  const totalCostMicroUsd =
    summary && typeof summary.totalCostMicroUsd === 'number' && Number.isFinite(summary.totalCostMicroUsd)
      ? summary.totalCostMicroUsd
      : latestCall && typeof latestCall.estimatedCostMicroUsd === 'number' && Number.isFinite(latestCall.estimatedCostMicroUsd)
        ? latestCall.estimatedCostMicroUsd
        : null;
  const cumIn = summary ? finiteNonNeg(summary.totalTokensIn) ?? 0 : inputTotal;
  const cumOut = summary ? finiteNonNeg(summary.totalTokensOut) ?? 0 : outputTokens;
  const cumCached = summary ? finiteNonNeg(summary.totalCachedTokens) ?? 0 : cachedTokens;

  return {
    hasData: usedTokens > 0,
    usedTokens,
    uncachedInputTokens: Math.max(0, inputTotal - cachedTokens),
    cachedTokens,
    outputTokens,
    reasoningTokens,
    remainingTokens: Math.max(0, windowLimit.tokens - usedTokens),
    windowLimit,
    rawRatio,
    clampedRatio: Math.max(0, Math.min(1, rawRatio)),
    percent: Math.round(rawRatio * 100),
    severity,
    activeProvider,
    activeModel,
    cacheHitRate,
    totalCostMicroUsd,
    estimatedCacheSavingsMicroUsd: estimateCacheSavingsMicroUsd(totalCostMicroUsd, cumIn, cumOut, cumCached, activeModel),
    totalCalls: summary ? finiteNonNeg(summary.totalCalls) ?? 0 : 0,
    lifetimeTokens: cumIn + cumOut,
  };
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(onChange);
      return () => mq.removeListener(onChange);
    }
    return undefined;
  }, []);
  return reduced;
}

function resolveSeverityPalette(
  severity: UsageSeverity,
  token: ReturnType<typeof theme.useToken>['token'],
  copy: MeterCopy,
): SeverityPalette {
  if (severity === 'critical') {
    return { ring: token.colorError, pillBg: token.colorErrorBg, pillBorder: token.colorErrorBorder, pillText: token.colorErrorText, tagColor: 'error', label: copy.severityCritical };
  }
  if (severity === 'warning') {
    return { ring: token.colorWarning, pillBg: token.colorWarningBg, pillBorder: token.colorWarningBorder, pillText: token.colorWarningText, tagColor: 'warning', label: copy.severityWarning };
  }
  return { ring: token.colorPrimary, pillBg: token.colorBgContainer, pillBorder: token.colorBorderSecondary, pillText: token.colorTextSecondary, tagColor: 'processing', label: copy.severityNormal };
}

interface MeterTriggerPillProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  metrics: ComputedMeterMetrics;
  palette: SeverityPalette;
  copy: MeterCopy;
  isEn: boolean;
  compact: boolean;
  reducedMotion: boolean;
}

const MeterTriggerPill = forwardRef<HTMLButtonElement, MeterTriggerPillProps>(function MeterTriggerPill(
  { metrics, palette, copy, isEn, compact, reducedMotion, className, style, ...rest },
  ref,
) {
  const { token } = theme.useToken();
  const r = 6.5;
  const circ = 2 * Math.PI * r;
  const usedShort = formatCompactTokens(metrics.usedTokens);
  const windowShort = formatWindowTokens(metrics.windowLimit.tokens);
  const cachePctInt = metrics.cacheHitRate !== null ? Math.round(metrics.cacheHitRate * 100) : null;
  const showCache = cachePctInt !== null && cachePctInt > 0;
  const cacheAriaNote = showCache ? (isEn ? `, ${copy.cacheHitBadge(cachePctInt)}` : `，${copy.cacheHitBadge(cachePctInt)}`) : '';
  const ringStyle: CSSProperties = { transition: reducedMotion ? 'none' : 'stroke-dashoffset 260ms cubic-bezier(0.22, 1, 0.36, 1), stroke 200ms ease' };

  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      className={className ? `acf-cwm-pill ${className}` : 'acf-cwm-pill'}
      data-testid="context-window-meter"
      data-severity={metrics.severity}
      aria-label={copy.triggerAria(usedShort, windowShort, metrics.percent, cacheAriaNote)}
      style={{
        gap: compact ? 5 : 6,
        height: compact ? 24 : 26,
        padding: compact ? '0 8px' : '0 10px',
        border: `1px solid ${palette.pillBorder}`,
        background: palette.pillBg,
        color: palette.pillText,
        transition: reducedMotion ? 'none' : 'background-color 180ms ease, border-color 180ms ease, color 180ms ease',
        ...style,
      }}
    >
      <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" data-testid="context-window-meter-ring" className="acf-cwm-ring">
        <circle cx="9" cy="9" r={r} fill="none" stroke={token.colorFillSecondary} strokeWidth="2.2" />
        <circle cx="9" cy="9" r={r} fill="none" stroke={palette.ring} strokeWidth="2.2" strokeLinecap="round" strokeDasharray={circ} strokeDashoffset={circ * (1 - metrics.clampedRatio)} transform="rotate(-90 9 9)" data-testid="context-window-meter-ring-progress" style={ringStyle} />
      </svg>
      <span data-testid="context-window-meter-reading" style={{ fontWeight: 500, color: metrics.severity === 'normal' ? token.colorText : palette.pillText }}>
        {usedShort} / {windowShort}
      </span>
      {!compact ? <span data-testid="context-window-meter-percent" style={{ fontSize: 11, color: metrics.severity === 'normal' ? token.colorTextTertiary : palette.pillText }}>{metrics.percent}%</span> : null}
      {showCache ? (
        <span className="acf-cwm-cache-chip" data-testid="context-window-meter-cache-badge">
          <ThunderboltOutlined aria-hidden style={{ fontSize: 10 }} />
          <span>{copy.cacheHitBadge(cachePctInt)}</span>
        </span>
      ) : null}
      {metrics.totalCostMicroUsd !== null ? <span className="acf-cwm-cost-chip" data-testid="context-window-meter-cost">{formatCompactCost(metrics.totalCostMicroUsd)}</span> : null}
    </button>
  );
});

interface PopoverBodyProps {
  metrics: ComputedMeterMetrics;
  palette: SeverityPalette;
  copy: MeterCopy;
  isEn: boolean;
  isTraceControlled: boolean;
  refreshing: boolean;
  running: boolean;
  compacting: boolean;
  forking: boolean;
  canCompact: boolean;
  reducedMotion: boolean;
  compactFeedback: CompactionFeedbackState | null;
  anatomy: ContextAnatomyBreakdownInput | null;
  detail: WorkbenchSessionDetail | null;
  trace: SessionLlmTraceResponse | null;
  onRefresh: () => void;
  onCompactClick: () => void;
  onForkClick?: () => void;
  onOpenTrace?: () => void;
  onOpenCompactionPreview?: () => void;
}

function MeterPopoverBody(p: PopoverBodyProps) {
  const { metrics, palette, copy, isEn, reducedMotion, compactFeedback } = p;
  const { token } = theme.useToken();
  const cachePctInt = metrics.cacheHitRate !== null ? Math.round(metrics.cacheHitRate * 100) : null;
  const showCacheBadge = cachePctInt !== null && cachePctInt > 0;
  const showAdvisory = metrics.rawRatio >= HIGH_USAGE_ADVISORY_RATIO;
  const isCritical = metrics.severity === 'critical';
  const barDenom = Math.max(metrics.windowLimit.tokens, metrics.usedTokens, 1);
  const barTransition = reducedMotion ? 'none' : 'width 240ms cubic-bezier(0.22, 1, 0.36, 1)';
  const modelDisplay =
    metrics.activeModel || metrics.activeProvider
      ? formatProviderModelRef(metrics.activeProvider, metrics.activeModel)
      : copy.unknownModel;

  return (
    <div className="acf-cwm-popover" data-testid="context-window-meter-popover">
      <div className="acf-cwm-header">
        <Space size={6} align="center">
          <Text strong style={{ fontSize: 13 }}>{copy.popoverTitle}</Text>
          <Tag color={palette.tagColor} style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>{palette.label}</Tag>
        </Space>
        <Space size={4} align="center">
          <Text strong style={{ fontSize: 13, fontVariantNumeric: 'tabular-nums', color: palette.ring }}>{metrics.percent}%</Text>
          {!p.isTraceControlled ? (
            <Tooltip title={copy.refreshTip}>
              <Button type="text" size="small" icon={<ReloadOutlined spin={p.refreshing} aria-hidden />} aria-label={copy.refreshTip} data-testid="context-window-refresh-btn" onClick={p.onRefresh} style={{ width: 22, height: 22, padding: 0 }} />
            </Tooltip>
          ) : null}
        </Space>
      </div>

      <div className="acf-cwm-meta-row">
        <span className="acf-cwm-model-name" title={modelDisplay} data-testid="context-window-model-label">
          {copy.modelRowLabel}<Text style={{ fontSize: 12 }}>{modelDisplay}</Text>
        </span>
        <span className="acf-cwm-limit-group" data-testid="context-window-limit-label">
          <span>{formatWindowTokens(metrics.windowLimit.tokens)}</span>
          {metrics.windowLimit.estimated ? (
            <Tooltip title={copy.estimatedWindowTip}>
              <span className="acf-cwm-est-badge" data-testid="context-window-estimated-badge">
                <InfoCircleOutlined aria-hidden style={{ fontSize: 10 }} />{copy.estimatedBadge}
              </span>
            </Tooltip>
          ) : null}
        </span>
      </div>

      <div className="acf-cwm-bar-track" role="progressbar" aria-label={copy.progressAria} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.max(0, metrics.percent))} data-testid="context-window-breakdown-bar">
        {metrics.uncachedInputTokens > 0 ? <div data-testid="context-window-seg-input" style={{ width: `${(metrics.uncachedInputTokens / barDenom) * 100}%`, background: token.colorPrimary, transition: barTransition }} /> : null}
        {metrics.cachedTokens > 0 ? <div data-testid="context-window-seg-cache" style={{ width: `${(metrics.cachedTokens / barDenom) * 100}%`, background: token.colorSuccess, transition: barTransition }} /> : null}
        {metrics.outputTokens > 0 ? <div data-testid="context-window-seg-output" style={{ width: `${(metrics.outputTokens / barDenom) * 100}%`, background: token.purple, transition: barTransition }} /> : null}
      </div>

      <ContextAnatomyWaffle usedTokens={metrics.usedTokens} uncachedInputTokens={metrics.uncachedInputTokens} cachedTokens={metrics.cachedTokens} outputTokens={metrics.outputTokens} reasoningTokens={metrics.reasoningTokens} windowTokens={metrics.windowLimit.tokens} cacheHitRate={metrics.cacheHitRate} anatomy={p.anatomy} detail={p.detail} trace={p.trace} isEn={isEn} />

      {metrics.totalCalls > 1 && metrics.lifetimeTokens > metrics.usedTokens ? (
        <Text type="secondary" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
          {copy.cumulativeCaption(metrics.totalCalls, formatCompactTokens(metrics.lifetimeTokens))}
        </Text>
      ) : null}

      {metrics.totalCostMicroUsd !== null || showCacheBadge ? (
        <div className="acf-cwm-card" data-testid="context-window-cost-section">
          <div className="acf-cwm-card-row">
            <span style={{ color: token.colorTextSecondary }}>{copy.estimatedCostLabel}</span>
            <Text strong style={{ fontSize: 12 }} data-testid="context-window-cost-value">{formatTraceCostMicroUsd(metrics.totalCostMicroUsd, copy.unpriced)}</Text>
          </div>
          {showCacheBadge ? (
            <div className="acf-cwm-card-row">
              <span style={{ color: token.colorTextSecondary }}>{copy.cacheHitLabel}</span>
              <Text style={{ fontSize: 12, color: token.colorSuccessText }}>{formatCacheHitPercent(metrics.cacheHitRate)}</Text>
            </div>
          ) : null}
          {metrics.estimatedCacheSavingsMicroUsd !== null ? (
            <div className="acf-cwm-card-row" data-testid="context-window-cache-savings">
              <span style={{ color: token.colorTextSecondary }}>{copy.cacheSavingsLabel}</span>
              <Text strong style={{ fontSize: 12, color: token.colorSuccessText }}>{formatTraceCostMicroUsd(metrics.estimatedCacheSavingsMicroUsd, '—')}</Text>
            </div>
          ) : null}
        </div>
      ) : null}

      {showAdvisory ? (
        <div className={isCritical ? 'acf-cwm-advisory acf-cwm-advisory--critical' : 'acf-cwm-advisory'} data-testid="context-window-advisory" role="status">
          <div className="acf-cwm-advisory-text">
            <WarningOutlined aria-hidden style={{ marginTop: 3, flexShrink: 0 }} />
            <span>{isCritical ? copy.advisoryCritical(metrics.percent) : copy.advisoryWarning(metrics.percent)}</span>
          </div>
          <div className="acf-cwm-advisory-actions">
            {p.canCompact ? (
              <Tooltip title={p.running ? copy.compactDisabledRunningTip : undefined}>
                <Button size="small" type="primary" danger={isCritical} icon={<CompressOutlined aria-hidden />} loading={p.compacting} disabled={p.running || p.compacting} data-testid="context-window-compact-btn" onClick={p.onCompactClick}>
                  {p.compacting ? copy.compactingBtn : copy.compactBtn}
                </Button>
              </Tooltip>
            ) : null}
            {p.onForkClick ? (
              <Button size="small" type="default" icon={<BranchesOutlined aria-hidden />} loading={p.forking} disabled={p.forking} data-testid="context-window-fork-btn" onClick={p.onForkClick}>
                {p.forking ? copy.forkingBtn : copy.forkBtn}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {compactFeedback ? (
        <div className={`acf-cwm-feedback${compactFeedback.tone === 'success' ? ' acf-cwm-feedback--success' : compactFeedback.tone === 'warning' ? ' acf-cwm-feedback--warning' : ''}`} data-testid="context-window-compact-feedback" role="status" aria-live="polite">
          {compactFeedback.tone === 'success' ? <CheckCircleOutlined aria-hidden style={{ marginTop: 2, flexShrink: 0 }} /> : <InfoCircleOutlined aria-hidden style={{ marginTop: 2, flexShrink: 0 }} />}
          <span>{compactFeedback.message}</span>
        </div>
      ) : null}

      {p.onOpenTrace || p.onOpenCompactionPreview ? (
        <>
          <Divider style={{ margin: '2px 0' }} />
          <div className="acf-cwm-footer">
            {p.onOpenCompactionPreview ? (
              <Button type="link" size="small" icon={<CompressOutlined aria-hidden />} data-testid="context-window-open-compaction-preview-btn" onClick={p.onOpenCompactionPreview} style={{ paddingInline: 4, height: 22, fontSize: 12 }}>
                {copy.openCompactionPreview}
              </Button>
            ) : null}
            {p.onOpenTrace ? (
              <Button type="link" size="small" icon={<RadarChartOutlined aria-hidden />} data-testid="context-window-open-trace-btn" onClick={p.onOpenTrace} style={{ paddingInline: 4, height: 22, fontSize: 12 }}>
                {copy.openTrace}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * 工作台上下文窗口实时仪表盘与 400 格结构剖析控件。
 */
export function ContextWindowMeter({
  sessionId,
  detail = null,
  availableModels,
  trace: controlledTrace,
  anatomy = null,
  model = null,
  provider = null,
  employeeId = null,
  contextWindow = null,
  running = false,
  refreshKey,
  onCompact,
  onCompacted,
  onForkSession,
  onOpenTrace,
  onOpenCompactionPreview,
  showStandby = false,
  compact = false,
  placement = 'bottomRight',
  className,
  style,
}: ContextWindowMeterProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const { token } = theme.useToken();
  const reducedMotion = useReducedMotion();

  const activeSessionId = sessionId?.trim() || detail?.sessionId?.trim() || null;
  const activeEmployeeId = employeeId?.trim() || null;
  const isTraceControlled = controlledTrace !== undefined;

  const [fetchedTrace, setFetchedTrace] = useState<SessionLlmTraceResponse | null>(null);
  const [fetchedModels, setFetchedModels] = useState<AvailableModelItem[] | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [forking, setForking] = useState(false);
  const [compactFeedback, setCompactFeedback] = useState<CompactionFeedbackState | null>(null);

  const traceAbortRef = useRef<AbortController | null>(null);
  const traceSeqRef = useRef(0);
  const prevRunningRef = useRef(running);

  useEffect(() => {
    setFetchedTrace(null);
    setCompactFeedback(null);
    setCompacting(false);
    setForking(false);
    setPopoverOpen(false);
  }, [activeSessionId]);

  const loadTrace = useCallback(async (targetSessionId: string, showSpinner = false) => {
    traceAbortRef.current?.abort();
    const controller = new AbortController();
    traceAbortRef.current = controller;
    const seq = ++traceSeqRef.current;
    if (showSpinner) setRefreshing(true);
    try {
      const res = await client.get<SessionLlmTraceResponse>(`/agent/sessions/${encodeURIComponent(targetSessionId)}/llm-trace`, {
        signal: controller.signal,
        skipGlobalToast: true,
        skipRetry: true,
      });
      if (!controller.signal.aborted && seq === traceSeqRef.current) setFetchedTrace(res);
    } catch {
      // Fail-open：静默降级，不弹 toast
    } finally {
      if (showSpinner && seq === traceSeqRef.current) setRefreshing(false);
    }
  }, []);

  const autoRefreshAnchor = `${detail?.stepCount ?? detail?.steps?.length ?? 0}:${detail?.status ?? ''}:${refreshKey ?? ''}`;

  useEffect(() => {
    if (!activeSessionId || isTraceControlled) {
      traceAbortRef.current?.abort();
      return undefined;
    }
    void loadTrace(activeSessionId, false);
    return () => traceAbortRef.current?.abort();
  }, [activeSessionId, isTraceControlled, autoRefreshAnchor, loadTrace]);

  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = running;
    if (wasRunning && !running && activeSessionId && !isTraceControlled) void loadTrace(activeSessionId, false);
  }, [running, activeSessionId, isTraceControlled, loadTrace]);

  const effectiveTrace = isTraceControlled ? controlledTrace ?? null : fetchedTrace;
  const effectiveCatalog = availableModels ?? fetchedModels;
  const shouldFetchCatalog =
    Boolean(activeSessionId) &&
    availableModels === undefined &&
    finitePos(anatomy?.limit) === null &&
    finitePos(contextWindow) === null &&
    finitePos(detail?.usage?.window) === null;

  useEffect(() => {
    if (!shouldFetchCatalog) return undefined;
    const controller = new AbortController();
    client
      .get<AvailableModelsResponse>('/agent/models/available', {
        params: activeEmployeeId ? { employeeId: activeEmployeeId } : undefined,
        signal: controller.signal,
        skipGlobalToast: true,
        skipRetry: true,
      })
      .then((res) => {
        if (!controller.signal.aborted && Array.isArray(res?.models)) setFetchedModels(res.models);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [shouldFetchCatalog, activeEmployeeId]);

  const metrics = useMemo(
    () =>
      computeMeterMetrics({
        detail,
        trace: effectiveTrace,
        anatomy,
        catalog: effectiveCatalog,
        propProvider: provider,
        propModel: model,
        propContextWindow: contextWindow,
      }),
    [detail, effectiveTrace, anatomy, effectiveCatalog, provider, model, contextWindow],
  );

  const handleManualRefresh = useCallback(() => {
    if (!activeSessionId || isTraceControlled || refreshing) return;
    void loadTrace(activeSessionId, true);
  }, [activeSessionId, isTraceControlled, refreshing, loadTrace]);

  const handleCompactClick = useCallback(async () => {
    if (compacting || running) return;
    setCompacting(true);
    setCompactFeedback(null);
    try {
      if (onCompact) {
        await onCompact();
        setCompactFeedback({ tone: 'success', message: copy.compactDoneGeneric });
        if (activeSessionId && !isTraceControlled) void loadTrace(activeSessionId, false);
      } else if (activeSessionId) {
        const result = await client.post<ContextCompactionResult>(
          `/agent/sessions/${encodeURIComponent(activeSessionId)}/compactions/run`,
          { thresholdRatio: MANUAL_COMPACTION_THRESHOLD_RATIO, ...(metrics.activeModel ? { model: metrics.activeModel } : {}) },
          { skipGlobalToast: true, skipRetry: true },
        );
        if (result.status === 'compacted' && !result.skipped) {
          const before = result.compaction?.tokenBefore ?? result.plan?.tokenBefore ?? 0;
          const after = result.compaction?.tokenAfter ?? result.plan?.tokenAfter ?? 0;
          const saved = Math.max(0, before - after);
          setCompactFeedback({
            tone: 'success',
            message: before > 0 ? copy.compactSuccess(formatCompactTokens(before), formatCompactTokens(after), groupDigits(saved)) : copy.compactDoneGeneric,
          });
          onCompacted?.(result);
          if (!isTraceControlled) void loadTrace(activeSessionId, false);
        } else {
          const skipMsg =
            result.reason === 'below-threshold'
              ? copy.compactSkippedThreshold
              : result.reason === 'no-safe-cut'
                ? copy.compactSkippedNoCut
                : result.reason === 'in-flight'
                  ? copy.compactSkippedInFlight
                  : copy.compactSkippedGeneric;
          setCompactFeedback({ tone: 'info', message: skipMsg });
        }
      }
    } catch {
      setCompactFeedback({ tone: 'warning', message: copy.compactFailed });
    } finally {
      setCompacting(false);
    }
  }, [compacting, running, onCompact, activeSessionId, isTraceControlled, loadTrace, metrics.activeModel, onCompacted, copy]);

  const handleForkClick = useCallback(async () => {
    if (!onForkSession || forking) return;
    setForking(true);
    try {
      await onForkSession();
      setPopoverOpen(false);
    } catch {
      // 静默捕获未处理异常
    } finally {
      setForking(false);
    }
  }, [onForkSession, forking]);

  if (!activeSessionId) return null;

  if (!metrics.hasData) {
    if (!showStandby) return null;
    return (
      <Tooltip title={copy.standbyTip}>
        <span className={className ? `acf-cwm-standby ${className}` : 'acf-cwm-standby'} data-testid="context-window-meter-standby" style={{ height: compact ? 22 : 24, ...style }}>
          <span aria-hidden="true" className="acf-cwm-standby-dot" />
          <span>{copy.standbyLabel}</span>
        </span>
      </Tooltip>
    );
  }

  const palette = resolveSeverityPalette(metrics.severity, token, copy);

  return (
    <Popover
      content={
        <MeterPopoverBody
          metrics={metrics}
          palette={palette}
          copy={copy}
          isEn={isEn}
          isTraceControlled={isTraceControlled}
          refreshing={refreshing}
          running={running}
          compacting={compacting}
          forking={forking}
          canCompact={Boolean(onCompact) || Boolean(activeSessionId)}
          reducedMotion={reducedMotion}
          compactFeedback={compactFeedback}
          anatomy={anatomy}
          detail={detail}
          trace={effectiveTrace}
          onRefresh={handleManualRefresh}
          onCompactClick={() => void handleCompactClick()}
          onForkClick={onForkSession ? () => void handleForkClick() : undefined}
          onOpenTrace={onOpenTrace ? () => { setPopoverOpen(false); onOpenTrace(); } : undefined}
          onOpenCompactionPreview={onOpenCompactionPreview ? () => { setPopoverOpen(false); onOpenCompactionPreview(); } : undefined}
        />
      }
      trigger={['hover', 'click']}
      placement={placement}
      open={popoverOpen}
      onOpenChange={setPopoverOpen}
    >
      <MeterTriggerPill
        metrics={metrics}
        palette={palette}
        copy={copy}
        isEn={isEn}
        compact={compact}
        reducedMotion={reducedMotion}
        className={className}
        style={style}
      />
    </Popover>
  );
}

export default ContextWindowMeter;
