// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1350 > 900、CognitiveProfilesPanel@L478 函数体 962 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 认知角色与辅助任务模型路由面板（9 槽位分层路由 + 默认辅助落点 + 实时试跑解析）。
 *
 * 对接后端：
 *  - `GET /api/ai/cognitive-profiles`
 *  - `PUT /api/ai/cognitive-profiles`
 *  - `POST /api/ai/cognitive-profiles/resolve`
 *
 * 契约类型单源定义在本文件并由 `src/api/cognitiveProfiles.ts` 仅做 `export type` 重导出，
 * 以遵守 `check-web-type-drift` 守卫；双语文案采用本地 `COPY` 字典，避免在未注册 i18n
 * 词典前向 `t('...')` 写入字面量键。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Col,
  Divider,
  Input,
  Popconfirm,
  Row,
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
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  UndoOutlined,
  UnlockOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import { aiApi, type AiProviderView } from '../../../api/ai';
import {
  COGNITIVE_MODEL_SLOTS,
  COGNITIVE_REASONING_EFFORTS,
  COGNITIVE_SLOT_STRATEGIES,
  DEFAULT_AUXILIARY_STRATEGIES,
  cognitiveProfilesApi,
  type CognitiveModelSlot,
  type CognitiveReasoningEffort,
  type CognitiveSlotStrategy,
  type DefaultAuxiliaryStrategy,
} from '../../../api/cognitiveProfiles';
import StateError from '../../../components/StateError';
import { showApiError } from '../../../utils/error';
import { message } from '../../../utils/toast';

const { Text, Title } = Typography;

// ─── 契约类型（单源定义，由 src/api/cognitiveProfiles.ts 经 export type 重导出） ───

export type CognitiveSlotCategory = 'cognitive' | 'auxiliary' | 'safety';

export type CognitiveSlotSafetyFloor =
  | 'primary_unless_explicit_downgrade'
  | 'none';

export interface CognitiveSlotPolicy {
  strategy: CognitiveSlotStrategy;
  aliasKey?: string;
  providerId?: string;
  model?: string;
  reasoningEffort?: CognitiveReasoningEffort;
  allowDowngrade?: boolean;
}

export interface DefaultAuxiliaryTarget {
  strategy: DefaultAuxiliaryStrategy;
  aliasKey?: string;
  providerId?: string;
  model?: string;
  reasoningEffort?: CognitiveReasoningEffort;
}

export type CognitiveSlotPolicyMap = Record<
  CognitiveModelSlot,
  CognitiveSlotPolicy
>;

export type PartialCognitiveSlotPolicyMap = Partial<
  Record<CognitiveModelSlot, CognitiveSlotPolicy>
>;

export interface CognitiveProfilesConfig {
  version: number;
  defaultAuxiliary: DefaultAuxiliaryTarget;
  slots: CognitiveSlotPolicyMap;
}

export interface CognitiveSlotDescriptor {
  slot: CognitiveModelSlot;
  category: CognitiveSlotCategory;
  label: string;
  description: string;
  safetyFloor: CognitiveSlotSafetyFloor;
  defaultPolicy: CognitiveSlotPolicy;
}

export interface CognitiveProfilesSafetyDefaults {
  safetyFloorSlots: CognitiveModelSlot[];
  autoReviewRequiresExplicitDowngrade: boolean;
  standardAliases: string[];
  defaults: CognitiveProfilesConfig;
}

export interface CognitiveAliasTargetView {
  providerId: string;
  model: string;
}

export interface CognitiveProfilesView {
  config: CognitiveProfilesConfig;
  configFingerprint: string;
  slots: CognitiveSlotDescriptor[];
  safetyDefaults: CognitiveProfilesSafetyDefaults;
  configuredAliases: Record<string, CognitiveAliasTargetView>;
}

export interface UpdateCognitiveProfilesInput {
  defaultAuxiliary?: DefaultAuxiliaryTarget;
  slots?: PartialCognitiveSlotPolicyMap;
  resetToDefaults?: boolean;
}

export interface ResolveCognitiveSlotPayload {
  slot: CognitiveModelSlot;
  primaryModelRef?: string;
  employeeProfileOverrides?: PartialCognitiveSlotPolicyMap;
  defaultAuxiliaryOverride?: DefaultAuxiliaryTarget;
}

export type ResolvedCognitiveSlotSource =
  | 'employee_override'
  | 'org_slot_policy'
  | 'default_slot_policy'
  | 'safety_floor';

export type ResolvedCognitiveTargetKind = 'primary' | 'alias' | 'explicit';

export interface ResolvedCognitiveSlot {
  slot: CognitiveModelSlot;
  source: ResolvedCognitiveSlotSource;
  configuredStrategy: CognitiveSlotStrategy;
  effectiveStrategy: CognitiveSlotStrategy;
  resolvedTargetKind: ResolvedCognitiveTargetKind;
  providerId: string | null;
  model: string | null;
  modelRef: string | null;
  providerRef: string | null;
  aliasKey: string | null;
  reasoningEffort: CognitiveReasoningEffort | null;
  safetyFloorEnforced: boolean;
  allowDowngrade: boolean;
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  notes: string[];
  configFingerprint: string;
}

// ─── 本地双语文案（对齐 FallbackPolicyPanel 范式，零未注册 t() 字面量键） ───

const COPY = {
  zh: {
    panelTitle: '认知角色与辅助模型路由矩阵',
    panelDesc:
      '将规划、深度编程、核验与安全复核等核心槽位与上下文压缩、会话命名、时间线摘要等高频轻量辅助槽位解耦，在不牺牲关键质量与安全底线的前提下显著降低 Token 成本。',
    fingerprintLabel: '配置指纹',
    unsavedBadge: '有未保存修改',
    refresh: '刷新',
    resetDefaults: '恢复安全默认',
    resetConfirmTitle: '确认恢复安全默认基线？',
    resetConfirmDesc:
      '核心认知槽位与 auto_review 将回到 primary，轻量辅助槽位回到 default_auxiliary（fast + low）。',
    save: '保存路由配置',
    savedSuccess: '认知模型路由配置已保存',
    resetSuccess: '已恢复安全默认基线并生效',
    loadFailed: '加载认知模型路由配置失败',
    defaultAuxTitle: '全局默认辅助模型落点（default_auxiliary）',
    defaultAuxDesc:
      '所有策略设为 default_auxiliary 的轻量槽位共享此落点；推荐指向已配置的 fast 别名 + low 推理强度。',
    configuredAliasesTitle: '当前已配置网关别名',
    noAliasesConfigured: '尚未配置 llmGateway.aliases（别名未命中时将安全回落至 primary）',
    matrixTitle: '9 槽位认知路由策略矩阵',
    colSlot: '槽位与职责',
    colStrategy: '路由策略',
    colTarget: '落点配置',
    colEffort: '推理强度',
    colSafety: '安全底线与演练',
    categories: {
      cognitive: '核心认知',
      auxiliary: '轻量辅助',
      safety: '安全底线',
    } as Record<CognitiveSlotCategory, string>,
    strategies: {
      primary: '跟随主模型 (primary)',
      default_auxiliary: '默认辅助模型 (default_auxiliary)',
      alias: '网关别名 (alias)',
      explicit: '显式指定 (explicit)',
    } as Record<CognitiveSlotStrategy, string>,
    efforts: {
      low: 'low（轻量低耗）',
      medium: 'medium（均衡）',
      high: 'high（深度推理）',
    } as Record<CognitiveReasoningEffort, string>,
    effortInherit: '默认 / 继承',
    targetFollowsPrimary: '跟随当前会话 / 任务主模型',
    targetFollowsDefaultAux: '共享默认辅助落点',
    aliasPlaceholder: '如 fast / balanced / reasoning',
    aliasMissingHint: '未在网关别名表中找到，运行时将安全回落至 primary',
    providerPlaceholder: 'Provider ID（如 openai / qwen）',
    modelPlaceholder: '模型名（如 gpt-4.1-mini）',
    safetyLockBadge: '防降级安全锁定',
    safetyLockTooltip:
      'auto_review 内置防降级安全底线：未开启「显式放行降级」时，即使选择非 primary 策略，服务端也会强制回落至 primary 以防静默降智。',
    safetyUnlockedBadge: '显式降级已放行',
    safetyUnlockedTooltip:
      '已显式开启 allowDowngrade=true，允许 auto_review 使用所选非 primary 目标。',
    allowDowngradeLabel: '显式放行降级',
    safetyPendingLockWarn:
      '当前未开启显式放行：保存或解析时将被安全底线拦回 primary',
    quickTestBtn: '试跑',
    // 试跑卡片
    resolverTitle: '试跑路由解析（Dry-Run）',
    resolverDesc:
      '选择任意槽位并输入假设主模型引用，实时验证策略生效链路、安全底线拦截与回落行为（不落库、不调用上游模型）。',
    resolverSlotLabel: '目标槽位',
    resolverPrimaryLabel: '模拟主模型引用（primaryModelRef）',
    resolverPrimaryPlaceholder: '例如 openai:gpt-5 或 anthropic/claude-sonnet-4-5#high（留空使用平台默认主路由）',
    resolverUseDraft: '带入当前未保存草稿演练',
    resolverRunBtn: '试跑路由解析',
    resolverEmptyHint: '点击「试跑路由解析」或矩阵行内「试跑」按钮，查看最终落点与诊断说明。',
    resFinalTarget: '最终落点引用',
    resProviderRef: 'AiService 引用',
    resSource: '生效来源',
    resStrategyFlow: '策略流转',
    resEffort: '生效推理强度',
    resSafetyEnforced: '安全底线已拦截降级 → 强制保持 primary',
    resFallbackTriggered: '已触发安全回落',
    resNotes: '解析诊断说明',
    resUnresolved: '未解析（将沿用运行时默认主模型）',
    sources: {
      employee_override: '员工 / 演练草稿覆盖',
      org_slot_policy: '组织级槽位策略',
      default_slot_policy: '平台默认基线',
      safety_floor: '安全底线强制接管',
    } as Record<ResolvedCognitiveSlotSource, string>,
    targetKinds: {
      primary: '主模型 (primary)',
      alias: '网关别名 (alias)',
      explicit: '显式模型 (explicit)',
    } as Record<ResolvedCognitiveTargetKind, string>,
    // 校验错误
    errAliasRequired: (slotName: string) => `「${slotName}」选择 alias 策略时必须填写别名键`,
    errModelRequired: (slotName: string) => `「${slotName}」选择 explicit 策略时必须填写模型名`,
    errDefaultAuxAlias: '默认辅助模型选择 alias 策略时必须填写别名键',
    errDefaultAuxModel: '默认辅助模型选择 explicit 策略时必须填写模型名',
    slotFallbackLabels: {
      planner: '规划推理 (Planner)',
      executor: '工具执行 (Executor)',
      reasoning_coding: '深度编程推理 (Reasoning / Coding)',
      multimodal: '多模态理解 (Multimodal)',
      verifier: '结果核验 (Verifier)',
      compaction: '上下文压缩 (Compaction)',
      session_title: '会话命名 (Session Title)',
      timeline_summary: '时间线摘要 (Timeline Summary)',
      auto_review: '安全自动复核 (Auto Review)',
    } as Record<CognitiveModelSlot, string>,
  },
  en: {
    panelTitle: 'Cognitive-Role Model Routing Matrix',
    panelDesc:
      'Decouple high-stakes cognitive & safety slots from high-frequency lightweight auxiliary slots (compaction, session title, timeline summary) to cut token costs without silent capability downgrade.',
    fingerprintLabel: 'Fingerprint',
    unsavedBadge: 'Unsaved Changes',
    refresh: 'Refresh',
    resetDefaults: 'Reset Safety Defaults',
    resetConfirmTitle: 'Reset all 9 slots to safety defaults?',
    resetConfirmDesc:
      'Core cognitive & auto_review slots revert to primary; auxiliary slots revert to default_auxiliary (fast + low).',
    save: 'Save Routing Profile',
    savedSuccess: 'Cognitive model profiles saved',
    resetSuccess: 'Restored safety default baseline',
    loadFailed: 'Failed to load cognitive model profiles',
    defaultAuxTitle: 'Organization Default Auxiliary Target (default_auxiliary)',
    defaultAuxDesc:
      'Shared target for all slots configured with default_auxiliary; typically points to the fast alias with low reasoning effort.',
    configuredAliasesTitle: 'Configured Gateway Aliases',
    noAliasesConfigured: 'No llmGateway.aliases configured yet (unresolved aliases safely fall back to primary)',
    matrixTitle: '9-Slot Cognitive Routing Matrix',
    colSlot: 'Slot & Responsibility',
    colStrategy: 'Strategy',
    colTarget: 'Target Binding',
    colEffort: 'Reasoning Effort',
    colSafety: 'Safety Floor & Test',
    categories: {
      cognitive: 'Cognitive',
      auxiliary: 'Auxiliary',
      safety: 'Safety Floor',
    } as Record<CognitiveSlotCategory, string>,
    strategies: {
      primary: 'Follow Primary (primary)',
      default_auxiliary: 'Default Auxiliary (default_auxiliary)',
      alias: 'Gateway Alias (alias)',
      explicit: 'Explicit Provider/Model (explicit)',
    } as Record<CognitiveSlotStrategy, string>,
    efforts: {
      low: 'low (lightweight)',
      medium: 'medium (balanced)',
      high: 'high (deep reasoning)',
    } as Record<CognitiveReasoningEffort, string>,
    effortInherit: 'Default / Inherit',
    targetFollowsPrimary: 'Follows session / task primary model',
    targetFollowsDefaultAux: 'Uses shared default auxiliary target',
    aliasPlaceholder: 'e.g. fast / balanced / reasoning',
    aliasMissingHint: 'Not configured in gateway aliases; safely falls back to primary at runtime',
    providerPlaceholder: 'Provider ID (e.g. openai / qwen)',
    modelPlaceholder: 'Model name (e.g. gpt-4.1-mini)',
    safetyLockBadge: 'Anti-Downgrade Lock',
    safetyLockTooltip:
      'auto_review enforces an anti-downgrade safety floor: unless Explicit Downgrade is enabled, non-primary strategies are intercepted back to primary.',
    safetyUnlockedBadge: 'Explicit Downgrade Allowed',
    safetyUnlockedTooltip:
      'allowDowngrade=true is explicitly enabled, permitting non-primary routing for auto_review.',
    allowDowngradeLabel: 'Allow Downgrade',
    safetyPendingLockWarn:
      'Safety lock active: without explicit opt-in, runtime & resolver enforce primary',
    quickTestBtn: 'Test',
    resolverTitle: 'Test Slot Resolution (Dry-Run)',
    resolverDesc:
      'Simulate how any slot resolves against a candidate primary model ref — verifies strategy flow, safety-floor interception, and fallback behavior without saving or calling upstream LLMs.',
    resolverSlotLabel: 'Target Slot',
    resolverPrimaryLabel: 'Simulated Primary Model Ref (primaryModelRef)',
    resolverPrimaryPlaceholder: 'e.g. openai:gpt-5 or anthropic/claude-sonnet-4-5#high (empty uses platform default)',
    resolverUseDraft: 'Preview with unsaved draft edits',
    resolverRunBtn: 'Test Slot Resolution',
    resolverEmptyHint: 'Run a test resolution or click Test on any slot row to inspect the effective target and diagnostics.',
    resFinalTarget: 'Resolved Model Ref',
    resProviderRef: 'AiService Ref',
    resSource: 'Policy Source',
    resStrategyFlow: 'Strategy Flow',
    resEffort: 'Reasoning Effort',
    resSafetyEnforced: 'Anti-Downgrade Safety Floor Enforced → Held on primary',
    resFallbackTriggered: 'Fallback Triggered',
    resNotes: 'Resolution Notes',
    resUnresolved: 'Unresolved (falls back to runtime primary)',
    sources: {
      employee_override: 'Employee / Draft Override',
      org_slot_policy: 'Org Slot Policy',
      default_slot_policy: 'Default Baseline',
      safety_floor: 'Safety Floor Override',
    } as Record<ResolvedCognitiveSlotSource, string>,
    targetKinds: {
      primary: 'Primary (primary)',
      alias: 'Gateway Alias (alias)',
      explicit: 'Explicit (explicit)',
    } as Record<ResolvedCognitiveTargetKind, string>,
    errAliasRequired: (slotName: string) => `Slot "${slotName}" requires an alias key when strategy is alias`,
    errModelRequired: (slotName: string) => `Slot "${slotName}" requires a model name when strategy is explicit`,
    errDefaultAuxAlias: 'Default auxiliary target requires an alias key when strategy is alias',
    errDefaultAuxModel: 'Default auxiliary target requires a model name when strategy is explicit',
    slotFallbackLabels: {
      planner: 'Planner',
      executor: 'Executor',
      reasoning_coding: 'Reasoning / Coding',
      multimodal: 'Multimodal',
      verifier: 'Verifier',
      compaction: 'Compaction',
      session_title: 'Session Title',
      timeline_summary: 'Timeline Summary',
      auto_review: 'Auto Review',
    } as Record<CognitiveModelSlot, string>,
  },
} as const;

const CATEGORY_TAG_COLOR: Record<CognitiveSlotCategory, string> = {
  cognitive: 'blue',
  auxiliary: 'cyan',
  safety: 'red',
};

const EFFORT_TAG_COLOR: Record<CognitiveReasoningEffort, string> = {
  low: 'green',
  medium: 'blue',
  high: 'purple',
};

function sanitizeSlotPolicy(policy: CognitiveSlotPolicy): CognitiveSlotPolicy {
  const out: CognitiveSlotPolicy = { strategy: policy.strategy };
  if (policy.strategy === 'alias') {
    const aliasKey = policy.aliasKey?.trim();
    if (aliasKey) out.aliasKey = aliasKey;
  } else if (policy.strategy === 'explicit') {
    const providerId = policy.providerId?.trim();
    const model = policy.model?.trim();
    if (providerId) out.providerId = providerId;
    if (model) out.model = model;
  }
  if (policy.reasoningEffort) {
    out.reasoningEffort = policy.reasoningEffort;
  }
  if (typeof policy.allowDowngrade === 'boolean') {
    out.allowDowngrade = policy.allowDowngrade;
  }
  return out;
}

function sanitizeDefaultAux(
  target: DefaultAuxiliaryTarget,
): DefaultAuxiliaryTarget {
  const out: DefaultAuxiliaryTarget = { strategy: target.strategy };
  if (target.strategy === 'alias') {
    const aliasKey = target.aliasKey?.trim();
    if (aliasKey) out.aliasKey = aliasKey;
  } else if (target.strategy === 'explicit') {
    const providerId = target.providerId?.trim();
    const model = target.model?.trim();
    if (providerId) out.providerId = providerId;
    if (model) out.model = model;
  }
  if (target.reasoningEffort) {
    out.reasoningEffort = target.reasoningEffort;
  }
  return out;
}

function cloneConfig(cfg: CognitiveProfilesConfig): CognitiveProfilesConfig {
  const slots = {} as CognitiveSlotPolicyMap;
  for (const slot of COGNITIVE_MODEL_SLOTS) {
    slots[slot] = { ...cfg.slots[slot] };
  }
  return {
    version: cfg.version,
    defaultAuxiliary: { ...cfg.defaultAuxiliary },
    slots,
  };
}

function describeDefaultAuxSummary(
  target: DefaultAuxiliaryTarget,
  aliases: Record<string, CognitiveAliasTargetView>,
): string {
  if (target.strategy === 'primary') {
    return 'primary';
  }
  if (target.strategy === 'alias') {
    const key = target.aliasKey?.trim() || 'fast';
    const bound = aliases[key];
    return bound ? `alias:${key} → ${bound.providerId}/${bound.model}` : `alias:${key}`;
  }
  const ref = [target.providerId?.trim(), target.model?.trim()]
    .filter(Boolean)
    .join('/');
  return ref ? `explicit:${ref}` : 'explicit';
}

interface MatrixRow {
  slot: CognitiveModelSlot;
  descriptor: CognitiveSlotDescriptor;
  policy: CognitiveSlotPolicy;
}

export default function CognitiveProfilesPanel() {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || '').toLowerCase().startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const [view, setView] = useState<CognitiveProfilesView | null>(null);
  const [draft, setDraft] = useState<CognitiveProfilesConfig | null>(null);
  const [providers, setProviders] = useState<AiProviderView[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);

  // 试跑路由解析（Test Slot Resolution）状态
  const [testSlot, setTestSlot] = useState<CognitiveModelSlot>('session_title');
  const [testPrimaryRef, setTestPrimaryRef] = useState('');
  const [testUseDraft, setTestUseDraft] = useState(true);
  const [resolving, setResolving] = useState(false);
  const [resolved, setResolved] = useState<ResolvedCognitiveSlot | null>(null);

  const loadProfiles = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [profileView, providerList] = await Promise.all([
        cognitiveProfilesApi.get(signal),
        aiApi.listProviders(signal).catch(() => null),
      ]);
      if (signal?.aborted) return;
      setView(profileView);
      setDraft(cloneConfig(profileView.config));
      if (providerList?.providers) {
        setProviders(providerList.providers);
      }
    } catch (err) {
      if (isCancel(err) || signal?.aborted) return;
      setLoadError(err);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadProfiles(controller.signal);
    return () => controller.abort();
  }, [loadProfiles]);

  const dirty = useMemo(() => {
    if (!view || !draft) return false;
    const savedNorm = {
      defaultAuxiliary: sanitizeDefaultAux(view.config.defaultAuxiliary),
      slots: Object.fromEntries(
        COGNITIVE_MODEL_SLOTS.map((s) => [s, sanitizeSlotPolicy(view.config.slots[s])]),
      ),
    };
    const draftNorm = {
      defaultAuxiliary: sanitizeDefaultAux(draft.defaultAuxiliary),
      slots: Object.fromEntries(
        COGNITIVE_MODEL_SLOTS.map((s) => [s, sanitizeSlotPolicy(draft.slots[s])]),
      ),
    };
    return JSON.stringify(savedNorm) !== JSON.stringify(draftNorm);
  }, [view, draft]);

  const aliasOptions = useMemo(() => {
    const seen = new Set<string>();
    const standard = view?.safetyDefaults?.standardAliases ?? [
      'fast',
      'balanced',
      'reasoning',
    ];
    const configured = view?.configuredAliases ?? {};
    const keys = [...standard, ...Object.keys(configured)].filter((k) => {
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return keys.map((key) => {
      const bound = configured[key];
      return {
        value: key,
        label: bound ? `${key} (${bound.providerId}/${bound.model})` : key,
      };
    });
  }, [view]);

  const providerOptions = useMemo(
    () =>
      providers.map((p) => ({
        value: p.id,
        label: `${p.id} (${p.label || p.model})`,
      })),
    [providers],
  );

  const descriptorMap = useMemo(() => {
    const map = new Map<CognitiveModelSlot, CognitiveSlotDescriptor>();
    for (const d of view?.slots ?? []) {
      map.set(d.slot, d);
    }
    return map;
  }, [view]);

  const matrixRows = useMemo<MatrixRow[]>(() => {
    if (!draft) return [];
    return COGNITIVE_MODEL_SLOTS.map((slot) => {
      const desc = descriptorMap.get(slot) ?? {
        slot,
        category:
          slot === 'auto_review'
            ? 'safety'
            : slot === 'compaction' ||
                slot === 'session_title' ||
                slot === 'timeline_summary'
              ? 'auxiliary'
              : 'cognitive',
        label: copy.slotFallbackLabels[slot],
        description: '',
        safetyFloor:
          slot === 'auto_review' ? 'primary_unless_explicit_downgrade' : 'none',
        defaultPolicy: draft.slots[slot],
      };
      return {
        slot,
        descriptor: desc,
        policy: draft.slots[slot],
      };
    });
  }, [draft, descriptorMap, copy.slotFallbackLabels]);

  const updateSlot = useCallback(
    (slot: CognitiveModelSlot, patch: Partial<CognitiveSlotPolicy>) => {
      setDraft((prev) => {
        if (!prev) return prev;
        const current = prev.slots[slot];
        const next: CognitiveSlotPolicy = { ...current, ...patch };
        if (patch.strategy === 'alias' && !next.aliasKey) {
          next.aliasKey = 'fast';
        }
        return {
          ...prev,
          slots: {
            ...prev.slots,
            [slot]: next,
          },
        };
      });
    },
    [],
  );

  const updateDefaultAux = useCallback(
    (patch: Partial<DefaultAuxiliaryTarget>) => {
      setDraft((prev) => {
        if (!prev) return prev;
        const next: DefaultAuxiliaryTarget = {
          ...prev.defaultAuxiliary,
          ...patch,
        };
        if (patch.strategy === 'alias' && !next.aliasKey) {
          next.aliasKey = 'fast';
        }
        return { ...prev, defaultAuxiliary: next };
      });
    },
    [],
  );

  const validateDraft = useCallback(
    (cfg: CognitiveProfilesConfig): string | null => {
      if (
        cfg.defaultAuxiliary.strategy === 'alias' &&
        !cfg.defaultAuxiliary.aliasKey?.trim()
      ) {
        return copy.errDefaultAuxAlias;
      }
      if (
        cfg.defaultAuxiliary.strategy === 'explicit' &&
        !cfg.defaultAuxiliary.model?.trim()
      ) {
        return copy.errDefaultAuxModel;
      }
      for (const slot of COGNITIVE_MODEL_SLOTS) {
        const policy = cfg.slots[slot];
        const label = descriptorMap.get(slot)?.label ?? slot;
        if (policy.strategy === 'alias' && !policy.aliasKey?.trim()) {
          return copy.errAliasRequired(label);
        }
        if (policy.strategy === 'explicit' && !policy.model?.trim()) {
          return copy.errModelRequired(label);
        }
      }
      return null;
    },
    [copy, descriptorMap],
  );

  const handleSave = async () => {
    if (!draft) return;
    const errText = validateDraft(draft);
    if (errText) {
      message.error(errText);
      return;
    }
    setSaving(true);
    try {
      const sanitizedSlots = {} as PartialCognitiveSlotPolicyMap;
      for (const slot of COGNITIVE_MODEL_SLOTS) {
        sanitizedSlots[slot] = sanitizeSlotPolicy(draft.slots[slot]);
      }
      const nextView = await cognitiveProfilesApi.update({
        defaultAuxiliary: sanitizeDefaultAux(draft.defaultAuxiliary),
        slots: sanitizedSlots,
      });
      setView(nextView);
      setDraft(cloneConfig(nextView.config));
      message.success(copy.savedSuccess);
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleResetToDefaults = async () => {
    setResetting(true);
    try {
      const nextView = await cognitiveProfilesApi.update({
        resetToDefaults: true,
      });
      setView(nextView);
      setDraft(cloneConfig(nextView.config));
      setResolved(null);
      message.success(copy.resetSuccess);
    } catch (err) {
      showApiError(err);
    } finally {
      setResetting(false);
    }
  };

  const runResolve = useCallback(
    async (slotOverride?: CognitiveModelSlot) => {
      const slot = slotOverride ?? testSlot;
      if (slotOverride) setTestSlot(slotOverride);
      setResolving(true);
      try {
        const payload: ResolveCognitiveSlotPayload = {
          slot,
        };
        const trimmedRef = testPrimaryRef.trim();
        if (trimmedRef) {
          payload.primaryModelRef = trimmedRef;
        }
        if (testUseDraft && draft) {
          payload.employeeProfileOverrides = {
            [slot]: sanitizeSlotPolicy(draft.slots[slot]),
          };
          payload.defaultAuxiliaryOverride = sanitizeDefaultAux(
            draft.defaultAuxiliary,
          );
        }
        const result = await cognitiveProfilesApi.resolve(payload);
        setResolved(result);
      } catch (err) {
        showApiError(err);
      } finally {
        setResolving(false);
      }
    },
    [testSlot, testPrimaryRef, testUseDraft, draft],
  );

  const configuredAliases = view?.configuredAliases ?? {};
  const defaultAuxSummary = draft
    ? describeDefaultAuxSummary(draft.defaultAuxiliary, configuredAliases)
    : 'alias:fast';

  const columns: ColumnsType<MatrixRow> = [
    {
      title: copy.colSlot,
      key: 'slot',
      width: 260,
      render: (_: unknown, row) => {
        const isFloored =
          row.descriptor.safetyFloor === 'primary_unless_explicit_downgrade' ||
          row.slot === 'auto_review';
        const isUnlocked = isFloored && row.policy.allowDowngrade === true;
        return (
          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            <Space size={6} wrap>
              <Text strong>{row.descriptor.label}</Text>
              <Tag color={CATEGORY_TAG_COLOR[row.descriptor.category]}>
                {copy.categories[row.descriptor.category]}
              </Tag>
            </Space>
            <Space size={6} wrap>
              <code
                style={{
                  fontFamily: 'var(--acf-font-family-mono)',
                  fontSize: 12,
                  color: 'var(--acf-color-text-secondary)',
                  background: 'var(--acf-color-surface-raised)',
                  padding: '1px 6px',
                  borderRadius: 'var(--acf-radius-sm)',
                }}
              >
                {row.slot}
              </code>
              {isFloored && (
                <Tooltip
                  title={
                    isUnlocked
                      ? copy.safetyUnlockedTooltip
                      : copy.safetyLockTooltip
                  }
                >
                  <Tag
                    data-testid={`cognitive-safety-badge-${row.slot}`}
                    color={isUnlocked ? 'gold' : 'red'}
                    icon={isUnlocked ? <UnlockOutlined /> : <LockOutlined />}
                  >
                    {isUnlocked
                      ? copy.safetyUnlockedBadge
                      : copy.safetyLockBadge}
                  </Tag>
                </Tooltip>
              )}
            </Space>
            {row.descriptor.description && (
              <Text
                type="secondary"
                style={{ fontSize: 12, lineHeight: 1.45 }}
              >
                {row.descriptor.description}
              </Text>
            )}
          </Space>
        );
      },
    },
    {
      title: copy.colStrategy,
      key: 'strategy',
      width: 215,
      render: (_: unknown, row) => (
        <Select<CognitiveSlotStrategy>
          size="small"
          style={{ width: '100%' }}
          data-testid={`cognitive-strategy-${row.slot}`}
          value={row.policy.strategy}
          onChange={(strategy) => updateSlot(row.slot, { strategy })}
          options={COGNITIVE_SLOT_STRATEGIES.map((st) => ({
            value: st,
            label: copy.strategies[st],
          }))}
          aria-label={`${row.slot} ${copy.colStrategy}`}
        />
      ),
    },
    {
      title: copy.colTarget,
      key: 'target',
      width: 280,
      render: (_: unknown, row) => {
        if (row.policy.strategy === 'primary') {
          return (
            <Tag color="blue" icon={<CheckCircleOutlined />}>
              {copy.targetFollowsPrimary}
            </Tag>
          );
        }
        if (row.policy.strategy === 'default_auxiliary') {
          return (
            <Space orientation="vertical" size={2}>
              <Tag color="cyan">{copy.targetFollowsDefaultAux}</Tag>
              <Text
                type="secondary"
                style={{
                  fontSize: 12,
                  fontFamily: 'var(--acf-font-family-mono)',
                }}
              >
                → {defaultAuxSummary}
              </Text>
            </Space>
          );
        }
        if (row.policy.strategy === 'alias') {
          const aliasKey = row.policy.aliasKey ?? '';
          const bound = aliasKey.trim()
            ? configuredAliases[aliasKey.trim()]
            : undefined;
          return (
            <Space orientation="vertical" size={4} style={{ width: '100%' }}>
              <AutoComplete
                size="small"
                style={{ width: '100%' }}
                value={aliasKey}
                options={aliasOptions}
                placeholder={copy.aliasPlaceholder}
                onChange={(val) => updateSlot(row.slot, { aliasKey: val })}
              />
              {aliasKey.trim() && !bound && (
                <Text
                  style={{
                    fontSize: 11,
                    color: 'var(--acf-color-warning-text)',
                  }}
                >
                  <WarningOutlined /> {copy.aliasMissingHint}
                </Text>
              )}
            </Space>
          );
        }
        return (
          <Space orientation="vertical" size={6} style={{ width: '100%' }}>
            <AutoComplete
              size="small"
              style={{ width: '100%' }}
              value={row.policy.providerId ?? ''}
              options={providerOptions}
              placeholder={copy.providerPlaceholder}
              onChange={(val) => updateSlot(row.slot, { providerId: val })}
            />
            <Input
              size="small"
              value={row.policy.model ?? ''}
              placeholder={copy.modelPlaceholder}
              onChange={(e) =>
                updateSlot(row.slot, { model: e.target.value })
              }
            />
          </Space>
        );
      },
    },
    {
      title: copy.colEffort,
      key: 'effort',
      width: 170,
      render: (_: unknown, row) => (
        <Select<CognitiveReasoningEffort>
          size="small"
          allowClear
          style={{ width: '100%' }}
          data-testid={`cognitive-effort-${row.slot}`}
          placeholder={copy.effortInherit}
          value={row.policy.reasoningEffort}
          onChange={(val) => updateSlot(row.slot, { reasoningEffort: val })}
          options={COGNITIVE_REASONING_EFFORTS.map((eff) => ({
            value: eff,
            label: copy.efforts[eff],
          }))}
          aria-label={`${row.slot} ${copy.colEffort}`}
        />
      ),
    },
    {
      title: copy.colSafety,
      key: 'safety',
      width: 210,
      render: (_: unknown, row) => {
        const isFloored =
          row.descriptor.safetyFloor === 'primary_unless_explicit_downgrade' ||
          row.slot === 'auto_review';
        const downgradePendingLock =
          isFloored &&
          row.policy.strategy !== 'primary' &&
          row.policy.allowDowngrade !== true;

        return (
          <Space orientation="vertical" size={6} style={{ width: '100%' }}>
            {isFloored && (
              <Space size={6} wrap>
                <Switch
                  size="small"
                  data-testid={`cognitive-allow-downgrade-${row.slot}`}
                  checked={row.policy.allowDowngrade === true}
                  onChange={(checked) =>
                    updateSlot(row.slot, { allowDowngrade: checked })
                  }
                />
                <Text style={{ fontSize: 12 }}>{copy.allowDowngradeLabel}</Text>
              </Space>
            )}
            {downgradePendingLock && (
              <Text
                style={{
                  fontSize: 11,
                  color: 'var(--acf-color-danger-text)',
                  lineHeight: 1.35,
                }}
              >
                <LockOutlined /> {copy.safetyPendingLockWarn}
              </Text>
            )}
            <Button
              size="small"
              icon={<ExperimentOutlined />}
              loading={resolving && testSlot === row.slot}
              onClick={() => void runResolve(row.slot)}
            >
              {copy.quickTestBtn}
            </Button>
          </Space>
        );
      },
    },
  ];

  if (loading && !view) {
    return (
      <Card size="small" style={{ marginTop: 8 }}>
        <Skeleton active paragraph={{ rows: 8 }} />
      </Card>
    );
  }

  if (loadError && !view) {
    return (
      <StateError
        error={loadError}
        title={copy.loadFailed}
        onRetry={() => void loadProfiles()}
      />
    );
  }

  const aliasEntries = Object.entries(configuredAliases);

  return (
    <Space
      orientation="vertical"
      size="middle"
      style={{ width: '100%' }}
      data-testid="cognitive-profiles-panel"
    >
      {/* 顶部标题与操作栏 */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div style={{ maxWidth: 720 }}>
          <Space size={8} wrap align="center">
            <Title level={5} style={{ margin: 0 }}>
              {copy.panelTitle}
            </Title>
            {view?.configFingerprint && (
              <Tag
                style={{
                  fontFamily: 'var(--acf-font-family-mono)',
                  fontSize: 12,
                }}
              >
                {copy.fingerprintLabel}: {view.configFingerprint}
              </Tag>
            )}
            {dirty && <Tag color="gold">{copy.unsavedBadge}</Tag>}
          </Space>
          <Typography.Paragraph
            type="secondary"
            style={{ margin: '6px 0 0', fontSize: 13 }}
          >
            {copy.panelDesc}
          </Typography.Paragraph>
        </div>

        <Space wrap size="small">
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void loadProfiles()}
          >
            {copy.refresh}
          </Button>
          <Popconfirm
            title={copy.resetConfirmTitle}
            description={copy.resetConfirmDesc}
            onConfirm={() => void handleResetToDefaults()}
            okButtonProps={{ loading: resetting }}
          >
            <Button icon={<UndoOutlined />} loading={resetting}>
              {copy.resetDefaults}
            </Button>
          </Popconfirm>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={saving}
            disabled={!dirty}
            data-testid="cognitive-profiles-save-btn"
            onClick={() => void handleSave()}
          >
            {copy.save}
          </Button>
        </Space>
      </div>

      {/* 默认辅助落点配置卡片 */}
      {draft && (
        <Card
          size="small"
          title={
            <Space size={8} wrap>
              <SafetyCertificateOutlined
                style={{ color: 'var(--acf-color-info)' }}
              />
              <span>{copy.defaultAuxTitle}</span>
            </Space>
          }
          style={{
            borderColor: 'var(--acf-color-border)',
            background: 'var(--acf-color-surface)',
          }}
        >
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.defaultAuxDesc}
            </Text>

            <Row gutter={[12, 12]} align="middle">
              <Col xs={24} sm={12} md={6}>
                <Select<DefaultAuxiliaryStrategy>
                  style={{ width: '100%' }}
                  data-testid="cognitive-default-aux-strategy"
                  value={draft.defaultAuxiliary.strategy}
                  onChange={(strategy) => updateDefaultAux({ strategy })}
                  options={DEFAULT_AUXILIARY_STRATEGIES.map((st) => ({
                    value: st,
                    label: copy.strategies[st],
                  }))}
                />
              </Col>

              {draft.defaultAuxiliary.strategy === 'alias' && (
                <Col xs={24} sm={12} md={6}>
                  <AutoComplete
                    style={{ width: '100%' }}
                    value={draft.defaultAuxiliary.aliasKey ?? ''}
                    options={aliasOptions}
                    placeholder={copy.aliasPlaceholder}
                    onChange={(val) => updateDefaultAux({ aliasKey: val })}
                  />
                </Col>
              )}

              {draft.defaultAuxiliary.strategy === 'explicit' && (
                <>
                  <Col xs={24} sm={12} md={5}>
                    <AutoComplete
                      style={{ width: '100%' }}
                      value={draft.defaultAuxiliary.providerId ?? ''}
                      options={providerOptions}
                      placeholder={copy.providerPlaceholder}
                      onChange={(val) => updateDefaultAux({ providerId: val })}
                    />
                  </Col>
                  <Col xs={24} sm={12} md={6}>
                    <Input
                      value={draft.defaultAuxiliary.model ?? ''}
                      placeholder={copy.modelPlaceholder}
                      onChange={(e) =>
                        updateDefaultAux({ model: e.target.value })
                      }
                    />
                  </Col>
                </>
              )}

              <Col xs={24} sm={12} md={5}>
                <Select<CognitiveReasoningEffort>
                  allowClear
                  style={{ width: '100%' }}
                  placeholder={copy.effortInherit}
                  value={draft.defaultAuxiliary.reasoningEffort}
                  onChange={(reasoningEffort) =>
                    updateDefaultAux({ reasoningEffort })
                  }
                  options={COGNITIVE_REASONING_EFFORTS.map((eff) => ({
                    value: eff,
                    label: copy.efforts[eff],
                  }))}
                />
              </Col>
            </Row>

            <Divider style={{ margin: '8px 0' }} />

            <Space size={[6, 6]} wrap align="center">
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.configuredAliasesTitle}:
              </Text>
              {aliasEntries.length > 0 ? (
                aliasEntries.map(([key, target]) => (
                  <Tag
                    key={key}
                    color="geekblue"
                    style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                  >
                    {key} → {target.providerId}/{target.model}
                  </Tag>
                ))
              ) : (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.noAliasesConfigured}
                </Text>
              )}
            </Space>
          </Space>
        </Card>
      )}

      {/* 9 槽位路由矩阵 */}
      <Card
        size="small"
        title={copy.matrixTitle}
        style={{
          borderColor: 'var(--acf-color-border)',
          background: 'var(--acf-color-surface)',
        }}
      >
        <Table<MatrixRow>
          size="small"
          rowKey={(row) => row.slot}
          columns={columns}
          dataSource={matrixRows}
          pagination={false}
          scroll={{ x: 1080 }}
        />
      </Card>

      {/* 试跑路由解析（Test Slot Resolution）迷你卡片 */}
      <Card
        size="small"
        data-testid="cognitive-profiles-resolver-card"
        title={
          <Space size={8} wrap>
            <ExperimentOutlined style={{ color: 'var(--acf-color-primary)' }} />
            <span>{copy.resolverTitle}</span>
          </Space>
        }
        style={{
          borderColor: 'var(--acf-color-border)',
          background: 'var(--acf-color-surface)',
        }}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.resolverDesc}
          </Text>

          <Row gutter={[12, 12]} align="bottom">
            <Col xs={24} sm={12} md={6}>
              <Text
                style={{
                  display: 'block',
                  fontSize: 12,
                  marginBottom: 4,
                  color: 'var(--acf-color-text-secondary)',
                }}
              >
                {copy.resolverSlotLabel}
              </Text>
              <Select<CognitiveModelSlot>
                style={{ width: '100%' }}
                data-testid="cognitive-resolver-slot-select"
                value={testSlot}
                onChange={(v) => setTestSlot(v)}
                options={COGNITIVE_MODEL_SLOTS.map((s) => ({
                  value: s,
                  label: `${descriptorMap.get(s)?.label ?? copy.slotFallbackLabels[s]} (${s})`,
                }))}
              />
            </Col>

            <Col xs={24} sm={12} md={10}>
              <Text
                style={{
                  display: 'block',
                  fontSize: 12,
                  marginBottom: 4,
                  color: 'var(--acf-color-text-secondary)',
                }}
              >
                {copy.resolverPrimaryLabel}
              </Text>
              <Input
                data-testid="cognitive-resolver-primary-input"
                value={testPrimaryRef}
                onChange={(e) => setTestPrimaryRef(e.target.value)}
                placeholder={copy.resolverPrimaryPlaceholder}
                onPressEnter={() => void runResolve()}
              />
            </Col>

            <Col xs={24} md={8}>
              <Space wrap size="middle" align="center">
                <Space size={6}>
                  <Switch
                    size="small"
                    checked={testUseDraft}
                    onChange={setTestUseDraft}
                  />
                  <Text style={{ fontSize: 12 }}>{copy.resolverUseDraft}</Text>
                </Space>
                <Button
                  type="primary"
                  icon={<ExperimentOutlined />}
                  loading={resolving}
                  data-testid="cognitive-resolver-run-btn"
                  onClick={() => void runResolve()}
                >
                  {copy.resolverRunBtn}
                </Button>
              </Space>
            </Col>
          </Row>

          {resolved ? (
            <div
              data-testid="cognitive-resolver-result"
              style={{
                padding: '12px 14px',
                borderRadius: 'var(--acf-radius-md)',
                background: 'var(--acf-color-surface-raised)',
                border: '1px solid var(--acf-color-border)',
              }}
            >
              <Space orientation="vertical" size={10} style={{ width: '100%' }}>
                {resolved.safetyFloorEnforced && (
                  <Alert
                    type="error"
                    showIcon
                    icon={<LockOutlined />}
                    title={copy.resSafetyEnforced}
                  />
                )}

                {resolved.fallbackTriggered && (
                  <Alert
                    type="warning"
                    showIcon
                    title={`${copy.resFallbackTriggered}${resolved.fallbackReason ? `: ${resolved.fallbackReason}` : ''}`}
                  />
                )}

                <Row gutter={[16, 10]}>
                  <Col xs={24} sm={12} md={8}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                      {copy.resFinalTarget}
                    </Text>
                    <Text
                      strong
                      style={{
                        fontFamily: 'var(--acf-font-family-mono)',
                        fontSize: 13,
                        color: 'var(--acf-color-text)',
                      }}
                    >
                      {resolved.modelRef ?? copy.resUnresolved}
                    </Text>
                  </Col>

                  <Col xs={24} sm={12} md={8}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                      {copy.resProviderRef}
                    </Text>
                    <Text
                      style={{
                        fontFamily: 'var(--acf-font-family-mono)',
                        fontSize: 13,
                      }}
                    >
                      {resolved.providerRef ?? '—'}
                    </Text>
                  </Col>

                  <Col xs={24} sm={12} md={8}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                      {copy.resSource}
                    </Text>
                    <Space size={6} wrap>
                      <Tag
                        color={
                          resolved.source === 'safety_floor' ? 'red' : 'blue'
                        }
                      >
                        {copy.sources[resolved.source] ?? resolved.source}
                      </Tag>
                      <Tag color="geekblue">
                        {copy.targetKinds[resolved.resolvedTargetKind] ??
                          resolved.resolvedTargetKind}
                      </Tag>
                    </Space>
                  </Col>
                </Row>

                <Space size={[8, 6]} wrap align="center">
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.resStrategyFlow}:
                  </Text>
                  <Tag>{resolved.configuredStrategy}</Tag>
                  <Text type="secondary">→</Text>
                  <Tag color="green">{resolved.effectiveStrategy}</Tag>
                  {resolved.aliasKey && (
                    <Tag color="cyan">alias: {resolved.aliasKey}</Tag>
                  )}
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.resEffort}:
                  </Text>
                  {resolved.reasoningEffort ? (
                    <Tag color={EFFORT_TAG_COLOR[resolved.reasoningEffort]}>
                      {resolved.reasoningEffort}
                    </Tag>
                  ) : (
                    <Tag>{copy.effortInherit}</Tag>
                  )}
                </Space>

                {resolved.notes.length > 0 && (
                  <div>
                    <Text
                      type="secondary"
                      style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                    >
                      {copy.resNotes}:
                    </Text>
                    <ul
                      style={{
                        margin: 0,
                        paddingLeft: 18,
                        fontSize: 12,
                        color: 'var(--acf-color-text-secondary)',
                      }}
                    >
                      {resolved.notes.map((note, idx) => (
                        <li key={idx}>{note}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </Space>
            </div>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.resolverEmptyHint}
            </Text>
          )}
        </Space>
      </Card>
    </Space>
  );
}
