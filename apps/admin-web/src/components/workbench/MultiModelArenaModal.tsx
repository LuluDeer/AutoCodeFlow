import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Collapse,
  Empty,
  Input,
  InputNumber,
  Modal,
  Select,
  Slider,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DollarOutlined,
  ExperimentOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
  SlidersOutlined,
  StopOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  ARENA_MAX_MODELS,
  ARENA_MAX_TOKENS_LIMIT,
  ARENA_MIN_MODELS,
  ARENA_PROMPT_MAX_LENGTH,
  ARENA_SYSTEM_PROMPT_MAX_LENGTH,
  compareModelsInArena,
  isArenaCandidateSucceeded,
  normalizeArenaModelRefs,
  resolveCandidateCompletionTokens,
  resolveCandidateCostMicroUsd,
  resolveCandidateError,
  resolveCandidateLatencyMs,
  resolveCandidateModel,
  resolveCandidatePromptTokens,
  resolveCandidateProvider,
} from '../../api/agentArena';
import {
  formatProviderModelRef,
  formatTraceCostMicroUsd,
  formatTraceLatencyMs,
  formatTraceTps,
} from '../../api/sessionDiagnostics';
import {
  formatContextWindow,
  listAvailableModels,
  SESSION_MODEL_ALIAS_KEYS,
  type AvailableModelsResponse,
  type SessionModelAlias,
} from '../../api/sessionModelPref';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { message } from '../../utils/toast';
import MarkdownView from '../MarkdownView';
import { Skeleton } from '../feedback/Skeleton';
import { useReducedMotion } from '../feedback/useReducedMotion';

const { Text } = Typography;

// ── 后端 FEAT-MULTI-MODEL-ARENA 契约类型（api/agentArena.ts 仅做 export type 重导出）──

export interface ArenaComparePayload {
  prompt: string;
  systemPrompt?: string;
  modelRefs: string[];
  temperature?: number;
  maxTokens?: number;
  sessionId?: string;
}

export type ArenaCandidateStatus =
  | 'ok'
  | 'error'
  | 'succeeded'
  | 'completed'
  | 'failed'
  | 'timeout'
  | 'unavailable'
  | (string & {});

export interface ArenaCandidateResult {
  /** 请求时指定的模型或标准档位别名引用（如 `fast`、`openai/gpt-4o-mini`）。 */
  modelRef: string;
  /** 本次实际解析命中的 Provider ID（与后端 ArenaModelResultDto.resolvedProvider 对齐）。 */
  resolvedProvider?: string | null;
  /** 本次实际解析命中的模型名（与后端 ArenaModelResultDto.resolvedModel 对齐）。 */
  resolvedModel?: string | null;
  /** 兼容别名字段：provider / model。 */
  provider?: string | null;
  model?: string | null;
  /** 单路执行状态（后端为 `ok` | `error`）。 */
  status: ArenaCandidateStatus;
  /** 经脱敏后的模型回复正文（失败时为空串）。 */
  content?: string | null;
  /** 单路失败/超时时的脱敏错误说明（与后端 errorMessage 对齐）。 */
  errorMessage?: string | null;
  /** 兼容别名字段：error。 */
  error?: string | null;
  /** 单路失败分类码（可选）。 */
  errorCode?: string | null;
  /** 端到端总延迟（ms，兼容 durationMs）。 */
  latencyMs?: number | null;
  durationMs?: number | null;
  /** 首 Token 延迟 TTFT（ms）。 */
  ttftMs?: number | null;
  /** 输出吞吐率 TPS（tok/s，可选）。 */
  outputTps?: number | null;
  /** 输入 Token 数（与后端 promptTokens 对齐，兼容 tokensIn）。 */
  promptTokens?: number | null;
  tokensIn?: number | null;
  /** 输出 Token 数（与后端 completionTokens 对齐，兼容 tokensOut）。 */
  completionTokens?: number | null;
  tokensOut?: number | null;
  /** 缓存命中 Token 数（可选）。 */
  cachedTokens?: number | null;
  /** 按只读价目表估算的微美元费用（与后端 estimatedCostMicroUsd 对齐，兼容 costMicroUsd）。 */
  estimatedCostMicroUsd?: number | null;
  costMicroUsd?: number | null;
  /** 上游返回的结束原因（如 `stop` / `length`）。 */
  finishReason?: string | null;
}

export interface ArenaCompareSideEffects {
  toolsDisabled: true;
  sessionMutated: false;
}

export interface ArenaCompareSummary {
  fastestModelRef?: string | null;
  cheapestModelRef?: string | null;
  succeededCount: number;
  failedCount: number;
  totalWallMs: number;
  sideEffects: ArenaCompareSideEffects;
}

export interface ArenaCompareResponse {
  results: ArenaCandidateResult[];
  summary: ArenaCompareSummary;
  sessionId?: string;
  contextMessageCount?: number;
}

export interface MultiModelArenaModalProps {
  open: boolean;
  onClose: () => void;
  /** 当前会话 ID（可选；传入后可开启「附带当前会话上下文」只读背景）。 */
  sessionId?: string | null;
  /** 可选：员工 ID，用于按权限过滤可用模型目录。 */
  employeeId?: string | null;
  /** 可选：打开弹窗时预填的提示词草稿。 */
  initialPrompt?: string;
  /** 点击某一路候选卡片「采纳此回答到输入框 / Adopt」时触发。 */
  onAdoptAnswer?: (content: string, modelRef: string) => void;
}

interface ArenaPreset {
  id: string;
  label: string;
  description: string;
  modelRefs: string[];
}

interface ArenaCopy {
  modalTitle: string;
  safetyBadge: string;
  safetyTooltip: string;
  modelsLabel: string;
  modelsAriaLabel: string;
  modelsPlaceholder: string;
  modelsCountBadge: (count: number, max: number) => string;
  quickPresetsLabel: string;
  presetFastVsReasoning: string;
  presetFastVsReasoningDesc: string;
  presetAllTiers: string;
  presetAllTiersDesc: string;
  presetCrossProvider: string;
  presetCrossProviderDesc: string;
  aliasGroupLabel: string;
  concreteGroupLabel: string;
  aliasNames: Record<SessionModelAlias, string>;
  aliasNotConfigured: string;
  cooldownTag: string;
  unhealthyTag: string;
  maxModelsToast: (max: number) => string;
  promptLabel: string;
  promptPlaceholder: string;
  shortcutHint: string;
  advancedTitle: string;
  temperatureLabel: string;
  temperatureDefault: string;
  temperatureReset: string;
  maxTokensLabel: string;
  maxTokensPlaceholder: string;
  systemPromptLabel: string;
  systemPromptPlaceholder: string;
  includeSessionLabel: string;
  includeSessionHint: string;
  includeSessionDisabledTip: string;
  includeSessionChip: string;
  systemPromptChip: string;
  runButton: string;
  runningButton: string;
  cancelButton: string;
  clearButton: string;
  retryButton: string;
  promptRequiredError: string;
  modelsRangeError: (min: number, max: number) => string;
  temperatureRangeError: string;
  maxTokensRangeError: (max: number) => string;
  requestFailedTitle: string;
  requestFailedFallback: string;
  summarySucceeded: (ok: number, total: number) => string;
  summaryFailed: (n: number) => string;
  summaryWallTime: (formatted: string) => string;
  summaryContextMessages: (count: number) => string;
  guardToolsDisabled: string;
  guardSessionUntouched: string;
  runningCardStatus: string;
  runningLiveAnnounce: (count: number) => string;
  fastestBadge: string;
  cheapestBadge: string;
  truncatedBadge: string;
  truncatedTooltip: string;
  statusFailed: string;
  statusTimeout: string;
  statusUnavailable: string;
  metricLatency: string;
  metricTtft: string;
  metricTokens: string;
  metricCost: string;
  tokensBreakdownTip: (tokensIn: number, tokensOut: number, cached: number | null) => string;
  tpsTip: (formatted: string) => string;
  unpriced: string;
  emptyContent: string;
  candidateFailedTitle: string;
  candidateTimeoutTitle: string;
  candidateUnavailableTitle: string;
  candidateUnknownError: string;
  copyButton: string;
  copiedButton: string;
  copiedToast: string;
  copyFailedToast: string;
  adoptButton: string;
  adoptedButton: string;
  adoptUnavailableTip: string;
  adoptedToast: (modelRef: string) => string;
  idleTitle: string;
  idleDesc: string;
}

function getArenaCopy(isEn: boolean): ArenaCopy {
  if (isEn) {
    return {
      modalTitle: 'Multi-Model Parallel Arena',
      safetyBadge: 'Zero-Side-Effect Isolation · Tools Disabled · Session Untouched',
      safetyTooltip:
        'Runs all selected models in parallel with tools=[] and never writes messages, approvals, or mutations to the active session.',
      modelsLabel: 'Models / Aliases (2–4)',
      modelsAriaLabel: 'Select 2 to 4 models or aliases to compare',
      modelsPlaceholder: 'Pick 2–4 models/aliases, or type provider/model and press Enter',
      modelsCountBadge: (count, max) => `${count} / ${max}`,
      quickPresetsLabel: 'Quick Presets',
      presetFastVsReasoning: 'Fast vs Reasoning',
      presetFastVsReasoningDesc: 'Compare fast tier against deep reasoning tier',
      presetAllTiers: 'All 3 Tiers',
      presetAllTiersDesc: 'Compare fast, balanced, and reasoning side by side',
      presetCrossProvider: 'Cross-Provider Mix',
      presetCrossProviderDesc: 'Automatically pick healthy models across distinct providers',
      aliasGroupLabel: 'Standard Aliases',
      concreteGroupLabel: 'Available Models',
      aliasNames: {
        fast: 'Fast',
        balanced: 'Balanced',
        reasoning: 'Reasoning',
      },
      aliasNotConfigured: 'Not configured',
      cooldownTag: 'Cooldown',
      unhealthyTag: 'Degraded',
      maxModelsToast: (max) => `You can compare at most ${max} models per run.`,
      promptLabel: 'Comparison Prompt',
      promptPlaceholder:
        'Enter the prompt to evaluate across all selected models in parallel…',
      shortcutHint: 'Ctrl / Cmd + Enter to run',
      advancedTitle: 'Advanced Parameters',
      temperatureLabel: 'Temperature (0 – 2)',
      temperatureDefault: 'Default',
      temperatureReset: 'Use Default',
      maxTokensLabel: 'Max Output Tokens',
      maxTokensPlaceholder: 'Default (1 – 8192)',
      systemPromptLabel: 'System Prompt Override (Optional)',
      systemPromptPlaceholder:
        'Optional system instructions applied identically to all candidate models in this arena run.',
      includeSessionLabel: 'Attach Current Session Context',
      includeSessionHint: 'Read-only background from the current session; original session is never mutated.',
      includeSessionDisabledTip: 'Available when launched from an active session.',
      includeSessionChip: 'Session Context',
      systemPromptChip: 'System Prompt',
      runButton: 'Run Comparison',
      runningButton: 'Comparing in Parallel…',
      cancelButton: 'Cancel',
      clearButton: 'Clear Results',
      retryButton: 'Retry',
      promptRequiredError: 'Please enter a prompt before starting the comparison.',
      modelsRangeError: (min, max) =>
        `Please select between ${min} and ${max} models or aliases to compare.`,
      temperatureRangeError: 'Temperature must be between 0 and 2.',
      maxTokensRangeError: (max) =>
        `Max output tokens must be an integer between 1 and ${groupDigits(max)}.`,
      requestFailedTitle: 'Arena Comparison Request Failed',
      requestFailedFallback: 'Unable to run multi-model comparison. Please try again.',
      summarySucceeded: (ok, total) => `Succeeded ${ok} / ${total}`,
      summaryFailed: (n) => `${n} failed`,
      summaryWallTime: (formatted) => `Wall time ${formatted}`,
      summaryContextMessages: (count) => `${count} session context msgs`,
      guardToolsDisabled: 'Tools Disabled',
      guardSessionUntouched: 'Session Untouched',
      runningCardStatus: 'Running…',
      runningLiveAnnounce: (count) =>
        `Running parallel comparison across ${count} models with tools disabled.`,
      fastestBadge: 'Fastest',
      cheapestBadge: 'Cheapest',
      truncatedBadge: 'Truncated',
      truncatedTooltip: 'Output hit the maxTokens limit (finishReason: length).',
      statusFailed: 'Failed',
      statusTimeout: 'Timeout',
      statusUnavailable: 'Unavailable',
      metricLatency: 'Latency',
      metricTtft: 'TTFT',
      metricTokens: 'Tokens',
      metricCost: 'Cost',
      tokensBreakdownTip: (tokensIn, tokensOut, cached) =>
        cached != null && cached > 0
          ? `Input ${groupDigits(tokensIn)} · Output ${groupDigits(tokensOut)} · Cached ${groupDigits(cached)}`
          : `Input ${groupDigits(tokensIn)} · Output ${groupDigits(tokensOut)}`,
      tpsTip: (formatted) => `Throughput: ${formatted}`,
      unpriced: 'Unpriced',
      emptyContent: '(Empty text response)',
      candidateFailedTitle: 'Model Execution Failed',
      candidateTimeoutTitle: 'Model Timed Out',
      candidateUnavailableTitle: 'Model Unavailable',
      candidateUnknownError: 'The upstream model did not return a valid response.',
      copyButton: 'Copy',
      copiedButton: 'Copied',
      copiedToast: 'Answer copied to clipboard',
      copyFailedToast: 'Failed to copy to clipboard',
      adoptButton: 'Adopt',
      adoptedButton: 'Adopted',
      adoptUnavailableTip: 'Adopt callback is not connected in this view.',
      adoptedToast: (modelRef) => `Adopted answer from ${modelRef}`,
      idleTitle: 'Side-by-Side Multi-Model Arena',
      idleDesc:
        'Choose 2–4 models or aliases, enter a prompt, and compare response quality, latency, TTFT, tokens, and cost in parallel with zero side effects.',
    };
  }

  return {
    modalTitle: '多模型并行对比竞技场',
    safetyBadge: '零副作用隔离演练 · 工具已禁用 · 不改动原会话',
    safetyTooltip:
      '并行调用所选模型时强制传入 tools=[]，绝不执行外部工具，也绝不向原会话写入步骤或修改状态。',
    modelsLabel: '对比模型 / 别名（2–4 个）',
    modelsAriaLabel: '选择 2 至 4 个待对比的模型或别名',
    modelsPlaceholder: '选择 2–4 个模型或别名，也支持直接输入 provider/model 后回车添加',
    modelsCountBadge: (count, max) => `${count} / ${max}`,
    quickPresetsLabel: '快速组合',
    presetFastVsReasoning: '速度 vs 推理',
    presetFastVsReasoningDesc: '快速档位与深度推理档位同题对照',
    presetAllTiers: '全档位三联',
    presetAllTiersDesc: '同时对比快速、均衡与推理三个标准档位',
    presetCrossProvider: '跨厂商优选',
    presetCrossProviderDesc: '自动从不同提供商挑选健康可用模型并行对比',
    aliasGroupLabel: '标准档位别名',
    concreteGroupLabel: '可用具体模型',
    aliasNames: {
      fast: '快速档位',
      balanced: '均衡档位',
      reasoning: '推理档位',
    },
    aliasNotConfigured: '未配置',
    cooldownTag: '冷却中',
    unhealthyTag: '异常',
    maxModelsToast: (max) => `单次并行对比最多选择 ${max} 个模型`,
    promptLabel: '对比提示词',
    promptPlaceholder: '输入待评测的问题或指令，所有所选模型将同时独立作答…',
    shortcutHint: '按 Ctrl / Cmd + Enter 快速启动对比',
    advancedTitle: '高级参数',
    temperatureLabel: '采样温度（0 – 2）',
    temperatureDefault: '默认',
    temperatureReset: '恢复默认',
    maxTokensLabel: '最大输出 Token',
    maxTokensPlaceholder: '默认（1 – 8192）',
    systemPromptLabel: '系统提示词（可选）',
    systemPromptPlaceholder: '可选；填入后将统一作为本次并行对比各路候选模型的系统提示词。',
    includeSessionLabel: '附带当前会话上下文',
    includeSessionHint: '仅只读引用当前会话背景，绝不向原会话写入任何新步骤。',
    includeSessionDisabledTip: '仅在已打开具体会话时可启用。',
    includeSessionChip: '含会话上下文',
    systemPromptChip: '含系统提示词',
    runButton: '开始并行对比',
    runningButton: '正在并行对比中…',
    cancelButton: '取消对比',
    clearButton: '清空结果',
    retryButton: '重试',
    promptRequiredError: '请先输入对比提示词。',
    modelsRangeError: (min, max) => `请选择 ${min} 至 ${max} 个待对比模型或别名。`,
    temperatureRangeError: '采样温度必须位于 0 至 2 之间。',
    maxTokensRangeError: (max) =>
      `最大输出 Token 必须为 1 至 ${groupDigits(max)} 之间的整数。`,
    requestFailedTitle: '多模型并行对比请求失败',
    requestFailedFallback: '并行对比请求失败，请稍后重试。',
    summarySucceeded: (ok, total) => `成功 ${ok} / ${total}`,
    summaryFailed: (n) => `失败 ${n} 路`,
    summaryWallTime: (formatted) => `总耗时 ${formatted}`,
    summaryContextMessages: (count) => `附带 ${count} 条会话上下文`,
    guardToolsDisabled: '工具已禁用',
    guardSessionUntouched: '原会话未改动',
    runningCardStatus: '并行推理中…',
    runningLiveAnnounce: (count) =>
      `正在隔离环境中并行对比 ${count} 个模型（外部工具已禁用）。`,
    fastestBadge: '最快',
    cheapestBadge: '最省',
    truncatedBadge: '已截断',
    truncatedTooltip: '回复已触达 maxTokens 上限（finishReason: length）。',
    statusFailed: '失败',
    statusTimeout: '超时',
    statusUnavailable: '不可用',
    metricLatency: '端到端延迟',
    metricTtft: '首 Token',
    metricTokens: 'Token（入 / 出）',
    metricCost: '估算费用',
    tokensBreakdownTip: (tokensIn, tokensOut, cached) =>
      cached != null && cached > 0
        ? `输入 ${groupDigits(tokensIn)} · 输出 ${groupDigits(tokensOut)} · 缓存命中 ${groupDigits(cached)}`
        : `输入 ${groupDigits(tokensIn)} · 输出 ${groupDigits(tokensOut)}`,
    tpsTip: (formatted) => `输出速率 ${formatted}`,
    unpriced: '未计价',
    emptyContent: '（空文本响应）',
    candidateFailedTitle: '该模型调用失败',
    candidateTimeoutTitle: '该模型响应超时',
    candidateUnavailableTitle: '该模型暂不可用',
    candidateUnknownError: '上游模型未返回有效文本结果。',
    copyButton: '复制回答',
    copiedButton: '已复制',
    copiedToast: '回答已复制到剪贴板',
    copyFailedToast: '复制到剪贴板失败',
    adoptButton: '采纳此回答到输入框',
    adoptedButton: '已采纳',
    adoptUnavailableTip: '当前视图未挂载输入框采纳回调',
    adoptedToast: (modelRef) => `已采纳 ${modelRef} 的回答到输入框`,
    idleTitle: '多模型同题并行对比',
    idleDesc:
      '选择 2–4 个模型或别名并输入问题，即可在零副作用隔离环境中并排对比生成质量、延迟、TTFT、Token 与微美元费用。',
  };
}

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err && typeof err === 'object') {
    const record = err as { name?: unknown; code?: unknown };
    if (record.name === 'AbortError' || record.name === 'CanceledError') return true;
    if (record.code === 'ERR_CANCELED') return true;
  }
  return false;
}

function formatLiveElapsed(ms: number): string {
  const safe = Math.max(0, ms);
  return `${(safe / 1000).toFixed(1)} s`;
}

function buildCrossProviderPresetRefs(catalog: AvailableModelsResponse | null): string[] {
  const models = catalog?.models ?? [];
  if (models.length === 0) return [];

  const healthy = models.filter((m) => m.healthy && !m.inCooldown);
  const pool = healthy.length >= ARENA_MIN_MODELS ? healthy : models;

  const picked: string[] = [];
  const seenProviders = new Set<string>();
  const seenRefs = new Set<string>();

  for (const item of pool) {
    const ref = formatProviderModelRef(item.provider, item.model);
    if (ref === '—' || seenRefs.has(ref)) continue;
    if (!seenProviders.has(item.provider)) {
      seenProviders.add(item.provider);
      seenRefs.add(ref);
      picked.push(ref);
      if (picked.length >= 3) break;
    }
  }

  if (picked.length < ARENA_MIN_MODELS) {
    for (const item of pool) {
      const ref = formatProviderModelRef(item.provider, item.model);
      if (ref === '—' || seenRefs.has(ref)) continue;
      seenRefs.add(ref);
      picked.push(ref);
      if (picked.length >= Math.min(3, pool.length)) break;
    }
  }

  return picked.slice(0, ARENA_MAX_MODELS);
}

function pickInitialModelRefs(catalog: AvailableModelsResponse | null): string[] {
  const configuredAliases = (catalog?.aliases ?? [])
    .filter((a) => a.configured)
    .map((a) => a.alias);

  if (configuredAliases.includes('fast') && configuredAliases.includes('reasoning')) {
    return ['fast', 'reasoning'];
  }
  if (configuredAliases.length >= ARENA_MIN_MODELS) {
    return configuredAliases.slice(0, ARENA_MIN_MODELS);
  }

  const concrete = buildCrossProviderPresetRefs(catalog);
  if (concrete.length >= ARENA_MIN_MODELS) {
    return concrete.slice(0, ARENA_MIN_MODELS);
  }

  return ['fast', 'reasoning'];
}

function areModelListsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((val, idx) => val === b[idx]);
}

function candidateFailureMeta(
  status: ArenaCandidateStatus,
  copy: ArenaCopy,
): { color: string; tag: string; title: string; icon: React.ReactNode } {
  if (status === 'timeout') {
    return {
      color: 'orange',
      tag: copy.statusTimeout,
      title: copy.candidateTimeoutTitle,
      icon: <ClockCircleOutlined />,
    };
  }
  if (status === 'unavailable') {
    return {
      color: 'orange',
      tag: copy.statusUnavailable,
      title: copy.candidateUnavailableTitle,
      icon: <WarningOutlined />,
    };
  }
  return {
    color: 'red',
    tag: copy.statusFailed,
    title: copy.candidateFailedTitle,
    icon: <CloseCircleOutlined />,
  };
}

export default function MultiModelArenaModal({
  open,
  onClose,
  sessionId = null,
  employeeId = null,
  initialPrompt = '',
  onAdoptAnswer,
}: MultiModelArenaModalProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = useMemo(() => getArenaCopy(isEn), [isEn]);
  const isMobile = useIsMobile();
  const reducedMotion = useReducedMotion();
  const { token } = theme.useToken();

  const cleanSessionId = sessionId?.trim() || null;

  const [prompt, setPrompt] = useState<string>(initialPrompt);
  const [modelRefs, setModelRefs] = useState<string[]>(['fast', 'reasoning']);
  const [temperature, setTemperature] = useState<number | null>(null);
  const [maxTokens, setMaxTokens] = useState<number | null>(null);
  const [systemPrompt, setSystemPrompt] = useState<string>('');
  const [includeSessionContext, setIncludeSessionContext] = useState<boolean>(
    Boolean(cleanSessionId),
  );

  const [catalog, setCatalog] = useState<AvailableModelsResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState<boolean>(false);

  const [running, setRunning] = useState<boolean>(false);
  const [runningModels, setRunningModels] = useState<string[]>([]);
  const [elapsedMs, setElapsedMs] = useState<number>(0);

  const [validationError, setValidationError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [response, setResponse] = useState<ArenaCompareResponse | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [adoptedModelRef, setAdoptedModelRef] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef<number>(0);
  const userTouchedModelsRef = useRef<boolean>(false);
  const copyResetTimerRef = useRef<number | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  // 打开/关闭生命周期：关闭时中断进行中请求并清理计时器；重新打开时按需同步预填提示词与会话上下文开关。
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      requestSeqRef.current += 1;
      setRunning(false);
      setRunningModels([]);
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
      return;
    }

    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      if (initialPrompt.trim()) {
        setPrompt(initialPrompt);
      }
      setIncludeSessionContext(Boolean(cleanSessionId));
      setValidationError(null);
      setRequestError(null);
      setAdoptedModelRef(null);
      setCopiedKey(null);
    }
  }, [open, initialPrompt, cleanSessionId]);

  // 组件卸载清理
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  // 打开时拉取可用模型目录（静默容错：接口失败仍允许自由输入 provider/model 与标准别名）。
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setCatalogLoading(true);
    void listAvailableModels(employeeId ?? undefined, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setCatalog(data);
        if (!userTouchedModelsRef.current) {
          setModelRefs(pickInitialModelRefs(data));
        }
      })
      .catch(() => {
        // 模型目录接口不可用时不阻塞竞技场手填模型引用。
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setCatalogLoading(false);
        }
      });
    return () => controller.abort();
  }, [open, employeeId]);

  // 运行态实时计时器（tabular-nums 呈现，停止时自动清除）
  useEffect(() => {
    if (!running) return;
    const startedAt = Date.now();
    setElapsedMs(0);
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, 100);
    return () => window.clearInterval(timer);
  }, [running]);

  // 构造「快速组合」预设列表
  const presets = useMemo<ArenaPreset[]>(() => {
    const list: ArenaPreset[] = [
      {
        id: 'fast-vs-reasoning',
        label: copy.presetFastVsReasoning,
        description: copy.presetFastVsReasoningDesc,
        modelRefs: ['fast', 'reasoning'],
      },
      {
        id: 'all-tiers',
        label: copy.presetAllTiers,
        description: copy.presetAllTiersDesc,
        modelRefs: [...SESSION_MODEL_ALIAS_KEYS],
      },
    ];

    const crossProviderRefs = buildCrossProviderPresetRefs(catalog);
    if (crossProviderRefs.length >= ARENA_MIN_MODELS) {
      list.push({
        id: 'cross-provider',
        label: copy.presetCrossProvider,
        description: copy.presetCrossProviderDesc,
        modelRefs: crossProviderRefs,
      });
    }

    return list;
  }, [catalog, copy]);

  // 构造分组模型下拉选项（标准别名 + 具体可用模型）
  const selectOptions = useMemo(() => {
    const aliasByKey = new Map(
      (catalog?.aliases ?? []).map((item) => [item.alias, item]),
    );

    const aliasGroupOptions = SESSION_MODEL_ALIAS_KEYS.map((aliasKey) => {
      const info = aliasByKey.get(aliasKey);
      const targetText = info?.target
        ? formatProviderModelRef(info.target.provider, info.target.model)
        : null;
      const tierTitle = copy.aliasNames[aliasKey];
      const searchText = [aliasKey, tierTitle, info?.label ?? '', targetText ?? '']
        .join(' ')
        .toLowerCase();

      return {
        value: aliasKey,
        searchText,
        label: (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              minWidth: 0,
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <Text strong style={{ fontSize: 12.5 }}>{aliasKey}</Text>
              <Text type="secondary" style={{ fontSize: 12, marginInlineStart: 6 }}>
                {tierTitle}
                {targetText ? ` · ${targetText}` : ''}
              </Text>
            </span>
            {info && !info.configured ? (
              <Tag color="default" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.aliasNotConfigured}
              </Tag>
            ) : info && !info.healthy ? (
              <Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.unhealthyTag}
              </Tag>
            ) : null}
          </div>
        ),
      };
    });

    const concreteSeen = new Set<string>();
    const concreteGroupOptions: Array<{
      value: string;
      searchText: string;
      label: React.ReactNode;
    }> = [];

    for (const item of catalog?.models ?? []) {
      const ref = formatProviderModelRef(item.provider, item.model);
      if (ref === '—' || concreteSeen.has(ref)) continue;
      concreteSeen.add(ref);
      const ctx = formatContextWindow(item.capabilities?.contextWindow);
      const searchText = [ref, item.providerLabel, item.label, item.model, item.provider]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      concreteGroupOptions.push({
        value: ref,
        searchText,
        label: (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              minWidth: 0,
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <Text style={{ fontSize: 12.5 }}>{ref}</Text>
              {item.label && item.label !== item.model ? (
                <Text type="secondary" style={{ fontSize: 11.5, marginInlineStart: 6 }}>
                  {item.label}
                </Text>
              ) : null}
            </span>
            <Space size={4} style={{ flexShrink: 0 }}>
              {ctx ? (
                <Tag color="default" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                  {ctx}
                </Tag>
              ) : null}
              {item.inCooldown ? (
                <Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                  {copy.cooldownTag}
                </Tag>
              ) : !item.healthy ? (
                <Tag color="red" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                  {copy.unhealthyTag}
                </Tag>
              ) : null}
            </Space>
          </div>
        ),
      });
    }

    const groups: Array<{
      label: string;
      options: Array<{ value: string; searchText: string; label: React.ReactNode }>;
    }> = [
      {
        label: copy.aliasGroupLabel,
        options: aliasGroupOptions,
      },
    ];

    if (concreteGroupOptions.length > 0) {
      groups.push({
        label: copy.concreteGroupLabel,
        options: concreteGroupOptions,
      });
    }

    return groups;
  }, [catalog, copy]);

  const handleModelsChange = useCallback(
    (nextValues: string[]) => {
      userTouchedModelsRef.current = true;
      const normalized = normalizeArenaModelRefs(nextValues);
      if (normalized.length > ARENA_MAX_MODELS) {
        message.warning(copy.maxModelsToast(ARENA_MAX_MODELS));
        setModelRefs(normalized.slice(0, ARENA_MAX_MODELS));
      } else {
        setModelRefs(normalized);
      }
      setValidationError(null);
    },
    [copy],
  );

  const handleApplyPreset = useCallback((preset: ArenaPreset) => {
    userTouchedModelsRef.current = true;
    setModelRefs(normalizeArenaModelRefs(preset.modelRefs).slice(0, ARENA_MAX_MODELS));
    setValidationError(null);
  }, []);

  const handleCancelRun = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    requestSeqRef.current += 1;
    setRunning(false);
    setRunningModels([]);
  }, []);

  const handleClearResults = useCallback(() => {
    setResponse(null);
    setRequestError(null);
    setValidationError(null);
    setAdoptedModelRef(null);
    setCopiedKey(null);
  }, []);

  const handleRunCompare = useCallback(async () => {
    const cleanPrompt = prompt.trim();
    const cleanModels = normalizeArenaModelRefs(modelRefs);

    if (!cleanPrompt) {
      setValidationError(copy.promptRequiredError);
      return;
    }
    if (cleanModels.length < ARENA_MIN_MODELS || cleanModels.length > ARENA_MAX_MODELS) {
      setValidationError(copy.modelsRangeError(ARENA_MIN_MODELS, ARENA_MAX_MODELS));
      return;
    }
    if (
      temperature !== null &&
      (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)
    ) {
      setValidationError(copy.temperatureRangeError);
      return;
    }
    if (
      maxTokens !== null &&
      (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > ARENA_MAX_TOKENS_LIMIT)
    ) {
      setValidationError(copy.maxTokensRangeError(ARENA_MAX_TOKENS_LIMIT));
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;

    setValidationError(null);
    setRequestError(null);
    setAdoptedModelRef(null);
    setCopiedKey(null);
    setRunningModels(cleanModels);
    setRunning(true);

    const payload: ArenaComparePayload = {
      prompt: cleanPrompt,
      modelRefs: cleanModels,
      ...(systemPrompt.trim() ? { systemPrompt: systemPrompt.trim() } : {}),
      ...(temperature !== null ? { temperature } : {}),
      ...(maxTokens !== null ? { maxTokens } : {}),
      ...(includeSessionContext && cleanSessionId ? { sessionId: cleanSessionId } : {}),
    };

    try {
      const data = await compareModelsInArena(payload, controller.signal);
      if (requestSeqRef.current !== seq || controller.signal.aborted) return;
      setResponse(data);
    } catch (err) {
      if (requestSeqRef.current !== seq || isAbortLikeError(err)) return;
      setRequestError(getErrMsg(err, copy.requestFailedFallback));
    } finally {
      if (requestSeqRef.current === seq) {
        setRunning(false);
        setRunningModels([]);
        abortRef.current = null;
      }
    }
  }, [
    prompt,
    modelRefs,
    temperature,
    maxTokens,
    systemPrompt,
    includeSessionContext,
    cleanSessionId,
    copy,
  ]);

  const handleCopyAnswer = useCallback(
    async (text: string, key: string) => {
      const ok = await copyText(text);
      if (ok) {
        setCopiedKey(key);
        message.success(copy.copiedToast);
        if (copyResetTimerRef.current !== null) {
          window.clearTimeout(copyResetTimerRef.current);
        }
        copyResetTimerRef.current = window.setTimeout(() => {
          setCopiedKey((current) => (current === key ? null : current));
          copyResetTimerRef.current = null;
        }, 1800);
      } else {
        message.error(copy.copyFailedToast);
      }
    },
    [copy.copiedToast, copy.copyFailedToast],
  );

  const handleAdoptAnswer = useCallback(
    (content: string, modelRef: string) => {
      if (!onAdoptAnswer) return;
      onAdoptAnswer(content, modelRef);
      setAdoptedModelRef(modelRef);
      message.success(copy.adoptedToast(modelRef));
    },
    [onAdoptAnswer, copy],
  );

  // 高级参数折叠头部的摘要徽标（折叠态下仍一眼可见当前生效覆盖）
  const activeAdvancedChips = useMemo(() => {
    const chips: string[] = [];
    if (temperature !== null) chips.push(`T=${temperature.toFixed(1)}`);
    if (maxTokens !== null) chips.push(`Max ${groupDigits(maxTokens)}`);
    if (systemPrompt.trim()) chips.push(copy.systemPromptChip);
    if (includeSessionContext && cleanSessionId) chips.push(copy.includeSessionChip);
    return chips;
  }, [temperature, maxTokens, systemPrompt, includeSessionContext, cleanSessionId, copy]);

  // 自适应 2 / 3 / 4 列计算
  const activeCardCount = running
    ? Math.max(ARENA_MIN_MODELS, runningModels.length)
    : response?.results.length ?? Math.max(ARENA_MIN_MODELS, modelRefs.length);
  const desktopCols = Math.min(ARENA_MAX_MODELS, Math.max(ARENA_MIN_MODELS, activeCardCount));
  const effectiveCols = isMobile ? 1 : desktopCols;

  const modalWidth = isMobile
    ? '98vw'
    : desktopCols >= 4
      ? 1360
      : desktopCols === 3
        ? 1200
        : 1040;

  const cardTransition = reducedMotion
    ? 'none'
    : 'border-color 160ms ease, box-shadow 160ms ease';

  const summary = response?.summary ?? null;
  const results = response?.results ?? [];
  const totalSummaryCount = summary
    ? summary.succeededCount + summary.failedCount
    : results.length;

  const modelsCountValid =
    modelRefs.length >= ARENA_MIN_MODELS && modelRefs.length <= ARENA_MAX_MODELS;

  const advancedCollapseItems = useMemo(
    () => [
      {
        key: 'advanced',
        label: (
          <Space size={6} wrap>
            <SlidersOutlined style={{ color: token.colorTextSecondary }} />
            <Text style={{ fontSize: 12.5, fontWeight: 500 }}>{copy.advancedTitle}</Text>
            {activeAdvancedChips.map((chip) => (
              <Tag
                key={chip}
                color="blue"
                style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
              >
                {chip}
              </Tag>
            ))}
          </Space>
        ),
        children: (
          <div
            data-testid="arena-advanced-panel"
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))',
              gap: 12,
              paddingTop: 4,
            }}
          >
            {/* 采样温度滑块 + 数值输入 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <Text style={{ fontSize: 12.5 }}>{copy.temperatureLabel}</Text>
                <Space size={6}>
                  <Text
                    type="secondary"
                    style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}
                  >
                    {temperature === null ? copy.temperatureDefault : temperature.toFixed(1)}
                  </Text>
                  {temperature !== null ? (
                    <Button
                      size="small"
                      type="link"
                      style={{ padding: 0, height: 'auto', fontSize: 12 }}
                      onClick={() => setTemperature(null)}
                      disabled={running}
                    >
                      {copy.temperatureReset}
                    </Button>
                  ) : null}
                </Space>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Slider
                    min={0}
                    max={2}
                    step={0.1}
                    value={temperature ?? 0.7}
                    onChange={(val) => {
                      setTemperature(typeof val === 'number' ? val : null);
                      setValidationError(null);
                    }}
                    disabled={running}
                    tooltip={{ formatter: (v) => (v == null ? '' : v.toFixed(1)) }}
                  />
                </div>
                <InputNumber
                  size="small"
                  min={0}
                  max={2}
                  step={0.1}
                  placeholder={copy.temperatureDefault}
                  value={temperature}
                  onChange={(val) => {
                    setTemperature(typeof val === 'number' ? val : null);
                    setValidationError(null);
                  }}
                  disabled={running}
                  data-testid="arena-temperature-input"
                  aria-label={copy.temperatureLabel}
                  style={{ width: 84, fontVariantNumeric: 'tabular-nums' }}
                />
              </div>
            </div>

            {/* 最大输出 Token */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <Text style={{ fontSize: 12.5 }}>{copy.maxTokensLabel}</Text>
              <InputNumber
                min={1}
                max={ARENA_MAX_TOKENS_LIMIT}
                step={128}
                precision={0}
                placeholder={copy.maxTokensPlaceholder}
                value={maxTokens}
                onChange={(val) => {
                  setMaxTokens(typeof val === 'number' ? val : null);
                  setValidationError(null);
                }}
                disabled={running}
                data-testid="arena-max-tokens-input"
                aria-label={copy.maxTokensLabel}
                style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
              />
            </div>

            {/* 系统提示词 */}
            <div
              style={{
                gridColumn: isMobile ? 'auto' : '1 / -1',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <Text style={{ fontSize: 12.5 }}>{copy.systemPromptLabel}</Text>
              <Input.TextArea
                autoSize={{ minRows: 2, maxRows: 4 }}
                maxLength={ARENA_SYSTEM_PROMPT_MAX_LENGTH}
                placeholder={copy.systemPromptPlaceholder}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                disabled={running}
                data-testid="arena-system-prompt-input"
                aria-label={copy.systemPromptLabel}
              />
            </div>

            {/* 是否附带当前会话上下文 */}
            <div
              style={{
                gridColumn: isMobile ? 'auto' : '1 / -1',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '8px 10px',
                borderRadius: token.borderRadiusSM,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <Text style={{ fontSize: 12.5, fontWeight: 500 }}>
                  {copy.includeSessionLabel}
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {cleanSessionId ? copy.includeSessionHint : copy.includeSessionDisabledTip}
                </Text>
              </div>
              <Tooltip title={!cleanSessionId ? copy.includeSessionDisabledTip : undefined}>
                <Switch
                  checked={Boolean(cleanSessionId) && includeSessionContext}
                  onChange={setIncludeSessionContext}
                  disabled={!cleanSessionId || running}
                  data-testid="arena-include-session-switch"
                  aria-label={copy.includeSessionLabel}
                />
              </Tooltip>
            </div>
          </div>
        ),
      },
    ],
    [
      token.colorTextSecondary,
      token.borderRadiusSM,
      token.colorFillAlter,
      token.colorBorderSecondary,
      copy,
      activeAdvancedChips,
      isMobile,
      temperature,
      maxTokens,
      systemPrompt,
      cleanSessionId,
      includeSessionContext,
      running,
    ],
  );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={modalWidth}
      centered
      destroyOnHidden
      footer={null}
      styles={{
        body: {
          maxHeight: '80vh',
          overflowY: 'auto',
          paddingTop: 10,
        },
      }}
      title={
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            paddingInlineEnd: 28,
          }}
        >
          <Space size={8} wrap>
            <ExperimentOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.modalTitle}</span>
          </Space>
          <Tooltip title={copy.safetyTooltip}>
            <Tag
              color="cyan"
              icon={<SafetyCertificateOutlined />}
              data-testid="arena-safety-badge"
              style={{
                marginInlineEnd: 0,
                fontWeight: 500,
                fontSize: 12,
                padding: '2px 8px',
              }}
            >
              {copy.safetyBadge}
            </Tag>
          </Tooltip>
        </div>
      }
    >
      <div
        data-testid="multi-model-arena-modal"
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        {/* 顶部对比配置条 */}
        <Card
          size="small"
          data-testid="arena-config-bar"
          styles={{
            body: {
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              padding: 12,
            },
          }}
          style={{
            background: token.colorBgContainer,
            borderColor: token.colorBorderSecondary,
          }}
        >
          {/* 模型多选 + 快速组合预设 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <Space size={6} wrap>
                <Text strong style={{ fontSize: 12.5 }}>
                  {copy.modelsLabel}
                </Text>
                <Tag
                  color={modelsCountValid ? 'blue' : 'orange'}
                  style={{
                    marginInlineEnd: 0,
                    fontSize: 11,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {copy.modelsCountBadge(modelRefs.length, ARENA_MAX_MODELS)}
                </Tag>
              </Space>

              <Space size={6} wrap data-testid="arena-quick-presets">
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.quickPresetsLabel}
                </Text>
                {presets.map((preset) => {
                  const active = areModelListsEqual(modelRefs, preset.modelRefs);
                  return (
                    <Tooltip key={preset.id} title={preset.description}>
                      <Button
                        size="small"
                        type={active ? 'primary' : 'default'}
                        ghost={active}
                        disabled={running}
                        data-testid={`arena-preset-${preset.id}`}
                        onClick={() => handleApplyPreset(preset)}
                      >
                        {preset.label}
                      </Button>
                    </Tooltip>
                  );
                })}
              </Space>
            </div>

            <Select
              mode="tags"
              value={modelRefs}
              onChange={handleModelsChange}
              options={selectOptions}
              loading={catalogLoading}
              disabled={running}
              allowClear
              maxCount={ARENA_MAX_MODELS}
              tokenSeparators={[',']}
              placeholder={copy.modelsPlaceholder}
              aria-label={copy.modelsAriaLabel}
              data-testid="arena-model-select"
              optionLabelProp="value"
              filterOption={(input, option) => {
                const q = input.trim().toLowerCase();
                if (!q) return true;
                const candidate = option as { value?: unknown; searchText?: unknown } | undefined;
                const val = typeof candidate?.value === 'string' ? candidate.value.toLowerCase() : '';
                const text =
                  typeof candidate?.searchText === 'string'
                    ? candidate.searchText
                    : val;
                return val.includes(q) || text.includes(q);
              }}
              style={{ width: '100%' }}
            />
          </div>

          {/* 对比提示词 + 操作按钮 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <Text strong style={{ fontSize: 12.5 }}>
                {copy.promptLabel}
              </Text>
              <Text type="secondary" style={{ fontSize: 11.5 }}>
                {copy.shortcutHint}
              </Text>
            </div>

            <Input.TextArea
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value);
                if (validationError) setValidationError(null);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !running) {
                  e.preventDefault();
                  void handleRunCompare();
                }
              }}
              autoSize={{ minRows: 2, maxRows: 6 }}
              maxLength={ARENA_PROMPT_MAX_LENGTH}
              placeholder={copy.promptPlaceholder}
              disabled={running}
              aria-label={copy.promptLabel}
              data-testid="arena-prompt-input"
            />
          </div>

          {/* 可折叠高级参数 + 执行控制条 */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <Collapse
              size="small"
              ghost
              items={advancedCollapseItems}
              data-testid="arena-advanced-collapse"
            />

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                paddingTop: 4,
                borderTop: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Space size={8} wrap>
                <Button
                  type="primary"
                  icon={<ThunderboltOutlined />}
                  loading={running}
                  onClick={() => void handleRunCompare()}
                  data-testid="arena-run-btn"
                >
                  {running ? copy.runningButton : copy.runButton}
                </Button>
                {running ? (
                  <Button
                    danger
                    icon={<StopOutlined />}
                    onClick={handleCancelRun}
                    data-testid="arena-cancel-btn"
                  >
                    {copy.cancelButton}
                  </Button>
                ) : response ? (
                  <Button
                    type="text"
                    icon={<ReloadOutlined />}
                    onClick={handleClearResults}
                    data-testid="arena-clear-btn"
                  >
                    {copy.clearButton}
                  </Button>
                ) : null}
              </Space>

              {running ? (
                <Space
                  size={6}
                  role="status"
                  aria-live="polite"
                  data-testid="arena-running-status"
                >
                  <ClockCircleOutlined style={{ color: token.colorPrimary }} />
                  <Text
                    type="secondary"
                    style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}
                  >
                    {formatLiveElapsed(elapsedMs)}
                  </Text>
                </Space>
              ) : null}
            </div>
          </div>

          {validationError ? (
            <Alert
              type="warning"
              showIcon
              data-testid="arena-validation-error"
              title={validationError}
            />
          ) : null}
        </Card>

        {/* 请求级错误反馈 */}
        {requestError ? (
          <Alert
            type="error"
            showIcon
            data-testid="arena-request-error"
            title={copy.requestFailedTitle}
            description={requestError}
            action={
              <Button
                size="small"
                type="primary"
                danger
                ghost
                onClick={() => void handleRunCompare()}
              >
                {copy.retryButton}
              </Button>
            }
          />
        ) : null}

        {/* 完成后顶部汇总与零副作用核验条 */}
        {!running && summary ? (
          <div
            data-testid="arena-summary-bar"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
              padding: '8px 12px',
              borderRadius: token.borderRadius,
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Space size={[6, 6]} wrap>
              <Tag
                color={summary.failedCount === 0 ? 'green' : 'blue'}
                icon={<CheckCircleOutlined />}
                style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}
              >
                {copy.summarySucceeded(summary.succeededCount, totalSummaryCount)}
              </Tag>
              {summary.failedCount > 0 ? (
                <Tag
                  color="red"
                  icon={<CloseCircleOutlined />}
                  style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}
                >
                  {copy.summaryFailed(summary.failedCount)}
                </Tag>
              ) : null}
              <Tag
                color="default"
                icon={<ClockCircleOutlined />}
                style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}
              >
                {copy.summaryWallTime(formatTraceLatencyMs(summary.totalWallMs))}
              </Tag>
              {typeof response?.contextMessageCount === 'number' &&
              response.contextMessageCount > 0 ? (
                <Tag
                  color="blue"
                  data-testid="arena-summary-context-count"
                  style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}
                >
                  {copy.summaryContextMessages(response.contextMessageCount)}
                </Tag>
              ) : null}
            </Space>

            <Space size={[6, 6]} wrap data-testid="arena-side-effects-proof">
              {summary.sideEffects?.toolsDisabled ? (
                <Tag
                  color="cyan"
                  icon={<SafetyCertificateOutlined />}
                  style={{ marginInlineEnd: 0 }}
                >
                  {copy.guardToolsDisabled}
                </Tag>
              ) : null}
              {summary.sideEffects?.sessionMutated === false ? (
                <Tag
                  color="green"
                  icon={<CheckCircleOutlined />}
                  style={{ marginInlineEnd: 0 }}
                >
                  {copy.guardSessionUntouched}
                </Tag>
              ) : null}
            </Space>
          </div>
        ) : null}

        {/* 并排竞技场结果区（自适应 2 / 3 / 4 列网格） */}
        {running ? (
          <div
            data-testid="arena-results-grid"
            data-columns={effectiveCols}
            aria-busy="true"
            aria-label={copy.runningLiveAnnounce(runningModels.length)}
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile
                ? '1fr'
                : `repeat(${desktopCols}, minmax(0, 1fr))`,
              gap: 12,
              alignItems: 'stretch',
            }}
          >
            {runningModels.map((ref, idx) => (
              <div
                key={`running-${ref}-${idx}`}
                data-testid={`arena-skeleton-card-${idx}`}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  padding: 14,
                  minWidth: 0,
                  borderRadius: token.borderRadiusLG,
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <Text
                    strong
                    ellipsis={{ tooltip: ref }}
                    style={{ fontSize: 13.5, minWidth: 0 }}
                  >
                    {ref}
                  </Text>
                  <Tag
                    color="processing"
                    icon={<ClockCircleOutlined />}
                    data-testid={`arena-live-timer-${idx}`}
                    style={{
                      marginInlineEnd: 0,
                      flexShrink: 0,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {formatLiveElapsed(elapsedMs)}
                  </Tag>
                </div>

                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.runningCardStatus}
                </Text>

                <Skeleton type="line" rows={1} height={24} animate={!reducedMotion} />
                <Skeleton type="line" rows={5} animate={!reducedMotion} />
                <Skeleton type="block" height={72} animate={!reducedMotion} />
              </div>
            ))}
          </div>
        ) : results.length > 0 ? (
          <div
            data-testid="arena-results-grid"
            data-columns={effectiveCols}
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile
                ? '1fr'
                : `repeat(${desktopCols}, minmax(0, 1fr))`,
              gap: 12,
              alignItems: 'stretch',
            }}
          >
            {results.map((item, idx) => {
              const succeeded = isArenaCandidateSucceeded(item);
              const content = item.content ?? '';
              const hasContent = succeeded && content.trim().length > 0;
              const isFastest =
                succeeded &&
                Boolean(summary?.fastestModelRef) &&
                summary?.fastestModelRef === item.modelRef;
              const isCheapest =
                succeeded &&
                Boolean(summary?.cheapestModelRef) &&
                summary?.cheapestModelRef === item.modelRef;
              const isAdopted = adoptedModelRef === item.modelRef;
              const cardKey = `${item.modelRef}-${idx}`;
              const isCopied = copiedKey === cardKey;

              const latencyMs = resolveCandidateLatencyMs(item);
              const costMicroUsd = resolveCandidateCostMicroUsd(item);
              const errorDetail = resolveCandidateError(item);
              const resolvedProvider = resolveCandidateProvider(item);
              const resolvedModel = resolveCandidateModel(item);
              const resolvedRef = formatProviderModelRef(resolvedProvider, resolvedModel);
              const showResolvedSubtitle =
                resolvedRef !== '—' && resolvedRef !== item.modelRef;

              const promptTokens = resolveCandidatePromptTokens(item);
              const completionTokens = resolveCandidateCompletionTokens(item);
              const hasTokens = promptTokens !== null || completionTokens !== null;
              const tokensInVal = promptTokens ?? 0;
              const tokensOutVal = completionTokens ?? 0;
              const cachedVal =
                typeof item.cachedTokens === 'number' && item.cachedTokens > 0
                  ? item.cachedTokens
                  : null;
              const isTruncated = succeeded && item.finishReason === 'length';

              const borderColor = isAdopted
                ? token.colorPrimary
                : !succeeded
                  ? token.colorErrorBorder
                  : isFastest
                    ? token.colorWarningBorder
                    : isCheapest
                      ? token.colorSuccessBorder
                      : token.colorBorderSecondary;

              const failureMeta = !succeeded
                ? candidateFailureMeta(item.status, copy)
                : null;

              return (
                <article
                  key={cardKey}
                  data-testid={`arena-result-card-${idx}`}
                  data-model-ref={item.modelRef}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    minWidth: 0,
                    height: '100%',
                    borderRadius: token.borderRadiusLG,
                    background: token.colorBgContainer,
                    border: `1px solid ${borderColor}`,
                    boxShadow: isAdopted
                      ? `0 0 0 2px ${token.colorPrimaryBg}`
                      : token.boxShadowTertiary,
                    transition: cardTransition,
                    overflow: 'hidden',
                  }}
                >
                  {/* 卡片头部：模型标识 + 最快/最省/状态徽章 */}
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: '12px 14px 10px',
                      borderBottom: `1px solid ${token.colorBorderSecondary}`,
                      background: token.colorFillAlter,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <Text
                          strong
                          ellipsis={{ tooltip: item.modelRef }}
                          style={{ display: 'block', fontSize: 13.5 }}
                        >
                          {item.modelRef}
                        </Text>
                        {showResolvedSubtitle ? (
                          <Text
                            type="secondary"
                            ellipsis={{ tooltip: resolvedRef }}
                            style={{ display: 'block', fontSize: 11.5 }}
                          >
                            {resolvedRef}
                          </Text>
                        ) : null}
                      </div>

                      <Space size={4} wrap style={{ justifyContent: 'flex-end', flexShrink: 0 }}>
                        {isFastest ? (
                          <Tag
                            color="gold"
                            icon={<ThunderboltOutlined />}
                            data-testid={`arena-badge-fastest-${idx}`}
                            style={{ marginInlineEnd: 0, fontWeight: 600 }}
                          >
                            {copy.fastestBadge}
                          </Tag>
                        ) : null}
                        {isCheapest ? (
                          <Tag
                            color="green"
                            icon={<DollarOutlined />}
                            data-testid={`arena-badge-cheapest-${idx}`}
                            style={{ marginInlineEnd: 0, fontWeight: 600 }}
                          >
                            {copy.cheapestBadge}
                          </Tag>
                        ) : null}
                        {isTruncated ? (
                          <Tooltip title={copy.truncatedTooltip}>
                            <Tag
                              color="orange"
                              style={{ marginInlineEnd: 0, fontSize: 11 }}
                            >
                              {copy.truncatedBadge}
                            </Tag>
                          </Tooltip>
                        ) : null}
                        {failureMeta ? (
                          <Tag
                            color={failureMeta.color}
                            icon={failureMeta.icon}
                            data-testid={`arena-badge-status-${idx}`}
                            style={{ marginInlineEnd: 0 }}
                          >
                            {failureMeta.tag}
                          </Tag>
                        ) : null}
                      </Space>
                    </div>

                    {/* 核心指标四宫格（延迟 / TTFT / Token / 微美元费用） */}
                    <div
                      data-testid={`arena-metrics-${idx}`}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                        gap: 6,
                        paddingTop: 4,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      <Tooltip
                        title={
                          typeof item.outputTps === 'number' && Number.isFinite(item.outputTps)
                            ? copy.tpsTip(formatTraceTps(item.outputTps))
                            : undefined
                        }
                      >
                        <div
                          style={{
                            padding: '4px 8px',
                            borderRadius: token.borderRadiusSM,
                            background: token.colorBgContainer,
                            border: `1px solid ${token.colorBorderSecondary}`,
                          }}
                        >
                          <Text type="secondary" style={{ display: 'block', fontSize: 11 }}>
                            {copy.metricLatency}
                          </Text>
                          <Text strong style={{ fontSize: 12.5 }}>
                            {formatTraceLatencyMs(latencyMs)}
                          </Text>
                        </div>
                      </Tooltip>

                      <div
                        style={{
                          padding: '4px 8px',
                          borderRadius: token.borderRadiusSM,
                          background: token.colorBgContainer,
                          border: `1px solid ${token.colorBorderSecondary}`,
                        }}
                      >
                        <Text type="secondary" style={{ display: 'block', fontSize: 11 }}>
                          {copy.metricTtft}
                        </Text>
                        <Text strong style={{ fontSize: 12.5 }}>
                          {formatTraceLatencyMs(item.ttftMs)}
                        </Text>
                      </div>

                      <Tooltip
                        title={
                          hasTokens
                            ? copy.tokensBreakdownTip(tokensInVal, tokensOutVal, cachedVal)
                            : undefined
                        }
                      >
                        <div
                          style={{
                            padding: '4px 8px',
                            borderRadius: token.borderRadiusSM,
                            background: token.colorBgContainer,
                            border: `1px solid ${token.colorBorderSecondary}`,
                          }}
                        >
                          <Text type="secondary" style={{ display: 'block', fontSize: 11 }}>
                            {copy.metricTokens}
                          </Text>
                          <Text strong style={{ fontSize: 12.5 }}>
                            {hasTokens
                              ? `${groupDigits(tokensInVal)} / ${groupDigits(tokensOutVal)}`
                              : '—'}
                          </Text>
                        </div>
                      </Tooltip>

                      <div
                        style={{
                          padding: '4px 8px',
                          borderRadius: token.borderRadiusSM,
                          background: token.colorBgContainer,
                          border: `1px solid ${token.colorBorderSecondary}`,
                        }}
                      >
                        <Text type="secondary" style={{ display: 'block', fontSize: 11 }}>
                          {copy.metricCost}
                        </Text>
                        <Text strong style={{ fontSize: 12.5 }}>
                          {formatTraceCostMicroUsd(costMicroUsd, copy.unpriced)}
                        </Text>
                      </div>
                    </div>
                  </div>

                  {/* 正文渲染区（MarkdownView） */}
                  <div
                    data-testid={`arena-card-body-${idx}`}
                    style={{
                      flex: 1,
                      minHeight: 160,
                      maxHeight: 420,
                      overflowY: 'auto',
                      padding: '12px 14px',
                      wordBreak: 'break-word',
                    }}
                  >
                    {succeeded ? (
                      hasContent ? (
                        <MarkdownView source={content} disableCollapse />
                      ) : (
                        <Text type="secondary">{copy.emptyContent}</Text>
                      )
                    ) : (
                      <Alert
                        type={item.status === 'timeout' || item.status === 'unavailable' ? 'warning' : 'error'}
                        showIcon
                        title={failureMeta?.title ?? copy.candidateFailedTitle}
                        description={
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <Text style={{ fontSize: 12.5 }}>
                              {errorDetail ?? copy.candidateUnknownError}
                            </Text>
                            {item.errorCode ? (
                              <Text code style={{ fontSize: 11.5, alignSelf: 'flex-start' }}>
                                {item.errorCode}
                              </Text>
                            ) : null}
                          </div>
                        }
                      />
                    )}
                  </div>

                  {/* 卡片底部动作条：复制回答 & 采纳此回答到输入框 */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                      padding: '10px 14px',
                      borderTop: `1px solid ${token.colorBorderSecondary}`,
                      background: token.colorFillQuaternary,
                    }}
                  >
                    <Button
                      size="small"
                      icon={isCopied ? <CheckOutlined /> : <CopyOutlined />}
                      disabled={!hasContent}
                      onClick={() => void handleCopyAnswer(content, cardKey)}
                      data-testid={`arena-copy-btn-${idx}`}
                    >
                      {isCopied ? copy.copiedButton : copy.copyButton}
                    </Button>

                    <Tooltip
                      title={!onAdoptAnswer ? copy.adoptUnavailableTip : undefined}
                    >
                      <Button
                        size="small"
                        type={isAdopted ? 'default' : 'primary'}
                        ghost={!isAdopted}
                        icon={isAdopted ? <CheckOutlined /> : <SendOutlined />}
                        disabled={!hasContent || !onAdoptAnswer}
                        onClick={() => handleAdoptAnswer(content, item.modelRef)}
                        data-testid={`arena-adopt-btn-${idx}`}
                      >
                        {isAdopted ? copy.adoptedButton : copy.adoptButton}
                      </Button>
                    </Tooltip>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div
            data-testid="arena-empty-state"
            style={{
              padding: '28px 16px',
              borderRadius: token.borderRadiusLG,
              border: `1px dashed ${token.colorBorder}`,
              background: token.colorFillAlter,
              textAlign: 'center',
            }}
          >
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <Text strong style={{ fontSize: 13.5 }}>
                    {copy.idleTitle}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 12.5, maxWidth: 560, margin: '0 auto' }}>
                    {copy.idleDesc}
                  </Text>
                </div>
              }
            />
          </div>
        )}
      </div>
    </Modal>
  );
}
