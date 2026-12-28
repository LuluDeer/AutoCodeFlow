// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1215 > 900、FallbackPolicyPanel@L421 函数体 848 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Divider,
  Empty,
  InputNumber,
  Row,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  ExperimentOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SaveOutlined,
  UndoOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { aiApi, type AiProviderView, type AiPurpose } from '../../../api/ai';
import {
  aiFallbackPolicyApi,
  COMMON_CAPABILITY_TAGS,
  DEFAULT_FALLBACK_POLICY,
  FALLBACK_EXHAUSTED_ACTIONS,
  FALLBACK_PURPOSES,
  FALLBACK_STRATEGIES,
  FALLBACK_TIERS,
  MAX_MAX_CHAIN_LATENCY_MS,
  MAX_MAX_RETRIES,
  MIN_MAX_CHAIN_LATENCY_MS,
  MIN_MAX_RETRIES,
  type FallbackOnExhausted,
  type FallbackPolicy,
  type FallbackSkipReason,
  type FallbackStrategy,
  type FallbackTerminalReason,
  type FallbackTier,
  type FallbackTierMatch,
  type SimulatedCandidate,
  type SimulateFallbackResult,
  type SkippedCandidate,
} from '../../../api/aiFallbackPolicy';
import StateError from '../../../components/StateError';
import { showApiError } from '../../../utils/error';
import { message } from '../../../utils/toast';

const COPY = {
  zh: {
    panelTitle: '模型降级策略编排与演练',
    panelDesc:
      '按用途编排备选链调度策略、重试与延迟预算及耗尽降级姿态；支持在不落库、不调用上游的前提下实时演练排序结果与终态预测。',
    refresh: '刷新',
    unsavedBadge: '有未保存修改',
    purposes: {
      agent: 'Agent 推理',
      analysis: '分析诊断',
      video: '视频理解',
    } as Record<AiPurpose, string>,
    configCardTitle: '策略编排配置',
    strategyLabel: '降级编排策略',
    strategies: {
      sequential: {
        label: '按配置顺序 (sequential)',
        desc: '严格沿用备选链配置顺序依次切换，完全兼容传统降级行为。',
      },
      same_tier_first: {
        label: '同档位优先 (same_tier_first)',
        desc: '优先切换至与主路由同档位（fast / balanced / reasoning）的健康备选，再平滑降级至相邻次档位。',
      },
      cost_optimized: {
        label: '成本最优 (cost_optimized)',
        desc: '在满足必需能力的前提下，按备选条目的相对成本升序调度，未标价条目排在末尾。',
      },
      capability_strict: {
        label: '能力严格匹配 (capability_strict)',
        desc: '强制剔除缺失任一所需能力的候选并记录 capability_mismatch，避免降级到不支持工具或视觉的模型。',
      },
    } as Record<FallbackStrategy, { label: string; desc: string }>,
    maxRetriesLabel: '最大切换次数上限',
    maxRetriesHint: (n: number) =>
      `0–10 次；本次链最多尝试 ${1 + n} 个候选（主路由 + ${n} 次备选切换）。`,
    maxLatencyLabel: '降级链累计延迟预算 (ms)',
    maxLatencyHint: (ms: number) =>
      `500–600,000 ms（当前约 ${(ms / 1000).toFixed(1)} 秒），超出预算即提前收敛。`,
    onExhaustedLabel: '全部耗尽 / 超预算姿态',
    exhaustedActions: {
      error: {
        label: '抛出结构化错误 (error)',
        desc: '向上游调用方返回结构化 FallbackChainExhaustedError 供重试或告警处理。',
      },
      degrade_readonly_notice: {
        label: '只读降级提示 (degrade_readonly_notice)',
        desc: '返回只读降级提示文案而非裸错，保护终端用户会话体验。',
      },
    } as Record<FallbackOnExhausted, { label: string; desc: string }>,
    primaryTierLabel: '主路由模型档位（可选）',
    primaryTierPlaceholder: '自动推断（或显式指定供同档位优先对齐）',
    tiers: {
      fast: '快速档 (fast)',
      balanced: '均衡档 (balanced)',
      reasoning: '深度推理档 (reasoning)',
    } as Record<FallbackTier, string>,
    primaryCapsLabel: '主路由能力标签（可选）',
    primaryCapsPlaceholder: '留空由注册表与网关元数据自动推断，可多选或输入自定义标签',
    saveBtn: '保存策略',
    resetBtn: '撤销未保存修改',
    savedToast: '降级编排策略已保存',
    simCardTitle: '实时降级演练（Dry-Run 模拟器）',
    simCardDesc:
      '零副作用模拟：不落库、不调用上游模型，基于当前路由与备选链即时计算候选执行序、剔除原因与预算终态。',
    reqCapsLabel: '模拟请求所需能力',
    capLabels: {
      vision: '视觉理解 (vision)',
      tools: '工具调用 (tools)',
      json: '结构化 JSON (json)',
      video: '视频理解 (video)',
    } as Record<string, string>,
    unavailableLabel: '模拟故障 / 不可用 Provider',
    unavailablePlaceholder: '选择已注册 Provider 或输入自定义 ID 后回车（如 openai、qwen）',
    simAttemptLatencyLabel: '模拟单次尝试耗时（可选，ms）',
    simAttemptLatencyPlaceholder: '例如 15000（用于测试延迟预算截断）',
    useDraftLabel: '使用左侧当前草稿策略进行演练（无需先保存）',
    ignoreCooldownLabel: '忽略当前真实冷却状态（仅按上方模拟故障列表演练）',
    runSimBtn: '一键模拟演练',
    simEmpty: '选择所需能力与模拟故障节点后，点击「一键模拟演练」查看降级执行链与终态预测。',
    simSectionPrimary: '主路由解析快照',
    primaryUnconfigured: '未配置独立主路由（跟随全局）',
    inCooldownTag: '冷却 / 不可用',
    healthyTag: '健康可用',
    simSectionCandidates: '编排后的候选执行链',
    simCandidatesEmpty: '当前条件下无可进入执行链的候选模型。',
    simSectionSkipped: '被跳过的候选及原因',
    simSkippedNone: '所有候选均通过健康与能力校验，无跳过条目。',
    colOrder: '顺序',
    colCandidate: 'Provider / 模型',
    colMeta: '档位 / 成本',
    colCaps: '生效能力',
    colReason: '排序与命中依据',
    colBudget: '预算状态',
    colSkipReason: '跳过原因',
    colSkipDetail: '详情 / 缺失能力',
    sourcePrimary: '主用',
    sourceFallback: '备选',
    budgetExecutable: '预算内可执行',
    budgetRetryTruncated: '重试预算截断',
    budgetLatencyTruncated: '延迟预算截断',
    skipReasons: {
      cooldown: '冷却 / 故障',
      capability_mismatch: '能力不符',
      disabled: '已禁用',
      unresolved: '路由不可解析',
    } as Record<FallbackSkipReason, string>,
    tierMatches: {
      exact: '同档位精确匹配',
      downgrade: '平滑降级',
      upgrade: '跨档兜底',
      unknown: '档位未标注',
    } as Record<FallbackTierMatch, string>,
    terminalReasons: {
      retry_budget_exhausted: '触发最大切换次数上限',
      latency_budget_exhausted: '触发链累计延迟预算上限',
      all_candidates_exhausted: '全部候选尝试耗尽',
    } as Record<FallbackTerminalReason, string>,
    predTitleExecutable: '演练预测：存在可执行降级链路',
    predTitleTruncated: '演练预测：可执行，但存在预算截断或降级姿态',
    predTitleNoCandidate: '演练告警：当前无预算内可执行候选',
    metricExecutable: '预算内可执行',
    metricFirst: '首选尝试',
    metricTruncRetry: '重试预算截断',
    metricTruncLatency: '延迟预算截断',
    metricIfAllFail: '全败预计终态',
    metricOnExhausted: '耗尽姿态',
    degradeNoticePrefix: '只读降级提示预览：',
    costPrefix: '成本',
    missingPrefix: '缺失能力：',
    reasonLabels: {
      primary: '健康主路由优先',
      primary_cooldown_last_resort: '冷却主路由末尾兜底',
      tier_unknown: '档位未标注（末尾排序）',
      cost_unpriced: '未标注成本（排在已标价后）',
      capability_strict_order: '严格能力模式按优先级序',
      same_tier_match: '同档位命中',
      tier_downgrade: '相邻次档位降级',
      tier_upgrade: '更高档位兜底',
      cost_rank: '相对成本排序',
      capability_matched: '能力集完全命中',
      sequential: '配置序',
    },
  },
  en: {
    panelTitle: 'Model Fallback Policy & Dry-Run Simulator',
    panelDesc:
      'Configure per-purpose fallback strategy, retry/latency budgets, and exhaustion posture. Simulate candidate ordering and terminal prediction safely without saving or invoking upstream models.',
    refresh: 'Refresh',
    unsavedBadge: 'Unsaved changes',
    purposes: {
      agent: 'Agent Reasoning',
      analysis: 'Analysis',
      video: 'Video Understanding',
    } as Record<AiPurpose, string>,
    configCardTitle: 'Fallback Policy Configuration',
    strategyLabel: 'Orchestration Strategy',
    strategies: {
      sequential: {
        label: 'Sequential Order (sequential)',
        desc: 'Follows configured fallback chain order strictly; fully compatible with legacy fallback ordering.',
      },
      same_tier_first: {
        label: 'Same Tier First (same_tier_first)',
        desc: 'Prioritizes healthy candidates matching the primary tier (fast / balanced / reasoning), then smoothly downgrades.',
      },
      cost_optimized: {
        label: 'Cost Optimized (cost_optimized)',
        desc: 'Ranks capability-compliant healthy fallbacks by ascending relativeCost (unpriced candidates placed last).',
      },
      capability_strict: {
        label: 'Strict Capability (capability_strict)',
        desc: 'Strictly excludes any candidate missing required capabilities and records capability_mismatch.',
      },
    } as Record<FallbackStrategy, { label: string; desc: string }>,
    maxRetriesLabel: 'Max Switch Retries',
    maxRetriesHint: (n: number) =>
      `0–10 switches; chain attempts up to ${1 + n} candidates total (primary + ${n} fallback switch${n === 1 ? '' : 'es'}).`,
    maxLatencyLabel: 'Max Chain Latency Budget (ms)',
    maxLatencyHint: (ms: number) =>
      `500–600,000 ms (~${(ms / 1000).toFixed(1)}s). Chain stops once cumulative wait/attempt budget is exceeded.`,
    onExhaustedLabel: 'On Exhausted / Budget Hit',
    exhaustedActions: {
      error: {
        label: 'Raise Structured Error (error)',
        desc: 'Returns structured FallbackChainExhaustedError for upstream retry or alerting.',
      },
      degrade_readonly_notice: {
        label: 'Read-only Degrade Notice (degrade_readonly_notice)',
        desc: 'Returns a graceful read-only degraded notice instead of a raw failure.',
      },
    } as Record<FallbackOnExhausted, { label: string; desc: string }>,
    primaryTierLabel: 'Primary Route Tier (Optional)',
    primaryTierPlaceholder: 'Auto-infer (or explicitly pin for same_tier_first alignment)',
    tiers: {
      fast: 'Fast (fast)',
      balanced: 'Balanced (balanced)',
      reasoning: 'Reasoning (reasoning)',
    } as Record<FallbackTier, string>,
    primaryCapsLabel: 'Primary Route Capabilities (Optional)',
    primaryCapsPlaceholder: 'Leave empty to infer from registry/gateway metadata, or select/type tags',
    saveBtn: 'Save Policy',
    resetBtn: 'Revert Draft',
    savedToast: 'Fallback policy saved',
    simCardTitle: 'Real-Time Dry-Run Simulator',
    simCardDesc:
      'Zero side-effect preview: does not persist or call upstream models. Computes candidate execution order, skipped reasons, and terminal prediction.',
    reqCapsLabel: 'Required Request Capabilities',
    capLabels: {
      vision: 'Vision (vision)',
      tools: 'Tool Use (tools)',
      json: 'Structured JSON (json)',
      video: 'Video (video)',
    } as Record<string, string>,
    unavailableLabel: 'Simulated Faulty / Unavailable Providers',
    unavailablePlaceholder: 'Select registered providers or type custom IDs and press Enter',
    simAttemptLatencyLabel: 'Simulated Per-Attempt Latency (Optional, ms)',
    simAttemptLatencyPlaceholder: 'e.g. 15000 (tests latency budget truncation)',
    useDraftLabel: 'Simulate using current draft policy on the left (before saving)',
    ignoreCooldownLabel: 'Ignore live Redis cooldown state (simulate only listed providers)',
    runSimBtn: 'Run Dry-Run Simulation',
    simEmpty:
      'Select required capabilities or faulty providers and click "Run Dry-Run Simulation" to inspect the execution chain and terminal prediction.',
    simSectionPrimary: 'Resolved Primary Route Snapshot',
    primaryUnconfigured: 'No dedicated primary route (follows global)',
    inCooldownTag: 'Cooldown / Unavailable',
    healthyTag: 'Healthy',
    simSectionCandidates: 'Ordered Candidate Execution Chain',
    simCandidatesEmpty: 'No candidates can enter the execution chain under these conditions.',
    simSectionSkipped: 'Skipped Candidates & Reasons',
    simSkippedNone: 'All candidates passed health and capability checks; none skipped.',
    colOrder: '#',
    colCandidate: 'Provider / Model',
    colMeta: 'Tier / Cost',
    colCaps: 'Capabilities',
    colReason: 'Selection Reason',
    colBudget: 'Budget Status',
    colSkipReason: 'Skip Reason',
    colSkipDetail: 'Detail / Missing Capabilities',
    sourcePrimary: 'Primary',
    sourceFallback: 'Fallback',
    budgetExecutable: 'Executable',
    budgetRetryTruncated: 'Retry Budget Truncated',
    budgetLatencyTruncated: 'Latency Budget Truncated',
    skipReasons: {
      cooldown: 'Cooldown / Faulty',
      capability_mismatch: 'Capability Mismatch',
      disabled: 'Disabled',
      unresolved: 'Unresolved Route',
    } as Record<FallbackSkipReason, string>,
    tierMatches: {
      exact: 'Exact Tier',
      downgrade: 'Downgrade',
      upgrade: 'Upgrade',
      unknown: 'Unknown Tier',
    } as Record<FallbackTierMatch, string>,
    terminalReasons: {
      retry_budget_exhausted: 'Retry budget exhausted',
      latency_budget_exhausted: 'Latency budget exhausted',
      all_candidates_exhausted: 'All candidates exhausted',
    } as Record<FallbackTerminalReason, string>,
    predTitleExecutable: 'Prediction: Executable fallback chain available',
    predTitleTruncated: 'Prediction: Executable with budget truncation or degraded posture',
    predTitleNoCandidate: 'Warning: No executable candidate within budget',
    metricExecutable: 'Executable',
    metricFirst: 'First Attempt',
    metricTruncRetry: 'Retry Truncated',
    metricTruncLatency: 'Latency Truncated',
    metricIfAllFail: 'If All Fail',
    metricOnExhausted: 'Exhausted Action',
    degradeNoticePrefix: 'Read-only degrade notice preview: ',
    costPrefix: 'Cost',
    missingPrefix: 'Missing: ',
    reasonLabels: {
      primary: 'Healthy primary first',
      primary_cooldown_last_resort: 'Cooled primary as last resort',
      tier_unknown: 'Unlabeled tier (ordered last)',
      cost_unpriced: 'Unpriced (after priced candidates)',
      capability_strict_order: 'Strict capability priority order',
      same_tier_match: 'Same tier match',
      tier_downgrade: 'Tier downgrade',
      tier_upgrade: 'Tier upgrade fallback',
      cost_rank: 'Cost rank',
      capability_matched: 'Capabilities matched',
      sequential: 'Configured index',
    },
  },
} as const;

type CopyPack = (typeof COPY)['zh'] | (typeof COPY)['en'];

function clonePolicy(p?: FallbackPolicy | null): FallbackPolicy {
  if (!p) return { ...DEFAULT_FALLBACK_POLICY };
  return {
    strategy: p.strategy,
    maxRetries: p.maxRetries,
    maxChainLatencyMs: p.maxChainLatencyMs,
    onExhausted: p.onExhausted,
    ...(p.primaryTier ? { primaryTier: p.primaryTier } : {}),
    ...(p.primaryCapabilities && p.primaryCapabilities.length > 0
      ? { primaryCapabilities: [...p.primaryCapabilities] }
      : {}),
  };
}

function policiesEqual(a: FallbackPolicy, b: FallbackPolicy): boolean {
  const capsA = (a.primaryCapabilities ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean);
  const capsB = (b.primaryCapabilities ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean);
  return (
    a.strategy === b.strategy &&
    a.maxRetries === b.maxRetries &&
    a.maxChainLatencyMs === b.maxChainLatencyMs &&
    a.onExhausted === b.onExhausted &&
    (a.primaryTier ?? undefined) === (b.primaryTier ?? undefined) &&
    capsA.length === capsB.length &&
    capsA.every((v, idx) => v === capsB[idx])
  );
}

function formatSelectionReason(raw: string, copy: CopyPack): string {
  const map = copy.reasonLabels;
  if (raw === 'primary') return map.primary;
  if (raw === 'primary_cooldown_last_resort') return map.primary_cooldown_last_resort;
  if (raw === 'tier_unknown') return map.tier_unknown;
  if (raw === 'cost_unpriced') return map.cost_unpriced;
  if (raw === 'capability_strict_order') return map.capability_strict_order;

  const sepIdx = raw.indexOf(':');
  if (sepIdx > 0) {
    const prefix = raw.slice(0, sepIdx);
    const suffix = raw.slice(sepIdx + 1);
    if (prefix === 'same_tier_match') return `${map.same_tier_match} (${suffix})`;
    if (prefix === 'tier_downgrade') return `${map.tier_downgrade} (${suffix})`;
    if (prefix === 'tier_upgrade') return `${map.tier_upgrade} (${suffix})`;
    if (prefix === 'cost_rank') return `${map.cost_rank} (${suffix})`;
    if (prefix === 'capability_matched') return `${map.capability_matched} (${suffix})`;
    if (prefix === 'sequential') return `${map.sequential} #${Number(suffix) + 1}`;
  }
  return raw;
}

const SKIP_REASON_COLOR: Record<FallbackSkipReason, string> = {
  cooldown: 'red',
  capability_mismatch: 'orange',
  disabled: 'default',
  unresolved: 'magenta',
};

const TIER_MATCH_COLOR: Record<FallbackTierMatch, string> = {
  exact: 'green',
  downgrade: 'blue',
  upgrade: 'purple',
  unknown: 'default',
};

/**
 * W44-5：模型降级策略编排与实时 Dry-Run 模拟器面板。
 *
 * 自包含组件，不依赖父级注入数据；可直接挂载至 `AiOpsPanel` 新 Tab 或 AI 设置页。
 */
export default function FallbackPolicyPanel() {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? '')
    .toLowerCase()
    .startsWith('zh');
  const copy: CopyPack = isZh ? COPY.zh : COPY.en;

  const [purpose, setPurpose] = useState<AiPurpose>('agent');
  const [savedPolicies, setSavedPolicies] = useState<Record<AiPurpose, FallbackPolicy>>({
    agent: { ...DEFAULT_FALLBACK_POLICY },
    analysis: { ...DEFAULT_FALLBACK_POLICY },
    video: { ...DEFAULT_FALLBACK_POLICY },
  });
  const [draft, setDraft] = useState<FallbackPolicy>({ ...DEFAULT_FALLBACK_POLICY });
  const [providers, setProviders] = useState<AiProviderView[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  // ── Dry-Run Simulator State ─────────────────────────────────────────────
  const [requiredCapabilities, setRequiredCapabilities] = useState<string[]>([]);
  const [unavailableProviders, setUnavailableProviders] = useState<string[]>([]);
  const [ignoreLiveCooldown, setIgnoreLiveCooldown] = useState(false);
  const [useDraftPolicy, setUseDraftPolicy] = useState(true);
  const [simulatedAttemptLatencyMs, setSimulatedAttemptLatencyMs] = useState<
    number | null
  >(null);
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<unknown>(null);
  const [simResult, setSimResult] = useState<SimulateFallbackResult | null>(null);

  const loadAll = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [policyView, providerView] = await Promise.all([
        aiFallbackPolicyApi.getPolicy(undefined, signal),
        aiApi.listProviders(signal).catch(() => null),
      ]);
      if (signal?.aborted) return;

      const nextPolicies: Record<AiPurpose, FallbackPolicy> = {
        agent: clonePolicy(policyView.policies?.agent),
        analysis: clonePolicy(policyView.policies?.analysis),
        video: clonePolicy(policyView.policies?.video),
      };
      setSavedPolicies(nextPolicies);
      setDraft((prev) => {
        // Initial load or refresh syncs draft for active purpose.
        void prev;
        return clonePolicy(nextPolicies[purpose]);
      });
      if (providerView?.providers) {
        setProviders(providerView.providers);
      }
    } catch (err) {
      if (isCancel(err) || signal?.aborted) return;
      setLoadError(err);
      showApiError(err);
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [purpose]);

  // Initial load once on mount; switching purpose uses local savedPolicies snapshot
  // so editing & switching stays snappy without redundant network chatter.
  const [initialized, setInitialized] = useState(false);
  useEffect(() => {
    if (initialized) return;
    const ac = new AbortController();
    void (async () => {
      await loadAll(ac.signal);
      if (!ac.signal.aborted) setInitialized(true);
    })();
    return () => ac.abort();
  }, [initialized, loadAll]);

  const handlePurposeChange = (nextPurpose: AiPurpose) => {
    setPurpose(nextPurpose);
    setDraft(clonePolicy(savedPolicies[nextPurpose]));
    setSimResult(null);
    setSimError(null);
  };

  const isDirty = useMemo(
    () => !policiesEqual(draft, savedPolicies[purpose]),
    [draft, savedPolicies, purpose],
  );

  const providerOptions = useMemo(
    () =>
      providers.map((p) => ({
        value: p.id,
        label: p.label && p.label !== p.id ? `${p.label} (${p.id})` : p.id,
      })),
    [providers],
  );

  const handleSave = async () => {
    setSaving(true);
    try {
      const cleanedCaps = (draft.primaryCapabilities ?? [])
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean);
      const view = await aiFallbackPolicyApi.savePolicy({
        purpose,
        strategy: draft.strategy,
        maxRetries: draft.maxRetries,
        maxChainLatencyMs: draft.maxChainLatencyMs,
        onExhausted: draft.onExhausted,
        ...(draft.primaryTier ? { primaryTier: draft.primaryTier } : {}),
        ...(cleanedCaps.length > 0 ? { primaryCapabilities: cleanedCaps } : {}),
      });
      const updatedAll: Record<AiPurpose, FallbackPolicy> = {
        agent: clonePolicy(view.policies?.agent ?? savedPolicies.agent),
        analysis: clonePolicy(view.policies?.analysis ?? savedPolicies.analysis),
        video: clonePolicy(view.policies?.video ?? savedPolicies.video),
      };
      setSavedPolicies(updatedAll);
      setDraft(clonePolicy(updatedAll[purpose]));
      message.success(copy.savedToast);
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleResetDraft = () => {
    setDraft(clonePolicy(savedPolicies[purpose]));
  };

  const handleSimulate = async () => {
    setSimulating(true);
    setSimError(null);
    try {
      const cleanedUnavailable = unavailableProviders
        .map((p) => p.trim())
        .filter(Boolean);
      const cleanedCaps = requiredCapabilities
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean);
      const draftPrimaryCaps = (draft.primaryCapabilities ?? [])
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean);

      const res = await aiFallbackPolicyApi.simulate({
        purpose,
        ...(cleanedCaps.length > 0 ? { requiredCapabilities: cleanedCaps } : {}),
        ...(cleanedUnavailable.length > 0
          ? { unavailableProviders: cleanedUnavailable }
          : {}),
        ignoreLiveCooldown,
        ...(draft.primaryTier ? { primaryTier: draft.primaryTier } : {}),
        ...(useDraftPolicy
          ? {
              policyOverride: {
                strategy: draft.strategy,
                maxRetries: draft.maxRetries,
                maxChainLatencyMs: draft.maxChainLatencyMs,
                onExhausted: draft.onExhausted,
                ...(draft.primaryTier ? { primaryTier: draft.primaryTier } : {}),
                ...(draftPrimaryCaps.length > 0
                  ? { primaryCapabilities: draftPrimaryCaps }
                  : {}),
              },
            }
          : {}),
        ...(simulatedAttemptLatencyMs !== null && simulatedAttemptLatencyMs > 0
          ? { simulatedAttemptLatencyMs }
          : {}),
      });
      setSimResult(res);
    } catch (err) {
      setSimError(err);
      showApiError(err);
    } finally {
      setSimulating(false);
    }
  };

  const candidateColumns: ColumnsType<SimulatedCandidate> = [
    {
      title: copy.colOrder,
      dataIndex: 'order',
      width: 96,
      render: (order: number, row) => (
        <Space size={4}>
          <Typography.Text strong>#{order + 1}</Typography.Text>
          <Tag color={row.source === 'primary' ? 'blue' : 'default'}>
            {row.source === 'primary' ? copy.sourcePrimary : copy.sourceFallback}
          </Tag>
        </Space>
      ),
    },
    {
      title: copy.colCandidate,
      key: 'candidate',
      render: (_, row) => (
        <Space orientation="vertical" size={2}>
          <Space size={4} wrap>
            <Typography.Text strong>{row.provider}</Typography.Text>
            {row.model && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {row.model}
              </Typography.Text>
            )}
            {row.inCooldown && <Tag color="red">{copy.inCooldownTag}</Tag>}
          </Space>
        </Space>
      ),
    },
    {
      title: copy.colMeta,
      key: 'meta',
      width: 145,
      render: (_, row) => (
        <Space size={4} wrap>
          {row.tier ? (
            <Tag color="geekblue">{row.tier}</Tag>
          ) : (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              —
            </Typography.Text>
          )}
          {row.relativeCost !== undefined && (
            <Tag color="cyan">
              {copy.costPrefix} {row.relativeCost}
            </Tag>
          )}
        </Space>
      ),
    },
    {
      title: copy.colCaps,
      dataIndex: 'capabilities',
      render: (caps: string[]) =>
        caps.length > 0 ? (
          <Space size={[4, 4]} wrap>
            {caps.map((cap) => (
              <Tag key={cap}>{cap}</Tag>
            ))}
          </Space>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    {
      title: copy.colReason,
      dataIndex: 'selectionReason',
      render: (reason: string, row) => (
        <Space size={4} wrap>
          <Typography.Text style={{ fontSize: 12 }}>
            {formatSelectionReason(reason, copy)}
          </Typography.Text>
          {row.tierMatch && (
            <Tag color={TIER_MATCH_COLOR[row.tierMatch]}>
              {copy.tierMatches[row.tierMatch]}
            </Tag>
          )}
        </Space>
      ),
    },
    {
      title: copy.colBudget,
      key: 'budget',
      width: 150,
      render: (_, row) => {
        if (!row.withinRetryBudget) {
          return (
            <Tag icon={<WarningOutlined />} color="orange">
              {copy.budgetRetryTruncated}
            </Tag>
          );
        }
        if (!row.withinLatencyBudget) {
          return (
            <Tag icon={<WarningOutlined />} color="volcano">
              {copy.budgetLatencyTruncated}
            </Tag>
          );
        }
        return (
          <Tag icon={<CheckCircleOutlined />} color="green">
            {copy.budgetExecutable}
          </Tag>
        );
      },
    },
  ];

  const skippedColumns: ColumnsType<SkippedCandidate> = [
    {
      title: copy.colCandidate,
      key: 'candidate',
      render: (_, row) => (
        <Space size={4} wrap>
          <Tag color={row.source === 'primary' ? 'blue' : 'default'}>
            {row.source === 'primary' ? copy.sourcePrimary : copy.sourceFallback}
          </Tag>
          <Typography.Text strong>{row.provider}</Typography.Text>
          {row.model && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {row.model}
            </Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: copy.colSkipReason,
      dataIndex: 'reason',
      width: 155,
      render: (reason: FallbackSkipReason) => (
        <Tag color={SKIP_REASON_COLOR[reason] ?? 'default'}>
          {copy.skipReasons[reason] ?? reason}
        </Tag>
      ),
    },
    {
      title: copy.colSkipDetail,
      key: 'detail',
      render: (_, row) => (
        <Space orientation="vertical" size={2}>
          {row.missingCapabilities && row.missingCapabilities.length > 0 && (
            <Space size={[4, 4]} wrap>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {copy.missingPrefix}
              </Typography.Text>
              {row.missingCapabilities.map((cap) => (
                <Tag key={cap} color="orange">
                  {cap}
                </Tag>
              ))}
            </Space>
          )}
          {row.detail && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {row.detail}
            </Typography.Text>
          )}
        </Space>
      ),
    },
  ];

  const renderPredictionAlert = (res: SimulateFallbackResult) => {
    const pred = res.terminalPrediction;
    const alertType: 'success' | 'warning' | 'error' = !pred.hasExecutableCandidate
      ? 'error'
      : pred.truncatedByRetryBudget > 0 ||
          pred.truncatedByLatencyBudget > 0 ||
          pred.onExhausted === 'degrade_readonly_notice'
        ? 'warning'
        : 'success';

    const title = !pred.hasExecutableCandidate
      ? copy.predTitleNoCandidate
      : alertType === 'warning'
        ? copy.predTitleTruncated
        : copy.predTitleExecutable;

    return (
      <Alert
        type={alertType}
        showIcon
        title={title}
        description={
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            <Typography.Text>{pred.summary}</Typography.Text>
            <Space size={[6, 6]} wrap>
              <Tag color={pred.executableCount > 0 ? 'green' : 'red'}>
                {copy.metricExecutable}: {pred.executableCount}
              </Tag>
              <Tag color="blue">
                {copy.metricFirst}: {pred.firstCandidateProvider ?? '—'}
              </Tag>
              {pred.truncatedByRetryBudget > 0 && (
                <Tag color="orange">
                  {copy.metricTruncRetry}: {pred.truncatedByRetryBudget}
                </Tag>
              )}
              {pred.truncatedByLatencyBudget > 0 && (
                <Tag color="volcano">
                  {copy.metricTruncLatency}: {pred.truncatedByLatencyBudget}
                </Tag>
              )}
              <Tag>
                {copy.metricIfAllFail}:{' '}
                {copy.terminalReasons[pred.ifAllFailReason] ?? pred.ifAllFailReason}
              </Tag>
              <Tag color={pred.onExhausted === 'degrade_readonly_notice' ? 'gold' : 'default'}>
                {copy.metricOnExhausted}: {pred.onExhausted}
              </Tag>
            </Space>
            {pred.degradeNotice && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {copy.degradeNoticePrefix}
                {pred.degradeNotice}
              </Typography.Text>
            )}
          </Space>
        }
      />
    );
  };

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space
        wrap
        style={{ width: '100%', justifyContent: 'space-between', alignItems: 'center' }}
      >
        <div>
          <Typography.Title level={5} style={{ margin: 0 }}>
            {copy.panelTitle}
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {copy.panelDesc}
          </Typography.Text>
        </div>
        <Space wrap>
          {isDirty && <Tag color="gold">{copy.unsavedBadge}</Tag>}
          <Segmented
            value={purpose}
            onChange={(val) => handlePurposeChange(val as AiPurpose)}
            options={FALLBACK_PURPOSES.map((p) => ({
              value: p,
              label: `${copy.purposes[p]} (${p})`,
            }))}
          />
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void loadAll()}
          >
            {copy.refresh}
          </Button>
        </Space>
      </Space>

      {loadError ? (
        <StateError error={loadError} onRetry={() => void loadAll()} />
      ) : loading && !initialized ? (
        <Card size="small">
          <Skeleton active paragraph={{ rows: 6 }} />
        </Card>
      ) : (
        <Row gutter={[16, 16]} align="top">
          {/* ── 左侧：用途级降级策略配置 ─────────────────────────────────── */}
          <Col xs={24} xl={10}>
            <Card
              size="small"
              title={
                <Space size={8}>
                  <span>{copy.configCardTitle}</span>
                  <Tag color="blue">{purpose}</Tag>
                </Space>
              }
            >
              <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                    {copy.strategyLabel}
                  </Typography.Text>
                  <Select<FallbackStrategy>
                    style={{ width: '100%' }}
                    value={draft.strategy}
                    onChange={(v) => setDraft((d) => ({ ...d, strategy: v }))}
                    options={FALLBACK_STRATEGIES.map((s) => ({
                      value: s,
                      label: copy.strategies[s].label,
                    }))}
                  />
                  <Typography.Text
                    type="secondary"
                    style={{ display: 'block', marginTop: 4, fontSize: 12 }}
                  >
                    {copy.strategies[draft.strategy].desc}
                  </Typography.Text>
                </div>

                <Row gutter={12}>
                  <Col xs={24} sm={12}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      {copy.maxRetriesLabel}
                    </Typography.Text>
                    <InputNumber
                      style={{ width: '100%' }}
                      min={MIN_MAX_RETRIES}
                      max={MAX_MAX_RETRIES}
                      step={1}
                      precision={0}
                      value={draft.maxRetries}
                      onChange={(v) =>
                        setDraft((d) => ({
                          ...d,
                          maxRetries:
                            typeof v === 'number' && Number.isFinite(v)
                              ? Math.min(MAX_MAX_RETRIES, Math.max(MIN_MAX_RETRIES, Math.floor(v)))
                              : d.maxRetries,
                        }))
                      }
                    />
                    <Typography.Text
                      type="secondary"
                      style={{ display: 'block', marginTop: 4, fontSize: 12 }}
                    >
                      {copy.maxRetriesHint(draft.maxRetries)}
                    </Typography.Text>
                  </Col>

                  <Col xs={24} sm={12}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      {copy.maxLatencyLabel}
                    </Typography.Text>
                    <InputNumber
                      style={{ width: '100%' }}
                      min={MIN_MAX_CHAIN_LATENCY_MS}
                      max={MAX_MAX_CHAIN_LATENCY_MS}
                      step={1000}
                      precision={0}
                      value={draft.maxChainLatencyMs}
                      onChange={(v) =>
                        setDraft((d) => ({
                          ...d,
                          maxChainLatencyMs:
                            typeof v === 'number' && Number.isFinite(v)
                              ? Math.min(
                                  MAX_MAX_CHAIN_LATENCY_MS,
                                  Math.max(MIN_MAX_CHAIN_LATENCY_MS, Math.floor(v)),
                                )
                              : d.maxChainLatencyMs,
                        }))
                      }
                    />
                    <Typography.Text
                      type="secondary"
                      style={{ display: 'block', marginTop: 4, fontSize: 12 }}
                    >
                      {copy.maxLatencyHint(draft.maxChainLatencyMs)}
                    </Typography.Text>
                  </Col>
                </Row>

                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                    {copy.onExhaustedLabel}
                  </Typography.Text>
                  <Select<FallbackOnExhausted>
                    style={{ width: '100%' }}
                    value={draft.onExhausted}
                    onChange={(v) => setDraft((d) => ({ ...d, onExhausted: v }))}
                    options={FALLBACK_EXHAUSTED_ACTIONS.map((a) => ({
                      value: a,
                      label: copy.exhaustedActions[a].label,
                    }))}
                  />
                  <Typography.Text
                    type="secondary"
                    style={{ display: 'block', marginTop: 4, fontSize: 12 }}
                  >
                    {copy.exhaustedActions[draft.onExhausted].desc}
                  </Typography.Text>
                </div>

                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                    {copy.primaryTierLabel}
                  </Typography.Text>
                  <Select<FallbackTier>
                    allowClear
                    style={{ width: '100%' }}
                    placeholder={copy.primaryTierPlaceholder}
                    value={draft.primaryTier}
                    onChange={(v) =>
                      setDraft((d) => {
                        const next = { ...d };
                        if (v) next.primaryTier = v;
                        else delete next.primaryTier;
                        return next;
                      })
                    }
                    options={FALLBACK_TIERS.map((tier) => ({
                      value: tier,
                      label: copy.tiers[tier],
                    }))}
                  />
                </div>

                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                    {copy.primaryCapsLabel}
                  </Typography.Text>
                  <Select<string[]>
                    mode="tags"
                    allowClear
                    style={{ width: '100%' }}
                    placeholder={copy.primaryCapsPlaceholder}
                    value={draft.primaryCapabilities ?? []}
                    onChange={(vals) =>
                      setDraft((d) => {
                        const cleaned = vals.map((x) => x.trim().toLowerCase()).filter(Boolean);
                        const next = { ...d };
                        if (cleaned.length > 0) next.primaryCapabilities = cleaned;
                        else delete next.primaryCapabilities;
                        return next;
                      })
                    }
                    options={COMMON_CAPABILITY_TAGS.map((cap) => ({
                      value: cap,
                      label: copy.capLabels[cap] ?? cap,
                    }))}
                  />
                </div>

                <Divider style={{ margin: '4px 0' }} />

                <Space wrap>
                  <Button
                    type="primary"
                    icon={<SaveOutlined />}
                    loading={saving}
                    onClick={() => void handleSave()}
                  >
                    {copy.saveBtn}
                  </Button>
                  <Button
                    icon={<UndoOutlined />}
                    disabled={!isDirty || saving}
                    onClick={handleResetDraft}
                  >
                    {copy.resetBtn}
                  </Button>
                </Space>
              </Space>
            </Card>
          </Col>

          {/* ── 右侧：实时降级演练（Dry-Run 模拟器） ─────────────────────── */}
          <Col xs={24} xl={14}>
            <Card
              size="small"
              title={
                <Space size={8}>
                  <ExperimentOutlined />
                  <span>{copy.simCardTitle}</span>
                </Space>
              }
              extra={
                <Button
                  type="primary"
                  size="small"
                  icon={<PlayCircleOutlined />}
                  loading={simulating}
                  onClick={() => void handleSimulate()}
                >
                  {copy.runSimBtn}
                </Button>
              }
            >
              <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.simCardDesc}
                </Typography.Text>

                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                    {copy.reqCapsLabel}
                  </Typography.Text>
                  <Checkbox.Group
                    value={requiredCapabilities}
                    onChange={(vals) => setRequiredCapabilities(vals.map(String))}
                    options={COMMON_CAPABILITY_TAGS.map((cap) => ({
                      value: cap,
                      label: copy.capLabels[cap] ?? cap,
                    }))}
                  />
                </div>

                <Row gutter={12}>
                  <Col xs={24} md={15}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      {copy.unavailableLabel}
                    </Typography.Text>
                    <Select<string[]>
                      mode="tags"
                      allowClear
                      style={{ width: '100%' }}
                      placeholder={copy.unavailablePlaceholder}
                      value={unavailableProviders}
                      onChange={setUnavailableProviders}
                      options={providerOptions}
                      tokenSeparators={[',', '，', ' ']}
                    />
                  </Col>
                  <Col xs={24} md={9}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      {copy.simAttemptLatencyLabel}
                    </Typography.Text>
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      max={MAX_MAX_CHAIN_LATENCY_MS}
                      step={1000}
                      precision={0}
                      placeholder={copy.simAttemptLatencyPlaceholder}
                      value={simulatedAttemptLatencyMs}
                      onChange={(v) =>
                        setSimulatedAttemptLatencyMs(
                          typeof v === 'number' && Number.isFinite(v) ? v : null,
                        )
                      }
                    />
                  </Col>
                </Row>

                <Space wrap size="middle">
                  <Space size={6}>
                    <Switch
                      size="small"
                      checked={useDraftPolicy}
                      onChange={setUseDraftPolicy}
                    />
                    <Typography.Text style={{ fontSize: 12 }}>
                      {copy.useDraftLabel}
                    </Typography.Text>
                  </Space>
                  <Space size={6}>
                    <Switch
                      size="small"
                      checked={ignoreLiveCooldown}
                      onChange={setIgnoreLiveCooldown}
                    />
                    <Typography.Text style={{ fontSize: 12 }}>
                      {copy.ignoreCooldownLabel}
                    </Typography.Text>
                  </Space>
                </Space>

                {simError ? (
                  <StateError error={simError} onRetry={() => void handleSimulate()} />
                ) : !simResult ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={copy.simEmpty}
                  />
                ) : (
                  <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                    {renderPredictionAlert(simResult)}

                    <Card
                      size="small"
                      type="inner"
                      title={copy.simSectionPrimary}
                    >
                      <Space wrap size={[8, 6]}>
                        {simResult.primary.provider ? (
                          <>
                            <Typography.Text strong>
                              {simResult.primary.provider}
                            </Typography.Text>
                            {simResult.primary.model && (
                              <Typography.Text type="secondary">
                                {simResult.primary.model}
                              </Typography.Text>
                            )}
                            {simResult.primary.tier && (
                              <Tag color="geekblue">{simResult.primary.tier}</Tag>
                            )}
                            <Tag
                              color={simResult.primary.inCooldown ? 'red' : 'green'}
                            >
                              {simResult.primary.inCooldown
                                ? copy.inCooldownTag
                                : copy.healthyTag}
                            </Tag>
                            {simResult.primary.capabilities.map((cap) => (
                              <Tag key={cap}>{cap}</Tag>
                            ))}
                          </>
                        ) : (
                          <Typography.Text type="secondary">
                            {copy.primaryUnconfigured}
                          </Typography.Text>
                        )}
                      </Space>
                    </Card>

                    <div>
                      <Typography.Text
                        strong
                        style={{ display: 'block', marginBottom: 8 }}
                      >
                        {copy.simSectionCandidates} ({simResult.candidates.length})
                      </Typography.Text>
                      <Table<SimulatedCandidate>
                        size="small"
                        rowKey={(r) =>
                          `${r.order}-${r.source}-${r.provider}-${r.model ?? ''}`
                        }
                        pagination={false}
                        dataSource={simResult.candidates}
                        columns={candidateColumns}
                        scroll={{ x: 640 }}
                        locale={{ emptyText: copy.simCandidatesEmpty }}
                      />
                    </div>

                    <div>
                      <Typography.Text
                        strong
                        style={{ display: 'block', marginBottom: 8 }}
                      >
                        {copy.simSectionSkipped} ({simResult.skipped.length})
                      </Typography.Text>
                      {simResult.skipped.length === 0 ? (
                        <Tooltip title={copy.simSkippedNone}>
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.simSkippedNone}
                          </Typography.Text>
                        </Tooltip>
                      ) : (
                        <Table<SkippedCandidate>
                          size="small"
                          rowKey={(r, idx) =>
                            `${idx}-${r.source}-${r.provider}-${r.reason}`
                          }
                          pagination={false}
                          dataSource={simResult.skipped}
                          columns={skippedColumns}
                          scroll={{ x: 520 }}
                        />
                      )}
                    </div>
                  </Space>
                )}
              </Space>
            </Card>
          </Col>
        </Row>
      )}
    </Space>
  );
}
