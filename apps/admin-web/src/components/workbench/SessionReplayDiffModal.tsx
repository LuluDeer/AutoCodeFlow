// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1566 > 900、SessionReplayDiffModal@L576 函数体 1073 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Col,
  Collapse,
  Empty,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DiffOutlined,
  ExperimentOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  ToolOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  formatCacheHitPercent,
  formatProviderModelRef,
  formatSignedCostDeltaMicroUsd,
  formatSignedInteger,
  formatSignedLatencyDeltaMs,
  formatTraceCostMicroUsd,
  formatTraceLatencyMs,
  formatTraceTps,
  runSessionReplayDryRun,
} from '../../api/sessionDiagnostics';
import { listAvailableModels } from '../../api/sessionModelPref';
import { useIsMobile } from '../../hooks/useIsMobile';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

// ── 后端 W47-6 诊断契约类型（与 admin-api agent-diagnostics.dto.ts 逐字段对齐）──

export type LlmTraceCallStatus = 'succeeded' | 'failed' | 'quota_rejected' | (string & {});

export interface TraceStepSummary {
  seq: number;
  role: string;
  provider: string | null;
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  costMicroUsd: number | null;
  promptVersion: string | null;
  toolCallCount: number;
  hasSummary: boolean;
  contentPreview: string;
  createdAt: string;
}

export interface LlmTraceCallItem {
  id: string;
  stepSeq: number | null;
  purpose: string;
  providerId: string;
  model: string;
  status: LlmTraceCallStatus;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  callCount: number;
  latencyMs: number;
  ttftMs: number | null;
  generationDurationMs: number | null;
  outputTps: number | null;
  cacheHitRate: number | null;
  attemptCount: number;
  retries: number;
  fallbackHops: number;
  keyFingerprint: string | null;
  errorKind: string | null;
  estimatedCostMicroUsd: number | null;
  createdAt: string;
  stepSummary: TraceStepSummary | null;
}

export interface LlmTraceSummary {
  totalCalls: number;
  succeededCalls: number;
  failedCalls: number;
  quotaRejectedCalls: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalCachedTokens: number;
  totalLatencyMs: number;
  avgLatencyMs: number | null;
  avgTtftMs: number | null;
  avgOutputTps: number | null;
  overallCacheHitRate: number | null;
  totalRetries: number;
  totalFallbackHops: number;
  totalCostMicroUsd: number | null;
  pricedCallCount: number;
  unpricedCallCount: number;
}

export interface SessionLlmTraceResponse {
  sessionId: string;
  sessionKind: string;
  sessionStatus: string;
  summary: LlmTraceSummary;
  calls: LlmTraceCallItem[];
  steps: TraceStepSummary[];
}

export type ReplayDryRunStatus = 'completed' | 'unavailable' | 'failed';
export type ReplaySystemPromptSource = 'override' | 'session_default';
export type ReplayDiffHunkType = 'added' | 'removed';

export interface ReplayDryRunPayload {
  upToStepSeq: number;
  overrideProviderRef?: string;
  overrideTemperature?: number;
  overrideSystemPrompt?: string;
  maxTokens?: number;
}

export interface ReplayMessagePreview {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  charCount: number;
  sourceStepSeq: number | null;
}

export interface ReplayPromptPreview {
  systemPromptSource: ReplaySystemPromptSource;
  contextStepSeqs: number[];
  messageCount: number;
  totalChars: number;
  messages: ReplayMessagePreview[];
}

export interface ReplayOriginalReply {
  stepSeq: number;
  provider: string | null;
  model: string | null;
  content: string;
  toolCallCount: number;
  toolCallNames: string[];
  latencyMs: number;
  ttftMs: number | null;
  generationDurationMs: number | null;
  outputTps: number | null;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  costMicroUsd: number | null;
  createdAt: string;
}

export interface ReplayObservedToolCall {
  id: string;
  name: string;
  argumentsPreview: string;
}

export interface ReplayCandidateReply {
  provider: string | null;
  model: string;
  content: string;
  observedToolCalls: ReplayObservedToolCall[];
  durationMs: number;
  ttftMs: number | null;
  generationDurationMs: number | null;
  outputTps: number | null;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  cacheHitRate: number | null;
  estimatedCostMicroUsd: number | null;
}

export interface ReplayDiffHunk {
  type: ReplayDiffHunkType;
  text: string;
}

export interface ReplayTextDiffSummary {
  identical: boolean;
  originalChars: number;
  candidateChars: number;
  charDelta: number;
  originalLines: number;
  candidateLines: number;
  addedLines: number;
  removedLines: number;
  unchangedLines: number;
  similarityRatio: number;
  summary: string;
  hunks: ReplayDiffHunk[];
}

export interface ReplayComparison {
  latencyDeltaMs: number;
  latencyDeltaPct: number | null;
  tokensInDelta: number;
  tokensOutDelta: number;
  costDeltaMicroUsd: number | null;
  textDiff: ReplayTextDiffSummary;
}

export interface ReplayAppliedOverrides {
  providerRef: string | null;
  temperature: number | null;
  systemPromptOverridden: boolean;
  maxTokens: number | null;
}

export interface ReplaySideEffectsGuard {
  databaseMutations: number;
  toolExecutions: number;
  toolsDisabled: boolean;
  ledgerSessionPolluted: boolean;
}

export interface ReplayDryRunResponse {
  sessionId: string;
  upToStepSeq: number;
  executed: boolean;
  status: ReplayDryRunStatus;
  unavailableReason: string | null;
  warnings: string[];
  appliedOverrides: ReplayAppliedOverrides;
  sideEffects: ReplaySideEffectsGuard;
  promptPreview: ReplayPromptPreview;
  original: ReplayOriginalReply | null;
  candidate: ReplayCandidateReply | null;
  comparison: ReplayComparison | null;
}

export interface SessionReplayDiffModalProps {
  sessionId: string | null;
  open: boolean;
  onClose: () => void;
  /** 初始目标回放步骤序号（>= 1）。 */
  initialStepSeq?: number | null;
  /** 会话步骤摘要（用于步骤锚点选择器下拉展示）。 */
  steps?: readonly TraceStepSummary[];
  /** 可选：触发本次回放的原始调用记录，用于在配置区展示基线参考。 */
  sourceCall?: LlmTraceCallItem | null;
}

const EMPTY_STEPS: readonly TraceStepSummary[] = [];
const TEMPERATURE_PRESETS = [0, 0.2, 0.7, 1.0] as const;

interface ReplayCopy {
  modalTitle: string;
  safetyBannerTitle: string;
  safetyBannerDesc: string;
  guardDbMutations: (n: number) => string;
  guardToolExecutions: (n: number) => string;
  guardToolsDisabled: string;
  guardLedgerClean: string;
  configTitle: string;
  baselineLabel: string;
  stepLabel: string;
  stepPlaceholder: string;
  stepOption: (step: TraceStepSummary) => string;
  providerRefLabel: string;
  providerRefPlaceholder: string;
  providerRefHelp: string;
  temperatureLabel: string;
  temperaturePlaceholder: string;
  maxTokensLabel: string;
  maxTokensPlaceholder: string;
  systemPromptLabel: string;
  systemPromptPlaceholder: string;
  runButton: string;
  runningButton: string;
  cancelRunButton: string;
  resetButton: string;
  stepRequiredError: string;
  temperatureRangeError: string;
  maxTokensRangeError: string;
  requestFailedTitle: string;
  statusCompleted: string;
  statusUnavailable: string;
  statusFailed: string;
  unavailableTitle: string;
  failedTitle: string;
  warningsTitle: string;
  deltaLatency: string;
  deltaTokensOut: string;
  deltaTokensInTooltip: (delta: number) => string;
  deltaCost: string;
  deltaSimilarity: string;
  identicalBadge: string;
  originalPanelTitle: string;
  replayPanelTitle: string;
  noOriginalReply: string;
  noCandidateReply: string;
  emptyContent: string;
  copyText: string;
  copiedToast: string;
  copyFailedToast: string;
  metricLatency: string;
  metricTtft: string;
  metricTps: string;
  metricTokens: string;
  metricCache: string;
  metricCost: string;
  unpriced: string;
  historicalTools: string;
  observedToolsTitle: string;
  observedToolsNote: string;
  textDiffTitle: string;
  diffIdenticalMsg: string;
  diffNoHunksMsg: string;
  diffLinesMeta: (orig: number, cand: number, unchanged: number) => string;
  diffCharsMeta: (orig: number, cand: number, delta: number) => string;
  promptPreviewTitle: (count: number, chars: number) => string;
  promptSourceOverride: string;
  promptSourceDefault: string;
  contextStepsLabel: string;
  stepBadge: (seq: number) => string;
  overridePromptTag: string;
  idleHint: string;
  runningHint: string;
  noSessionError: string;
}

function getReplayCopy(isEn: boolean): ReplayCopy {
  if (isEn) {
    return {
      modalTitle: 'What-If Isolated Replay & Diff',
      safetyBannerTitle:
        'Zero-Side-Effect Isolated Dry-Run — All external tools forcibly disabled; original session untouched',
      safetyBannerDesc:
        'Reconstructs sanitized history up to the selected step in read-only mode, runs a single isolated LLM completion with tools=[], and never mutates session steps, approvals, or usage ledger.',
      guardDbMutations: (n) => `DB writes: ${n}`,
      guardToolExecutions: (n) => `Tool runs: ${n}`,
      guardToolsDisabled: 'Tools disabled',
      guardLedgerClean: 'Session ledger untouched',
      configTitle: 'What-If Override Parameters',
      baselineLabel: 'Baseline call',
      stepLabel: 'Anchor Step (upToStepSeq)',
      stepPlaceholder: 'Select or enter step seq (>= 1)',
      stepOption: (step) => {
        const modelText = formatProviderModelRef(step.provider, step.model);
        const preview = step.contentPreview.replace(/\s+/g, ' ').slice(0, 48);
        return `#${step.seq} · ${step.role}${modelText !== '—' ? ` · ${modelText}` : ''}${preview ? ` — ${preview}` : ''}`;
      },
      providerRefLabel: 'Override Model / Provider',
      providerRefPlaceholder: 'e.g. openai/gpt-4o-mini (leave blank for default route)',
      providerRefHelp: 'Format: providerId, providerId/model, or providerId/model#variant',
      temperatureLabel: 'Temperature (0 ~ 2)',
      temperaturePlaceholder: 'Default',
      maxTokensLabel: 'Max Output Tokens',
      maxTokensPlaceholder: 'Default (1 ~ 16384)',
      systemPromptLabel: 'Override System Prompt (Optional)',
      systemPromptPlaceholder:
        'Leave empty to reuse the session default system prompt. Only applies to this isolated dry-run.',
      runButton: 'Run What-If Replay',
      runningButton: 'Running Isolated Replay…',
      cancelRunButton: 'Cancel',
      resetButton: 'Reset Overrides',
      stepRequiredError: 'Target step sequence must be an integer >= 1.',
      temperatureRangeError: 'Temperature must be between 0 and 2.',
      maxTokensRangeError: 'Max tokens must be an integer between 1 and 16384.',
      requestFailedTitle: 'Replay dry-run request failed',
      statusCompleted: 'Completed',
      statusUnavailable: 'Model Unavailable',
      statusFailed: 'Replay Failed',
      unavailableTitle: 'Upstream model unavailable — showing reconstructed context & historical snapshot',
      failedTitle: 'Isolated replay execution failed',
      warningsTitle: 'Execution notes',
      deltaLatency: 'Latency Delta',
      deltaTokensOut: 'Output Tokens Delta',
      deltaTokensInTooltip: (delta) => `Input tokens delta: ${formatSignedInteger(delta)}`,
      deltaCost: 'Est. Cost Delta',
      deltaSimilarity: 'Line Similarity',
      identicalBadge: 'Identical (100%)',
      originalPanelTitle: 'Original Historical Output',
      replayPanelTitle: 'What-If Replay Output',
      noOriginalReply: 'No corresponding historical assistant reply exists for this step anchor.',
      noCandidateReply: 'No replay output generated for this run.',
      emptyContent: '(Empty text response)',
      copyText: 'Copy',
      copiedToast: 'Copied to clipboard',
      copyFailedToast: 'Copy failed',
      metricLatency: 'Latency',
      metricTtft: 'TTFT',
      metricTps: 'Output TPS',
      metricTokens: 'Tokens (in / cached / out)',
      metricCache: 'Cache Hit',
      metricCost: 'Est. Cost',
      unpriced: 'Unpriced',
      historicalTools: 'Historical tool calls',
      observedToolsTitle: 'Observed tool calls (blocked, never executed)',
      observedToolsNote: 'Upstream proposed tool call(s) despite tools=[], safely ignored:',
      textDiffTitle: 'Line-Level Text Diff (textDiff)',
      diffIdenticalMsg: 'Both outputs are byte-for-byte identical.',
      diffNoHunksMsg: 'No representative line hunks available.',
      diffLinesMeta: (orig, cand, unchanged) =>
        `Lines: ${orig} → ${cand} (${unchanged} unchanged)`,
      diffCharsMeta: (orig, cand, delta) =>
        `Chars: ${groupDigits(orig)} → ${groupDigits(cand)} (${formatSignedInteger(delta)})`,
      promptPreviewTitle: (count, chars) =>
        `Reconstructed Sanitized Context Preview (${count} messages · ${groupDigits(chars)} chars)`,
      promptSourceOverride: 'Override System Prompt',
      promptSourceDefault: 'Session Default Prompt',
      contextStepsLabel: 'Context steps',
      stepBadge: (seq) => `Step #${seq}`,
      overridePromptTag: 'System Prompt Overridden',
      idleHint: 'Configure optional model, temperature, or system prompt overrides above and run a safe side-by-side comparison.',
      runningHint: 'Running isolated dry-run prediction against upstream LLM (tools disabled)…',
      noSessionError: 'No active session selected.',
    };
  }

  return {
    modalTitle: 'What-If 零副作用回放对比',
    safetyBannerTitle: '零副作用隔离演练 — 强制禁用一切外部工具，不改动原会话',
    safetyBannerDesc:
      '系统仅只读重建截至目标步骤的脱敏上下文，并以 tools=[] 发起单轮隔离预测，绝不写入会话步骤、审批单或原会话调用台账。',
    guardDbMutations: (n) => `数据库写入: ${n}`,
    guardToolExecutions: (n) => `工具执行: ${n}`,
    guardToolsDisabled: '已强制禁用工具',
    guardLedgerClean: '原会话台账零污染',
    configTitle: 'What-If 参数覆盖配置',
    baselineLabel: '基线调用',
    stepLabel: '回放锚点步骤（upToStepSeq）',
    stepPlaceholder: '选择或输入步骤序号（>= 1）',
    stepOption: (step) => {
      const modelText = formatProviderModelRef(step.provider, step.model);
      const preview = step.contentPreview.replace(/\s+/g, ' ').slice(0, 44);
      return `#${step.seq} · ${step.role}${modelText !== '—' ? ` · ${modelText}` : ''}${preview ? ` — ${preview}` : ''}`;
    },
    providerRefLabel: '替换模型 / Provider',
    providerRefPlaceholder: '如 openai/gpt-4o-mini（留空则沿用默认路由）',
    providerRefHelp: '支持 providerId、providerId/model 或 providerId/model#variant',
    temperatureLabel: '采样温度（0 ~ 2）',
    temperaturePlaceholder: '沿用默认',
    maxTokensLabel: '最大输出 Token',
    maxTokensPlaceholder: '默认（1 ~ 16384）',
    systemPromptLabel: '自定义系统提示词覆盖（可选）',
    systemPromptPlaceholder:
      '留空则复用原会话默认 System Prompt；填入后仅对本次隔离回放生效，不影响原会话。',
    runButton: '运行对比回放',
    runningButton: '正在隔离回放中…',
    cancelRunButton: '取消请求',
    resetButton: '重置参数',
    stepRequiredError: '目标回放步骤序号必须为 >= 1 的正整数。',
    temperatureRangeError: '采样温度必须位于 0 ~ 2 区间内。',
    maxTokensRangeError: '最大输出 Token 必须为 1 ~ 16384 之间的整数。',
    requestFailedTitle: '对比回放请求失败',
    statusCompleted: '回放完成',
    statusUnavailable: '上游模型不可用',
    statusFailed: '回放失败',
    unavailableTitle: '上游模型暂不可用 — 已返回脱敏上下文预览与历史输出快照',
    failedTitle: '隔离回放调用失败',
    warningsTitle: '执行提示',
    deltaLatency: '延迟变化',
    deltaTokensOut: '输出 Token 变化',
    deltaTokensInTooltip: (delta) => `输入 Token 变化：${formatSignedInteger(delta)}`,
    deltaCost: '估算成本变化',
    deltaSimilarity: '文本行相似度',
    identicalBadge: '完全一致（100%）',
    originalPanelTitle: '原历史输出',
    replayPanelTitle: 'What-If 回放输出',
    noOriginalReply: '该步骤锚点暂无对应的历史 assistant 回复，仅展示本次隔离回放结果。',
    noCandidateReply: '本次回放未生成候选回复。',
    emptyContent: '（空文本响应）',
    copyText: '复制',
    copiedToast: '已复制到剪贴板',
    copyFailedToast: '复制失败',
    metricLatency: '端到端耗时',
    metricTtft: '首 Token TTFT',
    metricTps: '输出 TPS',
    metricTokens: 'Token（输入 / 缓存 / 输出）',
    metricCache: '缓存命中率',
    metricCost: '估算成本',
    unpriced: '未计价',
    historicalTools: '历史工具调用',
    observedToolsTitle: '观察到的工具调用提案（已拦截，绝未执行）',
    observedToolsNote: '尽管强制禁用了工具，上游仍返回了候选工具调用（系统未执行任何操作）：',
    textDiffTitle: '行级增删差异视图（textDiff）',
    diffIdenticalMsg: '原历史输出与本次回放输出逐字完全一致。',
    diffNoHunksMsg: '暂无代表性行级增删片段。',
    diffLinesMeta: (orig, cand, unchanged) =>
      `行数：${orig} → ${cand}（未变更 ${unchanged} 行）`,
    diffCharsMeta: (orig, cand, delta) =>
      `字数：${groupDigits(orig)} → ${groupDigits(cand)}（${formatSignedInteger(delta)}）`,
    promptPreviewTitle: (count, chars) =>
      `脱敏重建上下文预览（共 ${count} 条消息 · ${groupDigits(chars)} 字符）`,
    promptSourceOverride: '已覆盖系统提示词',
    promptSourceDefault: '会话默认系统提示词',
    contextStepsLabel: '上下文包含步骤',
    stepBadge: (seq) => `步骤 #${seq}`,
    overridePromptTag: '系统提示词已覆盖',
    idleHint: '在上方配置替换模型、采样温度或系统提示词覆盖，点击「运行对比回放」即可安全查看并排对比与行级差异。',
    runningHint: '正在向目标模型发起零副作用隔离预测（已强制禁用全部工具）…',
    noSessionError: '当前未选中有效会话。',
  };
}

function defaultAnchorStepSeq(
  initialStepSeq: number | null | undefined,
  steps: readonly TraceStepSummary[],
): number | null {
  if (typeof initialStepSeq === 'number' && Number.isInteger(initialStepSeq) && initialStepSeq >= 1) {
    return initialStepSeq;
  }
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i].role === 'assistant') return steps[i].seq;
  }
  return steps.length > 0 ? steps[steps.length - 1].seq : 1;
}

function deltaTagColor(delta: number | null | undefined, lowerIsBetter: boolean): string {
  if (delta == null || !Number.isFinite(delta) || delta === 0) return 'default';
  if (lowerIsBetter) {
    return delta < 0 ? 'green' : 'volcano';
  }
  return delta > 0 ? 'blue' : 'gold';
}

function statusTagMeta(
  status: ReplayDryRunStatus,
  copy: ReplayCopy,
): { color: string; label: string; icon: React.ReactNode } {
  switch (status) {
    case 'completed':
      return {
        color: 'green',
        label: copy.statusCompleted,
        icon: <CheckCircleOutlined />,
      };
    case 'unavailable':
      return {
        color: 'orange',
        label: copy.statusUnavailable,
        icon: <WarningOutlined />,
      };
    default:
      return {
        color: 'red',
        label: copy.statusFailed,
        icon: <CloseCircleOutlined />,
      };
  }
}

export default function SessionReplayDiffModal({
  sessionId,
  open,
  onClose,
  initialStepSeq,
  steps = EMPTY_STEPS,
  sourceCall = null,
}: SessionReplayDiffModalProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = useMemo(() => getReplayCopy(isEn), [isEn]);
  const isMobile = useIsMobile();
  const { token } = theme.useToken();

  const [stepSeq, setStepSeq] = useState<number | null>(() =>
    defaultAnchorStepSeq(initialStepSeq, steps),
  );
  const [providerRef, setProviderRef] = useState<string>('');
  const [temperature, setTemperature] = useState<number | null>(null);
  const [maxTokens, setMaxTokens] = useState<number | null>(null);
  const [systemPrompt, setSystemPrompt] = useState<string>('');

  const [modelOptions, setModelOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [running, setRunning] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [result, setResult] = useState<ReplayDryRunResponse | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const stepsRef = useRef<readonly TraceStepSummary[]>(steps);
  stepsRef.current = steps;

  // 打开弹窗或切换锚点步骤/会话时同步初始步号并清理上次残留结果。
  // 通过 ref 读取 steps，避免父组件重渲染传入新数组引用时误清已完成的回放结果。
  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      setRunning(false);
      return;
    }
    setStepSeq(defaultAnchorStepSeq(initialStepSeq, stepsRef.current));
    setValidationError(null);
    setRequestError(null);
    setResult(null);
  }, [open, sessionId, initialStepSeq]);

  // 静默拉取可用模型目录用于 AutoComplete 建议；不可用时退回纯自由输入。
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void listAvailableModels(undefined, controller.signal)
      .then((catalog) => {
        if (controller.signal.aborted) return;
        const seen = new Set<string>();
        const opts: Array<{ value: string; label: string }> = [];
        for (const item of catalog.models ?? []) {
          const ref = formatProviderModelRef(item.provider, item.model);
          if (ref !== '—' && !seen.has(ref)) {
            seen.add(ref);
            opts.push({
              value: ref,
              label: item.label && item.label !== item.model ? `${ref} (${item.label})` : ref,
            });
          }
        }
        setModelOptions(opts);
      })
      .catch(() => {
        // 模型目录接口可选，失败不阻断手工输入 provider/model。
      });
    return () => controller.abort();
  }, [open]);

  // 合并基线模型到下拉建议顶部，便于快速引用或对照切换。
  const autoCompleteOptions = useMemo(() => {
    const baselineRef = sourceCall
      ? formatProviderModelRef(sourceCall.providerId, sourceCall.model)
      : null;
    const list = [...modelOptions];
    if (baselineRef && baselineRef !== '—' && !list.some((o) => o.value === baselineRef)) {
      list.unshift({ value: baselineRef, label: `${baselineRef} (${copy.baselineLabel})` });
    }
    const query = providerRef.trim().toLowerCase();
    if (!query) return list;
    return list.filter(
      (opt) =>
        opt.value.toLowerCase().includes(query) || opt.label.toLowerCase().includes(query),
    );
  }, [modelOptions, sourceCall, providerRef, copy.baselineLabel]);

  const handleCopy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        message.success(copy.copiedToast);
      } catch {
        message.error(copy.copyFailedToast);
      }
    },
    [copy.copiedToast, copy.copyFailedToast],
  );

  const handleReset = useCallback(() => {
    setProviderRef('');
    setTemperature(null);
    setMaxTokens(null);
    setSystemPrompt('');
    setValidationError(null);
    setRequestError(null);
  }, []);

  const handleCancelRun = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
  }, []);

  const handleRunReplay = useCallback(async () => {
    if (!sessionId) {
      setValidationError(copy.noSessionError);
      return;
    }
    if (typeof stepSeq !== 'number' || !Number.isInteger(stepSeq) || stepSeq < 1) {
      setValidationError(copy.stepRequiredError);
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
      (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 16384)
    ) {
      setValidationError(copy.maxTokensRangeError);
      return;
    }

    setValidationError(null);
    setRequestError(null);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);

    try {
      const payload: ReplayDryRunPayload = {
        upToStepSeq: stepSeq,
        ...(providerRef.trim() ? { overrideProviderRef: providerRef.trim() } : {}),
        ...(temperature !== null ? { overrideTemperature: temperature } : {}),
        ...(systemPrompt.trim() ? { overrideSystemPrompt: systemPrompt.trim() } : {}),
        ...(maxTokens !== null ? { maxTokens } : {}),
      };
      const res = await runSessionReplayDryRun(sessionId, payload, controller.signal);
      if (controller.signal.aborted) return;
      setResult(res);
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      setRequestError(getErrMsg(err, copy.requestFailedTitle));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setRunning(false);
      }
    }
  }, [
    sessionId,
    stepSeq,
    temperature,
    maxTokens,
    providerRef,
    systemPrompt,
    copy.noSessionError,
    copy.stepRequiredError,
    copy.temperatureRangeError,
    copy.maxTokensRangeError,
    copy.requestFailedTitle,
  ]);

  const baselineRefText = sourceCall
    ? formatProviderModelRef(sourceCall.providerId, sourceCall.model)
    : null;

  const sideEffects = result?.sideEffects ?? null;
  const comparison = result?.comparison ?? null;
  const textDiff = comparison?.textDiff ?? null;

  const preBlockStyle: React.CSSProperties = {
    margin: 0,
    padding: 12,
    borderRadius: token.borderRadius,
    background: token.colorFillAlter,
    border: `1px solid ${token.colorBorderSecondary}`,
    maxHeight: 320,
    overflowY: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    fontFamily: 'var(--font-mono, "Fira Code", ui-monospace, SFMono-Regular, monospace)',
    fontSize: 12.5,
    lineHeight: 1.6,
    color: token.colorText,
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={isMobile ? '98vw' : 1120}
      destroyOnHidden
      footer={null}
      styles={{
        body: {
          maxHeight: '78vh',
          overflowY: 'auto',
          paddingTop: 12,
        },
      }}
      title={
        <Space size={8} wrap>
          <ExperimentOutlined style={{ color: token.colorPrimary }} />
          <span>{copy.modalTitle}</span>
          {stepSeq != null ? (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {copy.stepBadge(stepSeq)}
            </Tag>
          ) : null}
          {result ? (() => {
            const meta = statusTagMeta(result.status, copy);
            return (
              <Tag color={meta.color} icon={meta.icon} style={{ marginInlineEnd: 0 }}>
                {meta.label}
              </Tag>
            );
          })() : null}
        </Space>
      }
    >
      <div data-testid="session-replay-diff-modal" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* 顶部醒目蓝色零副作用安全标识 */}
        <Alert
          type="info"
          showIcon
          icon={<SafetyCertificateOutlined style={{ fontSize: 18 }} />}
          data-testid="replay-zero-side-effect-banner"
          style={{
            borderColor: token.colorInfoBorder,
            background: token.colorInfoBg,
          }}
          title={
            <Text strong style={{ color: token.colorInfoText }}>
              {copy.safetyBannerTitle}
            </Text>
          }
          description={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 2 }}>
              <Text type="secondary" style={{ fontSize: 12.5 }}>
                {copy.safetyBannerDesc}
              </Text>
              {sideEffects ? (
                <Space size={[6, 6]} wrap data-testid="replay-side-effects-guard">
                  <Tag
                    color={sideEffects.databaseMutations === 0 ? 'green' : 'red'}
                    icon={<CheckCircleOutlined />}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.guardDbMutations(sideEffects.databaseMutations)}
                  </Tag>
                  <Tag
                    color={sideEffects.toolExecutions === 0 ? 'green' : 'red'}
                    icon={<CheckCircleOutlined />}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.guardToolExecutions(sideEffects.toolExecutions)}
                  </Tag>
                  {sideEffects.toolsDisabled ? (
                    <Tag color="blue" icon={<SafetyCertificateOutlined />} style={{ marginInlineEnd: 0 }}>
                      {copy.guardToolsDisabled}
                    </Tag>
                  ) : null}
                  {!sideEffects.ledgerSessionPolluted ? (
                    <Tag color="cyan" icon={<CheckCircleOutlined />} style={{ marginInlineEnd: 0 }}>
                      {copy.guardLedgerClean}
                    </Tag>
                  ) : null}
                </Space>
              ) : null}
            </div>
          }
        />

        {/* 参数配置区 */}
        <Card
          size="small"
          title={
            <Space size={8} wrap>
              <Text strong>{copy.configTitle}</Text>
              {baselineRefText && baselineRefText !== '—' ? (
                <Tag color="default" style={{ marginInlineEnd: 0, fontWeight: 400 }}>
                  {copy.baselineLabel}: <Text code style={{ fontSize: 12 }}>{baselineRefText}</Text>
                </Tag>
              ) : null}
            </Space>
          }
          extra={
            <Button
              size="small"
              type="text"
              icon={<ReloadOutlined />}
              onClick={handleReset}
              disabled={running}
              data-testid="replay-reset-btn"
            >
              {copy.resetButton}
            </Button>
          }
        >
          <Row gutter={[12, 12]}>
            <Col xs={24} md={8}>
              <div style={{ marginBottom: 4 }}>
                <Text strong style={{ fontSize: 12.5 }}>
                  {copy.stepLabel}
                </Text>
              </div>
              {steps.length > 0 ? (
                <Select<number>
                  style={{ width: '100%' }}
                  value={stepSeq ?? undefined}
                  onChange={(val) => setStepSeq(val)}
                  placeholder={copy.stepPlaceholder}
                  disabled={running}
                  showSearch
                  optionFilterProp="label"
                  data-testid="replay-step-select"
                  options={steps.map((s) => ({
                    value: s.seq,
                    label: copy.stepOption(s),
                  }))}
                />
              ) : (
                <InputNumber
                  style={{ width: '100%' }}
                  min={1}
                  precision={0}
                  value={stepSeq}
                  onChange={(val) => setStepSeq(typeof val === 'number' ? val : null)}
                  placeholder={copy.stepPlaceholder}
                  disabled={running}
                  data-testid="replay-step-input"
                />
              )}
            </Col>

            <Col xs={24} md={8}>
              <div style={{ marginBottom: 4 }}>
                <Text strong style={{ fontSize: 12.5 }}>
                  {copy.providerRefLabel}
                </Text>
              </div>
              <AutoComplete
                style={{ width: '100%' }}
                value={providerRef}
                onChange={(val) => setProviderRef(val)}
                options={autoCompleteOptions}
                disabled={running}
                allowClear
                data-testid="replay-provider-ref-input"
              >
                <Input
                  maxLength={128}
                  placeholder={copy.providerRefPlaceholder}
                />
              </AutoComplete>
              <Text type="secondary" style={{ fontSize: 11.5 }}>
                {copy.providerRefHelp}
              </Text>
            </Col>

            <Col xs={12} md={4}>
              <div style={{ marginBottom: 4 }}>
                <Text strong style={{ fontSize: 12.5 }}>
                  {copy.temperatureLabel}
                </Text>
              </div>
              <InputNumber
                style={{ width: '100%' }}
                min={0}
                max={2}
                step={0.1}
                value={temperature}
                onChange={(val) => setTemperature(typeof val === 'number' ? val : null)}
                placeholder={copy.temperaturePlaceholder}
                disabled={running}
                data-testid="replay-temperature-input"
              />
              <Space size={4} style={{ marginTop: 4 }} wrap>
                {TEMPERATURE_PRESETS.map((preset) => (
                  <Tag
                    key={preset}
                    color={temperature === preset ? 'blue' : 'default'}
                    style={{
                      marginInlineEnd: 0,
                      cursor: running ? 'not-allowed' : 'pointer',
                      fontSize: 11,
                      lineHeight: '16px',
                      paddingInline: 5,
                    }}
                    onClick={() => {
                      if (!running) setTemperature(temperature === preset ? null : preset);
                    }}
                  >
                    {preset.toFixed(1)}
                  </Tag>
                ))}
              </Space>
            </Col>

            <Col xs={12} md={4}>
              <div style={{ marginBottom: 4 }}>
                <Text strong style={{ fontSize: 12.5 }}>
                  {copy.maxTokensLabel}
                </Text>
              </div>
              <InputNumber
                style={{ width: '100%' }}
                min={1}
                max={16384}
                step={256}
                precision={0}
                value={maxTokens}
                onChange={(val) => setMaxTokens(typeof val === 'number' ? val : null)}
                placeholder={copy.maxTokensPlaceholder}
                disabled={running}
                data-testid="replay-max-tokens-input"
              />
            </Col>

            <Col xs={24}>
              <div style={{ marginBottom: 4 }}>
                <Text strong style={{ fontSize: 12.5 }}>
                  {copy.systemPromptLabel}
                </Text>
              </div>
              <Input.TextArea
                rows={3}
                maxLength={32768}
                showCount
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder={copy.systemPromptPlaceholder}
                disabled={running}
                data-testid="replay-system-prompt-input"
              />
            </Col>
          </Row>

          {validationError ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 12 }}
              title={validationError}
              data-testid="replay-validation-error"
            />
          ) : null}

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              alignItems: 'center',
              gap: 8,
              marginTop: 14,
            }}
          >
            {running ? (
              <Button
                danger
                icon={<StopOutlined />}
                onClick={handleCancelRun}
                data-testid="replay-cancel-btn"
              >
                {copy.cancelRunButton}
              </Button>
            ) : null}
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              loading={running}
              onClick={() => void handleRunReplay()}
              disabled={!sessionId}
              data-testid="replay-run-btn"
            >
              {running ? copy.runningButton : copy.runButton}
            </Button>
          </div>
        </Card>

        {/* 网络 / HTTP 请求异常 */}
        {requestError ? (
          <Alert
            type="error"
            showIcon
            title={copy.requestFailedTitle}
            description={requestError}
            data-testid="replay-request-error"
          />
        ) : null}

        {/* 运行中状态 */}
        {running ? (
          <Card size="small">
            <div style={{ padding: '28px 16px', textAlign: 'center' }}>
              <Spin size="large" />
              <div style={{ marginTop: 12 }}>
                <Text type="secondary">{copy.runningHint}</Text>
              </div>
            </div>
          </Card>
        ) : null}

        {/* 未运行前的引导态 */}
        {!running && !result && !requestError ? (
          <Card size="small">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={copy.idleHint}
            />
          </Card>
        ) : null}

        {/* 回放结果区域 */}
        {!running && result ? (
          <>
            {/* 不可用 / 失败结构化说明 */}
            {result.status !== 'completed' && result.unavailableReason ? (
              <Alert
                type={result.status === 'unavailable' ? 'warning' : 'error'}
                showIcon
                title={
                  result.status === 'unavailable' ? copy.unavailableTitle : copy.failedTitle
                }
                description={result.unavailableReason}
                data-testid="replay-unavailable-alert"
              />
            ) : null}

            {/* 后端提示 / 降级说明 */}
            {result.warnings.length > 0 ? (
              <Alert
                type="warning"
                showIcon
                title={copy.warningsTitle}
                description={
                  <ul style={{ margin: '4px 0 0', paddingInlineStart: 18 }}>
                    {result.warnings.map((w, idx) => (
                      <li key={idx} style={{ fontSize: 12.5 }}>
                        {w}
                      </li>
                    ))}
                  </ul>
                }
                data-testid="replay-warnings-alert"
              />
            ) : null}

            {/* 延迟 / Token / 成本 / 文本相似度 Delta 徽标区 */}
            {comparison ? (
              <Row gutter={[10, 10]} data-testid="replay-delta-strip">
                <Col xs={12} md={6}>
                  <Card size="small" styles={{ body: { padding: '10px 12px' } }}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                      {copy.deltaLatency}
                    </Text>
                    <Space size={6} wrap>
                      <Tag
                        color={deltaTagColor(comparison.latencyDeltaMs, true)}
                        style={{ marginInlineEnd: 0, fontWeight: 600, fontSize: 13 }}
                        data-testid="replay-delta-latency"
                      >
                        {formatSignedLatencyDeltaMs(comparison.latencyDeltaMs)}
                      </Tag>
                      {comparison.latencyDeltaPct !== null ? (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          ({comparison.latencyDeltaPct > 0 ? '+' : ''}
                          {comparison.latencyDeltaPct.toFixed(1)}%)
                        </Text>
                      ) : null}
                    </Space>
                  </Card>
                </Col>

                <Col xs={12} md={6}>
                  <Card size="small" styles={{ body: { padding: '10px 12px' } }}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                      {copy.deltaTokensOut}
                    </Text>
                    <Tooltip title={copy.deltaTokensInTooltip(comparison.tokensInDelta)}>
                      <Tag
                        color={deltaTagColor(comparison.tokensOutDelta, false)}
                        style={{ marginInlineEnd: 0, fontWeight: 600, fontSize: 13 }}
                        data-testid="replay-delta-tokens-out"
                      >
                        {formatSignedInteger(comparison.tokensOutDelta)} tok
                      </Tag>
                    </Tooltip>
                  </Card>
                </Col>

                <Col xs={12} md={6}>
                  <Card size="small" styles={{ body: { padding: '10px 12px' } }}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                      {copy.deltaCost}
                    </Text>
                    <Tag
                      color={deltaTagColor(comparison.costDeltaMicroUsd, true)}
                      style={{ marginInlineEnd: 0, fontWeight: 600, fontSize: 13 }}
                      data-testid="replay-delta-cost"
                    >
                      {formatSignedCostDeltaMicroUsd(comparison.costDeltaMicroUsd, copy.unpriced)}
                    </Tag>
                  </Card>
                </Col>

                <Col xs={12} md={6}>
                  <Card size="small" styles={{ body: { padding: '10px 12px' } }}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                      {copy.deltaSimilarity}
                    </Text>
                    {comparison.textDiff.identical ? (
                      <Tag color="green" style={{ marginInlineEnd: 0, fontWeight: 600, fontSize: 13 }}>
                        {copy.identicalBadge}
                      </Tag>
                    ) : (
                      <Space size={4} wrap>
                        <Tag color="blue" style={{ marginInlineEnd: 0, fontWeight: 600, fontSize: 13 }}>
                          {(comparison.textDiff.similarityRatio * 100).toFixed(1)}%
                        </Tag>
                        <Tag color="green" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                          +{comparison.textDiff.addedLines}
                        </Tag>
                        <Tag color="red" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                          -{comparison.textDiff.removedLines}
                        </Tag>
                      </Space>
                    )}
                  </Card>
                </Col>
              </Row>
            ) : null}

            {/* 并排对比：原历史输出 vs What-If 回放输出 */}
            <Row gutter={[14, 14]} data-testid="replay-side-by-side">
              {/* 左侧：原历史输出 */}
              <Col xs={24} lg={12}>
                <Card
                  size="small"
                  style={{ height: '100%' }}
                  title={
                    <Space size={6} wrap>
                      <Text strong>{copy.originalPanelTitle}</Text>
                      {result.original ? (
                        <>
                          <Tag style={{ marginInlineEnd: 0 }}>
                            #{result.original.stepSeq}
                          </Tag>
                          <Tag color="default" style={{ marginInlineEnd: 0 }}>
                            {formatProviderModelRef(
                              result.original.provider,
                              result.original.model,
                            )}
                          </Tag>
                        </>
                      ) : null}
                    </Space>
                  }
                  extra={
                    result.original?.content ? (
                      <Button
                        size="small"
                        type="text"
                        icon={<CopyOutlined />}
                        onClick={() => void handleCopy(result.original?.content ?? '')}
                      >
                        {copy.copyText}
                      </Button>
                    ) : null
                  }
                >
                  {result.original ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <Space size={[6, 6]} wrap>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {copy.metricLatency}: {formatTraceLatencyMs(result.original.latencyMs)}
                        </Tag>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {copy.metricTtft}: {formatTraceLatencyMs(result.original.ttftMs)}
                        </Tag>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {copy.metricTps}: {formatTraceTps(result.original.outputTps)}
                        </Tag>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {copy.metricTokens}: {groupDigits(result.original.tokensIn)} /{' '}
                          {groupDigits(result.original.cachedTokens)} /{' '}
                          {groupDigits(result.original.tokensOut)}
                        </Tag>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {copy.metricCost}:{' '}
                          {formatTraceCostMicroUsd(result.original.costMicroUsd, copy.unpriced)}
                        </Tag>
                      </Space>

                      <Text type="secondary" style={{ fontSize: 11.5 }}>
                        {formatDateTime(result.original.createdAt)}
                      </Text>

                      {result.original.toolCallCount > 0 ? (
                        <Space size={[4, 4]} wrap>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            <ToolOutlined /> {copy.historicalTools} ({result.original.toolCallCount}):
                          </Text>
                          {result.original.toolCallNames.map((name, idx) => (
                            <Tag key={`${name}-${idx}`} color="geekblue" style={{ marginInlineEnd: 0 }}>
                              {name}
                            </Tag>
                          ))}
                        </Space>
                      ) : null}

                      <pre style={preBlockStyle} data-testid="replay-original-content">
                        {result.original.content || copy.emptyContent}
                      </pre>
                    </div>
                  ) : (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={copy.noOriginalReply}
                    />
                  )}
                </Card>
              </Col>

              {/* 右侧：What-If 回放输出 */}
              <Col xs={24} lg={12}>
                <Card
                  size="small"
                  style={{
                    height: '100%',
                    borderColor:
                      result.status === 'completed'
                        ? token.colorPrimaryBorder
                        : token.colorBorderSecondary,
                  }}
                  title={
                    <Space size={6} wrap>
                      <Text strong>{copy.replayPanelTitle}</Text>
                      {result.candidate ? (
                        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                          {formatProviderModelRef(
                            result.candidate.provider,
                            result.candidate.model,
                          )}
                        </Tag>
                      ) : null}
                      {result.appliedOverrides.temperature !== null ? (
                        <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                          T={result.appliedOverrides.temperature}
                        </Tag>
                      ) : null}
                      {result.appliedOverrides.systemPromptOverridden ? (
                        <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                          {copy.overridePromptTag}
                        </Tag>
                      ) : null}
                    </Space>
                  }
                  extra={
                    result.candidate?.content ? (
                      <Button
                        size="small"
                        type="text"
                        icon={<CopyOutlined />}
                        onClick={() => void handleCopy(result.candidate?.content ?? '')}
                      >
                        {copy.copyText}
                      </Button>
                    ) : null
                  }
                >
                  {result.candidate ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <Space size={[6, 6]} wrap>
                        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                          {copy.metricLatency}: {formatTraceLatencyMs(result.candidate.durationMs)}
                        </Tag>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {copy.metricTtft}: {formatTraceLatencyMs(result.candidate.ttftMs)}
                        </Tag>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {copy.metricTps}: {formatTraceTps(result.candidate.outputTps)}
                        </Tag>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {copy.metricTokens}: {groupDigits(result.candidate.tokensIn)} /{' '}
                          {groupDigits(result.candidate.cachedTokens)} /{' '}
                          {groupDigits(result.candidate.tokensOut)}
                        </Tag>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {copy.metricCache}: {formatCacheHitPercent(result.candidate.cacheHitRate)}
                        </Tag>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {copy.metricCost}:{' '}
                          {formatTraceCostMicroUsd(
                            result.candidate.estimatedCostMicroUsd,
                            copy.unpriced,
                          )}
                        </Tag>
                      </Space>

                      {result.candidate.observedToolCalls.length > 0 ? (
                        <Alert
                          type="warning"
                          showIcon
                          title={copy.observedToolsTitle}
                          description={
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <Text type="secondary" style={{ fontSize: 12 }}>
                                {copy.observedToolsNote}
                              </Text>
                              {result.candidate.observedToolCalls.map((tc) => (
                                <div key={tc.id} style={{ fontSize: 12 }}>
                                  <Tag color="orange" style={{ marginInlineEnd: 6 }}>
                                    {tc.name}
                                  </Tag>
                                  <Text code style={{ fontSize: 11.5 }}>
                                    {tc.argumentsPreview || '{}'}
                                  </Text>
                                </div>
                              ))}
                            </div>
                          }
                        />
                      ) : null}

                      <pre style={preBlockStyle} data-testid="replay-candidate-content">
                        {result.candidate.content || copy.emptyContent}
                      </pre>
                    </div>
                  ) : (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={result.unavailableReason || copy.noCandidateReply}
                    />
                  )}
                </Card>
              </Col>
            </Row>

            {/* 行级增删 textDiff 视图 */}
            {textDiff ? (
              <Card
                size="small"
                data-testid="replay-text-diff-card"
                title={
                  <Space size={8} wrap>
                    <DiffOutlined style={{ color: token.colorPrimary }} />
                    <Text strong>{copy.textDiffTitle}</Text>
                    <Tag color="green" style={{ marginInlineEnd: 0 }}>
                      +{textDiff.addedLines}
                    </Tag>
                    <Tag color="red" style={{ marginInlineEnd: 0 }}>
                      -{textDiff.removedLines}
                    </Tag>
                  </Space>
                }
                extra={
                  <Space size={10} wrap>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.diffLinesMeta(
                        textDiff.originalLines,
                        textDiff.candidateLines,
                        textDiff.unchangedLines,
                      )}
                    </Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.diffCharsMeta(
                        textDiff.originalChars,
                        textDiff.candidateChars,
                        textDiff.charDelta,
                      )}
                    </Text>
                  </Space>
                }
              >
                <div style={{ marginBottom: 10 }}>
                  <Text type="secondary" style={{ fontSize: 12.5 }}>
                    {textDiff.summary}
                  </Text>
                </div>

                {textDiff.identical ? (
                  <Alert
                    type="success"
                    showIcon
                    title={copy.diffIdenticalMsg}
                    data-testid="replay-diff-identical"
                  />
                ) : textDiff.hunks.length === 0 ? (
                  <Text type="secondary">{copy.diffNoHunksMsg}</Text>
                ) : (
                  <div
                    data-testid="replay-diff-hunks"
                    style={{
                      borderRadius: token.borderRadius,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      overflow: 'hidden',
                      maxHeight: 280,
                      overflowY: 'auto',
                      fontFamily:
                        'var(--font-mono, "Fira Code", ui-monospace, SFMono-Regular, monospace)',
                      fontSize: 12,
                      lineHeight: 1.55,
                    }}
                  >
                    {textDiff.hunks.map((hunk, idx) => {
                      const isAdded = hunk.type === 'added';
                      return (
                        <div
                          key={`${hunk.type}-${idx}`}
                          data-diff-type={hunk.type}
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 8,
                            padding: '4px 10px',
                            background: isAdded ? token.colorSuccessBg : token.colorErrorBg,
                            borderLeft: `3px solid ${
                              isAdded ? token.colorSuccess : token.colorError
                            }`,
                            borderBottom:
                              idx < textDiff.hunks.length - 1
                                ? `1px solid ${token.colorBorderSecondary}`
                                : undefined,
                          }}
                        >
                          <span
                            style={{
                              flexShrink: 0,
                              width: 14,
                              fontWeight: 700,
                              userSelect: 'none',
                              color: isAdded ? token.colorSuccessText : token.colorErrorText,
                            }}
                          >
                            {isAdded ? '+' : '-'}
                          </span>
                          <span
                            style={{
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                              color: token.colorText,
                            }}
                          >
                            {hunk.text}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            ) : null}

            {/* 可折叠：脱敏重建上下文预览 */}
            {result.promptPreview ? (
              <Collapse
                size="small"
                items={[
                  {
                    key: 'prompt-preview',
                    label: (
                      <Space size={8} wrap>
                        <Text strong style={{ fontSize: 12.5 }}>
                          {copy.promptPreviewTitle(
                            result.promptPreview.messageCount,
                            result.promptPreview.totalChars,
                          )}
                        </Text>
                        <Tag
                          color={
                            result.promptPreview.systemPromptSource === 'override'
                              ? 'cyan'
                              : 'default'
                          }
                          style={{ marginInlineEnd: 0 }}
                        >
                          {result.promptPreview.systemPromptSource === 'override'
                            ? copy.promptSourceOverride
                            : copy.promptSourceDefault}
                        </Tag>
                      </Space>
                    ),
                    children: (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {result.promptPreview.contextStepSeqs.length > 0 ? (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.contextStepsLabel}:{' '}
                            {result.promptPreview.contextStepSeqs.map((s) => `#${s}`).join(', ')}
                          </Text>
                        ) : null}
                        {result.promptPreview.messages.map((msg, idx) => (
                          <div
                            key={`${msg.role}-${idx}`}
                            style={{
                              padding: '8px 10px',
                              borderRadius: token.borderRadiusSM,
                              background: token.colorFillAlter,
                              border: `1px solid ${token.colorBorderSecondary}`,
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                marginBottom: 4,
                              }}
                            >
                              <Space size={6}>
                                <Tag
                                  color={
                                    msg.role === 'system'
                                      ? 'purple'
                                      : msg.role === 'user'
                                        ? 'blue'
                                        : msg.role === 'assistant'
                                          ? 'green'
                                          : 'orange'
                                  }
                                  style={{ marginInlineEnd: 0 }}
                                >
                                  {msg.role}
                                </Tag>
                                {msg.sourceStepSeq != null ? (
                                  <Text type="secondary" style={{ fontSize: 11.5 }}>
                                    #{msg.sourceStepSeq}
                                  </Text>
                                ) : null}
                              </Space>
                              <Text type="secondary" style={{ fontSize: 11.5 }}>
                                {groupDigits(msg.charCount)} chars
                              </Text>
                            </div>
                            <div
                              style={{
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                                fontSize: 12,
                                color: token.colorText,
                              }}
                            >
                              {msg.content}
                            </div>
                          </div>
                        ))}
                      </div>
                    ),
                  },
                ]}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
