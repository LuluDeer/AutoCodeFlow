// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1879 > 900、DryRunSimulatorSection@L563 函数体 891 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * W46-2 / UI-35：LLM 网关智能策略路由配置与零消耗 Dry-Run 模拟器面板。
 *
 * 两段式自包含面板（支持整页挂载或 `compact` 嵌入 Tab，另导出 `GatewayDryRunDrawer` 抽屉形态）：
 * 1. 上部「Alias 智能选路策略配置」：对接 `GET|PUT /api/ai/llm-gateway/routing-strategies`，
 *    支持 `fast / balanced / reasoning` 及自定义 alias 在 `weighted / cheapest / fastest / context_fit`
 *    四种策略间可视化切换、校验与保存；
 * 2. 下部「零 Token 消耗 Dry-Run 路由模拟器」：对接 `POST /api/ai/llm-gateway/dry-run`，
 *    零上游调用、零落库、零扣限流模拟 5 阶段准入决策时间线与候选评估明细。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Checkbox,
  Col,
  Divider,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Row,
  Segmented,
  Skeleton,
  Space,
  Table,
  Tag,
  Timeline,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { TimelineItemType } from 'antd/es/timeline/Timeline';
import {
  CheckCircleFilled,
  CheckCircleOutlined,
  CloseCircleFilled,
  CloseCircleOutlined,
  DeleteOutlined,
  DollarOutlined,
  ExclamationCircleFilled,
  ExpandAltOutlined,
  ExperimentOutlined,
  EyeOutlined,
  KeyOutlined,
  MinusCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  SlidersOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  UndoOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';

import {
  BUILTIN_GATEWAY_ALIASES,
  DEFAULT_ROUTING_STRATEGY,
  DRY_RUN_STAGES,
  LLM_GATEWAY_ROUTING_STRATEGIES,
  llmGatewayPlanApi,
  type DryRunStage,
  type DryRunStepOutcome,
  type LlmGatewayRoutingStrategy,
} from '../../api/llmGatewayPlan';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { message } from '../../utils/toast';

/** alias -> 智能选路策略映射（对应 `GET|PUT /api/ai/llm-gateway/routing-strategies`）。 */
export type RoutingStrategiesMap = Record<string, LlmGatewayRoutingStrategy>;

/** 零消耗 Dry-Run 请求体（对应后端 `DryRunRequestDto`）。 */
export interface DryRunRequestPayload {
  apiKeyId?: number;
  model: string;
  estimatedPromptTokens?: number;
  maxTokens?: number;
  hasVision?: boolean;
  hasTools?: boolean;
  stickyKey?: string;
}

/** Dry-Run 候选变体评估记录（对应后端 `DryRunCandidateDto`）。 */
export interface DryRunCandidateView {
  target: string;
  kept: boolean;
  reason: string;
}

/** Dry-Run 单个准入阶段记录（对应后端 `DryRunStepDto`）。 */
export interface DryRunStepView {
  stage: DryRunStage;
  outcome: DryRunStepOutcome;
  detail: string;
}

/** Dry-Run 结构化决策轨迹响应（对应后端 `DryRunResponseDto`）。 */
export interface DryRunResponseView {
  allowed: boolean;
  denialReason?: string;
  selectedModel: string | null;
  selectedAlias: string | null;
  strategyUsed: LlmGatewayRoutingStrategy;
  estimatedCostMicroUsd: number;
  pricingMissing: boolean;
  candidatesEvaluated: DryRunCandidateView[];
  steps: DryRunStepView[];
}

/** 网关稳定别名目标（对应 `GET /api/ai/llm-gateway/aliases` 单项）。 */
export interface GatewayAliasTarget {
  providerId: string;
  model: string;
}

/** 网关 API Key 策略精简视图（供 Dry-Run Key 下拉快速选择）。 */
export interface GatewayPolicyOption {
  apiKeyId: number;
  name: string;
  keyPrefix: string;
  enabled: boolean;
  allowedModels: string[] | null;
  spendCapPeriod?: string | null;
  spendCapMicroUsd?: number | null;
}

export interface GatewayStrategyAndDryRunPanelProps {
  /** 紧凑模式（嵌入 `LlmGatewayPanel` Tab 时可隐藏外层 `PageHeader`）。 */
  compact?: boolean;
}

export interface GatewayDryRunDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 可选：预填模拟的模型名或别名（如 `fast`）。 */
  initialModel?: string;
  /** 可选：预填模拟的 API Key ID。 */
  initialApiKeyId?: number;
}

const RESERVED_ALIAS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BUILTIN_ALIAS_SET = new Set<string>(BUILTIN_GATEWAY_ALIASES);

const STRATEGY_COLORS: Record<LlmGatewayRoutingStrategy, string> = {
  weighted: 'blue',
  cheapest: 'green',
  fastest: 'purple',
  context_fit: 'cyan',
};

const COPY = {
  zh: {
    pageTitle: '智能策略路由与 Dry-Run 模拟器',
    pageDesc:
      '为每个模型别名配置智能选路策略（权重 A/B、成本最低、响应最快、上下文最小窗适配），并在零 Token 消耗、零副作用下完整模拟 5 阶段网关准入决策。',
    noPermission: '仅管理员（ADMIN）可配置 LLM 网关智能路由策略及运行 Dry-Run 模拟器。',
    refresh: '刷新',
    openDrawerBtn: '抽屉模拟',
    strategyCardTitle: 'Alias 智能选路策略配置',
    strategyCardDesc:
      '按别名控制变体路由决策模式；未显式配置或未命中变体时自动回落别名基线目标。',
    unsavedBadge: '有未保存修改',
    saveStrategiesBtn: '保存策略',
    resetStrategiesBtn: '撤销修改',
    savedToast: '智能选路策略已保存',
    loadFailedTitle: '加载网关选路策略失败',
    builtinTag: '内置别名',
    customTag: '自定义',
    baselineLabel: '基线目标',
    baselineUnset: '未配置基线映射',
    quickSimulateBtn: '模拟路由',
    removeAliasBtn: '移除',
    addAliasPlaceholder: '输入自定义别名（需已在网关别名表登记，如 coding）',
    addAliasBtn: '添加别名',
    addAliasHint: '仅支持已在网关别名映射中登记的自定义 alias；内置 fast / balanced / reasoning 始终可用。',
    aliasInvalidEmpty: '请输入别名名称',
    aliasInvalidReserved: '别名包含非法保留字或超出 128 字符',
    aliasDuplicate: '该别名已在列表中',
    aliasDesc: {
      fast: '高吞吐 / 低延迟轻量档',
      balanced: '通用均衡主力档',
      reasoning: '复杂规划与深度推理档',
    } as Record<string, string>,
    strategies: {
      weighted: {
        short: '权重 A/B',
        full: '权重 A/B (weighted)',
        desc: '按变体权重与稳定哈希桶分流，100% 兼容传统灰度 A/B 流量配比。',
      },
      cheapest: {
        short: '成本最低',
        full: '成本最低 (cheapest)',
        desc: '在通过能力筛选的候选中，按每 1k Token 综合单价升序优先（缺价排后，不按 0 元计）。',
      },
      fastest: {
        short: '响应最快',
        full: '响应最快 (fastest)',
        desc: '基于近 24h 健康度与平均延迟选最优；高错误率或不可用 Provider 自动降级排后。',
      },
      context_fit: {
        short: '最小窗适配',
        full: '上下文最小窗适配 (context_fit)',
        desc: '按估算总上下文需求选取满足窗口上限的最小容量模型，避免小请求浪费大窗高价模型。',
      },
    } as Record<LlmGatewayRoutingStrategy, { short: string; full: string; desc: string }>,
    simCardTitle: '零 Token 消耗 Dry-Run 路由模拟器',
    simDrawerTitle: '零消耗 Dry-Run 路由模拟器',
    simZeroCostBadge: '零上游调用 · 零落库 · 零扣限流',
    simCardDesc:
      '按真实网关准入顺序执行只读模拟，即时验证策略选路、多模态/上下文能力过滤、Key 白名单与预算预检。',
    simUnsavedWarning:
      '当前策略配置存在未保存修改：Dry-Run 始终基于服务端已保存策略执行，请先点击「保存策略」再验证新策略。',
    presetsLabel: '快速场景预设：',
    presets: {
      shortFast: '轻量对话 (fast · 1.2k / 512)',
      longContext: '长上下文 (balanced · 64k / 4k)',
      visionTools: '多模态 + 工具 (reasoning · Vision + Tools)',
    },
    fieldModelLabel: '模型名或稳定别名',
    fieldModelPlaceholder: '选择别名（fast / balanced / reasoning）或输入真实模型名',
    fieldPromptTokensLabel: '估算输入 Prompt Tokens',
    fieldMaxTokensLabel: '最大输出 Max Tokens',
    requiredContextLabel: '需求上下文下界',
    fieldCapabilitiesLabel: '请求能力特征',
    fieldVisionLabel: '含图片 / 视频多模态 (Vision)',
    fieldToolsLabel: '含工具调用 / Function Calling (Tools)',
    fieldApiKeyLabel: 'API Key ID（可选）',
    fieldApiKeyPlaceholder: '留空跳过 Key 白名单与预算校验；可下拉选择或输入正整数 ID',
    fieldApiKeyInvalid: 'API Key ID 必须为大于等于 1 的正整数',
    fieldStickyKeyLabel: '粘性路由键 stickyKey（可选）',
    fieldStickyKeyPlaceholder: '例如 session-123（用于 weighted 哈希桶复现）',
    modelRequiredToast: '请输入待模拟的模型名或别名',
    runDryRunBtn: '零消耗模拟路由',
    clearResultBtn: '清空结果',
    simFailedTitle: 'Dry-Run 模拟执行失败',
    simEmptyText:
      '配置模型/别名、估算 Token 与能力勾选后，点击「零消耗模拟路由」查看放行结论、5 阶段决策轨迹与候选评估表。',
    verdictAllowed: '模拟结果：允许放行（ALLOWED）',
    verdictDenied: '模拟结果：准入拦截（DENIED）',
    denialReasonLabel: '拦截原因：',
    pricingMissingTitle: '缺失模型单价配置（pricingMissing = true）',
    pricingMissingDesc:
      '当前选中目标未登记模型单价，预估成本按 $0（0 microUsd）计；请在「花费上限与单价」面板补充该模型单价以确保预算预检准确。',
    metricSelectedModel: '最终选中模型',
    metricSelectedAlias: '命中稳定别名',
    metricDirectModel: '直接点名模型（未命中别名）',
    metricStrategyUsed: '本次生效策略',
    metricEstimatedCost: '估算成本上界',
    metricPricingMissingTag: '缺单价',
    timelineSectionTitle: '5 阶段准入决策时间线',
    stages: {
      alias_resolve: {
        title: '1. 别名解析',
        code: 'alias_resolve',
      },
      strategy_variant_pick: {
        title: '2. 策略变体选路',
        code: 'strategy_variant_pick',
      },
      capability_filter: {
        title: '3. 能力与窗口筛选',
        code: 'capability_filter',
      },
      allowlist_check: {
        title: '4. API Key 策略与白名单校验',
        code: 'allowlist_check',
      },
      pricing_and_budget_preflight: {
        title: '5. 计价估算与预算预检',
        code: 'pricing_and_budget_preflight',
      },
    } as Record<DryRunStage, { title: string; code: string }>,
    outcomes: {
      ok: '通过',
      warning: '警告',
      denied: '拦截',
      skipped: '跳过',
    } as Record<DryRunStepOutcome, string>,
    candidatesSectionTitle: '候选评估明细表',
    candidatesTotal: (n: number) => `共 ${n} 项`,
    candidatesKept: (n: number) => `保留 ${n}`,
    candidatesDropped: (n: number) => `剔除 ${n}`,
    candidatesEmpty: '本次模拟未进入变体/候选评估阶段（或前置阶段已拦截）。',
    colTarget: '候选目标',
    colKept: '评估结论',
    colReason: '保留 / 剔除原因',
    badgeKept: '保留',
    badgeDropped: '剔除',
    badgeSelected: '最终选中',
    policyDisabledTag: '已停用',
    policyAllowlistTag: (n: number) => `白名单 ${n} 项`,
    policyCapTag: (period: string) => `预算/${period}`,
    groupAliases: '已配置的稳定别名',
    groupModels: '别名对应基线目标',
  },
  en: {
    pageTitle: 'Smart Routing Strategies & Dry-Run Simulator',
    pageDesc:
      'Configure per-alias intelligent routing strategies (Weighted A/B, Cheapest, Fastest, Context Fit) and preview the full 5-stage gateway admission pipeline with zero token cost and zero side effects.',
    noPermission:
      'Administrator (ADMIN) privileges are required to manage LLM gateway routing strategies and run the Dry-Run simulator.',
    refresh: 'Refresh',
    openDrawerBtn: 'Open Drawer',
    strategyCardTitle: 'Alias Smart Routing Strategy',
    strategyCardDesc:
      'Control how candidate variants under each alias are selected; falls back to the alias baseline target if no eligible variant matches.',
    unsavedBadge: 'Unsaved changes',
    saveStrategiesBtn: 'Save Strategies',
    resetStrategiesBtn: 'Reset Changes',
    savedToast: 'Routing strategies saved',
    loadFailedTitle: 'Failed to load gateway routing strategies',
    builtinTag: 'Built-in',
    customTag: 'Custom',
    baselineLabel: 'Baseline',
    baselineUnset: 'No baseline mapped',
    quickSimulateBtn: 'Simulate',
    removeAliasBtn: 'Remove',
    addAliasPlaceholder: 'Custom alias name (must exist in Gateway Aliases, e.g. coding)',
    addAliasBtn: 'Add Alias',
    addAliasHint:
      'Custom aliases must be registered in Gateway Aliases; built-in fast / balanced / reasoning are always available.',
    aliasInvalidEmpty: 'Please enter an alias name',
    aliasInvalidReserved: 'Alias name is reserved or exceeds 128 characters',
    aliasDuplicate: 'Alias already exists in the list',
    aliasDesc: {
      fast: 'Low-latency / high-throughput tier',
      balanced: 'General-purpose balanced tier',
      reasoning: 'Complex planning & deep reasoning tier',
    } as Record<string, string>,
    strategies: {
      weighted: {
        short: 'Weighted A/B',
        full: 'Weighted A/B (weighted)',
        desc: 'Deterministic hash-bucket distribution by variant weights; 100% compatible with A/B traffic splits.',
      },
      cheapest: {
        short: 'Cheapest',
        full: 'Cheapest (cheapest)',
        desc: 'Picks the capability-eligible candidate with the lowest composite price per 1k tokens (unpriced candidates rank last).',
      },
      fastest: {
        short: 'Fastest',
        full: 'Fastest (fastest)',
        desc: 'Ranks healthy candidates by recent 24h latency and error rate; degraded or unavailable providers are demoted.',
      },
      context_fit: {
        short: 'Context Fit',
        full: 'Smallest Context Fit (context_fit)',
        desc: 'Selects the smallest context window that fits estimated prompt + output tokens to avoid wasting large-window capacity.',
      },
    } as Record<LlmGatewayRoutingStrategy, { short: string; full: string; desc: string }>,
    simCardTitle: 'Zero-Token Dry-Run Routing Simulator',
    simDrawerTitle: 'Zero-Cost Dry-Run Routing Simulator',
    simZeroCostBadge: 'Zero Upstream Calls · No Logs · No Rate-Limit Hit',
    simCardDesc:
      'Executes a read-only simulation of the real gateway admission chain: alias resolution, strategy pick, capability filtering, API key allowlist, and budget preflight.',
    simUnsavedWarning:
      'You have unsaved strategy changes above: Dry-Run evaluates the saved strategies on the server. Click "Save Strategies" first to test your draft.',
    presetsLabel: 'Quick presets:',
    presets: {
      shortFast: 'Short Chat (fast · 1.2k / 512)',
      longContext: 'Long Context (balanced · 64k / 4k)',
      visionTools: 'Vision + Tools (reasoning · 8k / 2k)',
    },
    fieldModelLabel: 'Model or Alias',
    fieldModelPlaceholder: 'Pick an alias (fast / balanced / reasoning) or enter an explicit model',
    fieldPromptTokensLabel: 'Estimated Prompt Tokens',
    fieldMaxTokensLabel: 'Max Output Tokens',
    requiredContextLabel: 'Required Context Floor',
    fieldCapabilitiesLabel: 'Request Capabilities',
    fieldVisionLabel: 'Includes Vision / Images (hasVision)',
    fieldToolsLabel: 'Includes Tools / Function Calling (hasTools)',
    fieldApiKeyLabel: 'API Key ID (Optional)',
    fieldApiKeyPlaceholder: 'Leave empty to skip key policy & budget checks, or pick / type a positive integer ID',
    fieldApiKeyInvalid: 'API Key ID must be a positive integer (>= 1)',
    fieldStickyKeyLabel: 'Sticky Routing Key (Optional)',
    fieldStickyKeyPlaceholder: 'e.g. session-123 (for deterministic weighted bucket preview)',
    modelRequiredToast: 'Please enter a model or alias to simulate',
    runDryRunBtn: 'Run Zero-Cost Dry-Run',
    clearResultBtn: 'Clear',
    simFailedTitle: 'Dry-Run simulation failed',
    simEmptyText:
      'Enter a model or alias, estimated tokens, and capability flags, then click "Run Zero-Cost Dry-Run" to inspect the verdict, 5-stage decision timeline, and candidate evaluation table.',
    verdictAllowed: 'Simulation Verdict: ALLOWED',
    verdictDenied: 'Simulation Verdict: DENIED',
    denialReasonLabel: 'Denial Reason: ',
    pricingMissingTitle: 'Model Pricing Missing (pricingMissing = true)',
    pricingMissingDesc:
      'No price entry was found for the selected model, so estimated cost is reported as $0 (0 microUsd). Configure pricing in the Spend Cap panel for accurate budget preflight.',
    metricSelectedModel: 'Selected Model',
    metricSelectedAlias: 'Resolved Alias',
    metricDirectModel: 'Direct Model (No Alias)',
    metricStrategyUsed: 'Strategy Used',
    metricEstimatedCost: 'Estimated Cost Ceiling',
    metricPricingMissingTag: 'Unpriced',
    timelineSectionTitle: '5-Stage Admission Decision Timeline',
    stages: {
      alias_resolve: {
        title: '1. Alias Resolution',
        code: 'alias_resolve',
      },
      strategy_variant_pick: {
        title: '2. Strategy Variant Selection',
        code: 'strategy_variant_pick',
      },
      capability_filter: {
        title: '3. Capability & Context Filter',
        code: 'capability_filter',
      },
      allowlist_check: {
        title: '4. API Key Policy & Allowlist Check',
        code: 'allowlist_check',
      },
      pricing_and_budget_preflight: {
        title: '5. Pricing & Budget Preflight',
        code: 'pricing_and_budget_preflight',
      },
    } as Record<DryRunStage, { title: string; code: string }>,
    outcomes: {
      ok: 'Passed',
      warning: 'Warning',
      denied: 'Denied',
      skipped: 'Skipped',
    } as Record<DryRunStepOutcome, string>,
    candidatesSectionTitle: 'Candidates Evaluated',
    candidatesTotal: (n: number) => `${n} evaluated`,
    candidatesKept: (n: number) => `${n} kept`,
    candidatesDropped: (n: number) => `${n} filtered`,
    candidatesEmpty: 'No candidate variants were evaluated (or admission halted at an earlier stage).',
    colTarget: 'Candidate Target',
    colKept: 'Decision',
    colReason: 'Reason / Metrics',
    badgeKept: 'Kept',
    badgeDropped: 'Filtered',
    badgeSelected: 'Selected',
    policyDisabledTag: 'Disabled',
    policyAllowlistTag: (n: number) => `${n} allowed`,
    policyCapTag: (period: string) => `Cap/${period}`,
    groupAliases: 'Configured Aliases',
    groupModels: 'Alias Baseline Targets',
  },
} as const;

type CopyPack = (typeof COPY)['zh'] | (typeof COPY)['en'];

function strategyIcon(strategy: LlmGatewayRoutingStrategy) {
  switch (strategy) {
    case 'cheapest':
      return <DollarOutlined />;
    case 'fastest':
      return <ThunderboltOutlined />;
    case 'context_fit':
      return <ExpandAltOutlined />;
    default:
      return <SlidersOutlined />;
  }
}

function formatMicroUsd(microUsd: number): string {
  if (!Number.isFinite(microUsd) || microUsd <= 0) return '$0.000000';
  const usd = microUsd / 1_000_000;
  if (usd >= 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(6)}`;
}

function mergeAliasOrder(
  stored: RoutingStrategiesMap,
  aliasesMap: Record<string, GatewayAliasTarget>,
  extraAliases: readonly string[] = [],
): string[] {
  const ordered: string[] = [...BUILTIN_GATEWAY_ALIASES];
  const extras = new Set<string>();
  for (const key of [
    ...Object.keys(aliasesMap ?? {}),
    ...Object.keys(stored ?? {}),
    ...extraAliases,
  ]) {
    const clean = key.trim();
    if (!clean || BUILTIN_ALIAS_SET.has(clean) || RESERVED_ALIAS_KEYS.has(clean)) {
      continue;
    }
    extras.add(clean);
  }
  return [...ordered, ...Array.from(extras).sort((a, b) => a.localeCompare(b))];
}

function normalizeStrategiesForAliases(
  source: RoutingStrategiesMap,
  aliases: readonly string[],
): RoutingStrategiesMap {
  const out: RoutingStrategiesMap = {};
  for (const alias of aliases) {
    const raw = source[alias];
    out[alias] =
      raw && (LLM_GATEWAY_ROUTING_STRATEGIES as readonly string[]).includes(raw)
        ? raw
        : DEFAULT_ROUTING_STRATEGY;
  }
  return out;
}

function strategiesEqual(a: RoutingStrategiesMap, b: RoutingStrategiesMap): boolean {
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k, idx) => k === keysB[idx] && a[k] === b[k]);
}

function parseOptionalApiKeyId(raw: string): {
  value: number | undefined;
  valid: boolean;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { value: undefined, valid: true };
  if (!/^\d+$/.test(trimmed)) return { value: undefined, valid: false };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return { value: undefined, valid: false };
  }
  return { value: parsed, valid: true };
}

function formatAliasBaseline(target?: GatewayAliasTarget): string | null {
  if (!target) return null;
  const provider = (target.providerId ?? '').trim();
  const model = (target.model ?? '').trim();
  if (!model) return null;
  return provider ? `${provider}/${model}` : model;
}

interface DryRunSimulatorSectionProps {
  copy: CopyPack;
  aliasesMap: Record<string, GatewayAliasTarget>;
  aliasOrder: string[];
  policies: GatewayPolicyOption[];
  hasUnsavedStrategyChanges?: boolean;
  /** 外部联动触发：递增 `seq` 时自动填入 `model` 并执行一次模拟。 */
  externalTrigger?: { model: string; apiKeyId?: number; seq: number } | null;
  /** 是否在抽屉内渲染（抽屉内省略外层 Card 边框）。 */
  inDrawer?: boolean;
}

function DryRunSimulatorSection({
  copy,
  aliasesMap,
  aliasOrder,
  policies,
  hasUnsavedStrategyChanges = false,
  externalTrigger = null,
  inDrawer = false,
}: DryRunSimulatorSectionProps) {
  const { token } = theme.useToken();

  const [modelInput, setModelInput] = useState<string>(
    externalTrigger?.model || 'balanced',
  );
  const [estimatedPromptTokens, setEstimatedPromptTokens] = useState<number | null>(2000);
  const [maxTokens, setMaxTokens] = useState<number | null>(1024);
  const [hasVision, setHasVision] = useState<boolean>(false);
  const [hasTools, setHasTools] = useState<boolean>(false);
  const [apiKeyIdInput, setApiKeyIdInput] = useState<string>(
    externalTrigger?.apiKeyId != null ? String(externalTrigger.apiKeyId) : '',
  );
  const [stickyKey, setStickyKey] = useState<string>('');

  const [running, setRunning] = useState(false);
  const [simError, setSimError] = useState<unknown>(null);
  const [result, setResult] = useState<DryRunResponseView | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const parsedApiKey = useMemo(
    () => parseOptionalApiKeyId(apiKeyIdInput),
    [apiKeyIdInput],
  );

  const requiredContextTokens = useMemo(() => {
    const prompt =
      typeof estimatedPromptTokens === 'number' && estimatedPromptTokens > 0
        ? Math.floor(estimatedPromptTokens)
        : 0;
    const output =
      typeof maxTokens === 'number' && maxTokens > 0 ? Math.floor(maxTokens) : 0;
    return prompt + output;
  }, [estimatedPromptTokens, maxTokens]);

  const executeDryRun = useCallback(
    async (overrides?: Partial<DryRunRequestPayload>) => {
      const targetModel = (overrides?.model ?? modelInput).trim();
      if (!targetModel) {
        message.warning(copy.modelRequiredToast);
        return;
      }

      const keyCheck =
        overrides && 'apiKeyId' in overrides
          ? { value: overrides.apiKeyId, valid: true }
          : parsedApiKey;
      if (!keyCheck.valid) {
        message.warning(copy.fieldApiKeyInvalid);
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setRunning(true);
      setSimError(null);
      try {
        const payload: DryRunRequestPayload = {
          model: targetModel,
          estimatedPromptTokens:
            overrides?.estimatedPromptTokens ??
            (estimatedPromptTokens != null ? estimatedPromptTokens : undefined),
          maxTokens:
            overrides?.maxTokens ?? (maxTokens != null ? maxTokens : undefined),
          hasVision: overrides?.hasVision ?? hasVision,
          hasTools: overrides?.hasTools ?? hasTools,
          ...(keyCheck.value != null ? { apiKeyId: keyCheck.value } : {}),
          ...(stickyKey.trim() ? { stickyKey: stickyKey.trim() } : {}),
        };
        const res = await llmGatewayPlanApi.dryRun(payload, controller.signal);
        if (!controller.signal.aborted) {
          setResult(res);
        }
      } catch (err) {
        if (controller.signal.aborted || isCancel(err)) return;
        setSimError(err);
        showApiError(err);
      } finally {
        if (!controller.signal.aborted) {
          setRunning(false);
        }
      }
    },
    [
      copy.fieldApiKeyInvalid,
      copy.modelRequiredToast,
      estimatedPromptTokens,
      hasTools,
      hasVision,
      maxTokens,
      modelInput,
      parsedApiKey,
      stickyKey,
    ],
  );

  // 响应外部「模拟路由」快速触发（如点击上方某别名行的模拟按钮，或打开 Drawer 时预填）
  const lastTriggerSeqRef = useRef<number>(0);
  useEffect(() => {
    if (!externalTrigger || externalTrigger.seq === lastTriggerSeqRef.current) {
      return;
    }
    lastTriggerSeqRef.current = externalTrigger.seq;
    if (externalTrigger.model) {
      setModelInput(externalTrigger.model);
    }
    if (externalTrigger.apiKeyId != null) {
      setApiKeyIdInput(String(externalTrigger.apiKeyId));
    }
    if (externalTrigger.model) {
      void executeDryRun({
        model: externalTrigger.model,
        ...(externalTrigger.apiKeyId != null
          ? { apiKeyId: externalTrigger.apiKeyId }
          : {}),
      });
    }
  }, [executeDryRun, externalTrigger]);

  const modelOptions = useMemo(() => {
    const aliasGroup = aliasOrder.map((alias) => {
      const target = formatAliasBaseline(aliasesMap[alias]);
      return {
        value: alias,
        label: (
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <Typography.Text strong>{alias}</Typography.Text>
            {target ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                → {target}
              </Typography.Text>
            ) : null}
          </div>
        ),
      };
    });

    const baselineTargets = new Set<string>();
    for (const target of Object.values(aliasesMap)) {
      const formatted = formatAliasBaseline(target);
      if (formatted) baselineTargets.add(formatted);
    }

    const groups: Array<{
      label: string;
      options: Array<{ value: string; label: React.ReactNode }>;
    }> = [{ label: copy.groupAliases, options: aliasGroup }];

    if (baselineTargets.size > 0) {
      groups.push({
        label: copy.groupModels,
        options: Array.from(baselineTargets)
          .sort((a, b) => a.localeCompare(b))
          .map((m) => ({
            value: m,
            label: <Typography.Text code>{m}</Typography.Text>,
          })),
      });
    }
    return groups;
  }, [aliasOrder, aliasesMap, copy.groupAliases, copy.groupModels]);

  const policyOptions = useMemo(
    () =>
      policies.map((p) => ({
        value: String(p.apiKeyId),
        label: (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <Space size={6}>
              <Typography.Text strong>#{p.apiKeyId}</Typography.Text>
              <Typography.Text>{p.name}</Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                ({p.keyPrefix}…)
              </Typography.Text>
            </Space>
            <Space size={4}>
              {!p.enabled ? (
                <Tag color="red" style={{ marginInlineEnd: 0 }}>
                  {copy.policyDisabledTag}
                </Tag>
              ) : null}
              {p.allowedModels && p.allowedModels.length > 0 ? (
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                  {copy.policyAllowlistTag(p.allowedModels.length)}
                </Tag>
              ) : null}
              {p.spendCapPeriod && p.spendCapMicroUsd != null ? (
                <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                  {copy.policyCapTag(p.spendCapPeriod)}
                </Tag>
              ) : null}
            </Space>
          </div>
        ),
      })),
    [copy, policies],
  );

  const timelineItems = useMemo<TimelineItemType[]>(() => {
    if (!result) return [];
    const stepByStage = new Map<DryRunStage, DryRunStepView>();
    for (const step of result.steps ?? []) {
      stepByStage.set(step.stage, step);
    }

    const orderedSteps: DryRunStepView[] = DRY_RUN_STAGES.map(
      (stage) =>
        stepByStage.get(stage) ?? {
          stage,
          outcome: 'skipped',
          detail: '—',
        },
    );

    return orderedSteps.map((step) => {
      const stageMeta = copy.stages[step.stage] ?? {
        title: step.stage,
        code: step.stage,
      };
      const outcomeLabel = copy.outcomes[step.outcome] ?? step.outcome;

      let color: TimelineItemType['color'] = 'gray';
      let tagColor = 'default';
      let iconNode = (
        <MinusCircleOutlined style={{ color: token.colorTextQuaternary, fontSize: 16 }} />
      );

      if (step.outcome === 'ok') {
        color = 'green';
        tagColor = 'success';
        iconNode = (
          <CheckCircleFilled style={{ color: token.colorSuccess, fontSize: 16 }} />
        );
      } else if (step.outcome === 'warning') {
        color = 'blue';
        tagColor = 'warning';
        iconNode = (
          <ExclamationCircleFilled style={{ color: token.colorWarning, fontSize: 16 }} />
        );
      } else if (step.outcome === 'denied') {
        color = 'red';
        tagColor = 'error';
        iconNode = (
          <CloseCircleFilled style={{ color: token.colorError, fontSize: 16 }} />
        );
      }

      return {
        key: step.stage,
        color,
        icon: iconNode,
        content: (
          <div style={{ paddingBottom: 4 }}>
            <Space wrap size={[8, 4]} align="center">
              <Typography.Text strong>{stageMeta.title}</Typography.Text>
              <Tag color={tagColor} style={{ marginInlineEnd: 0 }}>
                {outcomeLabel}
              </Tag>
              <Typography.Text
                type="secondary"
                code
                style={{ fontSize: 11 }}
              >
                {stageMeta.code}
              </Typography.Text>
            </Space>
            <div style={{ marginTop: 4 }}>
              <Typography.Text
                type={step.outcome === 'skipped' ? 'secondary' : undefined}
                style={
                  step.outcome === 'denied'
                    ? { color: token.colorErrorText }
                    : undefined
                }
              >
                {step.detail}
              </Typography.Text>
            </div>
          </div>
        ),
      };
    });
  }, [copy.outcomes, copy.stages, result, token]);

  const candidates = useMemo(
    () => result?.candidatesEvaluated ?? [],
    [result],
  );
  const keptCount = useMemo(
    () => candidates.filter((c) => c.kept).length,
    [candidates],
  );
  const droppedCount = candidates.length - keptCount;

  const candidateColumns: ColumnsType<DryRunCandidateView> = useMemo(
    () => [
      {
        title: copy.colTarget,
        dataIndex: 'target',
        key: 'target',
        width: 260,
        render: (target: string, row) => {
          const isSelected =
            row.kept &&
            (row.reason.startsWith('selected') ||
              (result?.selectedModel != null &&
                target === result.selectedModel &&
                keptCount === 1));
          return (
            <Space size={6} wrap>
              <Typography.Text code strong={isSelected}>
                {target}
              </Typography.Text>
              {isSelected ? (
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                  {copy.badgeSelected}
                </Tag>
              ) : null}
            </Space>
          );
        },
      },
      {
        title: copy.colKept,
        dataIndex: 'kept',
        key: 'kept',
        width: 110,
        render: (kept: boolean) =>
          kept ? (
            <Tag color="success" icon={<CheckCircleOutlined />}>
              {copy.badgeKept}
            </Tag>
          ) : (
            <Tag color="error" icon={<CloseCircleOutlined />}>
              {copy.badgeDropped}
            </Tag>
          ),
      },
      {
        title: copy.colReason,
        dataIndex: 'reason',
        key: 'reason',
        render: (reason: string, row) => (
          <Typography.Text
            style={{
              fontFamily: 'monospace',
              fontSize: 12,
              color: row.kept ? token.colorText : token.colorErrorText,
            }}
          >
            {reason}
          </Typography.Text>
        ),
      },
    ],
    [copy, keptCount, result?.selectedModel, token.colorErrorText, token.colorText],
  );

  const applyPreset = (preset: 'shortFast' | 'longContext' | 'visionTools') => {
    if (preset === 'shortFast') {
      setModelInput('fast');
      setEstimatedPromptTokens(1200);
      setMaxTokens(512);
      setHasVision(false);
      setHasTools(false);
      void executeDryRun({
        model: 'fast',
        estimatedPromptTokens: 1200,
        maxTokens: 512,
        hasVision: false,
        hasTools: false,
      });
      return;
    }
    if (preset === 'longContext') {
      setModelInput('balanced');
      setEstimatedPromptTokens(64000);
      setMaxTokens(4096);
      setHasVision(false);
      setHasTools(false);
      void executeDryRun({
        model: 'balanced',
        estimatedPromptTokens: 64000,
        maxTokens: 4096,
        hasVision: false,
        hasTools: false,
      });
      return;
    }
    setModelInput('reasoning');
    setEstimatedPromptTokens(8000);
    setMaxTokens(2048);
    setHasVision(true);
    setHasTools(true);
    void executeDryRun({
      model: 'reasoning',
      estimatedPromptTokens: 8000,
      maxTokens: 2048,
      hasVision: true,
      hasTools: true,
    });
  };

  const innerContent = (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <Typography.Text type="secondary">{copy.simCardDesc}</Typography.Text>
        <Tag color="cyan" icon={<SafetyCertificateOutlined />} style={{ marginInlineEnd: 0 }}>
          {copy.simZeroCostBadge}
        </Tag>
      </div>

      {hasUnsavedStrategyChanges ? (
        <Alert type="info" showIcon title={copy.simUnsavedWarning} />
      ) : null}

      {/* 快速场景预设条 */}
      <Space wrap size={[8, 8]} align="center">
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {copy.presetsLabel}
        </Typography.Text>
        <Button size="small" onClick={() => applyPreset('shortFast')}>
          {copy.presets.shortFast}
        </Button>
        <Button size="small" onClick={() => applyPreset('longContext')}>
          {copy.presets.longContext}
        </Button>
        <Button size="small" onClick={() => applyPreset('visionTools')}>
          {copy.presets.visionTools}
        </Button>
      </Space>

      {/* 输入参数区 */}
      <div
        style={{
          padding: 16,
          borderRadius: token.borderRadiusLG,
          background: token.colorFillAlter,
          border: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Row gutter={[16, 12]}>
          <Col xs={24} md={10}>
            <div style={{ marginBottom: 4 }}>
              <Typography.Text strong>
                {copy.fieldModelLabel} <Typography.Text type="danger">*</Typography.Text>
              </Typography.Text>
            </div>
            <AutoComplete
              style={{ width: '100%' }}
              value={modelInput}
              options={modelOptions}
              onChange={(val) => setModelInput(val)}
              placeholder={copy.fieldModelPlaceholder}
              filterOption={(inputValue, option) => {
                const candidate =
                  option && 'value' in option
                    ? (option as { value?: unknown }).value
                    : undefined;
                return (
                  typeof candidate === 'string' &&
                  candidate.toLowerCase().includes(inputValue.trim().toLowerCase())
                );
              }}
              allowClear
            >
              <Input
                maxLength={128}
                data-testid="gateway-dry-run-model-input"
                onPressEnter={() => void executeDryRun()}
              />
            </AutoComplete>
          </Col>

          <Col xs={12} md={7}>
            <div style={{ marginBottom: 4 }}>
              <Typography.Text strong>{copy.fieldPromptTokensLabel}</Typography.Text>
            </div>
            <InputNumber
              style={{ width: '100%' }}
              min={0}
              step={500}
              precision={0}
              value={estimatedPromptTokens}
              onChange={(v) => setEstimatedPromptTokens(typeof v === 'number' ? v : null)}
              placeholder="2000"
              data-testid="gateway-dry-run-prompt-tokens"
            />
          </Col>

          <Col xs={12} md={7}>
            <div style={{ marginBottom: 4 }}>
              <Typography.Text strong>{copy.fieldMaxTokensLabel}</Typography.Text>
            </div>
            <InputNumber
              style={{ width: '100%' }}
              min={1}
              step={256}
              precision={0}
              value={maxTokens}
              onChange={(v) => setMaxTokens(typeof v === 'number' ? v : null)}
              placeholder="1024"
              data-testid="gateway-dry-run-max-tokens"
            />
          </Col>

          <Col xs={24} md={10}>
            <div style={{ marginBottom: 4 }}>
              <Space size={6}>
                <KeyOutlined />
                <Typography.Text strong>{copy.fieldApiKeyLabel}</Typography.Text>
              </Space>
            </div>
            <AutoComplete
              style={{ width: '100%' }}
              value={apiKeyIdInput}
              options={policyOptions}
              onChange={(val) => setApiKeyIdInput(val)}
              placeholder={copy.fieldApiKeyPlaceholder}
              filterOption={(inputValue, option) => {
                const candidate =
                  option && 'value' in option
                    ? (option as { value?: unknown }).value
                    : undefined;
                return (
                  typeof candidate === 'string' &&
                  candidate.toLowerCase().includes(inputValue.trim().toLowerCase())
                );
              }}
              allowClear
            >
              <Input
                status={parsedApiKey.valid ? undefined : 'error'}
                data-testid="gateway-dry-run-apikey-input"
                onPressEnter={() => void executeDryRun()}
              />
            </AutoComplete>
            {!parsedApiKey.valid ? (
              <Typography.Text type="danger" style={{ fontSize: 12 }}>
                {copy.fieldApiKeyInvalid}
              </Typography.Text>
            ) : null}
          </Col>

          <Col xs={24} md={7}>
            <div style={{ marginBottom: 4 }}>
              <Typography.Text strong>{copy.fieldStickyKeyLabel}</Typography.Text>
            </div>
            <Input
              value={stickyKey}
              maxLength={128}
              allowClear
              placeholder={copy.fieldStickyKeyPlaceholder}
              onChange={(e) => setStickyKey(e.target.value)}
              onPressEnter={() => void executeDryRun()}
              data-testid="gateway-dry-run-sticky-input"
            />
          </Col>

          <Col xs={24} md={7}>
            <div style={{ marginBottom: 4 }}>
              <Typography.Text strong>{copy.fieldCapabilitiesLabel}</Typography.Text>
            </div>
            <Space wrap size={[12, 8]} style={{ paddingTop: 4 }}>
              <Checkbox
                checked={hasVision}
                onChange={(e) => setHasVision(e.target.checked)}
                data-testid="gateway-dry-run-vision-checkbox"
              >
                <Space size={4}>
                  <EyeOutlined />
                  <span>{copy.fieldVisionLabel}</span>
                </Space>
              </Checkbox>
              <Checkbox
                checked={hasTools}
                onChange={(e) => setHasTools(e.target.checked)}
                data-testid="gateway-dry-run-tools-checkbox"
              >
                <Space size={4}>
                  <ToolOutlined />
                  <span>{copy.fieldToolsLabel}</span>
                </Space>
              </Checkbox>
            </Space>
          </Col>
        </Row>

        <Divider style={{ margin: '12px 0' }} />

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <Space size={8} wrap>
            <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
              {copy.requiredContextLabel}: {groupDigits(requiredContextTokens)} tokens
            </Tag>
          </Space>
          <Space>
            {result ? (
              <Button
                onClick={() => {
                  setResult(null);
                  setSimError(null);
                }}
              >
                {copy.clearResultBtn}
              </Button>
            ) : null}
            <Button
              type="primary"
              icon={<ExperimentOutlined />}
              loading={running}
              disabled={!modelInput.trim() || !parsedApiKey.valid}
              onClick={() => void executeDryRun()}
              data-testid="gateway-dry-run-submit-btn"
            >
              {copy.runDryRunBtn}
            </Button>
          </Space>
        </div>
      </div>

      {/* 异常态 */}
      {simError ? (
        <StateError
          error={simError}
          title={copy.simFailedTitle}
          onRetry={() => void executeDryRun()}
        />
      ) : null}

      {/* 空态 */}
      {!result && !running && !simError ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={copy.simEmptyText}
        />
      ) : null}

      {/* 加载骨架 */}
      {running && !result ? <Skeleton active paragraph={{ rows: 5 }} /> : null}

      {/* 模拟结果展示 */}
      {result ? (
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {/* 1. 醒目放行 / 拦截横幅 */}
          <div data-testid="gateway-dry-run-verdict">
            <Alert
              type={result.allowed ? 'success' : 'error'}
              showIcon
              title={
                <Typography.Text strong style={{ fontSize: 15 }}>
                  {result.allowed ? copy.verdictAllowed : copy.verdictDenied}
                </Typography.Text>
              }
              description={
                !result.allowed && result.denialReason ? (
                  <div>
                    <Typography.Text strong>{copy.denialReasonLabel}</Typography.Text>
                    <Typography.Text code>{result.denialReason}</Typography.Text>
                  </div>
                ) : undefined
              }
            />
          </div>

          {/* 缺失单价醒目提醒 */}
          {result.pricingMissing ? (
            <Alert
              type="warning"
              showIcon
              icon={<WarningOutlined />}
              title={copy.pricingMissingTitle}
              description={copy.pricingMissingDesc}
              data-testid="gateway-dry-run-pricing-missing"
            />
          ) : null}

          {/* 核心决策 KPI 摘要条 */}
          <Row gutter={[12, 12]}>
            <Col xs={24} sm={12} lg={6}>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: token.borderRadiusLG,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorBgContainer,
                  height: '100%',
                }}
              >
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.metricSelectedModel}
                </Typography.Text>
                <div style={{ marginTop: 6 }}>
                  {result.selectedModel ? (
                    <Typography.Text code strong copyable>
                      {result.selectedModel}
                    </Typography.Text>
                  ) : (
                    <Typography.Text type="secondary">—</Typography.Text>
                  )}
                </div>
              </div>
            </Col>

            <Col xs={24} sm={12} lg={6}>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: token.borderRadiusLG,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorBgContainer,
                  height: '100%',
                }}
              >
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.metricSelectedAlias}
                </Typography.Text>
                <div style={{ marginTop: 6 }}>
                  {result.selectedAlias ? (
                    <Tag color="blue">{result.selectedAlias}</Tag>
                  ) : (
                    <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                      {copy.metricDirectModel}
                    </Typography.Text>
                  )}
                </div>
              </div>
            </Col>

            <Col xs={24} sm={12} lg={6}>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: token.borderRadiusLG,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorBgContainer,
                  height: '100%',
                }}
              >
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.metricStrategyUsed}
                </Typography.Text>
                <div style={{ marginTop: 6 }}>
                  <Tag
                    color={STRATEGY_COLORS[result.strategyUsed] ?? 'blue'}
                    icon={strategyIcon(result.strategyUsed)}
                  >
                    {copy.strategies[result.strategyUsed]?.full ?? result.strategyUsed}
                  </Tag>
                </div>
              </div>
            </Col>

            <Col xs={24} sm={12} lg={6}>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: token.borderRadiusLG,
                  border: `1px solid ${
                    result.pricingMissing ? token.colorWarningBorder : token.colorBorderSecondary
                  }`,
                  background: result.pricingMissing
                    ? token.colorWarningBg
                    : token.colorBgContainer,
                  height: '100%',
                }}
              >
                <Space size={6} align="center">
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.metricEstimatedCost}
                  </Typography.Text>
                  {result.pricingMissing ? (
                    <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                      {copy.metricPricingMissingTag}
                    </Tag>
                  ) : null}
                </Space>
                <div style={{ marginTop: 6 }}>
                  <Typography.Text strong style={{ fontSize: 15 }}>
                    {formatMicroUsd(result.estimatedCostMicroUsd)}
                  </Typography.Text>
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: 12, marginLeft: 6 }}
                  >
                    ({groupDigits(result.estimatedCostMicroUsd)} microUsd)
                  </Typography.Text>
                </div>
              </div>
            </Col>
          </Row>

          {/* 2. 5 阶段准入决策时间线 */}
          <Card
            size="small"
            title={copy.timelineSectionTitle}
            data-testid="gateway-dry-run-timeline"
          >
            <Timeline items={timelineItems} />
          </Card>

          {/* 3. 候选评估明细表 */}
          <Card
            size="small"
            title={
              <Space wrap size={8}>
                <span>{copy.candidatesSectionTitle}</span>
                <Tag style={{ marginInlineEnd: 0 }}>
                  {copy.candidatesTotal(candidates.length)}
                </Tag>
                <Tag color="success" style={{ marginInlineEnd: 0 }}>
                  {copy.candidatesKept(keptCount)}
                </Tag>
                <Tag color="error" style={{ marginInlineEnd: 0 }}>
                  {copy.candidatesDropped(droppedCount)}
                </Tag>
              </Space>
            }
            data-testid="gateway-dry-run-candidates-table"
          >
            {candidates.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={copy.candidatesEmpty}
              />
            ) : (
              <Table<DryRunCandidateView>
                size="small"
                rowKey={(row, idx) => `${idx ?? 0}-${row.target}`}
                columns={candidateColumns}
                dataSource={candidates}
                pagination={false}
                scroll={{ x: 560 }}
              />
            )}
          </Card>
        </Space>
      ) : null}
    </Space>
  );

  if (inDrawer) {
    return innerContent;
  }

  return (
    <Card
      title={
        <Space size={8}>
          <ExperimentOutlined style={{ color: token.colorPrimary }} />
          <span>{copy.simCardTitle}</span>
        </Space>
      }
      data-testid="gateway-dry-run-card"
    >
      {innerContent}
    </Card>
  );
}

/**
 * 独立抽屉形态的零消耗 Dry-Run 路由模拟器，可供任意 LLM 网关子页一键呼出。
 */
export function GatewayDryRunDrawer({
  open,
  onClose,
  initialModel,
  initialApiKeyId,
}: GatewayDryRunDrawerProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? '')
    .toLowerCase()
    .startsWith('zh');
  const copy: CopyPack = isZh ? COPY.zh : COPY.en;
  const admin = isAdminUser(useAuthStore((s) => s.user));

  const [aliasesMap, setAliasesMap] = useState<Record<string, GatewayAliasTarget>>({});
  const [policies, setPolicies] = useState<GatewayPolicyOption[]>([]);
  const [triggerSeq, setTriggerSeq] = useState(0);

  useEffect(() => {
    if (!open || !admin) return;
    const controller = new AbortController();
    void (async () => {
      const [aliases, policyList] = await Promise.all([
        llmGatewayPlanApi
          .listAliases(controller.signal)
          .catch((): Record<string, GatewayAliasTarget> => ({})),
        llmGatewayPlanApi
          .listPolicies(controller.signal)
          .catch((): GatewayPolicyOption[] => []),
      ]);
      if (controller.signal.aborted) return;
      setAliasesMap(aliases && typeof aliases === 'object' ? aliases : {});
      setPolicies(Array.isArray(policyList) ? policyList : []);
    })();
    return () => controller.abort();
  }, [open, admin]);

  useEffect(() => {
    if (open && (initialModel || initialApiKeyId != null)) {
      setTriggerSeq((prev) => prev + 1);
    }
  }, [open, initialModel, initialApiKeyId]);

  const aliasOrder = useMemo(
    () => mergeAliasOrder({}, aliasesMap),
    [aliasesMap],
  );

  const externalTrigger = useMemo(
    () =>
      triggerSeq > 0 && initialModel
        ? { model: initialModel, apiKeyId: initialApiKeyId, seq: triggerSeq }
        : null,
    [initialApiKeyId, initialModel, triggerSeq],
  );

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={780}
      destroyOnHidden
      title={
        <Space size={8}>
          <ExperimentOutlined />
          <span>{copy.simDrawerTitle}</span>
        </Space>
      }
      data-testid="gateway-dry-run-drawer"
    >
      {!admin ? (
        <Alert type="warning" showIcon title={copy.noPermission} />
      ) : (
        <DryRunSimulatorSection
          copy={copy}
          aliasesMap={aliasesMap}
          aliasOrder={aliasOrder}
          policies={policies}
          externalTrigger={externalTrigger}
          inDrawer
        />
      )}
    </Drawer>
  );
}

/**
 * LLM 网关智能策略路由与零消耗 Dry-Run 模拟器主面板。
 */
export default function GatewayStrategyAndDryRunPanel({
  compact = false,
}: GatewayStrategyAndDryRunPanelProps = {}) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? '')
    .toLowerCase()
    .startsWith('zh');
  const copy: CopyPack = isZh ? COPY.zh : COPY.en;
  const { token } = theme.useToken();
  const admin = isAdminUser(useAuthStore((s) => s.user));

  const [aliasesMap, setAliasesMap] = useState<Record<string, GatewayAliasTarget>>({});
  const [policies, setPolicies] = useState<GatewayPolicyOption[]>([]);
  const [aliasOrder, setAliasOrder] = useState<string[]>([...BUILTIN_GATEWAY_ALIASES]);
  const [savedStrategies, setSavedStrategies] = useState<RoutingStrategiesMap>(() =>
    normalizeStrategiesForAliases({}, BUILTIN_GATEWAY_ALIASES),
  );
  const [draftStrategies, setDraftStrategies] = useState<RoutingStrategiesMap>(() =>
    normalizeStrategiesForAliases({}, BUILTIN_GATEWAY_ALIASES),
  );
  const [newAliasInput, setNewAliasInput] = useState('');

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [simTrigger, setSimTrigger] = useState<{
    model: string;
    seq: number;
  } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const simulatorAnchorRef = useRef<HTMLDivElement | null>(null);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      if (!admin) return;
      setLoading(true);
      setLoadError(null);
      try {
        const [strategiesRaw, aliasesRaw, policiesRaw] = await Promise.all([
          llmGatewayPlanApi.getRoutingStrategies(signal),
          llmGatewayPlanApi
            .listAliases(signal)
            .catch((): Record<string, GatewayAliasTarget> => ({})),
          llmGatewayPlanApi
            .listPolicies(signal)
            .catch((): GatewayPolicyOption[] => []),
        ]);
        if (signal?.aborted) return;

        const cleanStored: RoutingStrategiesMap =
          strategiesRaw && typeof strategiesRaw === 'object' ? strategiesRaw : {};
        const cleanAliases: Record<string, GatewayAliasTarget> =
          aliasesRaw && typeof aliasesRaw === 'object' ? aliasesRaw : {};
        const order = mergeAliasOrder(cleanStored, cleanAliases);
        const normalized = normalizeStrategiesForAliases(cleanStored, order);

        setAliasesMap(cleanAliases);
        setPolicies(Array.isArray(policiesRaw) ? policiesRaw : []);
        setAliasOrder(order);
        setSavedStrategies(normalized);
        setDraftStrategies(normalized);
      } catch (err) {
        if (signal?.aborted || isCancel(err)) return;
        setLoadError(err);
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [admin],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  const isDirty = useMemo(
    () => !strategiesEqual(savedStrategies, draftStrategies),
    [draftStrategies, savedStrategies],
  );

  const handleStrategyChange = (
    alias: string,
    strategy: LlmGatewayRoutingStrategy,
  ) => {
    setDraftStrategies((prev) => ({
      ...prev,
      [alias]: strategy,
    }));
  };

  const handleAddAlias = () => {
    const clean = newAliasInput.trim();
    if (!clean) {
      message.warning(copy.aliasInvalidEmpty);
      return;
    }
    if (clean.length > 128 || RESERVED_ALIAS_KEYS.has(clean)) {
      message.warning(copy.aliasInvalidReserved);
      return;
    }
    if (aliasOrder.includes(clean)) {
      message.warning(copy.aliasDuplicate);
      return;
    }
    setAliasOrder((prev) => [...prev, clean]);
    setDraftStrategies((prev) => ({
      ...prev,
      [clean]: DEFAULT_ROUTING_STRATEGY,
    }));
    setNewAliasInput('');
  };

  const handleRemoveCustomAlias = (alias: string) => {
    if (BUILTIN_ALIAS_SET.has(alias)) return;
    setAliasOrder((prev) => prev.filter((item) => item !== alias));
    setDraftStrategies((prev) => {
      const next = { ...prev };
      delete next[alias];
      return next;
    });
  };

  const handleResetDraft = () => {
    const order = mergeAliasOrder(savedStrategies, aliasesMap);
    setAliasOrder(order);
    setDraftStrategies({ ...savedStrategies });
  };

  const handleSaveStrategies = async () => {
    setSaving(true);
    try {
      const payload: RoutingStrategiesMap = {};
      for (const alias of aliasOrder) {
        payload[alias] = draftStrategies[alias] ?? DEFAULT_ROUTING_STRATEGY;
      }
      const saved = await llmGatewayPlanApi.saveRoutingStrategies(payload);
      const cleanSaved: RoutingStrategiesMap =
        saved && typeof saved === 'object' ? saved : payload;
      const order = mergeAliasOrder(cleanSaved, aliasesMap);
      const normalized = normalizeStrategiesForAliases(cleanSaved, order);
      setAliasOrder(order);
      setSavedStrategies(normalized);
      setDraftStrategies(normalized);
      message.success(copy.savedToast);
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleQuickSimulateAlias = (alias: string) => {
    setSimTrigger((prev) => ({ model: alias, seq: (prev?.seq ?? 0) + 1 }));
    simulatorAnchorRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  };

  const segmentedOptions = useMemo(
    () =>
      LLM_GATEWAY_ROUTING_STRATEGIES.map((strategy) => ({
        value: strategy,
        label: (
          <Tooltip title={copy.strategies[strategy].desc}>
            <Space size={4}>
              {strategyIcon(strategy)}
              <span>{copy.strategies[strategy].short}</span>
            </Space>
          </Tooltip>
        ),
      })),
    [copy.strategies],
  );

  if (!admin) {
    return <Alert type="warning" showIcon title={copy.noPermission} />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {!compact ? (
        <PageHeader
          title={copy.pageTitle}
          description={copy.pageDesc}
          extra={
            <Space>
              <Button
                icon={<ExperimentOutlined />}
                onClick={() => setDrawerOpen(true)}
                data-testid="gateway-open-dry-run-drawer-btn"
              >
                {copy.openDrawerBtn}
              </Button>
              <Button
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => void loadAll()}
              >
                {copy.refresh}
              </Button>
            </Space>
          }
        />
      ) : (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div>
            <Typography.Title level={5} style={{ marginBottom: 4 }}>
              {copy.pageTitle}
            </Typography.Title>
            <Typography.Text type="secondary">{copy.pageDesc}</Typography.Text>
          </div>
          <Space>
            <Button
              icon={<ExperimentOutlined />}
              onClick={() => setDrawerOpen(true)}
              data-testid="gateway-open-dry-run-drawer-btn"
            >
              {copy.openDrawerBtn}
            </Button>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void loadAll()}
            >
              {copy.refresh}
            </Button>
          </Space>
        </div>
      )}

      {loadError ? (
        <StateError
          error={loadError}
          title={copy.loadFailedTitle}
          onRetry={() => void loadAll()}
        />
      ) : null}

      {/* 上部：Alias 智能选路策略配置 */}
      <Card
        title={
          <Space size={8} wrap>
            <SlidersOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.strategyCardTitle}</span>
            {isDirty ? (
              <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                {copy.unsavedBadge}
              </Tag>
            ) : null}
          </Space>
        }
        extra={
          <Space wrap>
            <Button
              icon={<UndoOutlined />}
              disabled={!isDirty || saving}
              onClick={handleResetDraft}
            >
              {copy.resetStrategiesBtn}
            </Button>
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={saving}
              disabled={loading || !isDirty}
              onClick={() => void handleSaveStrategies()}
              data-testid="gateway-strategy-save-btn"
            >
              {copy.saveStrategiesBtn}
            </Button>
          </Space>
        }
        data-testid="gateway-strategy-config-card"
      >
        {loading && aliasOrder.length === 0 ? (
          <Skeleton active paragraph={{ rows: 4 }} />
        ) : (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Typography.Text type="secondary">{copy.strategyCardDesc}</Typography.Text>

            {/* 四策略速览说明条 */}
            <Row gutter={[10, 10]}>
              {LLM_GATEWAY_ROUTING_STRATEGIES.map((strategy) => (
                <Col key={strategy} xs={24} sm={12} xl={6}>
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: token.borderRadius,
                      background: token.colorFillAlter,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      height: '100%',
                    }}
                  >
                    <Space size={6} style={{ marginBottom: 4 }}>
                      <Tag
                        color={STRATEGY_COLORS[strategy]}
                        icon={strategyIcon(strategy)}
                        style={{ marginInlineEnd: 0 }}
                      >
                        {copy.strategies[strategy].short}
                      </Tag>
                      <Typography.Text type="secondary" code style={{ fontSize: 11 }}>
                        {strategy}
                      </Typography.Text>
                    </Space>
                    <div>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.strategies[strategy].desc}
                      </Typography.Text>
                    </div>
                  </div>
                </Col>
              ))}
            </Row>

            {/* 按 Alias 策略行列表 */}
            <Space orientation="vertical" size="small" style={{ width: '100%' }}>
              {aliasOrder.map((alias) => {
                const isBuiltin = BUILTIN_ALIAS_SET.has(alias);
                const selectedStrategy =
                  draftStrategies[alias] ?? DEFAULT_ROUTING_STRATEGY;
                const baseline = formatAliasBaseline(aliasesMap[alias]);
                const roleDesc = copy.aliasDesc[alias];

                return (
                  <div
                    key={alias}
                    data-testid={`gateway-strategy-row-${alias}`}
                    style={{
                      padding: '12px 14px',
                      borderRadius: token.borderRadiusLG,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      background: token.colorBgContainer,
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <div style={{ minWidth: 210, flex: '1 1 220px' }}>
                      <Space size={6} wrap align="center">
                        <Typography.Text code strong style={{ fontSize: 14 }}>
                          {alias}
                        </Typography.Text>
                        <Tag
                          color={isBuiltin ? 'blue' : 'default'}
                          style={{ marginInlineEnd: 0 }}
                        >
                          {isBuiltin ? copy.builtinTag : copy.customTag}
                        </Tag>
                      </Space>
                      <div style={{ marginTop: 4 }}>
                        {baseline ? (
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.baselineLabel}:{' '}
                            <Typography.Text code style={{ fontSize: 12 }}>
                              {baseline}
                            </Typography.Text>
                          </Typography.Text>
                        ) : (
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            {roleDesc ?? copy.baselineUnset}
                          </Typography.Text>
                        )}
                      </div>
                    </div>

                    <div style={{ flex: '2 1 380px' }}>
                      <Segmented<LlmGatewayRoutingStrategy>
                        value={selectedStrategy}
                        options={segmentedOptions}
                        onChange={(val) => handleStrategyChange(alias, val)}
                      />
                    </div>

                    <Space size={6}>
                      <Button
                        size="small"
                        icon={<PlayCircleOutlined />}
                        onClick={() => handleQuickSimulateAlias(alias)}
                        data-testid={`gateway-strategy-sim-${alias}`}
                      >
                        {copy.quickSimulateBtn}
                      </Button>
                      {!isBuiltin ? (
                        <Button
                          size="small"
                          danger
                          icon={<DeleteOutlined />}
                          onClick={() => handleRemoveCustomAlias(alias)}
                        >
                          {copy.removeAliasBtn}
                        </Button>
                      ) : null}
                    </Space>
                  </div>
                );
              })}
            </Space>

            {/* 添加自定义 alias */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                paddingTop: 4,
              }}
            >
              <Space.Compact style={{ width: '100%', maxWidth: 440 }}>
                <Input
                  value={newAliasInput}
                  maxLength={128}
                  placeholder={copy.addAliasPlaceholder}
                  onChange={(e) => setNewAliasInput(e.target.value)}
                  onPressEnter={handleAddAlias}
                  data-testid="gateway-custom-alias-input"
                />
                <Button
                  icon={<PlusOutlined />}
                  onClick={handleAddAlias}
                  data-testid="gateway-custom-alias-add-btn"
                >
                  {copy.addAliasBtn}
                </Button>
              </Space.Compact>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {copy.addAliasHint}
              </Typography.Text>
            </div>
          </Space>
        )}
      </Card>

      {/* 下部：零 Token 消耗 Dry-Run 路由模拟器 */}
      <div ref={simulatorAnchorRef}>
        <DryRunSimulatorSection
          copy={copy}
          aliasesMap={aliasesMap}
          aliasOrder={aliasOrder}
          policies={policies}
          hasUnsavedStrategyChanges={isDirty}
          externalTrigger={simTrigger}
        />
      </div>

      {/* 可选独立抽屉预览（便于边看策略边演练，或供其他页面直接复用 GatewayDryRunDrawer） */}
      <GatewayDryRunDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
      />
    </div>
  );
}
