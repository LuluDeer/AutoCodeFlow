import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Alert, Button, Card, Collapse, Empty, Input, InputNumber, Modal,
  Select, Slider, Space, Switch, Tabs, Tag, Tooltip, Typography, theme,
} from 'antd';
import {
  CheckCircleOutlined, CheckOutlined, ClockCircleOutlined, CloseCircleOutlined,
  CopyOutlined, DollarOutlined, ExperimentOutlined, EyeInvisibleOutlined,
  EyeOutlined, ReloadOutlined, SafetyCertificateOutlined, SendOutlined,
  SlidersOutlined, StopOutlined, ThunderboltOutlined, TrophyOutlined, WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  ARENA_MAX_MODELS, ARENA_MAX_TOKENS_LIMIT, ARENA_MIN_MODELS,
  ARENA_PROMPT_MAX_LENGTH, ARENA_SYSTEM_PROMPT_MAX_LENGTH, agentArenaApi,
  compareModelsInArena, isArenaCandidateSucceeded, normalizeArenaModelRefs,
  resolveCandidateCompletionTokens, resolveCandidateCostMicroUsd, resolveCandidateError,
  resolveCandidateLatencyMs, resolveCandidateModel, resolveCandidatePromptTokens,
  resolveCandidateProvider, revealArenaRun, voteArenaRun,
} from '../../api/agentArena';
import {
  formatProviderModelRef, formatTraceCostMicroUsd, formatTraceLatencyMs, formatTraceTps,
} from '../../api/sessionDiagnostics';
import {
  formatContextWindow, listAvailableModels, SESSION_MODEL_ALIAS_KEYS,
  type AvailableModelsResponse, type SessionModelAlias,
} from '../../api/sessionModelPref';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { message } from '../../utils/toast';
import MarkdownView from '../MarkdownView';
import { Skeleton } from '../feedback/Skeleton';
import { useReducedMotion } from '../feedback/useReducedMotion';
import ArenaLeaderboardTab, {
  ArenaVoteBar, EloDeltaBadge, type ArenaRevealedLane, type ArenaVoteResponse,
} from './ArenaLeaderboardTab';

const { Text } = Typography;

// ── 后端 FEAT-MULTI-MODEL-ARENA / BLIND-ELO 契约类型（api/agentArena.ts 仅重导出）──

export type ArenaLaneKey = 'A' | 'B' | 'C' | 'D';
export type ArenaVoteWinnerLane = ArenaLaneKey | 'tie' | 'both_bad';

export interface ArenaComparePayload {
  prompt: string; systemPrompt?: string; modelRefs: string[];
  temperature?: number; maxTokens?: number; sessionId?: string; blindMode?: boolean;
}

export type ArenaCandidateStatus =
  | 'ok' | 'error' | 'succeeded' | 'completed' | 'failed' | 'timeout' | 'unavailable' | (string & {});

export interface ArenaCandidateResult {
  laneKey?: ArenaLaneKey; blindMasked?: boolean; modelRef: string;
  resolvedProvider?: string | null; resolvedModel?: string | null;
  provider?: string | null; model?: string | null;
  status: ArenaCandidateStatus; content?: string | null;
  errorMessage?: string | null; error?: string | null; errorCode?: string | null;
  latencyMs?: number | null; durationMs?: number | null; ttftMs?: number | null;
  outputTps?: number | null; promptTokens?: number | null; tokensIn?: number | null;
  completionTokens?: number | null; tokensOut?: number | null; cachedTokens?: number | null;
  estimatedCostMicroUsd?: number | null; costMicroUsd?: number | null; finishReason?: string | null;
}

export interface ArenaCompareSideEffects { toolsDisabled: true; sessionMutated: false; }

export interface ArenaCompareSummary {
  fastestModelRef?: string | null; fastestLaneKey?: ArenaLaneKey | null; cheapestModelRef?: string | null;
  succeededCount: number; failedCount: number; totalWallMs: number; sideEffects: ArenaCompareSideEffects;
}

export interface ArenaCompareResponse {
  results: ArenaCandidateResult[]; summary: ArenaCompareSummary;
  sessionId?: string; contextMessageCount?: number;
  arenaRunId?: string; blindMode?: boolean; revealed?: boolean;
}

export interface MultiModelArenaModalProps {
  open: boolean; onClose: () => void; sessionId?: string | null;
  employeeId?: string | null; initialPrompt?: string;
  onAdoptAnswer?: (content: string, modelRef: string) => void;
}

interface ArenaPreset { id: string; label: string; description: string; modelRefs: string[]; }
interface SelectGroup { label: string; options: Array<{ value: string; searchText: string; label: React.ReactNode }>; }

const COPY_ZH = {
  modalTitle: '多模型并行对比竞技场', tabCompare: '模型竞技', tabLeaderboard: 'Elo 排行榜',
  safetyBadge: '零副作用隔离演练 · 工具已禁用 · 不改动原会话',
  safetyTooltip: '并行调用所选模型时强制传入 tools=[]，绝不执行外部工具，也绝不向原会话写入步骤或修改状态。',
  modelsLabel: '对比模型 / 别名（2–4 个）', modelsAriaLabel: '选择 2 至 4 个待对比的模型或别名',
  modelsPlaceholder: '选择 2–4 个模型或别名，也支持直接输入 provider/model 后回车添加',
  modelsCountBadge: (c: number, m: number) => `${c} / ${m}`, quickPresetsLabel: '快速组合',
  presetFastVsReasoning: '速度 vs 推理', presetFastVsReasoningDesc: '快速档位与深度推理档位同题对照',
  presetAllTiers: '全档位三联', presetAllTiersDesc: '同时对比快速、均衡与推理三个标准档位',
  presetCrossProvider: '跨厂商优选', presetCrossProviderDesc: '自动从不同提供商挑选健康可用模型并行对比',
  blindModeLabel: '盲测模式', blindActiveBadge: '盲测遮罩中', blindRevealedBadge: '已揭晓模型',
  blindModeTooltip: '加密随机洗牌为 Candidate A/B/C/D 并隐藏模型名与费用，直到投票或点击「揭晓模型」，消除品牌偏见。',
  blindCandidateName: (lane: ArenaLaneKey) => `Candidate ${lane}`, blindCostHidden: '盲测隐藏',
  revealedToast: '已揭晓全部通道真实模型身份', revealFailedFallback: '揭晓模型失败，请稍后重试。',
  aliasGroupLabel: '标准档位别名', concreteGroupLabel: '可用具体模型',
  aliasNames: { fast: '快速档位', balanced: '均衡档位', reasoning: '推理档位' } as Record<SessionModelAlias, string>,
  aliasNotConfigured: '未配置', cooldownTag: '冷却中', unhealthyTag: '异常',
  maxModelsToast: (m: number) => `单次并行对比最多选择 ${m} 个模型`,
  promptLabel: '对比提示词', promptPlaceholder: '输入待评测的问题或指令，所有所选模型将同时独立作答…',
  shortcutHint: '按 Ctrl / Cmd + Enter 快速启动对比', advancedTitle: '高级参数',
  temperatureLabel: '采样温度（0 – 2）', temperatureDefault: '默认', temperatureReset: '恢复默认',
  maxTokensLabel: '最大输出 Token', maxTokensPlaceholder: '默认（1 – 8192）',
  systemPromptLabel: '系统提示词（可选）',
  systemPromptPlaceholder: '可选；填入后将统一作为本次并行对比各路候选模型的系统提示词。',
  includeSessionLabel: '附带当前会话上下文', includeSessionDisabledTip: '仅在已打开具体会话时可启用。',
  includeSessionHint: '仅只读引用当前会话背景，绝不向原会话写入任何新步骤。',
  includeSessionChip: '含会话上下文', systemPromptChip: '含系统提示词',
  runButton: '开始并行对比', runningButton: '正在并行对比中…', cancelButton: '取消对比', clearButton: '清空结果', retryButton: '重试',
  promptRequiredError: '请先输入对比提示词。', temperatureRangeError: '采样温度必须位于 0 至 2 之间。',
  modelsRangeError: (min: number, max: number) => `请选择 ${min} 至 ${max} 个待对比模型或别名。`,
  maxTokensRangeError: (max: number) => `最大输出 Token 必须为 1 至 ${groupDigits(max)} 之间的整数。`,
  requestFailedTitle: '多模型并行对比请求失败', requestFailedFallback: '并行对比请求失败，请稍后重试。',
  summarySucceeded: (ok: number, total: number) => `成功 ${ok} / ${total}`,
  summaryFailed: (n: number) => `失败 ${n} 路`, summaryWallTime: (f: string) => `总耗时 ${f}`,
  summaryContextMessages: (c: number) => `附带 ${c} 条会话上下文`,
  guardToolsDisabled: '工具已禁用', guardSessionUntouched: '原会话未改动', runningCardStatus: '并行推理中…',
  runningLiveAnnounce: (c: number) => `正在隔离环境中并行对比 ${c} 个模型（外部工具已禁用）。`,
  fastestBadge: '最快', cheapestBadge: '最省', winnerBadge: '胜出',
  truncatedBadge: '已截断', truncatedTooltip: '回复已触达 maxTokens 上限（finishReason: length）。',
  statusFailed: '失败', statusTimeout: '超时', statusUnavailable: '不可用',
  metricLatency: '端到端延迟', metricTtft: '首 Token', metricTokens: 'Token（入 / 出）', metricCost: '估算费用',
  tokensBreakdownTip: (ti: number, to: number, cached: number | null) =>
    cached != null && cached > 0
      ? `输入 ${groupDigits(ti)} · 输出 ${groupDigits(to)} · 缓存命中 ${groupDigits(cached)}`
      : `输入 ${groupDigits(ti)} · 输出 ${groupDigits(to)}`,
  tpsTip: (f: string) => `输出速率 ${f}`, unpriced: '未计价', emptyContent: '（空文本响应）',
  candidateFailedTitle: '该模型调用失败', candidateTimeoutTitle: '该模型响应超时',
  candidateUnavailableTitle: '该模型暂不可用', candidateUnknownError: '上游模型未返回有效文本结果。',
  copyButton: '复制回答', copiedButton: '已复制', copiedToast: '回答已复制到剪贴板', copyFailedToast: '复制到剪贴板失败',
  adoptButton: '采纳此回答到输入框', adoptedButton: '已采纳', adoptUnavailableTip: '当前视图未挂载输入框采纳回调',
  adoptedToast: (ref: string) => `已采纳 ${ref} 的回答到输入框`,
  voteFailedFallback: '提交投票失败，请稍后重试。', voteSuccessToast: '投票已记录，Elo 评分已更新',
  idleTitle: '多模型同题并行对比',
  idleDesc: '选择 2–4 个模型或别名并输入问题，即可在零副作用隔离环境中并排对比生成质量、延迟、TTFT、Token 与微美元费用。',
};

type ArenaCopy = typeof COPY_ZH;

const COPY_EN: ArenaCopy = {
  modalTitle: 'Multi-Model Parallel Arena', tabCompare: 'Arena Compare', tabLeaderboard: 'Elo Leaderboard',
  safetyBadge: 'Zero-Side-Effect Isolation · Tools Disabled · Session Untouched',
  safetyTooltip: 'Runs all selected models in parallel with tools=[] and never writes messages, approvals, or mutations to the active session.',
  modelsLabel: 'Models / Aliases (2–4)', modelsAriaLabel: 'Select 2 to 4 models or aliases to compare',
  modelsPlaceholder: 'Pick 2–4 models/aliases, or type provider/model and press Enter',
  modelsCountBadge: (c, m) => `${c} / ${m}`, quickPresetsLabel: 'Quick Presets',
  presetFastVsReasoning: 'Fast vs Reasoning', presetFastVsReasoningDesc: 'Compare fast tier against deep reasoning tier',
  presetAllTiers: 'All 3 Tiers', presetAllTiersDesc: 'Compare fast, balanced, and reasoning side by side',
  presetCrossProvider: 'Cross-Provider Mix', presetCrossProviderDesc: 'Automatically pick healthy models across distinct providers',
  blindModeLabel: 'Blind Mode', blindActiveBadge: 'Blind Active', blindRevealedBadge: 'Models Revealed',
  blindModeTooltip: 'Randomly shuffle lanes as Candidate A/B/C/D and hide model identity & cost until you vote or click Reveal Models.',
  blindCandidateName: (lane) => `Candidate ${lane}`, blindCostHidden: 'Hidden',
  revealedToast: 'Model identities revealed', revealFailedFallback: 'Unable to reveal models for this run.',
  aliasGroupLabel: 'Standard Aliases', concreteGroupLabel: 'Available Models',
  aliasNames: { fast: 'Fast', balanced: 'Balanced', reasoning: 'Reasoning' },
  aliasNotConfigured: 'Not configured', cooldownTag: 'Cooldown', unhealthyTag: 'Degraded',
  maxModelsToast: (m) => `You can compare at most ${m} models per run.`,
  promptLabel: 'Comparison Prompt', promptPlaceholder: 'Enter the prompt to evaluate across all selected models in parallel…',
  shortcutHint: 'Ctrl / Cmd + Enter to run', advancedTitle: 'Advanced Parameters',
  temperatureLabel: 'Temperature (0 – 2)', temperatureDefault: 'Default', temperatureReset: 'Use Default',
  maxTokensLabel: 'Max Output Tokens', maxTokensPlaceholder: 'Default (1 – 8192)',
  systemPromptLabel: 'System Prompt Override (Optional)',
  systemPromptPlaceholder: 'Optional system instructions applied identically to all candidate models in this arena run.',
  includeSessionLabel: 'Attach Current Session Context', includeSessionDisabledTip: 'Available when launched from an active session.',
  includeSessionHint: 'Read-only background from the current session; original session is never mutated.',
  includeSessionChip: 'Session Context', systemPromptChip: 'System Prompt',
  runButton: 'Run Comparison', runningButton: 'Comparing in Parallel…', cancelButton: 'Cancel', clearButton: 'Clear Results', retryButton: 'Retry',
  promptRequiredError: 'Please enter a prompt before starting the comparison.', temperatureRangeError: 'Temperature must be between 0 and 2.',
  modelsRangeError: (min, max) => `Please select between ${min} and ${max} models or aliases to compare.`,
  maxTokensRangeError: (max) => `Max output tokens must be an integer between 1 and ${groupDigits(max)}.`,
  requestFailedTitle: 'Arena Comparison Request Failed', requestFailedFallback: 'Unable to run multi-model comparison. Please try again.',
  summarySucceeded: (ok, total) => `Succeeded ${ok} / ${total}`,
  summaryFailed: (n) => `${n} failed`, summaryWallTime: (f) => `Wall time ${f}`,
  summaryContextMessages: (c) => `${c} session context msgs`,
  guardToolsDisabled: 'Tools Disabled', guardSessionUntouched: 'Session Untouched', runningCardStatus: 'Running…',
  runningLiveAnnounce: (c) => `Running parallel comparison across ${c} models with tools disabled.`,
  fastestBadge: 'Fastest', cheapestBadge: 'Cheapest', winnerBadge: 'Winner',
  truncatedBadge: 'Truncated', truncatedTooltip: 'Output hit the maxTokens limit (finishReason: length).',
  statusFailed: 'Failed', statusTimeout: 'Timeout', statusUnavailable: 'Unavailable',
  metricLatency: 'Latency', metricTtft: 'TTFT', metricTokens: 'Tokens', metricCost: 'Cost',
  tokensBreakdownTip: (ti, to, cached) =>
    cached != null && cached > 0
      ? `Input ${groupDigits(ti)} · Output ${groupDigits(to)} · Cached ${groupDigits(cached)}`
      : `Input ${groupDigits(ti)} · Output ${groupDigits(to)}`,
  tpsTip: (f) => `Throughput: ${f}`, unpriced: 'Unpriced', emptyContent: '(Empty text response)',
  candidateFailedTitle: 'Model Execution Failed', candidateTimeoutTitle: 'Model Timed Out',
  candidateUnavailableTitle: 'Model Unavailable', candidateUnknownError: 'The upstream model did not return a valid response.',
  copyButton: 'Copy', copiedButton: 'Copied', copiedToast: 'Answer copied to clipboard', copyFailedToast: 'Failed to copy to clipboard',
  adoptButton: 'Adopt', adoptedButton: 'Adopted', adoptUnavailableTip: 'Adopt callback is not connected in this view.',
  adoptedToast: (ref) => `Adopted answer from ${ref}`,
  voteFailedFallback: 'Unable to submit vote. Please try again.', voteSuccessToast: 'Vote recorded and Elo updated',
  idleTitle: 'Side-by-Side Multi-Model Arena',
  idleDesc: 'Choose 2–4 models or aliases, enter a prompt, and compare response quality, latency, TTFT, tokens, and cost in parallel with zero side effects.',
};

const ROW_BETWEEN: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 };
const COL_STYLE: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6 };
const OPTION_ROW: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 };
const ELLIPSIS_SPAN: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

function buildSelectOptions(catalog: AvailableModelsResponse | null, copy: ArenaCopy): SelectGroup[] {
  const aliasByKey = new Map((catalog?.aliases ?? []).map((item) => [item.alias, item]));
  const aliasGroup = SESSION_MODEL_ALIAS_KEYS.map((aliasKey) => {
    const info = aliasByKey.get(aliasKey);
    const targetText = info?.target ? formatProviderModelRef(info.target.provider, info.target.model) : null;
    const tierTitle = copy.aliasNames[aliasKey];
    return {
      value: aliasKey,
      searchText: [aliasKey, tierTitle, info?.label ?? '', targetText ?? ''].join(' ').toLowerCase(),
      label: (
        <div style={OPTION_ROW}>
          <span style={ELLIPSIS_SPAN}>
            <Text strong style={{ fontSize: 12.5 }}>{aliasKey}</Text>
            <Text type="secondary" style={{ fontSize: 12, marginInlineStart: 6 }}>{tierTitle}{targetText ? ` · ${targetText}` : ''}</Text>
          </span>
          {info && !info.configured ? <Tag color="default" style={{ marginInlineEnd: 0, fontSize: 11 }}>{copy.aliasNotConfigured}</Tag> : info && !info.healthy ? <Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 11 }}>{copy.unhealthyTag}</Tag> : null}
        </div>
      ),
    };
  });

  const seen = new Set<string>();
  const concreteGroup: SelectGroup['options'] = [];
  for (const item of catalog?.models ?? []) {
    const ref = formatProviderModelRef(item.provider, item.model);
    if (ref === '—' || seen.has(ref)) continue;
    seen.add(ref);
    const ctx = formatContextWindow(item.capabilities?.contextWindow);
    concreteGroup.push({
      value: ref,
      searchText: [ref, item.providerLabel, item.label, item.model, item.provider].filter(Boolean).join(' ').toLowerCase(),
      label: (
        <div style={OPTION_ROW}>
          <span style={ELLIPSIS_SPAN}>
            <Text style={{ fontSize: 12.5 }}>{ref}</Text>
            {item.label && item.label !== item.model ? <Text type="secondary" style={{ fontSize: 11.5, marginInlineStart: 6 }}>{item.label}</Text> : null}
          </span>
          <Space size={4} style={{ flexShrink: 0 }}>
            {ctx ? <Tag color="default" style={{ marginInlineEnd: 0, fontSize: 11 }}>{ctx}</Tag> : null}
            {item.inCooldown ? <Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 11 }}>{copy.cooldownTag}</Tag> : !item.healthy ? <Tag color="red" style={{ marginInlineEnd: 0, fontSize: 11 }}>{copy.unhealthyTag}</Tag> : null}
          </Space>
        </div>
      ),
    });
  }
  return concreteGroup.length > 0
    ? [{ label: copy.aliasGroupLabel, options: aliasGroup }, { label: copy.concreteGroupLabel, options: concreteGroup }]
    : [{ label: copy.aliasGroupLabel, options: aliasGroup }];
}

function candidateFailureMeta(status: ArenaCandidateStatus, copy: ArenaCopy) {
  if (status === 'timeout') return { color: 'orange', tag: copy.statusTimeout, title: copy.candidateTimeoutTitle, icon: <ClockCircleOutlined /> };
  if (status === 'unavailable') return { color: 'orange', tag: copy.statusUnavailable, title: copy.candidateUnavailableTitle, icon: <WarningOutlined /> };
  return { color: 'red', tag: copy.statusFailed, title: copy.candidateFailedTitle, icon: <CloseCircleOutlined /> };
}

function validateCompareArgs(
  cleanPrompt: string, cleanModels: string[], temperature: number | null, maxTokens: number | null, copy: ArenaCopy,
): string | null {
  if (!cleanPrompt) return copy.promptRequiredError;
  if (cleanModels.length < ARENA_MIN_MODELS || cleanModels.length > ARENA_MAX_MODELS) return copy.modelsRangeError(ARENA_MIN_MODELS, ARENA_MAX_MODELS);
  if (temperature !== null && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) return copy.temperatureRangeError;
  if (maxTokens !== null && (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > ARENA_MAX_TOKENS_LIMIT)) return copy.maxTokensRangeError(ARENA_MAX_TOKENS_LIMIT);
  return null;
}

function MetricTile({ label, value, tooltip, testId }: { label: string; value: React.ReactNode; tooltip?: string; testId?: string }) {
  const box = (
    <div data-testid={testId} style={{ padding: '4px 8px', borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-surface)', border: '1px solid var(--acf-color-border)' }}>
      <Text type="secondary" style={{ display: 'block', fontSize: 11 }}>{label}</Text>
      <Text strong style={{ fontSize: 12.5 }}>{value}</Text>
    </div>
  );
  return tooltip ? <Tooltip title={tooltip}>{box}</Tooltip> : box;
}

function ArenaSummaryBar({
  summary, totalCount, contextMessageCount, isRunBlind, isBlindUnrevealed, copy,
}: {
  summary: ArenaCompareSummary; totalCount: number; contextMessageCount?: number;
  isRunBlind: boolean; isBlindUnrevealed: boolean; copy: ArenaCopy;
}) {
  return (
    <div data-testid="arena-summary-bar" style={{ ...ROW_BETWEEN, padding: '8px 12px', borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-surface-raised)', border: '1px solid var(--acf-color-border)' }}>
      <Space size={[6, 6]} wrap>
        <Tag color={summary.failedCount === 0 ? 'green' : 'blue'} icon={<CheckCircleOutlined />} style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>{copy.summarySucceeded(summary.succeededCount, totalCount)}</Tag>
        {summary.failedCount > 0 ? <Tag color="red" icon={<CloseCircleOutlined />} style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>{copy.summaryFailed(summary.failedCount)}</Tag> : null}
        <Tag color="default" icon={<ClockCircleOutlined />} style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>{copy.summaryWallTime(formatTraceLatencyMs(summary.totalWallMs))}</Tag>
        {typeof contextMessageCount === 'number' && contextMessageCount > 0 ? <Tag color="blue" data-testid="arena-summary-context-count" style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>{copy.summaryContextMessages(contextMessageCount)}</Tag> : null}
        {isRunBlind ? <Tag color={isBlindUnrevealed ? 'purple' : 'green'} icon={isBlindUnrevealed ? <EyeInvisibleOutlined /> : <EyeOutlined />} style={{ marginInlineEnd: 0 }}>{isBlindUnrevealed ? copy.blindActiveBadge : copy.blindRevealedBadge}</Tag> : null}
      </Space>
      <Space size={[6, 6]} wrap data-testid="arena-side-effects-proof">
        {summary.sideEffects?.toolsDisabled ? <Tag color="cyan" icon={<SafetyCertificateOutlined />} style={{ marginInlineEnd: 0 }}>{copy.guardToolsDisabled}</Tag> : null}
        {summary.sideEffects?.sessionMutated === false ? <Tag color="green" icon={<CheckCircleOutlined />} style={{ marginInlineEnd: 0 }}>{copy.guardSessionUntouched}</Tag> : null}
      </Space>
    </div>
  );
}

function ArenaResultCard({
  item, idx, lane, revealedLane, isBlindMasked, isWinner, isFastest, isCheapest,
  isAdopted, isCopied, hasAdoptHandler, reducedMotion, isEn, copy, onCopy, onAdopt,
}: {
  item: ArenaCandidateResult; idx: number; lane: ArenaLaneKey; revealedLane: ArenaRevealedLane | null;
  isBlindMasked: boolean; isWinner: boolean; isFastest: boolean; isCheapest: boolean;
  isAdopted: boolean; isCopied: boolean; hasAdoptHandler: boolean;
  reducedMotion: boolean; isEn: boolean; copy: ArenaCopy;
  onCopy: (content: string, key: string) => void; onAdopt: (content: string, modelRef: string) => void;
}) {
  const { token } = theme.useToken();
  const succeeded = isArenaCandidateSucceeded(item);
  const content = item.content ?? '';
  const hasContent = succeeded && content.trim().length > 0;
  const cardKey = `${lane}-${item.modelRef}-${idx}`;

  const primaryTitle = isBlindMasked ? copy.blindCandidateName(lane) : revealedLane?.requestedModelRef || revealedLane?.modelRef || item.modelRef;
  const adoptRef = isBlindMasked ? item.modelRef : revealedLane?.modelRef || item.modelRef;
  const resolvedRef = isBlindMasked
    ? '—'
    : revealedLane?.modelRef && revealedLane.modelRef !== primaryTitle
      ? revealedLane.modelRef
      : formatProviderModelRef(revealedLane?.providerId ?? resolveCandidateProvider(item), revealedLane?.model ?? resolveCandidateModel(item));
  const showSubtitle = !isBlindMasked && resolvedRef !== '—' && resolvedRef !== primaryTitle;

  const latencyMs = revealedLane?.latencyMs ?? resolveCandidateLatencyMs(item);
  const costMicroUsd = isBlindMasked ? null : revealedLane?.costMicroUsd ?? resolveCandidateCostMicroUsd(item);
  const promptTokens = revealedLane?.inputTokens ?? resolveCandidatePromptTokens(item);
  const completionTokens = revealedLane?.outputTokens ?? resolveCandidateCompletionTokens(item);
  const hasTokens = promptTokens !== null || completionTokens !== null;
  const cachedVal = typeof item.cachedTokens === 'number' && item.cachedTokens > 0 ? item.cachedTokens : null;
  const failureMeta = succeeded ? null : candidateFailureMeta(item.status, copy);
  const borderColor = isWinner ? 'var(--acf-color-success)' : isAdopted ? token.colorPrimary : !succeeded ? token.colorErrorBorder : isFastest ? token.colorWarningBorder : isCheapest ? token.colorSuccessBorder : 'var(--acf-color-border)';

  return (
    <article
      data-testid={`arena-result-card-${idx}`} data-model-ref={adoptRef} data-lane-key={lane}
      style={{
        display: 'flex', flexDirection: 'column', minWidth: 0, height: '100%', overflow: 'hidden',
        borderRadius: token.borderRadiusLG, background: 'var(--acf-color-surface)', border: `1px solid ${borderColor}`,
        boxShadow: isWinner || isAdopted ? `0 0 0 2px ${token.colorPrimaryBg}` : token.boxShadowTertiary,
        transition: reducedMotion ? 'none' : 'border-color 160ms ease, box-shadow 160ms ease',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '12px 14px 10px', borderBottom: '1px solid var(--acf-color-border)', background: 'var(--acf-color-surface-raised)' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0, flex: 1 }}>
            {item.laneKey ? (
              <span data-testid={`arena-lane-badge-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, flexShrink: 0, borderRadius: 'var(--acf-radius-sm)', fontSize: 12, fontWeight: 700, background: isWinner ? 'var(--acf-color-success-bg)' : 'var(--acf-color-accent-soft)', color: isWinner ? 'var(--acf-color-success-text)' : 'var(--acf-color-primary)', border: `1px solid ${isWinner ? 'var(--acf-color-success-border)' : 'var(--acf-color-accent-line)'}` }}>
                {lane}
              </span>
            ) : null}
            <div style={{ minWidth: 0, flex: 1 }}>
              <Text strong ellipsis={{ tooltip: primaryTitle }} style={{ display: 'block', fontSize: 13.5 }}>{primaryTitle}</Text>
              {showSubtitle ? <Text type="secondary" ellipsis={{ tooltip: resolvedRef }} style={{ display: 'block', fontSize: 11.5 }}>{resolvedRef}</Text> : null}
            </div>
          </div>

          <Space size={4} wrap style={{ justifyContent: 'flex-end', flexShrink: 0 }}>
            {isWinner ? <Tag color="green" icon={<TrophyOutlined />} data-testid={`arena-badge-winner-${idx}`} style={{ marginInlineEnd: 0, fontWeight: 600 }}>{copy.winnerBadge}</Tag> : null}
            {typeof revealedLane?.eloDelta === 'number' && typeof revealedLane.eloBefore === 'number' && typeof revealedLane.eloAfter === 'number' ? (
              <EloDeltaBadge before={revealedLane.eloBefore} after={revealedLane.eloAfter} delta={revealedLane.eloDelta} isEn={isEn} reducedMotion={reducedMotion} testId={`arena-elo-delta-${idx}`} />
            ) : null}
            {isFastest ? <Tag color="gold" icon={<ThunderboltOutlined />} data-testid={`arena-badge-fastest-${idx}`} style={{ marginInlineEnd: 0, fontWeight: 600 }}>{copy.fastestBadge}</Tag> : null}
            {isCheapest ? <Tag color="green" icon={<DollarOutlined />} data-testid={`arena-badge-cheapest-${idx}`} style={{ marginInlineEnd: 0, fontWeight: 600 }}>{copy.cheapestBadge}</Tag> : null}
            {succeeded && item.finishReason === 'length' ? <Tooltip title={copy.truncatedTooltip}><Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 11 }}>{copy.truncatedBadge}</Tag></Tooltip> : null}
            {failureMeta ? <Tag color={failureMeta.color} icon={failureMeta.icon} data-testid={`arena-badge-status-${idx}`} style={{ marginInlineEnd: 0 }}>{failureMeta.tag}</Tag> : null}
          </Space>
        </div>

        <div data-testid={`arena-metrics-${idx}`} style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6, paddingTop: 4, fontVariantNumeric: 'tabular-nums' }}>
          <MetricTile label={copy.metricLatency} value={formatTraceLatencyMs(latencyMs)} tooltip={typeof item.outputTps === 'number' && Number.isFinite(item.outputTps) ? copy.tpsTip(formatTraceTps(item.outputTps)) : undefined} />
          <MetricTile label={copy.metricTtft} value={formatTraceLatencyMs(revealedLane?.ttftMs ?? item.ttftMs)} />
          <MetricTile label={copy.metricTokens} value={hasTokens ? `${groupDigits(promptTokens ?? 0)} / ${groupDigits(completionTokens ?? 0)}` : '—'} tooltip={hasTokens ? copy.tokensBreakdownTip(promptTokens ?? 0, completionTokens ?? 0, cachedVal) : undefined} />
          <MetricTile label={copy.metricCost} testId={isBlindMasked ? `arena-cost-masked-${idx}` : undefined} value={isBlindMasked ? <Space size={4} style={{ color: 'var(--acf-color-text-secondary)', fontWeight: 500 }}><EyeInvisibleOutlined style={{ fontSize: 11 }} /><span>{copy.blindCostHidden}</span></Space> : formatTraceCostMicroUsd(costMicroUsd, copy.unpriced)} />
        </div>
      </div>

      <div data-testid={`arena-card-body-${idx}`} style={{ flex: 1, minHeight: 160, maxHeight: 420, overflowY: 'auto', padding: '12px 14px', wordBreak: 'break-word' }}>
        {succeeded ? (
          hasContent ? <MarkdownView source={content} disableCollapse /> : <Text type="secondary">{copy.emptyContent}</Text>
        ) : (
          <Alert
            type={item.status === 'timeout' || item.status === 'unavailable' ? 'warning' : 'error'}
            showIcon title={failureMeta?.title ?? copy.candidateFailedTitle}
            description={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <Text style={{ fontSize: 12.5 }}>{resolveCandidateError(item) ?? copy.candidateUnknownError}</Text>
                {item.errorCode ? <Text code style={{ fontSize: 11.5, alignSelf: 'flex-start' }}>{item.errorCode}</Text> : null}
              </div>
            }
          />
        )}
      </div>

      <div style={{ ...ROW_BETWEEN, padding: '10px 14px', borderTop: '1px solid var(--acf-color-border)', background: 'var(--acf-color-surface-raised)' }}>
        <Button size="small" icon={isCopied ? <CheckOutlined /> : <CopyOutlined />} disabled={!hasContent} onClick={() => onCopy(content, cardKey)} data-testid={`arena-copy-btn-${idx}`}>{isCopied ? copy.copiedButton : copy.copyButton}</Button>
        <Tooltip title={!hasAdoptHandler ? copy.adoptUnavailableTip : undefined}>
          <Button size="small" type={isAdopted ? 'default' : 'primary'} ghost={!isAdopted} icon={isAdopted ? <CheckOutlined /> : <SendOutlined />} disabled={!hasContent || !hasAdoptHandler} onClick={() => onAdopt(content, adoptRef)} data-testid={`arena-adopt-btn-${idx}`}>{isAdopted ? copy.adoptedButton : copy.adoptButton}</Button>
        </Tooltip>
      </div>
    </article>
  );
}

interface ArenaConfigCardProps {
  copy: ArenaCopy; isMobile: boolean; cleanSessionId: string | null; modelRefs: string[]; presets: ArenaPreset[];
  selectOptions: SelectGroup[]; catalogLoading: boolean; blindMode: boolean; prompt: string;
  temperature: number | null; maxTokens: number | null; systemPrompt: string; includeSessionContext: boolean;
  running: boolean; elapsedMs: number; hasResponse: boolean; validationError: string | null;
  onModelsChange: (vals: string[]) => void; onApplyPreset: (preset: ArenaPreset) => void;
  onBlindModeChange: (val: boolean) => void; onPromptChange: (val: string) => void;
  onTemperatureChange: (val: number | null) => void; onMaxTokensChange: (val: number | null) => void;
  onSystemPromptChange: (val: string) => void; onIncludeSessionChange: (val: boolean) => void;
  onRun: () => void; onCancel: () => void; onClear: () => void;
}

function ArenaConfigCard(props: ArenaConfigCardProps) {
  const { copy, isMobile, cleanSessionId, modelRefs, presets, selectOptions, catalogLoading, blindMode, prompt, temperature, maxTokens, systemPrompt, includeSessionContext, running, elapsedMs, hasResponse, validationError } = props;
  const { token } = theme.useToken();
  const modelsValid = modelRefs.length >= ARENA_MIN_MODELS && modelRefs.length <= ARENA_MAX_MODELS;

  const activeChips = useMemo(() => {
    const chips: string[] = [];
    if (temperature !== null) chips.push(`T=${temperature.toFixed(1)}`);
    if (maxTokens !== null) chips.push(`Max ${groupDigits(maxTokens)}`);
    if (systemPrompt.trim()) chips.push(copy.systemPromptChip);
    if (includeSessionContext && cleanSessionId) chips.push(copy.includeSessionChip);
    return chips;
  }, [temperature, maxTokens, systemPrompt, includeSessionContext, cleanSessionId, copy]);

  const advancedItems = useMemo(() => [{
    key: 'advanced',
    label: (
      <Space size={6} wrap>
        <SlidersOutlined style={{ color: token.colorTextSecondary }} />
        <Text style={{ fontSize: 12.5, fontWeight: 500 }}>{copy.advancedTitle}</Text>
        {activeChips.map((chip) => <Tag key={chip} color="blue" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}>{chip}</Tag>)}
      </Space>
    ),
    children: (
      <div data-testid="arena-advanced-panel" style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 12, paddingTop: 4 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={ROW_BETWEEN}>
            <Text style={{ fontSize: 12.5 }}>{copy.temperatureLabel}</Text>
            <Space size={6}>
              <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>{temperature === null ? copy.temperatureDefault : temperature.toFixed(1)}</Text>
              {temperature !== null ? <Button size="small" type="link" style={{ padding: 0, height: 'auto', fontSize: 12 }} onClick={() => props.onTemperatureChange(null)} disabled={running}>{copy.temperatureReset}</Button> : null}
            </Space>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}><Slider min={0} max={2} step={0.1} value={temperature ?? 0.7} onChange={(v) => props.onTemperatureChange(typeof v === 'number' ? v : null)} disabled={running} tooltip={{ formatter: (v) => (v == null ? '' : v.toFixed(1)) }} /></div>
            <InputNumber size="small" min={0} max={2} step={0.1} placeholder={copy.temperatureDefault} value={temperature} onChange={(v) => props.onTemperatureChange(typeof v === 'number' ? v : null)} disabled={running} data-testid="arena-temperature-input" aria-label={copy.temperatureLabel} style={{ width: 84, fontVariantNumeric: 'tabular-nums' }} />
          </div>
        </div>
        <div style={COL_STYLE}>
          <Text style={{ fontSize: 12.5 }}>{copy.maxTokensLabel}</Text>
          <InputNumber min={1} max={ARENA_MAX_TOKENS_LIMIT} step={128} precision={0} placeholder={copy.maxTokensPlaceholder} value={maxTokens} onChange={(v) => props.onMaxTokensChange(typeof v === 'number' ? v : null)} disabled={running} data-testid="arena-max-tokens-input" aria-label={copy.maxTokensLabel} style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }} />
        </div>
        <div style={{ ...COL_STYLE, gridColumn: isMobile ? 'auto' : '1 / -1' }}>
          <Text style={{ fontSize: 12.5 }}>{copy.systemPromptLabel}</Text>
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 4 }} maxLength={ARENA_SYSTEM_PROMPT_MAX_LENGTH} placeholder={copy.systemPromptPlaceholder} value={systemPrompt} onChange={(e) => props.onSystemPromptChange(e.target.value)} disabled={running} data-testid="arena-system-prompt-input" aria-label={copy.systemPromptLabel} />
        </div>
        <div style={{ ...ROW_BETWEEN, gridColumn: isMobile ? 'auto' : '1 / -1', padding: '8px 10px', borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-surface-raised)', border: '1px solid var(--acf-color-border)' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <Text style={{ fontSize: 12.5, fontWeight: 500 }}>{copy.includeSessionLabel}</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>{cleanSessionId ? copy.includeSessionHint : copy.includeSessionDisabledTip}</Text>
          </div>
          <Tooltip title={!cleanSessionId ? copy.includeSessionDisabledTip : undefined}>
            <Switch checked={Boolean(cleanSessionId) && includeSessionContext} onChange={props.onIncludeSessionChange} disabled={!cleanSessionId || running} data-testid="arena-include-session-switch" aria-label={copy.includeSessionLabel} />
          </Tooltip>
        </div>
      </div>
    ),
  }], [token.colorTextSecondary, copy, activeChips, isMobile, temperature, maxTokens, systemPrompt, cleanSessionId, includeSessionContext, running, props]);

  return (
    <Card size="small" data-testid="arena-config-bar" styles={{ body: { display: 'flex', flexDirection: 'column', gap: 10, padding: 12 } }} style={{ background: 'var(--acf-color-surface)', borderColor: 'var(--acf-color-border)' }}>
      <div style={COL_STYLE}>
        <div style={ROW_BETWEEN}>
          <Space size={6} wrap>
            <Text strong style={{ fontSize: 12.5 }}>{copy.modelsLabel}</Text>
            <Tag color={modelsValid ? 'blue' : 'orange'} style={{ marginInlineEnd: 0, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>{copy.modelsCountBadge(modelRefs.length, ARENA_MAX_MODELS)}</Tag>
          </Space>
          <Space size={8} wrap>
            <Space size={6} wrap data-testid="arena-quick-presets">
              <Text type="secondary" style={{ fontSize: 12 }}>{copy.quickPresetsLabel}</Text>
              {presets.map((preset) => {
                const active = agentArenaApi.areModelListsEqual(modelRefs, preset.modelRefs);
                return (
                  <Tooltip key={preset.id} title={preset.description}>
                    <Button size="small" type={active ? 'primary' : 'default'} ghost={active} disabled={running} data-testid={`arena-preset-${preset.id}`} onClick={() => props.onApplyPreset(preset)}>{preset.label}</Button>
                  </Tooltip>
                );
              })}
            </Space>
            <Tooltip title={copy.blindModeTooltip}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 8px', borderRadius: 'var(--acf-radius-sm)', background: blindMode ? 'var(--acf-color-accent-soft)' : 'var(--acf-color-surface-raised)', border: `1px solid ${blindMode ? 'var(--acf-color-accent-line)' : 'var(--acf-color-border)'}` }}>
                <EyeInvisibleOutlined style={{ fontSize: 12, color: blindMode ? 'var(--acf-color-primary)' : 'var(--acf-color-text-secondary)' }} />
                <Text style={{ fontSize: 12, fontWeight: blindMode ? 600 : 400 }}>{copy.blindModeLabel}</Text>
                <Switch size="small" checked={blindMode} onChange={props.onBlindModeChange} disabled={running} data-testid="arena-blind-mode-switch" aria-label={copy.blindModeLabel} />
              </span>
            </Tooltip>
          </Space>
        </div>
        <Select
          mode="tags" value={modelRefs} onChange={props.onModelsChange} options={selectOptions} loading={catalogLoading}
          disabled={running} allowClear maxCount={ARENA_MAX_MODELS} tokenSeparators={[',']}
          placeholder={copy.modelsPlaceholder} aria-label={copy.modelsAriaLabel} data-testid="arena-model-select" optionLabelProp="value"
          filterOption={(input, option) => {
            const q = input.trim().toLowerCase();
            if (!q) return true;
            const c = option as { value?: unknown; searchText?: unknown } | undefined;
            const val = typeof c?.value === 'string' ? c.value.toLowerCase() : '';
            const text = typeof c?.searchText === 'string' ? c.searchText : val;
            return val.includes(q) || text.includes(q);
          }}
          style={{ width: '100%' }}
        />
      </div>

      <div style={COL_STYLE}>
        <div style={ROW_BETWEEN}>
          <Text strong style={{ fontSize: 12.5 }}>{copy.promptLabel}</Text>
          <Text type="secondary" style={{ fontSize: 11.5 }}>{copy.shortcutHint}</Text>
        </div>
        <Input.TextArea
          value={prompt} onChange={(e) => props.onPromptChange(e.target.value)}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !running) { e.preventDefault(); props.onRun(); } }}
          autoSize={{ minRows: 2, maxRows: 6 }} maxLength={ARENA_PROMPT_MAX_LENGTH}
          placeholder={copy.promptPlaceholder} disabled={running} aria-label={copy.promptLabel} data-testid="arena-prompt-input"
        />
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <Collapse size="small" ghost items={advancedItems} data-testid="arena-advanced-collapse" />
        <div style={{ ...ROW_BETWEEN, paddingTop: 4, borderTop: '1px solid var(--acf-color-border)' }}>
          <Space size={8} wrap>
            <Button type="primary" icon={<ThunderboltOutlined />} loading={running} onClick={props.onRun} data-testid="arena-run-btn">{running ? copy.runningButton : copy.runButton}</Button>
            {running ? <Button danger icon={<StopOutlined />} onClick={props.onCancel} data-testid="arena-cancel-btn">{copy.cancelButton}</Button> : hasResponse ? <Button type="text" icon={<ReloadOutlined />} onClick={props.onClear} data-testid="arena-clear-btn">{copy.clearButton}</Button> : null}
          </Space>
          {running ? (
            <Space size={6} role="status" aria-live="polite" data-testid="arena-running-status">
              <ClockCircleOutlined style={{ color: token.colorPrimary }} />
              <Text type="secondary" style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>{agentArenaApi.formatElapsed(elapsedMs)}</Text>
            </Space>
          ) : null}
        </div>
      </div>

      {validationError ? <Alert type="warning" showIcon data-testid="arena-validation-error" title={validationError} /> : null}
    </Card>
  );
}

function ArenaSkeletonGrid({
  runningModels, blindMode, elapsedMs, effectiveCols, desktopCols, isMobile, reducedMotion, copy,
}: {
  runningModels: string[]; blindMode: boolean; elapsedMs: number; effectiveCols: number;
  desktopCols: number; isMobile: boolean; reducedMotion: boolean; copy: ArenaCopy;
}) {
  const { token } = theme.useToken();
  return (
    <div data-testid="arena-results-grid" data-columns={effectiveCols} aria-busy="true" aria-label={copy.runningLiveAnnounce(runningModels.length)} style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : `repeat(${desktopCols}, minmax(0, 1fr))`, gap: 12, alignItems: 'stretch' }}>
      {runningModels.map((ref, idx) => {
        const label = blindMode ? copy.blindCandidateName(agentArenaApi.laneKeys[idx] ?? 'A') : ref;
        return (
          <div key={`running-${ref}-${idx}`} data-testid={`arena-skeleton-card-${idx}`} style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14, minWidth: 0, borderRadius: token.borderRadiusLG, background: 'var(--acf-color-surface)', border: '1px solid var(--acf-color-border)' }}>
            <div style={OPTION_ROW}>
              <Text strong ellipsis={{ tooltip: label }} style={{ fontSize: 13.5, minWidth: 0 }}>{label}</Text>
              <Tag color="processing" icon={<ClockCircleOutlined />} data-testid={`arena-live-timer-${idx}`} style={{ marginInlineEnd: 0, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>{agentArenaApi.formatElapsed(elapsedMs)}</Tag>
            </div>
            <Text type="secondary" style={{ fontSize: 12 }}>{copy.runningCardStatus}</Text>
            <Skeleton type="line" rows={1} height={24} animate={!reducedMotion} />
            <Skeleton type="line" rows={5} animate={!reducedMotion} />
            <Skeleton type="block" height={72} animate={!reducedMotion} />
          </div>
        );
      })}
    </div>
  );
}

export default function MultiModelArenaModal({
  open, onClose, sessionId = null, employeeId = null, initialPrompt = '', onAdoptAnswer,
}: MultiModelArenaModalProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = isEn ? COPY_EN : COPY_ZH;
  const isMobile = useIsMobile();
  const reducedMotion = useReducedMotion();
  const { token } = theme.useToken();
  const cleanSessionId = sessionId?.trim() || null;

  const [activeTab, setActiveTab] = useState<'compare' | 'leaderboard'>('compare');
  const [leaderboardRefreshKey, setLeaderboardRefreshKey] = useState<number>(0);
  const [prompt, setPrompt] = useState<string>(initialPrompt);
  const [modelRefs, setModelRefs] = useState<string[]>(['fast', 'reasoning']);
  const [blindMode, setBlindMode] = useState<boolean>(false);
  const [temperature, setTemperature] = useState<number | null>(null);
  const [maxTokens, setMaxTokens] = useState<number | null>(null);
  const [systemPrompt, setSystemPrompt] = useState<string>('');
  const [includeSessionContext, setIncludeSessionContext] = useState<boolean>(Boolean(cleanSessionId));
  const [catalog, setCatalog] = useState<AvailableModelsResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState<boolean>(false);
  const [running, setRunning] = useState<boolean>(false);
  const [runningModels, setRunningModels] = useState<string[]>([]);
  const [elapsedMs, setElapsedMs] = useState<number>(0);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [response, setResponse] = useState<ArenaCompareResponse | null>(null);
  const [revealed, setRevealed] = useState<boolean>(true);
  const [revealedLanes, setRevealedLanes] = useState<ArenaRevealedLane[]>([]);
  const [revealing, setRevealing] = useState<boolean>(false);
  const [voteResult, setVoteResult] = useState<ArenaVoteResponse | null>(null);
  const [votingLane, setVotingLane] = useState<ArenaVoteWinnerLane | null>(null);
  const [voteError, setVoteError] = useState<string | null>(null);
  const [selectedVoteTag, setSelectedVoteTag] = useState<string | null>(null);
  const [voteNote, setVoteNote] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [adoptedModelRef, setAdoptedModelRef] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef<number>(0);
  const userTouchedModelsRef = useRef<boolean>(false);
  const copyResetTimerRef = useRef<number | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  const resetVoteState = useCallback(() => {
    setRevealed(true); setRevealedLanes([]); setRevealing(false);
    setVoteResult(null); setVotingLane(null); setVoteError(null);
    setSelectedVoteTag(null); setVoteNote('');
  }, []);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      abortRef.current?.abort(); abortRef.current = null;
      requestSeqRef.current += 1; setRunning(false); setRunningModels([]);
      if (copyResetTimerRef.current !== null) { window.clearTimeout(copyResetTimerRef.current); copyResetTimerRef.current = null; }
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setActiveTab('compare');
      if (initialPrompt.trim()) setPrompt(initialPrompt);
      setIncludeSessionContext(Boolean(cleanSessionId));
      setValidationError(null); setRequestError(null); setAdoptedModelRef(null); setCopiedKey(null);
    }
  }, [open, initialPrompt, cleanSessionId]);

  useEffect(() => () => { abortRef.current?.abort(); if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current); }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setCatalogLoading(true);
    void listAvailableModels(employeeId ?? undefined, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setCatalog(data);
        if (!userTouchedModelsRef.current) setModelRefs(agentArenaApi.pickInitialModelRefs(data));
      })
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) setCatalogLoading(false); });
    return () => controller.abort();
  }, [open, employeeId]);

  useEffect(() => {
    if (!running) return;
    const startedAt = Date.now();
    setElapsedMs(0);
    const timer = window.setInterval(() => setElapsedMs(Date.now() - startedAt), 100);
    return () => window.clearInterval(timer);
  }, [running]);

  const presets = useMemo<ArenaPreset[]>(() => {
    const list: ArenaPreset[] = [
      { id: 'fast-vs-reasoning', label: copy.presetFastVsReasoning, description: copy.presetFastVsReasoningDesc, modelRefs: ['fast', 'reasoning'] },
      { id: 'all-tiers', label: copy.presetAllTiers, description: copy.presetAllTiersDesc, modelRefs: [...SESSION_MODEL_ALIAS_KEYS] },
    ];
    const cross = agentArenaApi.buildCrossProviderRefs(catalog);
    if (cross.length >= ARENA_MIN_MODELS) list.push({ id: 'cross-provider', label: copy.presetCrossProvider, description: copy.presetCrossProviderDesc, modelRefs: cross });
    return list;
  }, [catalog, copy]);

  const selectOptions = useMemo(() => buildSelectOptions(catalog, copy), [catalog, copy]);

  const handleModelsChange = useCallback((vals: string[]) => {
    userTouchedModelsRef.current = true;
    const norm = normalizeArenaModelRefs(vals);
    if (norm.length > ARENA_MAX_MODELS) { message.warning(copy.maxModelsToast(ARENA_MAX_MODELS)); setModelRefs(norm.slice(0, ARENA_MAX_MODELS)); }
    else setModelRefs(norm);
    setValidationError(null);
  }, [copy]);

  const handleApplyPreset = useCallback((preset: ArenaPreset) => {
    userTouchedModelsRef.current = true;
    setModelRefs(normalizeArenaModelRefs(preset.modelRefs).slice(0, ARENA_MAX_MODELS));
    setValidationError(null);
  }, []);

  const handleCancelRun = useCallback(() => {
    abortRef.current?.abort(); abortRef.current = null;
    requestSeqRef.current += 1; setRunning(false); setRunningModels([]);
  }, []);

  const handleClearResults = useCallback(() => {
    setResponse(null); setRequestError(null); setValidationError(null);
    setAdoptedModelRef(null); setCopiedKey(null); resetVoteState();
  }, [resetVoteState]);

  const handleRunCompare = useCallback(async () => {
    const cleanPrompt = prompt.trim();
    const cleanModels = normalizeArenaModelRefs(modelRefs);
    const errMsg = validateCompareArgs(cleanPrompt, cleanModels, temperature, maxTokens, copy);
    if (errMsg) { setValidationError(errMsg); return; }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setValidationError(null); setRequestError(null); setAdoptedModelRef(null); setCopiedKey(null);
    resetVoteState(); setRunningModels(cleanModels); setRunning(true);

    const payload: ArenaComparePayload = {
      prompt: cleanPrompt, modelRefs: cleanModels,
      ...(systemPrompt.trim() ? { systemPrompt: systemPrompt.trim() } : {}),
      ...(temperature !== null ? { temperature } : {}),
      ...(maxTokens !== null ? { maxTokens } : {}),
      ...(includeSessionContext && cleanSessionId ? { sessionId: cleanSessionId } : {}),
      ...(blindMode ? { blindMode: true } : {}),
    };
    try {
      const data = await compareModelsInArena(payload, controller.signal);
      if (requestSeqRef.current !== seq || controller.signal.aborted) return;
      setResponse(data);
      setRevealed(typeof data.revealed === 'boolean' ? data.revealed : !data.blindMode);
    } catch (err) {
      if (requestSeqRef.current !== seq || agentArenaApi.isAbortError(err)) return;
      setRequestError(getErrMsg(err, copy.requestFailedFallback));
    } finally {
      if (requestSeqRef.current === seq) { setRunning(false); setRunningModels([]); abortRef.current = null; }
    }
  }, [prompt, modelRefs, temperature, maxTokens, systemPrompt, includeSessionContext, cleanSessionId, blindMode, copy, resetVoteState]);

  const handleReveal = useCallback(async () => {
    const runId = response?.arenaRunId;
    if (!runId || revealing) return;
    setRevealing(true); setVoteError(null);
    try {
      const data = await revealArenaRun(runId);
      setRevealedLanes(data.lanes ?? []); setRevealed(true); message.success(copy.revealedToast);
    } catch (err) { setVoteError(getErrMsg(err, copy.revealFailedFallback)); }
    finally { setRevealing(false); }
  }, [response?.arenaRunId, revealing, copy]);

  const handleVote = useCallback(async (winnerLane: ArenaVoteWinnerLane) => {
    const runId = response?.arenaRunId;
    if (!runId || votingLane !== null) return;
    setVotingLane(winnerLane); setVoteError(null);
    try {
      const data = await voteArenaRun(runId, { winnerLane, ...(selectedVoteTag ? { taskTag: selectedVoteTag } : {}), ...(voteNote.trim() ? { note: voteNote.trim() } : {}) });
      setVoteResult(data); setRevealedLanes(data.revealedLanes ?? []); setRevealed(true);
      setLeaderboardRefreshKey((n) => n + 1); message.success(copy.voteSuccessToast);
    } catch (err) { setVoteError(getErrMsg(err, copy.voteFailedFallback)); }
    finally { setVotingLane(null); }
  }, [response?.arenaRunId, votingLane, selectedVoteTag, voteNote, copy]);

  const handleCopyAnswer = useCallback(async (text: string, key: string) => {
    if (await copyText(text)) {
      setCopiedKey(key); message.success(copy.copiedToast);
      if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = window.setTimeout(() => { setCopiedKey((c) => (c === key ? null : c)); copyResetTimerRef.current = null; }, 1800);
    } else message.error(copy.copyFailedToast);
  }, [copy.copiedToast, copy.copyFailedToast]);

  const handleAdoptAnswer = useCallback((content: string, ref: string) => {
    if (!onAdoptAnswer) return;
    onAdoptAnswer(content, ref); setAdoptedModelRef(ref); message.success(copy.adoptedToast(ref));
  }, [onAdoptAnswer, copy]);

  const results = useMemo(() => response?.results ?? [], [response?.results]);
  const summary = response?.summary ?? null;
  const totalSummaryCount = summary ? summary.succeededCount + summary.failedCount : results.length;
  const isRunBlind = Boolean(response?.blindMode);
  const isBlindUnrevealed = isRunBlind && !revealed;
  const revealedByLane = useMemo(() => new Map(revealedLanes.map((l) => [l.laneKey, l])), [revealedLanes]);
  const cheapestRevealedLane = useMemo(() => (isRunBlind && revealed ? agentArenaApi.computeCheapestRevealedLane(results, revealedByLane) : null), [isRunBlind, revealed, results, revealedByLane]);

  const winnerAdoptTarget = useMemo(() => {
    if (!voteResult || !onAdoptAnswer || voteResult.winnerLane === 'tie' || voteResult.winnerLane === 'both_bad') return null;
    const item = results.find((r, i) => agentArenaApi.laneKeyFor(r, i) === voteResult.winnerLane);
    if (!item || !isArenaCandidateSucceeded(item) || !item.content?.trim()) return null;
    return { content: item.content, modelRef: revealedByLane.get(voteResult.winnerLane)?.modelRef ?? voteResult.winnerModelRef ?? item.modelRef };
  }, [voteResult, onAdoptAnswer, results, revealedByLane]);

  const activeCardCount = running ? Math.max(ARENA_MIN_MODELS, runningModels.length) : results.length || Math.max(ARENA_MIN_MODELS, modelRefs.length);
  const desktopCols = Math.min(ARENA_MAX_MODELS, Math.max(ARENA_MIN_MODELS, activeCardCount));
  const effectiveCols = isMobile ? 1 : desktopCols;
  const modalWidth = isMobile ? '98vw' : desktopCols >= 4 ? 1360 : desktopCols === 3 ? 1200 : 1040;

  return (
    <Modal
      open={open} onCancel={onClose} width={modalWidth} centered destroyOnHidden footer={null}
      styles={{ body: { maxHeight: '80vh', overflowY: 'auto', paddingTop: 6 } }}
      title={
        <div style={{ ...ROW_BETWEEN, paddingInlineEnd: 28 }}>
          <Space size={8} wrap><ExperimentOutlined style={{ color: token.colorPrimary }} /><span>{copy.modalTitle}</span></Space>
          <Tooltip title={copy.safetyTooltip}><Tag color="cyan" icon={<SafetyCertificateOutlined />} data-testid="arena-safety-badge" style={{ marginInlineEnd: 0, fontWeight: 500, fontSize: 12, padding: '2px 8px' }}>{copy.safetyBadge}</Tag></Tooltip>
        </div>
      }
    >
      <div data-testid="multi-model-arena-modal" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <Tabs
          size="small" data-testid="arena-tabs" activeKey={activeTab} style={{ marginBottom: 0 }}
          onChange={(k) => setActiveTab(k === 'leaderboard' ? 'leaderboard' : 'compare')}
          items={[
            { key: 'compare', label: <Space size={6}><ExperimentOutlined /><span>{copy.tabCompare}</span></Space> },
            { key: 'leaderboard', label: <Space size={6}><TrophyOutlined /><span>{copy.tabLeaderboard}</span></Space> },
          ]}
        />
        {activeTab === 'leaderboard' ? (
          <ArenaLeaderboardTab active={open && activeTab === 'leaderboard'} refreshKey={leaderboardRefreshKey} isMobile={isMobile} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <ArenaConfigCard
              copy={copy} isMobile={isMobile} cleanSessionId={cleanSessionId} modelRefs={modelRefs}
              presets={presets} selectOptions={selectOptions} catalogLoading={catalogLoading} blindMode={blindMode}
              prompt={prompt} temperature={temperature} maxTokens={maxTokens} systemPrompt={systemPrompt}
              includeSessionContext={includeSessionContext} running={running} elapsedMs={elapsedMs}
              hasResponse={Boolean(response)} validationError={validationError}
              onModelsChange={handleModelsChange} onApplyPreset={handleApplyPreset} onBlindModeChange={setBlindMode}
              onPromptChange={(v) => { setPrompt(v); if (validationError) setValidationError(null); }}
              onTemperatureChange={(v) => { setTemperature(v); setValidationError(null); }}
              onMaxTokensChange={(v) => { setMaxTokens(v); setValidationError(null); }}
              onSystemPromptChange={setSystemPrompt} onIncludeSessionChange={setIncludeSessionContext}
              onRun={() => void handleRunCompare()} onCancel={handleCancelRun} onClear={handleClearResults}
            />
            {requestError ? <Alert type="error" showIcon data-testid="arena-request-error" title={copy.requestFailedTitle} description={requestError} action={<Button size="small" type="primary" danger ghost onClick={() => void handleRunCompare()}>{copy.retryButton}</Button>} /> : null}
            {!running && summary ? <ArenaSummaryBar summary={summary} totalCount={totalSummaryCount} contextMessageCount={response?.contextMessageCount} isRunBlind={isRunBlind} isBlindUnrevealed={isBlindUnrevealed} copy={copy} /> : null}
            {running ? (
              <ArenaSkeletonGrid runningModels={runningModels} blindMode={blindMode} elapsedMs={elapsedMs} effectiveCols={effectiveCols} desktopCols={desktopCols} isMobile={isMobile} reducedMotion={reducedMotion} copy={copy} />
            ) : results.length > 0 ? (
              <>
                <div data-testid="arena-results-grid" data-columns={effectiveCols} style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : `repeat(${desktopCols}, minmax(0, 1fr))`, gap: 12, alignItems: 'stretch' }}>
                  {results.map((item, idx) => {
                    const lane = agentArenaApi.laneKeyFor(item, idx);
                    const rev = revealedByLane.get(lane) ?? null;
                    const masked = isBlindUnrevealed || Boolean(item.blindMasked && !revealed);
                    const ok = isArenaCandidateSucceeded(item);
                    const isFastest = ok && ((Boolean(summary?.fastestLaneKey) && summary?.fastestLaneKey === lane) || (Boolean(summary?.fastestModelRef) && summary?.fastestModelRef === item.modelRef));
                    const isCheapest = !masked && ok && (cheapestRevealedLane !== null ? cheapestRevealedLane === lane : Boolean(summary?.cheapestModelRef) && summary?.cheapestModelRef === item.modelRef);
                    const adoptRef = masked ? item.modelRef : rev?.modelRef || item.modelRef;
                    const cardKey = `${lane}-${item.modelRef}-${idx}`;
                    return (
                      <ArenaResultCard
                        key={cardKey} item={item} idx={idx} lane={lane} revealedLane={rev} isBlindMasked={masked}
                        isWinner={voteResult?.winnerLane === lane} isFastest={isFastest} isCheapest={isCheapest}
                        isAdopted={adoptedModelRef === adoptRef} isCopied={copiedKey === cardKey}
                        hasAdoptHandler={Boolean(onAdoptAnswer)} reducedMotion={reducedMotion} isEn={isEn} copy={copy}
                        onCopy={(c, k) => void handleCopyAnswer(c, k)} onAdopt={handleAdoptAnswer}
                      />
                    );
                  })}
                </div>
                {response?.arenaRunId && results.length >= ARENA_MIN_MODELS ? (
                  <ArenaVoteBar
                    lanes={results.map((item, idx) => agentArenaApi.laneKeyFor(item, idx))}
                    blindUnrevealed={isBlindUnrevealed} revealing={revealing} votingLane={votingLane}
                    voteResult={voteResult} voteError={voteError} selectedTag={selectedVoteTag} note={voteNote}
                    canAdoptWinner={Boolean(winnerAdoptTarget)}
                    winnerAdopted={Boolean(winnerAdoptTarget && adoptedModelRef === winnerAdoptTarget.modelRef)}
                    reducedMotion={reducedMotion} isEn={isEn}
                    onSelectTag={setSelectedVoteTag} onChangeNote={setVoteNote}
                    onVote={(w) => void handleVote(w)} onReveal={() => void handleReveal()}
                    onAdoptWinner={() => { if (winnerAdoptTarget) handleAdoptAnswer(winnerAdoptTarget.content, winnerAdoptTarget.modelRef); }}
                    onOpenLeaderboard={() => setActiveTab('leaderboard')}
                  />
                ) : null}
              </>
            ) : (
              <div data-testid="arena-empty-state" style={{ padding: '28px 16px', borderRadius: token.borderRadiusLG, border: '1px dashed var(--acf-color-border-strong)', background: 'var(--acf-color-surface-raised)', textAlign: 'center' }}>
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}><Text strong style={{ fontSize: 13.5 }}>{copy.idleTitle}</Text><Text type="secondary" style={{ fontSize: 12.5, maxWidth: 560, margin: '0 auto' }}>{copy.idleDesc}</Text></div>} />
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
