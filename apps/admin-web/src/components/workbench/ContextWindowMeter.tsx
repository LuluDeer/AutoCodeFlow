import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  Button,
  Divider,
  Popover,
  Space,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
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
import type {
  AvailableModelItem,
  AvailableModelsResponse,
} from '../../api/sessionModelPref';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';
import { groupDigits } from '../../utils/number-format';
import { prefersReducedMotion } from '../../utils/scroll-reduced';

const { Text } = Typography;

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
  /** 当前工作台会话 ID；缺省时尝试从 detail.sessionId 兜底，均为空时返回 null。 */
  sessionId?: string | null;
  /** 可选：工作台会话详情快照（提供即时 usage 与步骤刷新锚）。 */
  detail?: WorkbenchSessionDetail | null;
  /** 可选：宿主预加载的可用模型清单，用于查询活跃模型的 capabilities.contextWindow。 */
  availableModels?: readonly AvailableModelItem[] | null;
  /** 可选：宿主预加载的 LLM Trace；传入后直接使用，跳过组件内部自动请求。 */
  trace?: SessionLlmTraceResponse | null;
  /** 可选：当前会话活跃模型名（如 `claude-sonnet-4-5` 或 `openai/gpt-4o`）。 */
  model?: string | null;
  /** 可选：当前会话活跃 Provider 标识。 */
  provider?: string | null;
  /** 可选：数字员工 ID，仅在未传 availableModels 且需按需拉取模型目录时透传。 */
  employeeId?: string | null;
  /** 可选：显式覆写模型上下文窗口上限（token 数）。 */
  contextWindow?: number | null;
  /** 可选：会话是否正在运行中（运行中禁用一键压缩以防竞态）。 */
  running?: boolean;
  /** 可选：外部刷新触发键（变更时静默重拉 trace）。 */
  refreshKey?: number | string;
  /**
   * 可选：点击「压缩上下文」时的自定义处理回调。
   * 缺省时直接调用后端 `POST /api/agent/sessions/:id/compactions/run`。
   */
  onCompact?: () => void | Promise<void>;
  /** 可选：内置后端压缩完成后的通知回调（供宿主刷新会话详情）。 */
  onCompacted?: (result: ContextCompactionResult) => void;
  /** 可选：高占用建议条点击「开启新分支继续」时的回调。 */
  onForkSession?: () => void | Promise<void>;
  /** 可选：弹窗底部「查看 LLM Trace」快捷回调。 */
  onOpenTrace?: () => void;
  /** 可选：无 token 数据时是否渲染极简待机胶囊（默认 false，优雅返回 null）。 */
  showStandby?: boolean;
  /** 可选：更紧凑的胶囊形态（默认 false，适配输入区状态栏或窄顶栏）。 */
  compact?: boolean;
  /** 可选：Popover 弹出方向（默认 'bottomRight' 适配顶栏，底栏建议传 'topRight'）。 */
  placement?: TooltipPlacement;
  className?: string;
  style?: CSSProperties;
}

interface MeterCopy {
  popoverTitle: string;
  modelRowLabel: string;
  windowLabel: string;
  unknownModel: string;
  estimatedBadge: string;
  estimatedWindowTip: string;
  severityNormal: string;
  severityWarning: string;
  severityCritical: string;
  breakdownInput: string;
  breakdownCached: string;
  breakdownOutput: string;
  breakdownRemaining: string;
  breakdownReasoning: string;
  cumulativeCaption: (calls: number, tokensText: string) => string;
  costSectionTitle: string;
  estimatedCostLabel: string;
  unpriced: string;
  cacheHitBadge: (pct: number) => string;
  cacheSavingsLabel: string;
  cacheHitLabel: string;
  advisoryWarning: (pct: number) => string;
  advisoryCritical: (pct: number) => string;
  compactBtn: string;
  compactingBtn: string;
  compactDisabledRunningTip: string;
  forkBtn: string;
  forkingBtn: string;
  compactSuccess: (beforeText: string, afterText: string, savedText: string) => string;
  compactDoneGeneric: string;
  compactSkippedThreshold: string;
  compactSkippedNoCut: string;
  compactSkippedInFlight: string;
  compactSkippedGeneric: string;
  compactFailed: string;
  openTrace: string;
  refreshTip: string;
  standbyLabel: string;
  standbyTip: string;
  triggerAria: (used: string, limit: string, pct: number, cacheNote: string) => string;
  progressAria: string;
}

const ZH_COPY: MeterCopy = {
  popoverTitle: '上下文窗口用量',
  modelRowLabel: '当前模型：',
  windowLabel: '窗口上限',
  unknownModel: '默认模型路由',
  estimatedBadge: '估算',
  estimatedWindowTip:
    '当前模型未上报精确上下文上限，暂按保守默认值 128k tokens 估算占用比例',
  severityNormal: '充裕',
  severityWarning: '偏高',
  severityCritical: '临界',
  breakdownInput: '新增输入',
  breakdownCached: '缓存命中',
  breakdownOutput: '模型输出',
  breakdownRemaining: '预计剩余',
  breakdownReasoning: '推理思考',
  cumulativeCaption: (calls, tokensText) =>
    `会话累计 ${calls} 次模型调用 · 共计 ${tokensText} tokens`,
  costSectionTitle: '费用与缓存收益',
  estimatedCostLabel: '会话估算费用',
  unpriced: '未计价',
  cacheHitBadge: (pct) => `缓存 ${pct}%`,
  cacheSavingsLabel: '缓存约省',
  cacheHitLabel: 'Prompt Cache 命中',
  advisoryWarning: (pct) =>
    `上下文占用已达 ${pct}%，建议压缩早期对话或开启新分支，防止长对话撞墙。`,
  advisoryCritical: (pct) =>
    `上下文已逼近窗口上限（${pct}%），继续对话可能触发截断或质量下降，建议立即压缩或开启新分支。`,
  compactBtn: '压缩上下文',
  compactingBtn: '压缩中…',
  compactDisabledRunningTip: '等待当前轮次执行完成后再压缩上下文',
  forkBtn: '开启新分支继续',
  forkingBtn: '创建中…',
  compactSuccess: (beforeText, afterText, savedText) =>
    `已完成上下文压缩：${beforeText} → ${afterText}（释放约 ${savedText} tokens）`,
  compactDoneGeneric: '已完成上下文压缩',
  compactSkippedThreshold: '当前历史长度低于服务端压缩阈值，暂无需压缩。',
  compactSkippedNoCut: '当前可折叠轮次较少，暂无法安全切分压缩窗口。',
  compactSkippedInFlight: '当前会话已有压缩任务正在执行，请稍候。',
  compactSkippedGeneric: '服务端判定当前暂无需压缩。',
  compactFailed: '上下文压缩未能完成，请稍后重试或选择开启新分支。',
  openTrace: '查看 LLM Trace',
  refreshTip: '刷新上下文读数',
  standbyLabel: '上下文待机',
  standbyTip: '尚无本会话的 Token 消耗记录',
  triggerAria: (used, limit, pct, cacheNote) =>
    `上下文窗口已用 ${used} / ${limit}（${pct}%）${cacheNote}`,
  progressAria: '上下文窗口占用分布',
};

const EN_COPY: MeterCopy = {
  popoverTitle: 'Context Window Usage',
  modelRowLabel: 'Model: ',
  windowLabel: 'Window limit',
  unknownModel: 'Default model route',
  estimatedBadge: 'est.',
  estimatedWindowTip:
    'Exact context window is not reported for this model; estimated conservatively using 128k tokens.',
  severityNormal: 'Healthy',
  severityWarning: 'Elevated',
  severityCritical: 'Critical',
  breakdownInput: 'Fresh input',
  breakdownCached: 'Prompt cache',
  breakdownOutput: 'Output',
  breakdownRemaining: 'Est. remaining',
  breakdownReasoning: 'Reasoning',
  cumulativeCaption: (calls, tokensText) =>
    `${calls} LLM ${calls === 1 ? 'call' : 'calls'} total · ${tokensText} lifetime tokens`,
  costSectionTitle: 'Cost & Cache Savings',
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
  refreshTip: 'Refresh context metrics',
  standbyLabel: 'Context ready',
  standbyTip: 'No token usage recorded for this session yet',
  triggerAria: (used, limit, pct, cacheNote) =>
    `Context window ${used} / ${limit} (${pct}%)${cacheNote}`,
  progressAria: 'Context window token breakdown',
};

interface KnownModelWindowRule {
  pattern: RegExp;
  contextWindow: number;
}

/**
 * 常见主流模型的名义上下文窗口表（按特异性从高到低匹配）。
 * 仅在未收到显式 window、且模型目录未提供 `capabilities.contextWindow` 时兜底推导。
 */
const KNOWN_MODEL_CONTEXT_WINDOWS: readonly KnownModelWindowRule[] = [
  { pattern: /gemini[-_.\s]?1\.5[-_.\s]?pro/i, contextWindow: 2_000_000 },
  { pattern: /gemini[-_.\s]?(2\.5|2\.0|1\.5)/i, contextWindow: 1_000_000 },
  { pattern: /gpt[-_.\s]?4\.1/i, contextWindow: 1_047_576 },
  { pattern: /gpt[-_.\s]?5/i, contextWindow: 400_000 },
  { pattern: /llama[-_.\s]?4/i, contextWindow: 1_000_000 },
  { pattern: /minimax[-_.\s]?(m1|text[-_.\s]?01)/i, contextWindow: 1_000_000 },
  { pattern: /qwen[-_.\s]?long|glm[-_.\s]?4[-_.\s]?long/i, contextWindow: 1_000_000 },
  { pattern: /doubao[-_.\s]?.*256k/i, contextWindow: 256_000 },
  { pattern: /grok[-_.\s]?4/i, contextWindow: 256_000 },
  { pattern: /claude[-_.\s]?(opus|sonnet|haiku)?[-_.\s]?(4(\.\d)?|3(\.\d)?)/i, contextWindow: 200_000 },
  { pattern: /(?:^|[/:-])(o1|o3|o4)(?:[-_.\s]|$)/i, contextWindow: 200_000 },
  { pattern: /gpt[-_.\s]?4o|gpt[-_.\s]?4[-_.\s]?turbo/i, contextWindow: 128_000 },
  { pattern: /deepseek[-_.\s]?(r1|v3|chat|reasoner)/i, contextWindow: 128_000 },
  { pattern: /qwen[-_.\s]?(3|2\.5|max|plus|turbo|vl)|qwq/i, contextWindow: 128_000 },
  { pattern: /glm[-_.\s]?4|kimi[-_.\s]?k2|moonshot[-_.\s]?v1[-_.\s]?128k/i, contextWindow: 128_000 },
  { pattern: /doubao[-_.\s]?(1\.5|pro[-_.\s]?128k)/i, contextWindow: 128_000 },
  { pattern: /llama[-_.\s]?3\.[123]|mistral[-_.\s]?large|codestral|pixtral|grok[-_.\s]?[23]/i, contextWindow: 128_000 },
  { pattern: /gpt[-_.\s]?4[-_.\s]?32k|moonshot[-_.\s]?v1[-_.\s]?32k|doubao[-_.\s]?.*32k|mistral[-_.\s]?small/i, contextWindow: 32_768 },
  { pattern: /gpt[-_.\s]?3\.5/i, contextWindow: 16_385 },
  { pattern: /moonshot[-_.\s]?v1[-_.\s]?8k|llama[-_.\s]?3(?:\b|$)|gpt[-_.\s]?4(?:\b|$)/i, contextWindow: 8_192 },
];

interface ResolvedWindowLimit {
  tokens: number;
  source: WindowLimitSource;
  estimated: boolean;
}

interface ComputedMeterMetrics {
  hasData: boolean;
  usedTokens: number;
  uncachedInputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  remainingTokens: number;
  windowLimit: ResolvedWindowLimit;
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

function finitePositive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function formatCompactTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) {
    const m = safe / 1_000_000;
    const rounded = m >= 10 || Number.isInteger(m) ? m.toFixed(0) : m.toFixed(1);
    return `${rounded.replace(/\.0$/, '')}M`;
  }
  if (safe >= 1_000) {
    const k = safe / 1_000;
    const rounded = k >= 100 ? Math.round(k).toString() : k.toFixed(1).replace(/\.0$/, '');
    return `${rounded}k`;
  }
  return String(safe);
}

function formatWindowTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) {
    const m = safe / 1_000_000;
    if (Math.abs(m - Math.round(m)) < 0.06) {
      return `${Math.round(m)}M`;
    }
    return `${m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (safe >= 1_000) {
    return `${Math.round(safe / 1_000)}k`;
  }
  return String(safe);
}

function formatCompactCost(microUsd: number): string {
  const abs = Math.abs(microUsd);
  const sign = microUsd < 0 ? '-' : '';
  if (abs === 0) return '$0.00';
  if (abs < 10_000) {
    return `${sign}${formatTraceCostMicroUsd(abs, '—')}`;
  }
  const usd = abs / 1_000_000;
  if (usd < 1) {
    return `${sign}$${usd.toFixed(3).replace(/0$/, '')}`;
  }
  return `${sign}$${usd.toFixed(2)}`;
}

function splitModelRef(
  rawProvider: string | null | undefined,
  rawModel: string | null | undefined,
): { provider: string | null; model: string | null } {
  const p = rawProvider?.trim() || null;
  const m = rawModel?.trim() || null;
  if (m && !p && m.includes('/')) {
    const slash = m.indexOf('/');
    const parsedProvider = m.slice(0, slash).trim() || null;
    const parsedModel = m.slice(slash + 1).trim() || null;
    return { provider: parsedProvider, model: parsedModel ?? m };
  }
  return { provider: p, model: m };
}

function findCatalogContextWindow(
  models: readonly AvailableModelItem[] | null | undefined,
  provider: string | null,
  model: string | null,
): number | null {
  if (!models || models.length === 0 || !model) return null;
  const targetModel = model.trim().toLowerCase();
  const targetProvider = provider?.trim().toLowerCase() ?? null;

  if (targetProvider) {
    for (const item of models) {
      if (
        item.provider.trim().toLowerCase() === targetProvider &&
        item.model.trim().toLowerCase() === targetModel
      ) {
        const ctx = finitePositive(item.capabilities?.contextWindow);
        if (ctx !== null) return Math.floor(ctx);
      }
    }
  }

  for (const item of models) {
    const itemModel = item.model.trim().toLowerCase();
    const itemSuffix = itemModel.includes('/')
      ? itemModel.slice(itemModel.indexOf('/') + 1)
      : itemModel;
    if (itemModel === targetModel || itemSuffix === targetModel) {
      const ctx = finitePositive(item.capabilities?.contextWindow);
      if (ctx !== null) return Math.floor(ctx);
    }
  }

  return null;
}

function inferKnownModelWindow(model: string | null): number | null {
  if (!model) return null;
  const normalized = model.trim();
  if (!normalized) return null;
  for (const rule of KNOWN_MODEL_CONTEXT_WINDOWS) {
    if (rule.pattern.test(normalized)) {
      return rule.contextWindow;
    }
  }
  return null;
}

function resolveWindowLimit(
  explicitWindow: number | null | undefined,
  detailWindow: number | null | undefined,
  catalog: readonly AvailableModelItem[] | null | undefined,
  provider: string | null,
  model: string | null,
): ResolvedWindowLimit {
  const fromProp = finitePositive(explicitWindow);
  if (fromProp !== null) {
    return { tokens: Math.floor(fromProp), source: 'prop', estimated: false };
  }
  const fromDetail = finitePositive(detailWindow);
  if (fromDetail !== null) {
    return { tokens: Math.floor(fromDetail), source: 'detail', estimated: false };
  }
  const fromCatalog = findCatalogContextWindow(catalog, provider, model);
  if (fromCatalog !== null) {
    return { tokens: fromCatalog, source: 'catalog', estimated: false };
  }
  const fromKnownModel = inferKnownModelWindow(model);
  if (fromKnownModel !== null) {
    return { tokens: fromKnownModel, source: 'known-model', estimated: false };
  }
  return {
    tokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
    source: 'estimated',
    estimated: true,
  };
}

function pickLatestTokenCall(
  calls: readonly LlmTraceCallItem[] | undefined,
): LlmTraceCallItem | null {
  if (!calls || calls.length === 0) return null;
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const c = calls[i];
    if (c.status === 'succeeded' && (c.tokensIn > 0 || c.tokensOut > 0)) {
      return c;
    }
  }
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const c = calls[i];
    if (c.tokensIn > 0 || c.tokensOut > 0) {
      return c;
    }
  }
  return null;
}

function inferCacheDiscountProfile(model: string | null): {
  discount: number;
  outToInRatio: number;
} {
  const m = (model ?? '').toLowerCase();
  if (/claude/i.test(m)) return { discount: 0.9, outToInRatio: 5 };
  if (/deepseek/i.test(m)) return { discount: 0.9, outToInRatio: 4 };
  if (/gemini/i.test(m)) return { discount: 0.75, outToInRatio: 4 };
  if (/qwen/i.test(m)) return { discount: 0.8, outToInRatio: 3 };
  return { discount: 0.5, outToInRatio: 4 };
}

function estimateCacheSavingsMicroUsd(
  totalCostMicroUsd: number | null,
  totalTokensIn: number,
  totalTokensOut: number,
  totalCachedTokens: number,
  model: string | null,
): number | null {
  if (
    totalCostMicroUsd === null ||
    totalCostMicroUsd <= 0 ||
    totalCachedTokens <= 0 ||
    totalTokensIn <= 0
  ) {
    return null;
  }
  const clampedCached = Math.min(totalTokensIn, totalCachedTokens);
  const { discount, outToInRatio } = inferCacheDiscountProfile(model);
  const paidUnits =
    totalTokensIn - discount * clampedCached + outToInRatio * Math.max(0, totalTokensOut);
  if (paidUnits <= 0) return null;
  const savedUnits = discount * clampedCached;
  const savings = Math.round(totalCostMicroUsd * (savedUnits / paidUnits));
  return savings > 0 ? savings : null;
}

function resolveSeverity(ratio: number): UsageSeverity {
  if (ratio > CRITICAL_THRESHOLD_RATIO) return 'critical';
  if (ratio >= WARNING_THRESHOLD_RATIO) return 'warning';
  return 'normal';
}

function computeMeterMetrics(args: {
  detail: WorkbenchSessionDetail | null | undefined;
  trace: SessionLlmTraceResponse | null;
  catalog: readonly AvailableModelItem[] | null | undefined;
  propProvider: string | null | undefined;
  propModel: string | null | undefined;
  propContextWindow: number | null | undefined;
}): ComputedMeterMetrics {
  const { detail, trace, catalog, propProvider, propModel, propContextWindow } = args;
  const latestCall = pickLatestTokenCall(trace?.calls);
  const lastAnyCall =
    trace?.calls && trace.calls.length > 0
      ? trace.calls[trace.calls.length - 1]
      : null;

  const modelFromProps = splitModelRef(propProvider, propModel);
  const modelFromTrace = splitModelRef(
    latestCall?.providerId ?? lastAnyCall?.providerId,
    latestCall?.model ?? lastAnyCall?.model,
  );
  const activeProvider = modelFromProps.provider ?? modelFromTrace.provider;
  const activeModel = modelFromProps.model ?? modelFromTrace.model;

  const windowLimit = resolveWindowLimit(
    propContextWindow,
    detail?.usage?.window,
    catalog,
    activeProvider,
    activeModel,
  );

  const detailUsage = detail?.usage ?? null;
  const reasoningTokens = finiteNonNegative(detailUsage?.reasoning) ?? 0;

  let inputTotal = 0;
  let cachedTokens = 0;
  let outputTokens = 0;
  let usedTokens = 0;
  let hasData = false;

  if (latestCall) {
    inputTotal = finiteNonNegative(latestCall.tokensIn) ?? 0;
    cachedTokens = Math.min(
      inputTotal,
      finiteNonNegative(latestCall.cachedTokens) ?? 0,
    );
    outputTokens = finiteNonNegative(latestCall.tokensOut) ?? 0;
    usedTokens = inputTotal + outputTokens;
    hasData = usedTokens > 0;
  } else if (
    trace?.summary &&
    ((finiteNonNegative(trace.summary.totalTokensIn) ?? 0) > 0 ||
      (finiteNonNegative(trace.summary.totalTokensOut) ?? 0) > 0)
  ) {
    inputTotal = finiteNonNegative(trace.summary.totalTokensIn) ?? 0;
    cachedTokens = Math.min(
      inputTotal,
      finiteNonNegative(trace.summary.totalCachedTokens) ?? 0,
    );
    outputTokens = finiteNonNegative(trace.summary.totalTokensOut) ?? 0;
    usedTokens = inputTotal + outputTokens;
    hasData = usedTokens > 0;
  } else if (detailUsage) {
    const rawTotal = finiteNonNegative(detailUsage.total);
    const rawInput = finiteNonNegative(detailUsage.input);
    const rawOutput = finiteNonNegative(detailUsage.output);
    const rawCache = finiteNonNegative(detailUsage.cache);
    if (
      (rawTotal ?? 0) > 0 ||
      (rawInput ?? 0) > 0 ||
      (rawOutput ?? 0) > 0
    ) {
      inputTotal = rawInput ?? rawTotal ?? 0;
      cachedTokens = Math.min(inputTotal, rawCache ?? 0);
      outputTokens = rawOutput ?? 0;
      usedTokens =
        rawTotal !== null && rawTotal > inputTotal + outputTokens
          ? rawTotal
          : inputTotal + outputTokens;
      hasData = usedTokens > 0;
    }
  }

  const uncachedInputTokens = Math.max(0, inputTotal - cachedTokens);
  const remainingTokens = Math.max(0, windowLimit.tokens - usedTokens);
  const rawRatio = windowLimit.tokens > 0 ? usedTokens / windowLimit.tokens : 0;
  const clampedRatio = Math.max(0, Math.min(1, rawRatio));
  const percent = Math.round(rawRatio * 100);
  const severity = resolveSeverity(rawRatio);

  const summary = trace?.summary ?? null;
  let cacheHitRate: number | null = null;
  if (
    summary &&
    typeof summary.overallCacheHitRate === 'number' &&
    Number.isFinite(summary.overallCacheHitRate) &&
    summary.overallCacheHitRate > 0
  ) {
    cacheHitRate = Math.min(1, summary.overallCacheHitRate);
  } else if (
    latestCall &&
    typeof latestCall.cacheHitRate === 'number' &&
    Number.isFinite(latestCall.cacheHitRate) &&
    latestCall.cacheHitRate > 0
  ) {
    cacheHitRate = Math.min(1, latestCall.cacheHitRate);
  } else if (summary && summary.totalTokensIn > 0 && summary.totalCachedTokens > 0) {
    cacheHitRate = Math.min(1, summary.totalCachedTokens / summary.totalTokensIn);
  } else if (inputTotal > 0 && cachedTokens > 0) {
    cacheHitRate = Math.min(1, cachedTokens / inputTotal);
  }

  const totalCostMicroUsd =
    summary &&
    typeof summary.totalCostMicroUsd === 'number' &&
    Number.isFinite(summary.totalCostMicroUsd)
      ? summary.totalCostMicroUsd
      : latestCall &&
          typeof latestCall.estimatedCostMicroUsd === 'number' &&
          Number.isFinite(latestCall.estimatedCostMicroUsd)
        ? latestCall.estimatedCostMicroUsd
        : null;

  const cumulativeIn = summary ? finiteNonNegative(summary.totalTokensIn) ?? 0 : inputTotal;
  const cumulativeOut = summary ? finiteNonNegative(summary.totalTokensOut) ?? 0 : outputTokens;
  const cumulativeCached = summary
    ? finiteNonNegative(summary.totalCachedTokens) ?? 0
    : cachedTokens;
  const totalCalls = summary ? finiteNonNegative(summary.totalCalls) ?? 0 : 0;
  const lifetimeTokens = cumulativeIn + cumulativeOut;

  const estimatedCacheSavingsMicroUsd = estimateCacheSavingsMicroUsd(
    totalCostMicroUsd,
    cumulativeIn,
    cumulativeOut,
    cumulativeCached,
    activeModel,
  );

  return {
    hasData,
    usedTokens,
    uncachedInputTokens,
    cachedTokens,
    outputTokens,
    reasoningTokens,
    remainingTokens,
    windowLimit,
    rawRatio,
    clampedRatio,
    percent,
    severity,
    activeProvider,
    activeModel,
    cacheHitRate,
    totalCostMicroUsd,
    estimatedCacheSavingsMicroUsd,
    totalCalls,
    lifetimeTokens,
  };
}

/**
 * 静默拉取会话 LLM Trace（同 `sessionDiagnosticsApi.getLlmTrace` 端点），
 * 显式携带 `skipGlobalToast` + `skipRetry` 确保背景仪表盘零噪音、失败不弹 toast。
 */
function fetchSessionLlmTraceSilent(
  sessionId: string,
  signal: AbortSignal,
): Promise<SessionLlmTraceResponse> {
  return client.get<SessionLlmTraceResponse>(
    `/agent/sessions/${encodeURIComponent(sessionId)}/llm-trace`,
    {
      signal,
      skipGlobalToast: true,
      skipRetry: true,
    },
  );
}

function fetchAvailableModelsSilent(
  employeeId: string | null,
  signal: AbortSignal,
): Promise<AvailableModelsResponse> {
  return client.get<AvailableModelsResponse>('/agent/models/available', {
    params: employeeId ? { employeeId } : undefined,
    signal,
    skipGlobalToast: true,
    skipRetry: true,
  });
}

function triggerBackendCompaction(
  sessionId: string,
  activeModel: string | null,
): Promise<ContextCompactionResult> {
  return client.post<ContextCompactionResult>(
    `/agent/sessions/${encodeURIComponent(sessionId)}/compactions/run`,
    {
      thresholdRatio: MANUAL_COMPACTION_THRESHOLD_RATIO,
      ...(activeModel ? { model: activeModel } : {}),
    },
    {
      skipGlobalToast: true,
      skipRetry: true,
    },
  );
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const handler = (event: MediaQueryListEvent) => setReduced(event.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handler);
      return () => mq.removeEventListener('change', handler);
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(handler);
      return () => mq.removeListener(handler);
    }
    return undefined;
  }, []);

  return reduced;
}

/**
 * 工作台上下文窗口实时仪表盘与智能压缩建议控件。
 *
 * - 紧凑状态胶囊：SVG 微进度环 + 紧凑 Token 读数 + 轻量 Prompt Cache 命中徽标与估算费用；
 * - 悬停/点击 Popover：分项进度条拆解（新增输入 / 缓存命中 / 输出 / 预计剩余）+
 *   模型窗口上限 + 会话累计费用与缓存节省估算 + 高占用（≥75%）一键压缩/新开分支建议条；
 * - Fail-open 零噪音：无会话或无 Token 数据时默认返回 null，接口失败静默降级绝不弹 toast。
 */
export function ContextWindowMeter({
  sessionId,
  detail = null,
  availableModels,
  trace: controlledTrace,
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

  // 切换会话时立即清理上一会话的残留读数与提示，防止跨会话串数据
  useEffect(() => {
    setFetchedTrace(null);
    setCompactFeedback(null);
    setCompacting(false);
    setForking(false);
    setPopoverOpen(false);
  }, [activeSessionId]);

  const loadTrace = useCallback(
    async (targetSessionId: string, showSpinner = false) => {
      traceAbortRef.current?.abort();
      const controller = new AbortController();
      traceAbortRef.current = controller;
      const seq = ++traceSeqRef.current;
      if (showSpinner) setRefreshing(true);
      try {
        const res = await fetchSessionLlmTraceSilent(targetSessionId, controller.signal);
        if (controller.signal.aborted || seq !== traceSeqRef.current) return;
        setFetchedTrace(res);
      } catch {
        // Fail-open：静默降级，不弹 toast，不覆写已有可用读数
      } finally {
        if (showSpinner && seq === traceSeqRef.current) {
          setRefreshing(false);
        }
      }
    },
    [],
  );

  const autoRefreshAnchor = `${detail?.stepCount ?? detail?.steps?.length ?? 0}:${detail?.status ?? ''}:${refreshKey ?? ''}`;

  useEffect(() => {
    if (!activeSessionId || isTraceControlled) {
      traceAbortRef.current?.abort();
      return undefined;
    }
    void loadTrace(activeSessionId, false);
    return () => {
      traceAbortRef.current?.abort();
    };
  }, [activeSessionId, isTraceControlled, autoRefreshAnchor, loadTrace]);

  // 运行态从 true → false 时补拉一次最新 trace，捕获刚完成的 token/cost 账单
  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = running;
    if (wasRunning && !running && activeSessionId && !isTraceControlled) {
      void loadTrace(activeSessionId, false);
    }
  }, [running, activeSessionId, isTraceControlled, loadTrace]);

  const effectiveTrace = isTraceControlled ? controlledTrace ?? null : fetchedTrace;
  const effectiveCatalog = availableModels ?? fetchedModels;

  // 仅当宿主未传 availableModels 且未显式声明上下文上限时，按需静默拉取可用模型目录
  const shouldFetchCatalog =
    Boolean(activeSessionId) &&
    availableModels === undefined &&
    finitePositive(contextWindow) === null &&
    finitePositive(detail?.usage?.window) === null;

  useEffect(() => {
    if (!shouldFetchCatalog) return undefined;
    const controller = new AbortController();
    fetchAvailableModelsSilent(activeEmployeeId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && Array.isArray(res?.models)) {
          setFetchedModels(res.models);
        }
      })
      .catch(() => {
        // 静默回落至常用模型表或保守默认值 128k
      });
    return () => controller.abort();
  }, [shouldFetchCatalog, activeEmployeeId]);

  const metrics = useMemo(
    () =>
      computeMeterMetrics({
        detail,
        trace: effectiveTrace,
        catalog: effectiveCatalog,
        propProvider: provider,
        propModel: model,
        propContextWindow: contextWindow,
      }),
    [detail, effectiveTrace, effectiveCatalog, provider, model, contextWindow],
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
        if (activeSessionId && !isTraceControlled) {
          void loadTrace(activeSessionId, false);
        }
      } else if (activeSessionId) {
        const result = await triggerBackendCompaction(
          activeSessionId,
          metrics.activeModel,
        );
        if (result.status === 'compacted' && !result.skipped) {
          const before = result.compaction?.tokenBefore ?? result.plan?.tokenBefore ?? 0;
          const after = result.compaction?.tokenAfter ?? result.plan?.tokenAfter ?? 0;
          const saved = Math.max(0, before - after);
          setCompactFeedback({
            tone: 'success',
            message:
              before > 0
                ? copy.compactSuccess(
                    formatCompactTokens(before),
                    formatCompactTokens(after),
                    groupDigits(saved),
                  )
                : copy.compactDoneGeneric,
          });
          onCompacted?.(result);
          if (!isTraceControlled) {
            void loadTrace(activeSessionId, false);
          }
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
  }, [
    compacting,
    running,
    onCompact,
    activeSessionId,
    isTraceControlled,
    loadTrace,
    metrics.activeModel,
    onCompacted,
    copy,
  ]);

  const handleForkClick = useCallback(async () => {
    if (!onForkSession || forking) return;
    setForking(true);
    try {
      await onForkSession();
      setPopoverOpen(false);
    } catch {
      // 静默捕获未处理异常，避免影响主工作台交互
    } finally {
      setForking(false);
    }
  }, [onForkSession, forking]);

  if (!activeSessionId) {
    return null;
  }

  if (!metrics.hasData) {
    if (!showStandby) return null;
    return (
      <Tooltip title={copy.standbyTip}>
        <span
          className={className}
          data-testid="context-window-meter-standby"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            height: compact ? 22 : 24,
            padding: '0 8px',
            borderRadius: 999,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorFillAlter,
            color: token.colorTextTertiary,
            fontSize: 12,
            lineHeight: 1,
            whiteSpace: 'nowrap',
            fontVariantNumeric: 'tabular-nums',
            ...style,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              border: `1.5px solid ${token.colorBorder}`,
              boxSizing: 'border-box',
              flexShrink: 0,
            }}
          />
          <span>{copy.standbyLabel}</span>
        </span>
      </Tooltip>
    );
  }

  // 根据占比动态映射 AntD 6 主题语义令牌（完美适配亮/暗主题）
  const palette =
    metrics.severity === 'critical'
      ? {
          ring: token.colorError,
          pillBg: token.colorErrorBg,
          pillBorder: token.colorErrorBorder,
          pillText: token.colorErrorText,
          tagColor: 'error' as const,
          label: copy.severityCritical,
        }
      : metrics.severity === 'warning'
        ? {
            ring: token.colorWarning,
            pillBg: token.colorWarningBg,
            pillBorder: token.colorWarningBorder,
            pillText: token.colorWarningText,
            tagColor: 'warning' as const,
            label: copy.severityWarning,
          }
        : {
            ring: token.colorPrimary,
            pillBg: token.colorBgContainer,
            pillBorder: token.colorBorderSecondary,
            pillText: token.colorTextSecondary,
            tagColor: 'processing' as const,
            label: copy.severityNormal,
          };

  const ringRadius = 6.5;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - metrics.clampedRatio);

  const usedShort = formatCompactTokens(metrics.usedTokens);
  const windowShort = formatWindowTokens(metrics.windowLimit.tokens);
  const cachePctInt =
    metrics.cacheHitRate !== null ? Math.round(metrics.cacheHitRate * 100) : null;
  const showCacheBadge = cachePctInt !== null && cachePctInt > 0;
  const showCostChip = metrics.totalCostMicroUsd !== null;
  const showAdvisory = metrics.rawRatio >= HIGH_USAGE_ADVISORY_RATIO;

  // 堆叠条形图各段占比（按 windowLimit.tokens 或实际总占用做归一化，防止溢位破坏布局）
  const barDenominator = Math.max(metrics.windowLimit.tokens, metrics.usedTokens, 1);
  const uncachedInputPct = (metrics.uncachedInputTokens / barDenominator) * 100;
  const cachedInputPct = (metrics.cachedTokens / barDenominator) * 100;
  const outputPct = (metrics.outputTokens / barDenominator) * 100;

  const modelDisplay =
    metrics.activeModel || metrics.activeProvider
      ? formatProviderModelRef(metrics.activeProvider, metrics.activeModel)
      : copy.unknownModel;

  const cacheAriaNote = showCacheBadge
    ? isEn
      ? `, ${copy.cacheHitBadge(cachePctInt)}`
      : `，${copy.cacheHitBadge(cachePctInt)}`
    : '';

  const barTransition = reducedMotion
    ? 'none'
    : 'width 240ms cubic-bezier(0.22, 1, 0.36, 1)';
  const ringTransition = reducedMotion
    ? 'none'
    : 'stroke-dashoffset 260ms cubic-bezier(0.22, 1, 0.36, 1), stroke 200ms ease';

  const advisoryIsCritical = metrics.severity === 'critical';
  const canCompact = Boolean(onCompact) || Boolean(activeSessionId);

  const popoverContent = (
    <div
      data-testid="context-window-meter-popover"
      style={{
        width: 332,
        maxWidth: 'calc(100vw - 32px)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      {/* 标题与状态 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <Space size={6} align="center">
          <Text strong style={{ fontSize: 13 }}>
            {copy.popoverTitle}
          </Text>
          <Tag
            color={palette.tagColor}
            style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}
          >
            {palette.label}
          </Tag>
        </Space>
        <Space size={4} align="center">
          <Text
            strong
            style={{
              fontSize: 13,
              fontVariantNumeric: 'tabular-nums',
              color: palette.ring,
            }}
          >
            {metrics.percent}%
          </Text>
          {!isTraceControlled ? (
            <Tooltip title={copy.refreshTip}>
              <Button
                type="text"
                size="small"
                icon={<ReloadOutlined spin={refreshing} aria-hidden />}
                aria-label={copy.refreshTip}
                data-testid="context-window-refresh-btn"
                onClick={handleManualRefresh}
                style={{ width: 22, height: 22, padding: 0 }}
              />
            </Tooltip>
          ) : null}
        </Space>
      </div>

      {/* 模型与窗口上限元信息 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          fontSize: 12,
          color: token.colorTextSecondary,
        }}
      >
        <span
          style={{
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={modelDisplay}
          data-testid="context-window-model-label"
        >
          {copy.modelRowLabel}
          <Text style={{ fontSize: 12 }}>{modelDisplay}</Text>
        </span>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
            fontVariantNumeric: 'tabular-nums',
          }}
          data-testid="context-window-limit-label"
        >
          <span>{windowShort}</span>
          {metrics.windowLimit.estimated ? (
            <Tooltip title={copy.estimatedWindowTip}>
              <span
                data-testid="context-window-estimated-badge"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 2,
                  padding: '0 5px',
                  borderRadius: 4,
                  fontSize: 11,
                  lineHeight: '16px',
                  background: token.colorFillAlter,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  color: token.colorTextSecondary,
                  cursor: 'help',
                }}
              >
                <InfoCircleOutlined aria-hidden style={{ fontSize: 10 }} />
                {copy.estimatedBadge}
              </span>
            </Tooltip>
          ) : null}
        </span>
      </div>

      {/* 分项堆叠进度条 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div
          role="progressbar"
          aria-label={copy.progressAria}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, Math.max(0, metrics.percent))}
          data-testid="context-window-breakdown-bar"
          style={{
            display: 'flex',
            width: '100%',
            height: 8,
            borderRadius: 999,
            overflow: 'hidden',
            background: token.colorFillSecondary,
          }}
        >
          {uncachedInputPct > 0 ? (
            <div
              data-testid="context-window-seg-input"
              style={{
                width: `${uncachedInputPct}%`,
                background: token.colorPrimary,
                transition: barTransition,
              }}
            />
          ) : null}
          {cachedInputPct > 0 ? (
            <div
              data-testid="context-window-seg-cache"
              style={{
                width: `${cachedInputPct}%`,
                background: token.colorSuccess,
                transition: barTransition,
              }}
            />
          ) : null}
          {outputPct > 0 ? (
            <div
              data-testid="context-window-seg-output"
              style={{
                width: `${outputPct}%`,
                background: token.purple,
                transition: barTransition,
              }}
            />
          ) : null}
        </div>

        {/* 2x2 分项读数明细 */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '4px 12px',
            fontSize: 12,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: token.colorTextSecondary }}>
              <span
                aria-hidden="true"
                style={{ width: 7, height: 7, borderRadius: 2, background: token.colorPrimary, flexShrink: 0 }}
              />
              {copy.breakdownInput}
            </span>
            <Text style={{ fontSize: 12 }}>{groupDigits(metrics.uncachedInputTokens)}</Text>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: token.colorTextSecondary }}>
              <span
                aria-hidden="true"
                style={{ width: 7, height: 7, borderRadius: 2, background: token.colorSuccess, flexShrink: 0 }}
              />
              {copy.breakdownCached}
            </span>
            <Text
              style={{
                fontSize: 12,
                color: metrics.cachedTokens > 0 ? token.colorSuccessText : undefined,
              }}
            >
              {groupDigits(metrics.cachedTokens)}
            </Text>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: token.colorTextSecondary }}>
              <span
                aria-hidden="true"
                style={{ width: 7, height: 7, borderRadius: 2, background: token.purple, flexShrink: 0 }}
              />
              {copy.breakdownOutput}
            </span>
            <Text style={{ fontSize: 12 }}>{groupDigits(metrics.outputTokens)}</Text>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: token.colorTextSecondary }}>
              <span
                aria-hidden="true"
                style={{ width: 7, height: 7, borderRadius: 2, background: token.colorFillSecondary, border: `1px solid ${token.colorBorder}`, flexShrink: 0, boxSizing: 'border-box' }}
              />
              {copy.breakdownRemaining}
            </span>
            <Text style={{ fontSize: 12 }}>{groupDigits(metrics.remainingTokens)}</Text>
          </div>

          {metrics.reasoningTokens > 0 ? (
            <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ color: token.colorTextSecondary }}>{copy.breakdownReasoning}</span>
              <Text style={{ fontSize: 12 }}>{groupDigits(metrics.reasoningTokens)}</Text>
            </div>
          ) : null}
        </div>

        {metrics.totalCalls > 1 && metrics.lifetimeTokens > metrics.usedTokens ? (
          <Text type="secondary" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
            {copy.cumulativeCaption(
              metrics.totalCalls,
              formatCompactTokens(metrics.lifetimeTokens),
            )}
          </Text>
        ) : null}
      </div>

      {/* 费用与 Prompt Cache 节省区块 */}
      {showCostChip || showCacheBadge ? (
        <div
          data-testid="context-window-cost-section"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: '8px 10px',
            borderRadius: token.borderRadiusSM,
            background: token.colorFillAlter,
            border: `1px solid ${token.colorBorderSecondary}`,
            fontSize: 12,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ color: token.colorTextSecondary }}>{copy.estimatedCostLabel}</span>
            <Text strong style={{ fontSize: 12 }} data-testid="context-window-cost-value">
              {formatTraceCostMicroUsd(metrics.totalCostMicroUsd, copy.unpriced)}
            </Text>
          </div>
          {showCacheBadge ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: token.colorTextSecondary }}>{copy.cacheHitLabel}</span>
              <Text style={{ fontSize: 12, color: token.colorSuccessText }}>
                {formatCacheHitPercent(metrics.cacheHitRate)}
              </Text>
            </div>
          ) : null}
          {metrics.estimatedCacheSavingsMicroUsd !== null ? (
            <div
              data-testid="context-window-cache-savings"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
            >
              <span style={{ color: token.colorTextSecondary }}>{copy.cacheSavingsLabel}</span>
              <Text strong style={{ fontSize: 12, color: token.colorSuccessText }}>
                {formatTraceCostMicroUsd(metrics.estimatedCacheSavingsMicroUsd, '—')}
              </Text>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 高占用建议条（占用 >= 75% 时出现） */}
      {showAdvisory ? (
        <div
          data-testid="context-window-advisory"
          role="status"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '8px 10px',
            borderRadius: token.borderRadiusSM,
            background: advisoryIsCritical ? token.colorErrorBg : token.colorWarningBg,
            border: `1px solid ${advisoryIsCritical ? token.colorErrorBorder : token.colorWarningBorder}`,
            color: advisoryIsCritical ? token.colorErrorText : token.colorWarningText,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12, lineHeight: '18px' }}>
            <WarningOutlined aria-hidden style={{ marginTop: 3, flexShrink: 0 }} />
            <span>
              {advisoryIsCritical
                ? copy.advisoryCritical(metrics.percent)
                : copy.advisoryWarning(metrics.percent)}
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {canCompact ? (
              <Tooltip title={running ? copy.compactDisabledRunningTip : undefined}>
                <Button
                  size="small"
                  type="primary"
                  danger={advisoryIsCritical}
                  icon={<CompressOutlined aria-hidden />}
                  loading={compacting}
                  disabled={running || compacting}
                  data-testid="context-window-compact-btn"
                  onClick={() => void handleCompactClick()}
                >
                  {compacting ? copy.compactingBtn : copy.compactBtn}
                </Button>
              </Tooltip>
            ) : null}
            {onForkSession ? (
              <Button
                size="small"
                type="default"
                icon={<BranchesOutlined aria-hidden />}
                loading={forking}
                disabled={forking}
                data-testid="context-window-fork-btn"
                onClick={() => void handleForkClick()}
              >
                {forking ? copy.forkingBtn : copy.forkBtn}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 内置压缩结果反馈条 */}
      {compactFeedback ? (
        <div
          data-testid="context-window-compact-feedback"
          role="status"
          aria-live="polite"
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 6,
            padding: '6px 8px',
            borderRadius: token.borderRadiusSM,
            fontSize: 12,
            lineHeight: '17px',
            background:
              compactFeedback.tone === 'success'
                ? token.colorSuccessBg
                : compactFeedback.tone === 'warning'
                  ? token.colorWarningBg
                  : token.colorFillAlter,
            border: `1px solid ${
              compactFeedback.tone === 'success'
                ? token.colorSuccessBorder
                : compactFeedback.tone === 'warning'
                  ? token.colorWarningBorder
                  : token.colorBorderSecondary
            }`,
            color:
              compactFeedback.tone === 'success'
                ? token.colorSuccessText
                : compactFeedback.tone === 'warning'
                  ? token.colorWarningText
                  : token.colorTextSecondary,
          }}
        >
          {compactFeedback.tone === 'success' ? (
            <CheckCircleOutlined aria-hidden style={{ marginTop: 2, flexShrink: 0 }} />
          ) : (
            <InfoCircleOutlined aria-hidden style={{ marginTop: 2, flexShrink: 0 }} />
          )}
          <span>{compactFeedback.message}</span>
        </div>
      ) : null}

      {/* 可选底部快捷入口 */}
      {onOpenTrace ? (
        <>
          <Divider style={{ margin: '2px 0' }} />
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button
              type="link"
              size="small"
              icon={<RadarChartOutlined aria-hidden />}
              data-testid="context-window-open-trace-btn"
              onClick={() => {
                setPopoverOpen(false);
                onOpenTrace();
              }}
              style={{ paddingInline: 4, height: 22, fontSize: 12 }}
            >
              {copy.openTrace}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );

  return (
    <Popover
      content={popoverContent}
      trigger={['hover', 'click']}
      placement={placement}
      open={popoverOpen}
      onOpenChange={setPopoverOpen}
    >
      <button
        type="button"
        className={className}
        data-testid="context-window-meter"
        data-severity={metrics.severity}
        aria-label={copy.triggerAria(usedShort, windowShort, metrics.percent, cacheAriaNote)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: compact ? 5 : 6,
          height: compact ? 24 : 26,
          padding: compact ? '0 8px' : '0 10px',
          borderRadius: 999,
          border: `1px solid ${palette.pillBorder}`,
          background: palette.pillBg,
          color: palette.pillText,
          fontSize: 12,
          lineHeight: 1,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          fontVariantNumeric: 'tabular-nums',
          transition: reducedMotion
            ? 'none'
            : 'background-color 180ms ease, border-color 180ms ease, color 180ms ease',
          ...style,
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 18 18"
          aria-hidden="true"
          data-testid="context-window-meter-ring"
          style={{ flexShrink: 0, display: 'block' }}
        >
          <circle
            cx="9"
            cy="9"
            r={ringRadius}
            fill="none"
            stroke={token.colorFillSecondary}
            strokeWidth="2.2"
          />
          <circle
            cx="9"
            cy="9"
            r={ringRadius}
            fill="none"
            stroke={palette.ring}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray={ringCircumference}
            strokeDashoffset={ringDashOffset}
            transform="rotate(-90 9 9)"
            data-testid="context-window-meter-ring-progress"
            style={{ transition: ringTransition }}
          />
        </svg>

        <span
          data-testid="context-window-meter-reading"
          style={{
            fontWeight: 500,
            color:
              metrics.severity === 'normal'
                ? token.colorText
                : palette.pillText,
          }}
        >
          {usedShort} / {windowShort}
        </span>

        {!compact ? (
          <span
            data-testid="context-window-meter-percent"
            style={{
              fontSize: 11,
              color:
                metrics.severity === 'normal'
                  ? token.colorTextTertiary
                  : palette.pillText,
            }}
          >
            {metrics.percent}%
          </span>
        ) : null}

        {showCacheBadge ? (
          <span
            data-testid="context-window-meter-cache-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              padding: '1px 6px',
              borderRadius: 999,
              fontSize: 11,
              lineHeight: '15px',
              background: token.colorSuccessBg,
              border: `1px solid ${token.colorSuccessBorder}`,
              color: token.colorSuccessText,
              fontWeight: 500,
            }}
          >
            <ThunderboltOutlined aria-hidden style={{ fontSize: 10 }} />
            <span>{copy.cacheHitBadge(cachePctInt)}</span>
          </span>
        ) : null}

        {showCostChip ? (
          <span
            data-testid="context-window-meter-cost"
            style={{
              fontSize: 11,
              color: token.colorTextTertiary,
              paddingLeft: 2,
              borderLeft: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            {formatCompactCost(metrics.totalCostMicroUsd!)}
          </span>
        ) : null}
      </button>
    </Popover>
  );
}

export default ContextWindowMeter;
