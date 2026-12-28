// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2212 > 900、CredentialPoolPanel@L225 函数体 2166 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * LLM Provider Credential Pool & Sticky-Cache Quota Router Panel.
 *
 * Pairs with `/api/admin/llm-gateway/credential-pool/*` (ADMIN-only):
 * 1. Provider Pool Cards & Masked Key Inventory:
 *    - Grouped by `providerId` showing active healthy, cooled-down/open, half-open,
 *      and disabled key counts plus provider-level RPM/TPM meters.
 *    - Per-key masked fingerprint (`sk-***9a2f`) + SHA-256 prefix, account tier badge,
 *      weight/priority, GPU-composited (`scaleX`) RPM/TPM/daily-budget utilization meters,
 *      circuit breaker badge (`closed | open | half_open`), 1-click Reset Circuit,
 *      live enable/disable switch, Add/Edit/Rotate modal, and Delete confirmation.
 * 2. Dry-Run Routing & Cache-Affinity Simulator:
 *    - Pick `providerId`, routing strategy, optional `stickyKey` (`sessionId`),
 *      `estimatedTokens`, and simulated down keys -> calls
 *      `POST /admin/llm-gateway/credential-pool/simulate-route` and visualizes
 *      the chosen key badge, cache-affinity preservation pill, ordered fallback chain,
 *      and every skipped key's bypass reason.
 *
 * Security invariants:
 * - Strict `!canManage` ADMIN guard: issues ZERO API calls when non-ADMIN.
 * - Raw API keys are NEVER displayed after submission (password input is cleared
 *   immediately on submit and modal close; only `keyMask` and `keySha256Prefix` render).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Checkbox,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Space,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ButtonProps } from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  KeyOutlined,
  LockOutlined,
  PauseCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  DEFAULT_POOL_PROVIDER_PRESETS,
  LLM_POOL_ACCOUNT_TIERS,
  LLM_POOL_CIRCUIT_STATES,
  LLM_POOL_ROUTING_STRATEGIES,
  POOL_KEY_BOUNDS,
  createPoolKey,
  deletePoolKey,
  listPoolKeys,
  resetPoolKeyCircuit,
  simulatePoolRoute,
  updatePoolKey,
  type CredentialPoolPanelProps,
  type ListPoolKeysResponseDto,
  type LlmPoolAccountTier,
  type LlmPoolCircuitState,
  type LlmPoolKeyViewDto,
  type LlmPoolRoutingStrategy,
  type LlmPoolSkipReasonCode,
  type PoolKeyDraftValidationErrorCode,
  type PoolKeyModalMode,
  type SimulatePoolRouteResponseDto,
  type SimulatedPoolCandidateDto,
} from '../../../api/credentialPool';
import StateError from '../../../components/StateError';
import { isAdminUser, useAuthStore } from '../../../store/auth';
import { showApiError } from '../../../utils/error';
import { useRaceGuard } from '../../../utils/raceGuard';
import {
  formatDateTime,
  formatDuration,
  formatRelativeTime,
} from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';
import {
  clampMeterScaleX,
  computeRemainingCooldownMs,
  formatCompactCount,
  formatMicroUsd,
  formatProviderDisplayName,
  formatUtilizationPct,
  groupKeysByProvider,
  microUsdToUsd,
  usdToMicroUsd,
  utilizationTone,
  validatePoolKeyDraft,
} from './credentialPoolTypes';
import './credential-pool.css';

const { Text } = Typography;

type PoolSectionKey = 'inventory' | 'simulator';

interface KeyModalState {
  mode: PoolKeyModalMode;
  keyId?: string;
  existingKeyMask?: string;
  existingSha256Prefix?: string;
  providerId: string;
  label: string;
  accountTier: LlmPoolAccountTier;
  baseUrlOverride: string;
  weight: number;
  priority: number;
  rpmLimit: number;
  tpmLimit: number;
  dailyBudgetUsd: number | null;
  enabled: boolean;
}

interface UtilizationMeterProps {
  label: string;
  usedText: string;
  pct: number;
  ariaLabel: string;
  fillTestId?: string;
}

function UtilizationMeter({
  label,
  usedText,
  pct,
  ariaLabel,
  fillTestId,
}: UtilizationMeterProps) {
  const tone = utilizationTone(pct);
  const scaleX = clampMeterScaleX(pct);
  const pctClass =
    tone === 'danger'
      ? 'acf-cred-pool-meter-pct acf-cred-pool-meter-pct--danger'
      : tone === 'warn'
        ? 'acf-cred-pool-meter-pct acf-cred-pool-meter-pct--warn'
        : 'acf-cred-pool-meter-pct';

  return (
    <div className="acf-cred-pool-meter">
      <div className="acf-cred-pool-meter-head">
        <span>
          {label} <span className="acf-cred-pool-mono">{usedText}</span>
        </span>
        <span className={pctClass}>{formatUtilizationPct(pct)}</span>
      </div>
      <div
        className="acf-cred-pool-meter-track"
        role="progressbar"
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(Math.max(0, Math.min(100, pct)))}
      >
        <div
          className={`acf-cred-pool-meter-fill acf-cred-pool-meter-fill--${tone}`}
          style={{ transform: `scaleX(${scaleX})` }}
          data-testid={fillTestId}
        />
      </div>
    </div>
  );
}

function accountTierTagColor(tier: LlmPoolAccountTier): string {
  switch (tier) {
    case 'enterprise':
      return 'purple';
    case 'pro':
      return 'blue';
    case 'free_tier':
      return 'orange';
    default:
      return 'default';
  }
}

function circuitTagColor(state: LlmPoolCircuitState): string {
  switch (state) {
    case 'open':
      return 'error';
    case 'half_open':
      return 'warning';
    default:
      return 'success';
  }
}

function skipReasonTagColor(code: LlmPoolSkipReasonCode): string {
  switch (code) {
    case 'circuit_open':
    case 'excluded_or_down':
      return 'error';
    case 'rpm_exceeded':
    case 'tpm_exceeded':
    case 'daily_budget_exceeded':
      return 'warning';
    default:
      return 'default';
  }
}

export function CredentialPoolPanel({
  canManage,
  compact = false,
}: CredentialPoolPanelProps = {}) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const authUser = useAuthStore((s) => s.user);
  const effectiveCanManage =
    typeof canManage === 'boolean' ? canManage : isAdminUser(authUser);

  // ── Active Section & Filters ──────────────────────────────────────────────
  const [activeTab, setActiveTab] = useState<PoolSectionKey>('inventory');
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [tierFilter, setTierFilter] = useState<'all' | LlmPoolAccountTier>('all');
  const [circuitFilter, setCircuitFilter] = useState<'all' | LlmPoolCircuitState>('all');
  const [enabledFilter, setEnabledFilter] = useState<'all' | 'enabled' | 'disabled'>('all');

  // ── Pool Inventory State ──────────────────────────────────────────────────
  const [poolData, setPoolData] = useState<ListPoolKeysResponseDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [mutatingKeyId, setMutatingKeyId] = useState<string | null>(null);
  const [resettingKeyId, setResettingKeyId] = useState<string | null>(null);
  const [deletingKeyId, setDeletingKeyId] = useState<string | null>(null);

  const poolRace = useRaceGuard();
  const poolAbortRef = useRef<AbortController | null>(null);

  // ── Add / Edit / Rotate Modal State ───────────────────────────────────────
  const [modalState, setModalState] = useState<KeyModalState | null>(null);
  /** Dedicated raw secret input state — cleared immediately on submit/close/unmount. */
  const [rawApiKey, setRawApiKey] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [savingModal, setSavingModal] = useState(false);

  // ── Dry-Run Simulator State ───────────────────────────────────────────────
  const [simProviderId, setSimProviderId] = useState<string>('openai');
  const [simStrategy, setSimStrategy] = useState<LlmPoolRoutingStrategy>(
    'sticky_cache_affinity',
  );
  const [simStickyKey, setSimStickyKey] = useState<string>('');
  const [simEstimatedTokens, setSimEstimatedTokens] = useState<number>(
    POOL_KEY_BOUNDS.estimatedTokensDefault,
  );
  const [simDownKeyIds, setSimDownKeyIds] = useState<string[]>([]);
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<unknown>(null);
  const [simResult, setSimResult] = useState<SimulatePoolRouteResponseDto | null>(
    null,
  );

  const simRace = useRaceGuard();
  const simAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      poolAbortRef.current?.abort();
      simAbortRef.current?.abort();
      setRawApiKey('');
    };
  }, []);

  // ── Labels ────────────────────────────────────────────────────────────────

  const accountTierLabel = useCallback(
    (tier: LlmPoolAccountTier): string => {
      switch (tier) {
        case 'enterprise':
          return bi('企业版 (Enterprise)', 'Enterprise');
        case 'pro':
          return bi('专业版 (Pro)', 'Pro');
        case 'free_tier':
          return bi('免费层 (Free)', 'Free Tier');
        default:
          return bi('标准版 (Standard)', 'Standard');
      }
    },
    [bi],
  );

  const circuitStateLabel = useCallback(
    (state: LlmPoolCircuitState): string => {
      switch (state) {
        case 'open':
          return bi('熔断中 (Open)', 'Open (Tripped)');
        case 'half_open':
          return bi('半开探测 (Half-Open)', 'Half-Open');
        default:
          return bi('闭合健康 (Closed)', 'Closed');
      }
    },
    [bi],
  );

  const strategyLabel = useCallback(
    (strategy: LlmPoolRoutingStrategy): string => {
      switch (strategy) {
        case 'sticky_cache_affinity':
          return bi('粘性缓存亲和 (Sticky Cache Affinity)', 'Sticky Cache Affinity');
        case 'least_utilized':
          return bi('最低负载优先 (Least Utilized)', 'Least Utilized');
        case 'priority_failover':
          return bi('优先级容灾 (Priority Failover)', 'Priority Failover');
        case 'weighted_round_robin':
          return bi('加权轮询 (Weighted Round Robin)', 'Weighted Round Robin');
      }
    },
    [bi],
  );

  const strategyDescription = useCallback(
    (strategy: LlmPoolRoutingStrategy): string => {
      switch (strategy) {
        case 'sticky_cache_affinity':
          return bi(
            '按 stickyKey / 会话哈希稳定钉选同一凭据，最大化上游 Prompt Cache 命中率；仅在冷却或超限时无感漂移。',
            'Pins requests by stickyKey / session hash to preserve upstream prompt-cache hits, failing over only on cooldown or quota saturation.',
          );
        case 'least_utilized':
          return bi(
            '实时比较各健康凭据的 RPM/TPM 综合占用率，将请求导向剩余配额最宽裕的 Key。',
            'Routes to the healthy credential with the lowest live composite RPM/TPM utilization score.',
          );
        case 'priority_failover':
          return bi(
            '严格按 priority 数值从小到大顺序路由，仅在主 Key 熔断、禁用或超限时回退下一档。',
            'Routes strictly by lowest priority number first, falling back only when higher-priority keys are tripped, disabled, or saturated.',
          );
        case 'weighted_round_robin':
          return bi(
            '依据各健康凭据的 weight 权重分配流量，兼顾多账号订阅配额均衡消耗。',
            'Distributes requests proportionally across healthy credentials by configured weight.',
          );
      }
    },
    [bi],
  );

  const skipReasonLabel = useCallback(
    (code: LlmPoolSkipReasonCode): string => {
      switch (code) {
        case 'disabled':
          return bi('已手动禁用', 'Disabled');
        case 'circuit_open':
          return bi('熔断器打开（冷却中）', 'Circuit Open (Cooldown)');
        case 'excluded_or_down':
          return bi('模拟下线 / 排除', 'Simulated Down / Excluded');
        case 'rpm_exceeded':
          return bi('RPM 配额已满', 'RPM Limit Exceeded');
        case 'tpm_exceeded':
          return bi('TPM 配额不足', 'TPM Limit Exceeded');
        case 'daily_budget_exceeded':
          return bi('日预算已触顶', 'Daily Budget Exceeded');
      }
    },
    [bi],
  );

  const validationErrorMessage = useCallback(
    (code: PoolKeyDraftValidationErrorCode): string => {
      switch (code) {
        case 'provider_required':
          return bi('请输入或选择 Provider ID', 'Provider ID is required');
        case 'provider_too_long':
          return bi(
            `Provider ID 最长 ${POOL_KEY_BOUNDS.providerIdMaxLen} 个字符`,
            `Provider ID cannot exceed ${POOL_KEY_BOUNDS.providerIdMaxLen} characters`,
          );
        case 'label_required':
          return bi('请输入凭据名称标签', 'Credential label is required');
        case 'label_too_long':
          return bi(
            `凭据名称最长 ${POOL_KEY_BOUNDS.labelMaxLen} 个字符`,
            `Credential label cannot exceed ${POOL_KEY_BOUNDS.labelMaxLen} characters`,
          );
        case 'apikey_required':
          return bi('请输入原始 API Key', 'Raw API key is required');
        case 'apikey_too_short':
          return bi(
            `API Key 长度至少 ${POOL_KEY_BOUNDS.apiKeyMinLen} 个字符`,
            `API key must be at least ${POOL_KEY_BOUNDS.apiKeyMinLen} characters`,
          );
        case 'apikey_too_long':
          return bi(
            `API Key 长度不能超过 ${POOL_KEY_BOUNDS.apiKeyMaxLen} 个字符`,
            `API key cannot exceed ${POOL_KEY_BOUNDS.apiKeyMaxLen} characters`,
          );
        case 'apikey_masked_literal':
          return bi(
            '检测到脱敏占位符（如 sk-***9a2f），请粘贴真实的新 API Key',
            'Masked key placeholder detected (e.g. sk-***9a2f); please paste a real raw API key',
          );
        case 'base_url_invalid':
          return bi(
            'Base URL 覆盖项须为合法的 http(s) 地址且不可内嵌用户名密码',
            'Base URL override must be a valid http(s) URL without embedded credentials',
          );
        case 'weight_out_of_range':
          return bi(
            `权重须为 ${POOL_KEY_BOUNDS.weightMin}..${POOL_KEY_BOUNDS.weightMax} 的整数`,
            `Weight must be an integer between ${POOL_KEY_BOUNDS.weightMin} and ${POOL_KEY_BOUNDS.weightMax}`,
          );
        case 'priority_out_of_range':
          return bi(
            `优先级须为 ${POOL_KEY_BOUNDS.priorityMin}..${POOL_KEY_BOUNDS.priorityMax} 的整数`,
            `Priority must be an integer between ${POOL_KEY_BOUNDS.priorityMin} and ${POOL_KEY_BOUNDS.priorityMax}`,
          );
        case 'rpm_out_of_range':
          return bi(
            `RPM 上限须为 ${POOL_KEY_BOUNDS.rpmLimitMin}..${POOL_KEY_BOUNDS.rpmLimitMax} 的整数`,
            `RPM limit must be an integer between ${POOL_KEY_BOUNDS.rpmLimitMin} and ${POOL_KEY_BOUNDS.rpmLimitMax}`,
          );
        case 'tpm_out_of_range':
          return bi(
            `TPM 上限须为 ${POOL_KEY_BOUNDS.tpmLimitMin}..${POOL_KEY_BOUNDS.tpmLimitMax} 的整数`,
            `TPM limit must be an integer between ${POOL_KEY_BOUNDS.tpmLimitMin} and ${POOL_KEY_BOUNDS.tpmLimitMax}`,
          );
        case 'daily_budget_out_of_range':
          return bi(
            '日预算上限不能为负数或超出允许范围',
            'Daily budget cap must be non-negative and within allowed bounds',
          );
      }
    },
    [bi],
  );

  // ── Data Loader (ADMIN-Guarded) ───────────────────────────────────────────

  const loadKeys = useCallback(async () => {
    if (!effectiveCanManage) return;

    poolAbortRef.current?.abort();
    const controller = new AbortController();
    poolAbortRef.current = controller;
    const seq = poolRace.next();
    setLoading(true);
    setLoadError(null);

    try {
      const res = await listPoolKeys(
        {
          ...(providerFilter !== 'all' ? { providerId: providerFilter } : {}),
          ...(tierFilter !== 'all' ? { accountTier: tierFilter } : {}),
          ...(circuitFilter !== 'all' ? { circuitState: circuitFilter } : {}),
          ...(enabledFilter === 'enabled'
            ? { enabled: true }
            : enabledFilter === 'disabled'
              ? { enabled: false }
              : {}),
        },
        controller.signal,
      );
      if (!poolRace.isLatest(seq) || controller.signal.aborted) return;
      setPoolData(res);
    } catch (err: unknown) {
      if (isCancel(err) || controller.signal.aborted || !poolRace.isLatest(seq)) {
        return;
      }
      setLoadError(err);
    } finally {
      if (poolRace.isLatest(seq) && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [
    circuitFilter,
    effectiveCanManage,
    enabledFilter,
    poolRace,
    providerFilter,
    tierFilter,
  ]);

  useEffect(() => {
    if (!effectiveCanManage) {
      poolAbortRef.current?.abort();
      simAbortRef.current?.abort();
      return;
    }
    void loadKeys();
  }, [effectiveCanManage, loadKeys]);

  // ── Derived Data ──────────────────────────────────────────────────────────

  const providerGroups = useMemo(
    () => groupKeysByProvider(poolData?.items ?? [], poolData?.providers ?? []),
    [poolData?.items, poolData?.providers],
  );

  const knownProviderIds = useMemo(() => {
    const set = new Set<string>(DEFAULT_POOL_PROVIDER_PRESETS);
    for (const p of poolData?.providers ?? []) {
      set.add(p.providerId);
    }
    for (const k of poolData?.items ?? []) {
      set.add(k.providerId);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [poolData?.items, poolData?.providers]);

  const activePoolProviderIds = useMemo(
    () => providerGroups.map((g) => g.providerId),
    [providerGroups],
  );

  // Auto-align simulator provider to the first populated provider when the current one has no keys yet.
  useEffect(() => {
    if (activePoolProviderIds.length === 0) return;
    if (!activePoolProviderIds.includes(simProviderId)) {
      setSimProviderId(activePoolProviderIds[0]);
      setSimDownKeyIds([]);
    }
  }, [activePoolProviderIds, simProviderId]);

  const simProviderKeys = useMemo(
    () => (poolData?.items ?? []).filter((k) => k.providerId === simProviderId),
    [poolData?.items, simProviderId],
  );

  const aggregateRpmPct = useMemo(() => {
    const s = poolData?.summary;
    if (!s || s.totalRpmLimit <= 0) return 0;
    return Math.round((s.totalRpmUsed / s.totalRpmLimit) * 1000) / 10;
  }, [poolData?.summary]);

  const aggregateTpmPct = useMemo(() => {
    const s = poolData?.summary;
    if (!s || s.totalTpmLimit <= 0) return 0;
    return Math.round((s.totalTpmUsed / s.totalTpmLimit) * 1000) / 10;
  }, [poolData?.summary]);

  const orderedSimulationChain = useMemo<SimulatedPoolCandidateDto[]>(() => {
    if (!simResult) return [];
    const seen = new Set<string>();
    const chain: SimulatedPoolCandidateDto[] = [];
    if (simResult.selectedKey) {
      seen.add(simResult.selectedKey.id);
      chain.push(simResult.selectedKey);
    }
    for (const cand of simResult.fallbackOrder) {
      if (!seen.has(cand.id)) {
        seen.add(cand.id);
        chain.push(cand);
      }
    }
    return chain.sort((a, b) => a.rank - b.rank);
  }, [simResult]);

  // ── Modal Open / Close / Submit ───────────────────────────────────────────

  const openCreateModal = useCallback((prefillProviderId?: string) => {
    if (!effectiveCanManage) return;
    setRawApiKey('');
    setModalError(null);
    setModalState({
      mode: 'create',
      providerId: prefillProviderId ?? 'openai',
      label: '',
      accountTier: 'standard',
      baseUrlOverride: '',
      weight: POOL_KEY_BOUNDS.weightDefault,
      priority: POOL_KEY_BOUNDS.priorityDefault,
      rpmLimit: POOL_KEY_BOUNDS.rpmLimitDefault,
      tpmLimit: POOL_KEY_BOUNDS.tpmLimitDefault,
      dailyBudgetUsd: null,
      enabled: true,
    });
  }, [effectiveCanManage]);

  const openEditModal = useCallback((item: LlmPoolKeyViewDto) => {
    if (!effectiveCanManage) return;
    setRawApiKey('');
    setModalError(null);
    setModalState({
      mode: 'edit',
      keyId: item.id,
      existingKeyMask: item.keyMask,
      existingSha256Prefix: item.keySha256Prefix,
      providerId: item.providerId,
      label: item.label,
      accountTier: item.accountTier,
      baseUrlOverride: item.baseUrlOverride ?? '',
      weight: item.weight,
      priority: item.priority,
      rpmLimit: item.rpmLimit,
      tpmLimit: item.tpmLimit,
      dailyBudgetUsd: microUsdToUsd(item.dailyBudgetMicroUsd),
      enabled: item.enabled,
    });
  }, [effectiveCanManage]);

  const openRotateModal = useCallback((item: LlmPoolKeyViewDto) => {
    if (!effectiveCanManage) return;
    setRawApiKey('');
    setModalError(null);
    setModalState({
      mode: 'rotate',
      keyId: item.id,
      existingKeyMask: item.keyMask,
      existingSha256Prefix: item.keySha256Prefix,
      providerId: item.providerId,
      label: item.label,
      accountTier: item.accountTier,
      baseUrlOverride: item.baseUrlOverride ?? '',
      weight: item.weight,
      priority: item.priority,
      rpmLimit: item.rpmLimit,
      tpmLimit: item.tpmLimit,
      dailyBudgetUsd: microUsdToUsd(item.dailyBudgetMicroUsd),
      enabled: item.enabled,
    });
  }, [effectiveCanManage]);

  const closeModal = useCallback(() => {
    setRawApiKey('');
    setModalError(null);
    setModalState(null);
  }, []);

  const handleSaveModal = useCallback(async () => {
    if (!effectiveCanManage || !modalState) return;

    const secretSnapshot = rawApiKey.trim();
    const validationErr = validatePoolKeyDraft({
      mode: modalState.mode,
      providerId: modalState.providerId,
      label: modalState.label,
      apiKey: secretSnapshot,
      accountTier: modalState.accountTier,
      baseUrlOverride: modalState.baseUrlOverride,
      weight: modalState.weight,
      priority: modalState.priority,
      rpmLimit: modalState.rpmLimit,
      tpmLimit: modalState.tpmLimit,
      dailyBudgetUsd: modalState.dailyBudgetUsd,
      enabled: modalState.enabled,
    });
    if (validationErr) {
      setModalError(validationErrorMessage(validationErr));
      return;
    }

    // Security invariant: wipe raw API key from React state immediately upon submission
    // so plaintext never lingers in the password input or DOM after submit.
    setRawApiKey('');
    setModalError(null);
    setSavingModal(true);

    try {
      if (modalState.mode === 'create') {
        const created = await createPoolKey({
          providerId: modalState.providerId.trim(),
          label: modalState.label.trim(),
          apiKey: secretSnapshot,
          accountTier: modalState.accountTier,
          baseUrlOverride: modalState.baseUrlOverride.trim() || null,
          weight: modalState.weight,
          priority: modalState.priority,
          rpmLimit: modalState.rpmLimit,
          tpmLimit: modalState.tpmLimit,
          dailyBudgetMicroUsd:
            modalState.dailyBudgetUsd === null
              ? null
              : usdToMicroUsd(modalState.dailyBudgetUsd),
          enabled: modalState.enabled,
        });
        message.success(
          bi(
            `已添加池化凭据「${created.label}」（${created.keyMask}）`,
            `Added pooled credential "${created.label}" (${created.keyMask})`,
          ),
        );
      } else if (modalState.mode === 'rotate' && modalState.keyId) {
        const rotated = await updatePoolKey(modalState.keyId, {
          apiKey: secretSnapshot,
        });
        message.success(
          bi(
            `已轮换凭据「${rotated.label}」，新指纹 ${rotated.keyMask}`,
            `Rotated credential "${rotated.label}" — new mask ${rotated.keyMask}`,
          ),
        );
      } else if (modalState.mode === 'edit' && modalState.keyId) {
        const updated = await updatePoolKey(modalState.keyId, {
          label: modalState.label.trim(),
          accountTier: modalState.accountTier,
          ...(secretSnapshot ? { apiKey: secretSnapshot } : {}),
          baseUrlOverride: modalState.baseUrlOverride.trim() || null,
          weight: modalState.weight,
          priority: modalState.priority,
          rpmLimit: modalState.rpmLimit,
          tpmLimit: modalState.tpmLimit,
          dailyBudgetMicroUsd:
            modalState.dailyBudgetUsd === null
              ? null
              : usdToMicroUsd(modalState.dailyBudgetUsd),
          enabled: modalState.enabled,
        });
        message.success(
          bi(
            `已更新凭据「${updated.label}」（${updated.keyMask}）`,
            `Updated credential "${updated.label}" (${updated.keyMask})`,
          ),
        );
      }

      setModalState(null);
      await loadKeys();
    } catch (err: unknown) {
      if (isCancel(err)) return;
      showApiError(
        err,
        bi('保存池化凭据失败', 'Failed to save pooled credential'),
      );
    } finally {
      setSavingModal(false);
    }
  }, [
    bi,
    effectiveCanManage,
    loadKeys,
    modalState,
    rawApiKey,
    validationErrorMessage,
  ]);

  // ── Inline Mutations (ADMIN-Guarded) ──────────────────────────────────────

  const handleToggleEnabled = useCallback(
    async (item: LlmPoolKeyViewDto, nextEnabled: boolean) => {
      if (!effectiveCanManage) return;
      setMutatingKeyId(item.id);
      try {
        const updated = await updatePoolKey(item.id, { enabled: nextEnabled });
        message.success(
          nextEnabled
            ? bi(
                `已启用凭据「${updated.label}」`,
                `Enabled credential "${updated.label}"`,
              )
            : bi(
                `已停用凭据「${updated.label}」`,
                `Disabled credential "${updated.label}"`,
              ),
        );
        await loadKeys();
      } catch (err: unknown) {
        if (isCancel(err)) return;
        showApiError(
          err,
          bi('更新凭据启用状态失败', 'Failed to toggle credential status'),
        );
      } finally {
        setMutatingKeyId(null);
      }
    },
    [bi, effectiveCanManage, loadKeys],
  );

  const handleResetCircuit = useCallback(
    async (item: LlmPoolKeyViewDto) => {
      if (!effectiveCanManage) return;
      setResettingKeyId(item.id);
      try {
        const res = await resetPoolKeyCircuit(item.id);
        setPoolData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            items: prev.items.map((k) => (k.id === res.key.id ? res.key : k)),
          };
        });
        message.success(
          bi(
            `已重置「${res.key.label}」熔断器（原状态 ${res.previousCircuitState}，失败计数清零）`,
            `Reset circuit breaker for "${res.key.label}" (was ${res.previousCircuitState})`,
          ),
        );
        await loadKeys();
      } catch (err: unknown) {
        if (isCancel(err)) return;
        showApiError(
          err,
          bi('重置熔断器失败', 'Failed to reset circuit breaker'),
        );
      } finally {
        setResettingKeyId(null);
      }
    },
    [bi, effectiveCanManage, loadKeys],
  );

  const handleDeleteKey = useCallback(
    async (item: LlmPoolKeyViewDto) => {
      if (!effectiveCanManage) return;
      setDeletingKeyId(item.id);
      try {
        const res = await deletePoolKey(item.id);
        setSimDownKeyIds((prev) => prev.filter((id) => id !== res.id));
        message.success(
          bi(
            `已删除凭据 ${res.keyMask}`,
            `Deleted credential ${res.keyMask}`,
          ),
        );
        await loadKeys();
      } catch (err: unknown) {
        if (isCancel(err)) return;
        showApiError(
          err,
          bi('删除池化凭据失败', 'Failed to delete pooled credential'),
        );
      } finally {
        setDeletingKeyId(null);
      }
    },
    [bi, effectiveCanManage, loadKeys],
  );

  // ── Dry-Run Simulator Handler (ADMIN-Guarded) ─────────────────────────────

  const handleJumpToSimulator = useCallback((providerId: string) => {
    setSimProviderId(providerId);
    setSimDownKeyIds([]);
    setSimResult(null);
    setSimError(null);
    setActiveTab('simulator');
  }, []);

  const toggleSimDownKey = useCallback((keyId: string, checked: boolean) => {
    setSimDownKeyIds((prev) => {
      if (checked) {
        return prev.includes(keyId) ? prev : [...prev, keyId];
      }
      return prev.filter((id) => id !== keyId);
    });
  }, []);

  const handleRunSimulation = useCallback(async () => {
    if (!effectiveCanManage) return;
    const providerId = simProviderId.trim();
    if (!providerId) return;

    simAbortRef.current?.abort();
    const controller = new AbortController();
    simAbortRef.current = controller;
    const seq = simRace.next();
    setSimLoading(true);
    setSimError(null);

    try {
      const res = await simulatePoolRoute(
        {
          providerId,
          strategy: simStrategy,
          stickyKey: simStickyKey.trim() || null,
          estimatedTokens: simEstimatedTokens,
          simulatedDownKeyIds: simDownKeyIds,
        },
        controller.signal,
      );
      if (!simRace.isLatest(seq) || controller.signal.aborted) return;
      setSimResult(res);
    } catch (err: unknown) {
      if (isCancel(err) || controller.signal.aborted || !simRace.isLatest(seq)) {
        return;
      }
      setSimError(err);
      showApiError(
        err,
        bi('运行路由与缓存亲和模拟失败', 'Failed to run route simulation'),
      );
    } finally {
      if (simRace.isLatest(seq) && !controller.signal.aborted) {
        setSimLoading(false);
      }
    }
  }, [
    bi,
    effectiveCanManage,
    simDownKeyIds,
    simEstimatedTokens,
    simProviderId,
    simRace,
    simStickyKey,
    simStrategy,
  ]);

  // ── Strict Non-ADMIN Guard View (Zero API Calls) ──────────────────────────

  if (!effectiveCanManage) {
    return (
      <div
        className={`acf-cred-pool-root${compact ? ' acf-cred-pool-root--compact' : ''}`}
        data-testid="credential-pool-admin-guard"
      >
        <div className="acf-cred-pool-guard-card" role="status">
          <div className="acf-cred-pool-guard-header">
            <LockOutlined />
            <span>
              {bi(
                '需要管理员权限管理 LLM 凭据池与配额路由',
                'Administrator Access Required for Credential Pool & Quota Router',
              )}
            </span>
          </div>
          <p className="acf-cred-pool-guard-desc">
            {bi(
              '上游模型供应商 API 密钥池、熔断器重置及粘性缓存亲和路由模拟仅对 ADMIN 角色开放。为保护密钥元数据安全，当前账号不会发起凭据池接口请求。',
              'Upstream LLM provider API key pools, circuit-breaker resets, and sticky-cache route simulation are restricted to ADMIN users. No credential-pool API requests are issued for non-admin sessions.',
            )}
          </p>
        </div>
      </div>
    );
  }

  // ── Render: Inventory Tab ─────────────────────────────────────────────────

  const renderInventoryTab = () => {
    const summary = poolData?.summary;

    return (
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        {/* Global KPI Cards */}
        <div className="acf-cred-pool-kpi-grid" data-testid="pool-kpi-grid">
          <div className="acf-cred-pool-kpi-card">
            <span className="acf-cred-pool-kpi-label">
              <KeyOutlined />
              {bi('供应商与凭据总数', 'Providers & Pooled Keys')}
            </span>
            <span className="acf-cred-pool-kpi-value">
              {summary ? `${summary.totalProviders} / ${summary.totalKeys}` : '0 / 0'}
            </span>
            <span className="acf-cred-pool-kpi-sub">
              {bi(
                `健康 ${summary?.healthyKeys ?? 0} · 停用 ${summary?.disabledKeys ?? 0}`,
                `Healthy ${summary?.healthyKeys ?? 0} · Disabled ${summary?.disabledKeys ?? 0}`,
              )}
            </span>
          </div>

          <div className="acf-cred-pool-kpi-card">
            <span className="acf-cred-pool-kpi-label">
              <SafetyCertificateOutlined />
              {bi('熔断与冷却状态', 'Circuit Breaker Health')}
            </span>
            <span
              className={`acf-cred-pool-kpi-value${
                (summary?.openCircuitKeys ?? 0) > 0
                  ? ' acf-cred-pool-kpi-value--danger'
                  : (summary?.halfOpenKeys ?? 0) > 0
                    ? ' acf-cred-pool-kpi-value--warning'
                    : ' acf-cred-pool-kpi-value--success'
              }`}
            >
              {summary
                ? `${summary.healthyKeys} / ${summary.enabledKeys}`
                : '0 / 0'}
            </span>
            <span className="acf-cred-pool-kpi-sub">
              {bi(
                `熔断 ${summary?.openCircuitKeys ?? 0} · 半开 ${summary?.halfOpenKeys ?? 0}`,
                `Open ${summary?.openCircuitKeys ?? 0} · Half-Open ${summary?.halfOpenKeys ?? 0}`,
              )}
            </span>
          </div>

          <div className="acf-cred-pool-kpi-card">
            <span className="acf-cred-pool-kpi-label">
              <ThunderboltOutlined />
              {bi('全局实时 RPM 占用', 'Live Aggregate RPM')}
            </span>
            <UtilizationMeter
              label="RPM"
              usedText={`${formatCompactCount(summary?.totalRpmUsed ?? 0)} / ${formatCompactCount(summary?.totalRpmLimit ?? 0)}`}
              pct={aggregateRpmPct}
              ariaLabel={bi('全局 RPM 占用率', 'Global RPM utilization')}
              fillTestId="pool-global-rpm-fill"
            />
          </div>

          <div className="acf-cred-pool-kpi-card">
            <span className="acf-cred-pool-kpi-label">
              <ThunderboltOutlined />
              {bi('全局实时 TPM 占用', 'Live Aggregate TPM')}
            </span>
            <UtilizationMeter
              label="TPM"
              usedText={`${formatCompactCount(summary?.totalTpmUsed ?? 0)} / ${formatCompactCount(summary?.totalTpmLimit ?? 0)}`}
              pct={aggregateTpmPct}
              ariaLabel={bi('全局 TPM 占用率', 'Global TPM utilization')}
              fillTestId="pool-global-tpm-fill"
            />
          </div>
        </div>

        {/* Filter & Action Toolbar */}
        <div className="acf-cred-pool-toolbar">
          <div className="acf-cred-pool-toolbar-group">
            <Select
              aria-label={bi('按供应商筛选', 'Filter by provider')}
              value={providerFilter}
              onChange={setProviderFilter}
              style={{ minWidth: 150 }}
              options={[
                { value: 'all', label: bi('全部供应商', 'All Providers') },
                ...knownProviderIds.map((id) => ({
                  value: id,
                  label: formatProviderDisplayName(id),
                })),
              ]}
            />
            <Select
              aria-label={bi('按账号等级筛选', 'Filter by account tier')}
              value={tierFilter}
              onChange={setTierFilter}
              style={{ minWidth: 150 }}
              options={[
                { value: 'all', label: bi('全部等级', 'All Tiers') },
                ...LLM_POOL_ACCOUNT_TIERS.map((tier) => ({
                  value: tier,
                  label: accountTierLabel(tier),
                })),
              ]}
            />
            <Select
              aria-label={bi('按熔断状态筛选', 'Filter by circuit state')}
              value={circuitFilter}
              onChange={setCircuitFilter}
              style={{ minWidth: 155 }}
              options={[
                { value: 'all', label: bi('全部熔断态', 'All Circuits') },
                ...LLM_POOL_CIRCUIT_STATES.map((st) => ({
                  value: st,
                  label: circuitStateLabel(st),
                })),
              ]}
            />
            <Select
              aria-label={bi('按启停状态筛选', 'Filter by enabled status')}
              value={enabledFilter}
              onChange={setEnabledFilter}
              style={{ minWidth: 120 }}
              options={[
                { value: 'all', label: bi('全部状态', 'All States') },
                { value: 'enabled', label: bi('已启用', 'Enabled') },
                { value: 'disabled', label: bi('已停用', 'Disabled') },
              ]}
            />
          </div>

          <div className="acf-cred-pool-toolbar-group">
            {poolData?.generatedAt ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi('快照时间 ', 'Snapshot ')}
                {formatDateTime(poolData.generatedAt)}
              </Text>
            ) : null}
            <Button
              icon={<ReloadOutlined />}
              onClick={() => void loadKeys()}
              loading={loading}
              data-testid="pool-refresh-btn"
            >
              {bi('刷新', 'Refresh')}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() =>
                openCreateModal(
                  providerFilter !== 'all' ? providerFilter : undefined,
                )
              }
              data-testid="pool-add-key-btn"
            >
              {bi('添加池化 Key', 'Add Pooled Key')}
            </Button>
          </div>
        </div>

        {/* Error / Loading / Empty / Grouped Provider Cards */}
        {loadError ? (
          <StateError
            error={loadError}
            title={bi('凭据池加载失败', 'Failed to Load Credential Pool')}
            onRetry={() => void loadKeys()}
          />
        ) : loading && !poolData ? (
          <Skeleton active paragraph={{ rows: 6 }} />
        ) : providerGroups.length === 0 ? (
          <Empty
            description={bi(
              '当前筛选条件下暂无池化 API Key，点击「添加池化 Key」接入多账号配额池',
              'No pooled API keys match the current filters. Click "Add Pooled Key" to enroll provider credentials.',
            )}
          >
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => openCreateModal()}
            >
              {bi('立即添加 Key', 'Add First Key')}
            </Button>
          </Empty>
        ) : (
          <div className="acf-cred-pool-provider-list">
            {providerGroups.map((group) => {
              const { summary: ps, keys } = group;
              const cooledDownCount = ps.openCircuitKeys + ps.halfOpenKeys;
              const providerBudgetPct =
                ps.totalDailyBudgetMicroUsd !== null &&
                ps.totalDailyBudgetMicroUsd > 0
                  ? Math.round(
                      (ps.totalDailySpentMicroUsd / ps.totalDailyBudgetMicroUsd) *
                        1000,
                    ) / 10
                  : null;

              return (
                <section
                  key={group.providerId}
                  className="acf-cred-pool-provider-card"
                  data-testid={`provider-pool-card-${group.providerId}`}
                >
                  <header className="acf-cred-pool-provider-header">
                    <div className="acf-cred-pool-provider-title-row">
                      <span className="acf-cred-pool-provider-name">
                        {formatProviderDisplayName(group.providerId)}
                      </span>
                      <span className="acf-cred-pool-provider-id-chip">
                        {group.providerId}
                      </span>
                      <span className="acf-cred-pool-status-pill acf-cred-pool-status-pill--healthy">
                        <CheckCircleOutlined />
                        {bi(`活跃 ${ps.healthyKeys}`, `Active ${ps.healthyKeys}`)}
                      </span>
                      <span
                        className={`acf-cred-pool-status-pill${
                          ps.openCircuitKeys > 0
                            ? ' acf-cred-pool-status-pill--open'
                            : ps.halfOpenKeys > 0
                              ? ' acf-cred-pool-status-pill--cooldown'
                              : ''
                        }`}
                      >
                        <WarningOutlined />
                        {bi(
                          `冷却/熔断 ${cooledDownCount}`,
                          `Cooled-Down ${cooledDownCount}`,
                        )}
                      </span>
                      <span className="acf-cred-pool-status-pill">
                        <PauseCircleOutlined />
                        {bi(`停用 ${ps.disabledKeys}`, `Disabled ${ps.disabledKeys}`)}
                      </span>
                    </div>

                    <div className="acf-cred-pool-toolbar-group">
                      <Button
                        size="small"
                        icon={<ExperimentOutlined />}
                        onClick={() => handleJumpToSimulator(group.providerId)}
                        data-testid={`provider-simulate-btn-${group.providerId}`}
                      >
                        {bi('路由模拟', 'Simulate Route')}
                      </Button>
                      <Button
                        size="small"
                        icon={<PlusOutlined />}
                        onClick={() => openCreateModal(group.providerId)}
                        data-testid={`provider-add-btn-${group.providerId}`}
                      >
                        {bi('新增 Key', 'Add Key')}
                      </Button>
                    </div>
                  </header>

                  {/* Provider Aggregate Live Meters */}
                  <div className="acf-cred-pool-provider-meters">
                    <UtilizationMeter
                      label={bi('池 RPM', 'Pool RPM')}
                      usedText={`${formatCompactCount(ps.totalRpmUsed)} / ${formatCompactCount(ps.totalRpmLimit)}`}
                      pct={ps.rpmUtilizationPct}
                      ariaLabel={`${group.providerId} RPM utilization`}
                      fillTestId={`provider-rpm-fill-${group.providerId}`}
                    />
                    <UtilizationMeter
                      label={bi('池 TPM', 'Pool TPM')}
                      usedText={`${formatCompactCount(ps.totalTpmUsed)} / ${formatCompactCount(ps.totalTpmLimit)}`}
                      pct={ps.tpmUtilizationPct}
                      ariaLabel={`${group.providerId} TPM utilization`}
                      fillTestId={`provider-tpm-fill-${group.providerId}`}
                    />
                    {providerBudgetPct !== null &&
                    ps.totalDailyBudgetMicroUsd !== null ? (
                      <UtilizationMeter
                        label={bi('池日预算', 'Pool Daily Budget')}
                        usedText={`${formatMicroUsd(ps.totalDailySpentMicroUsd)} / ${formatMicroUsd(ps.totalDailyBudgetMicroUsd)}`}
                        pct={providerBudgetPct}
                        ariaLabel={`${group.providerId} daily budget utilization`}
                        fillTestId={`provider-budget-fill-${group.providerId}`}
                      />
                    ) : (
                      <div className="acf-cred-pool-meter">
                        <div className="acf-cred-pool-meter-head">
                          <span>{bi('今日累计消耗', 'Today Spend')}</span>
                          <span className="acf-cred-pool-meter-pct">
                            {formatMicroUsd(ps.totalDailySpentMicroUsd)}
                          </span>
                        </div>
                        <span className="acf-cred-pool-kpi-sub">
                          {bi('未设置池级日预算上限', 'No daily budget cap set')}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Masked Key Inventory Rows */}
                  <div className="acf-cred-pool-key-list">
                    {keys.map((item) => {
                      const remainingMs = computeRemainingCooldownMs(
                        item.cooldownUntil,
                      );
                      const canResetCircuit =
                        item.effectiveCircuitState !== 'closed' ||
                        item.circuitState !== 'closed' ||
                        item.inCooldown ||
                        item.consecutiveFailures > 0;

                      return (
                        <div
                          key={item.id}
                          className={`acf-cred-pool-key-row${
                            !item.enabled ? ' acf-cred-pool-key-row--disabled' : ''
                          }`}
                          data-testid={`pool-key-row-${item.id}`}
                        >
                          {/* Identity & Masked Fingerprint */}
                          <div className="acf-cred-pool-key-identity">
                            <div className="acf-cred-pool-key-label-row">
                              <span className="acf-cred-pool-key-label">
                                {item.label}
                              </span>
                              <Tag color={accountTierTagColor(item.accountTier)}>
                                {accountTierLabel(item.accountTier)}
                              </Tag>
                              {!item.enabled ? (
                                <Tag color="default">
                                  {bi('已停用', 'Disabled')}
                                </Tag>
                              ) : null}
                            </div>

                            <div className="acf-cred-pool-key-mask-row">
                              <Tooltip
                                title={bi(
                                  '原始密钥仅在服务端加密存储，永不回显明文',
                                  'Raw API key is encrypted at rest and never echoed back',
                                )}
                              >
                                <span
                                  className="acf-cred-pool-key-mask-chip"
                                  data-testid={`pool-key-mask-${item.id}`}
                                >
                                  <LockOutlined />
                                  {item.keyMask}
                                </span>
                              </Tooltip>
                              <span
                                className="acf-cred-pool-key-sha"
                                data-testid={`pool-key-sha-${item.id}`}
                              >
                                sha256:{item.keySha256Prefix}
                              </span>
                            </div>

                            <div className="acf-cred-pool-key-meta-line">
                              <span className="acf-cred-pool-mono">
                                {bi(
                                  `权重 ${item.weight} · 优先级 P${item.priority}`,
                                  `Weight ${item.weight} · Priority P${item.priority}`,
                                )}
                              </span>
                              {item.baseUrlOverride ? (
                                <Tooltip title={item.baseUrlOverride}>
                                  <Tag>{bi('自定义端点', 'Custom Base URL')}</Tag>
                                </Tooltip>
                              ) : null}
                              {item.lastUsedAt ? (
                                <Tooltip title={formatDateTime(item.lastUsedAt)}>
                                  <span>
                                    {bi('最近使用 ', 'Last used ')}
                                    {formatRelativeTime(item.lastUsedAt)}
                                  </span>
                                </Tooltip>
                              ) : (
                                <span>{bi('尚未使用', 'Never used')}</span>
                              )}
                            </div>
                          </div>

                          {/* Live RPM / TPM / Daily Budget Meters */}
                          <div className="acf-cred-pool-key-meters">
                            <UtilizationMeter
                              label="RPM"
                              usedText={`${formatCompactCount(item.rpmUsed)}/${formatCompactCount(item.rpmLimit)}`}
                              pct={item.rpmUtilizationPct}
                              ariaLabel={`${item.label} RPM utilization`}
                              fillTestId={`pool-key-rpm-fill-${item.id}`}
                            />
                            <UtilizationMeter
                              label="TPM"
                              usedText={`${formatCompactCount(item.tpmUsed)}/${formatCompactCount(item.tpmLimit)}`}
                              pct={item.tpmUtilizationPct}
                              ariaLabel={`${item.label} TPM utilization`}
                              fillTestId={`pool-key-tpm-fill-${item.id}`}
                            />
                            {item.dailyBudgetMicroUsd !== null &&
                            item.dailyBudgetUtilizationPct !== null ? (
                              <UtilizationMeter
                                label={bi('日预算', 'Daily')}
                                usedText={`${formatMicroUsd(item.dailySpentMicroUsd)}/${formatMicroUsd(item.dailyBudgetMicroUsd)}`}
                                pct={item.dailyBudgetUtilizationPct}
                                ariaLabel={`${item.label} daily budget utilization`}
                                fillTestId={`pool-key-budget-fill-${item.id}`}
                              />
                            ) : null}
                          </div>

                          {/* Circuit Breaker State & 1-Click Reset */}
                          <div className="acf-cred-pool-key-circuit">
                            <Space size={6} wrap>
                              <Tag
                                color={circuitTagColor(item.effectiveCircuitState)}
                                data-testid={`pool-key-circuit-${item.id}`}
                              >
                                {circuitStateLabel(item.effectiveCircuitState)}
                              </Tag>
                              {item.consecutiveFailures > 0 ? (
                                <Tag color="volcano">
                                  {bi(
                                    `连续失败 ${item.consecutiveFailures}`,
                                    `${item.consecutiveFailures} fails`,
                                  )}
                                </Tag>
                              ) : null}
                            </Space>

                            {item.cooldownUntil ? (
                              <span className="acf-cred-pool-key-circuit-meta">
                                {remainingMs !== null
                                  ? bi(
                                      `冷却剩余 ${formatDuration(remainingMs)}`,
                                      `Cooldown ${formatDuration(remainingMs)} left`,
                                    )
                                  : bi(
                                      `冷却至 ${formatDateTime(item.cooldownUntil)}`,
                                      `Cooldown until ${formatDateTime(item.cooldownUntil)}`,
                                    )}
                              </span>
                            ) : null}

                            {item.lastErrorCode ? (
                              <span className="acf-cred-pool-key-circuit-meta acf-cred-pool-mono">
                                {bi('末次错误 ', 'Last err ')}
                                {item.lastErrorCode}
                              </span>
                            ) : null}

                            {canResetCircuit ? (
                              <Button
                                size="small"
                                danger={item.effectiveCircuitState === 'open'}
                                icon={<SyncOutlined />}
                                loading={resettingKeyId === item.id}
                                onClick={() => void handleResetCircuit(item)}
                                data-testid={`pool-reset-circuit-${item.id}`}
                              >
                                {bi('一键重置熔断', 'Reset Circuit')}
                              </Button>
                            ) : null}
                          </div>

                          {/* Row Actions */}
                          <div className="acf-cred-pool-key-actions">
                            <Tooltip
                              title={
                                item.enabled
                                  ? bi('停用该凭据', 'Disable credential')
                                  : bi('启用该凭据', 'Enable credential')
                              }
                            >
                              <Switch
                                size="small"
                                checked={item.enabled}
                                loading={mutatingKeyId === item.id}
                                aria-label={bi(
                                  `切换 ${item.label} 启用状态`,
                                  `Toggle ${item.label} enabled`,
                                )}
                                onChange={(checked) =>
                                  void handleToggleEnabled(item, checked)
                                }
                                data-testid={`pool-toggle-enabled-${item.id}`}
                              />
                            </Tooltip>

                            <Button
                              size="small"
                              icon={<KeyOutlined />}
                              onClick={() => openRotateModal(item)}
                              data-testid={`pool-rotate-key-${item.id}`}
                            >
                              {bi('轮换', 'Rotate')}
                            </Button>

                            <Button
                              size="small"
                              icon={<EditOutlined />}
                              onClick={() => openEditModal(item)}
                              data-testid={`pool-edit-key-${item.id}`}
                            >
                              {bi('编辑', 'Edit')}
                            </Button>

                            <Popconfirm
                              title={bi(
                                `确认删除凭据「${item.label}」(${item.keyMask})？`,
                                `Delete credential "${item.label}" (${item.keyMask})?`,
                              )}
                              description={bi(
                                '删除后不可恢复，正在使用该凭据的粘性会话将自动漂移至同供应商其他健康 Key。',
                                'This action cannot be undone. Sticky sessions pinned to this key will fail over to remaining healthy keys.',
                              )}
                              okText={bi('确认删除', 'Delete')}
                              cancelText={bi('取消', 'Cancel')}
                              okButtonProps={{ danger: true }}
                              onConfirm={() => void handleDeleteKey(item)}
                            >
                              <Button
                                size="small"
                                danger
                                icon={<DeleteOutlined />}
                                loading={deletingKeyId === item.id}
                                data-testid={`pool-delete-key-${item.id}`}
                              >
                                {bi('删除', 'Delete')}
                              </Button>
                            </Popconfirm>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </Space>
    );
  };

  // ── Render: Dry-Run Routing & Cache-Affinity Simulator Tab ────────────────

  const renderSimulatorTab = () => {
    const affinityPill = (() => {
      if (!simResult) return null;
      if (!simResult.stickyKeyHash) {
        return (
          <span
            className="acf-cred-pool-status-pill"
            data-testid="pool-sim-affinity-pill"
          >
            {bi('未指定粘性键 (非亲和模式)', 'No Sticky Key (Stateless)')}
          </span>
        );
      }
      if (simResult.cacheAffinityPreserved) {
        return (
          <span
            className="acf-cred-pool-status-pill acf-cred-pool-status-pill--healthy"
            data-testid="pool-sim-affinity-pill"
          >
            <CheckCircleOutlined />
            {bi(
              'Prompt Cache 亲和性已保留',
              'Cache Affinity Preserved',
            )}
          </span>
        );
      }
      return (
        <span
          className="acf-cred-pool-status-pill acf-cred-pool-status-pill--cooldown"
          data-testid="pool-sim-affinity-pill"
        >
          <WarningOutlined />
          {bi(
            '缓存亲和发生漂移 / 重新分配',
            'Cache Affinity Drifted / Reassigned',
          )}
        </span>
      );
    })();

    return (
      <div className="acf-cred-pool-sim-layout">
        {/* Simulator Controls */}
        <div className="acf-cred-pool-sim-card">
          <div className="acf-cred-pool-sim-section-title">
            <span>
              <ExperimentOutlined />{' '}
              {bi('只读路由演练参数 (Dry-Run)', 'Dry-Run Routing Scenario')}
            </span>
            <Tag color="blue">{bi('零副作用', 'Read-Only')}</Tag>
          </div>

          <div className="acf-cred-pool-field">
            <label
              className="acf-cred-pool-field-label"
              htmlFor="pool-sim-provider"
            >
              {bi('目标供应商 (providerId)', 'Target Provider (providerId)')}
            </label>
            <Select
              id="pool-sim-provider"
              value={simProviderId}
              onChange={(val) => {
                setSimProviderId(val);
                setSimDownKeyIds([]);
                setSimResult(null);
              }}
              options={knownProviderIds.map((id) => ({
                value: id,
                label: `${formatProviderDisplayName(id)} (${id})`,
              }))}
              data-testid="pool-sim-provider-select"
            />
          </div>

          <div className="acf-cred-pool-field">
            <label
              className="acf-cred-pool-field-label"
              htmlFor="pool-sim-strategy"
            >
              {bi('路由策略 (strategy)', 'Routing Strategy')}
            </label>
            <Select
              id="pool-sim-strategy"
              value={simStrategy}
              onChange={(val) => setSimStrategy(val)}
              options={LLM_POOL_ROUTING_STRATEGIES.map((st) => ({
                value: st,
                label: strategyLabel(st),
              }))}
              data-testid="pool-sim-strategy-select"
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {strategyDescription(simStrategy)}
            </Text>
          </div>

          <div className="acf-cred-pool-field">
            <div className="acf-cred-pool-sim-section-title">
              <label
                className="acf-cred-pool-field-label"
                htmlFor="pool-sim-sticky-key"
              >
                {bi(
                  '粘性缓存键 (stickyKey / sessionId，可选)',
                  'Sticky Cache Key (sessionId, optional)',
                )}
              </label>
              <Button
                type="link"
                size="small"
                style={{ padding: 0, height: 'auto' }}
                onClick={() => setSimStickyKey('sess-cache-affinity-01')}
              >
                {bi('填入示例会话', 'Fill Sample')}
              </Button>
            </div>
            <Input
              id="pool-sim-sticky-key"
              value={simStickyKey}
              maxLength={POOL_KEY_BOUNDS.stickyKeyMaxLen}
              allowClear
              placeholder={bi(
                '例如 sess-9f8e7d6c（用于检验 Prompt Cache 一致性哈希钉选）',
                'e.g. sess-9f8e7d6c (tests consistent-hash prompt-cache pinning)',
              )}
              onChange={(e) => setSimStickyKey(e.target.value)}
              data-testid="pool-sim-sticky-input"
            />
          </div>

          <div className="acf-cred-pool-field">
            <label
              className="acf-cred-pool-field-label"
              htmlFor="pool-sim-tokens"
            >
              {bi('预估请求 Tokens (estimatedTokens)', 'Estimated Tokens')}
            </label>
            <InputNumber
              id="pool-sim-tokens"
              min={POOL_KEY_BOUNDS.estimatedTokensMin}
              max={POOL_KEY_BOUNDS.estimatedTokensMax}
              step={1000}
              value={simEstimatedTokens}
              onChange={(val) =>
                setSimEstimatedTokens(
                  typeof val === 'number' && Number.isFinite(val) ? val : 0,
                )
              }
              style={{ width: '100%' }}
              data-testid="pool-sim-tokens-input"
            />
          </div>

          <div className="acf-cred-pool-field">
            <div className="acf-cred-pool-sim-section-title">
              <span className="acf-cred-pool-field-label">
                {bi(
                  `模拟故障 / 下线 Key (${simDownKeyIds.length}/${simProviderKeys.length})`,
                  `Simulated Down Keys (${simDownKeyIds.length}/${simProviderKeys.length})`,
                )}
              </span>
              {simDownKeyIds.length > 0 ? (
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0, height: 'auto' }}
                  onClick={() => setSimDownKeyIds([])}
                >
                  {bi('清空故障注入', 'Clear Outages')}
                </Button>
              ) : null}
            </div>

            {simProviderKeys.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi(
                  '该供应商当前未发现已加载的池化 Key，仍可直接运行演练验证耗尽告警。',
                  'No loaded keys under this provider yet; you can still run the simulation to inspect exhaustion behavior.',
                )}
              </Text>
            ) : (
              <div
                className="acf-cred-pool-down-list"
                data-testid="pool-sim-down-list"
              >
                {simProviderKeys.map((k) => {
                  const checked = simDownKeyIds.includes(k.id);
                  return (
                    <div key={k.id} className="acf-cred-pool-down-item">
                      <Checkbox
                        checked={checked}
                        onChange={(e) => toggleSimDownKey(k.id, e.target.checked)}
                        data-testid={`pool-sim-down-checkbox-${k.id}`}
                      >
                        <Space size={6} wrap>
                          <span>{k.label}</span>
                          <span className="acf-cred-pool-mono">{k.keyMask}</span>
                        </Space>
                      </Checkbox>
                      <Space size={4}>
                        <Tag color={accountTierTagColor(k.accountTier)}>
                          {k.accountTier}
                        </Tag>
                        <Tag color={circuitTagColor(k.effectiveCircuitState)}>
                          {k.effectiveCircuitState}
                        </Tag>
                      </Space>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <Button
            type="primary"
            icon={<ThunderboltOutlined />}
            loading={simLoading}
            onClick={() => void handleRunSimulation()}
            data-testid="pool-simulate-run-btn"
          >
            {bi('执行路由与亲和模拟', 'Run Route Simulation')}
          </Button>
        </div>

        {/* Simulation Decision Output */}
        <div className="acf-cred-pool-sim-card" data-testid="pool-simulate-result">
          <div className="acf-cred-pool-sim-section-title">
            <span>{bi('路由决策与容灾链结果', 'Routing Decision & Fallback Chain')}</span>
            {simResult?.evaluatedAt ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {formatDateTime(simResult.evaluatedAt)}
              </Text>
            ) : null}
          </div>

          {simError ? (
            <StateError
              error={simError}
              title={bi('模拟请求失败', 'Route Simulation Failed')}
              onRetry={() => void handleRunSimulation()}
            />
          ) : simLoading ? (
            <Skeleton active paragraph={{ rows: 5 }} />
          ) : !simResult ? (
            <Empty
              description={bi(
                '选择目标供应商、策略及可选粘性会话键后，点击「执行路由与亲和模拟」查看实时选路与跳过原因。',
                'Select a provider, routing strategy, and optional sticky session key, then click "Run Route Simulation" to inspect candidate selection and bypass reasons.',
              )}
            />
          ) : (
            <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
              {/* Hero Outcome + Chosen Key Badge + Affinity Pill */}
              <div
                className={`acf-cred-pool-sim-hero${
                  simResult.exhausted ? ' acf-cred-pool-sim-hero--exhausted' : ''
                }`}
              >
                <div className="acf-cred-pool-sim-hero-top">
                  {simResult.exhausted || !simResult.selectedKey ? (
                    <Space size={8}>
                      <CloseCircleOutlined
                        style={{ color: 'var(--acf-color-danger)' }}
                      />
                      <span
                        className="acf-cred-pool-sim-chosen-name"
                        data-testid="pool-sim-chosen-key"
                      >
                        {bi(
                          '无可用健康凭据（池已耗尽 / 503）',
                          'No Eligible Credential (Pool Exhausted)',
                        )}
                      </span>
                    </Space>
                  ) : (
                    <Space size={8} wrap>
                      <Tag color="success">
                        {bi('命中主选 #1', 'Chosen #1')}
                      </Tag>
                      <span
                        className="acf-cred-pool-sim-chosen-name"
                        data-testid="pool-sim-chosen-key"
                      >
                        {simResult.selectedKey.label}
                      </span>
                      <span className="acf-cred-pool-key-mask-chip">
                        {simResult.selectedKey.keyMask}
                      </span>
                      <Tag
                        color={accountTierTagColor(
                          simResult.selectedKey.accountTier,
                        )}
                      >
                        {accountTierLabel(simResult.selectedKey.accountTier)}
                      </Tag>
                    </Space>
                  )}

                  {affinityPill}
                </div>

                <p className="acf-cred-pool-sim-summary">
                  {simResult.decisionSummary}
                </p>

                <Space size={12} wrap style={{ fontSize: 12 }}>
                  <span className="acf-cred-pool-mono">
                    {bi('策略 ', 'Strategy ')}
                    {strategyLabel(simResult.strategy)}
                  </span>
                  <span className="acf-cred-pool-mono">
                    {bi('预估 ', 'Est. ')}
                    {formatCompactCount(simResult.estimatedTokens)} tokens
                  </span>
                  {simResult.stickyKeyHash ? (
                    <span className="acf-cred-pool-mono">
                      stickyHash:{simResult.stickyKeyHash.slice(0, 12)}
                    </span>
                  ) : null}
                  {simResult.selectedKey ? (
                    <span className="acf-cred-pool-mono">
                      {bi('负载评分 ', 'Util Score ')}
                      {(simResult.selectedKey.utilizationScore * 100).toFixed(1)}%
                    </span>
                  ) : null}
                </Space>
              </div>

              {/* Ordered Fallback Chain */}
              <div className="acf-cred-pool-field">
                <span className="acf-cred-pool-sim-section-title">
                  {bi(
                    `有序候选 / 回退链路 (${orderedSimulationChain.length})`,
                    `Ordered Candidate & Fallback Chain (${orderedSimulationChain.length})`,
                  )}
                </span>

                {orderedSimulationChain.length === 0 ? (
                  <Alert
                    type="error"
                    showIcon
                    title={bi(
                      '所有候选凭据均被跳过，建议重置健康 Key 熔断器或扩容配额',
                      'All candidate keys were bypassed. Consider resetting tripped circuits or adding capacity.',
                    )}
                  />
                ) : (
                  <div
                    className="acf-cred-pool-chain-list"
                    data-testid="pool-sim-fallback-chain"
                  >
                    {orderedSimulationChain.map((cand) => {
                      const isPrimary = cand.rank === 1;
                      const isAffinityPreferred =
                        simResult.affinityPreferredKeyId === cand.id;
                      return (
                        <div
                          key={cand.id}
                          className={`acf-cred-pool-chain-step${
                            isPrimary ? ' acf-cred-pool-chain-step--primary' : ''
                          }`}
                          data-testid={`pool-sim-chain-item-${cand.id}`}
                        >
                          <Space size={8} wrap>
                            <span
                              className={`acf-cred-pool-chain-rank${
                                isPrimary ? '' : ' acf-cred-pool-chain-rank--fallback'
                              }`}
                            >
                              #{cand.rank}
                            </span>
                            <strong>{cand.label}</strong>
                            <span className="acf-cred-pool-key-mask-chip">
                              {cand.keyMask}
                            </span>
                            <Tag color={accountTierTagColor(cand.accountTier)}>
                              {cand.accountTier}
                            </Tag>
                            {isAffinityPreferred ? (
                              <Tag color="geekblue">
                                {bi('亲和首选', 'Affinity Home')}
                              </Tag>
                            ) : null}
                          </Space>

                          <Space size={10} wrap style={{ fontSize: 12 }}>
                            <span className="acf-cred-pool-mono">
                              W:{cand.weight} / P{cand.priority}
                            </span>
                            <span className="acf-cred-pool-mono">
                              RPM {cand.rpmUsed}/{cand.rpmLimit}
                            </span>
                            <span className="acf-cred-pool-mono">
                              TPM {formatCompactCount(cand.tpmUsed)}/
                              {formatCompactCount(cand.tpmLimit)}
                            </span>
                            <Text type="secondary" style={{ fontSize: 12 }}>
                              {cand.selectionReason}
                            </Text>
                          </Space>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Skipped / Bypassed Keys Breakdown */}
              <div className="acf-cred-pool-field">
                <span className="acf-cred-pool-sim-section-title">
                  {bi(
                    `被跳过 / 旁路凭据及原因 (${simResult.skippedKeys.length})`,
                    `Bypassed / Skipped Keys & Reasons (${simResult.skippedKeys.length})`,
                  )}
                </span>

                {simResult.skippedKeys.length === 0 ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {bi(
                      '本次演练无跳过凭据，供应商池内所有 Key 均参与候选排序。',
                      'No credentials were bypassed; all keys under this provider are eligible.',
                    )}
                  </Text>
                ) : (
                  <div
                    className="acf-cred-pool-chain-list"
                    data-testid="pool-sim-skipped-list"
                  >
                    {simResult.skippedKeys.map((skipped) => (
                      <div
                        key={skipped.id}
                        className="acf-cred-pool-skipped-item"
                        data-testid={`pool-sim-skipped-item-${skipped.id}`}
                      >
                        <div className="acf-cred-pool-skipped-top">
                          <Space size={8} wrap>
                            <strong>{skipped.label}</strong>
                            <span className="acf-cred-pool-key-mask-chip">
                              {skipped.keyMask}
                            </span>
                            <Tag color={accountTierTagColor(skipped.accountTier)}>
                              {skipped.accountTier}
                            </Tag>
                          </Space>
                          <Tag color={skipReasonTagColor(skipped.reasonCode)}>
                            {skipReasonLabel(skipped.reasonCode)}
                          </Tag>
                        </div>
                        <span className="acf-cred-pool-skipped-detail">
                          {skipped.reasonDetail}
                          {skipped.cooldownUntil
                            ? ` · ${bi('冷却至 ', 'Cooldown until ')}${formatDateTime(skipped.cooldownUntil)}`
                            : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Space>
          )}
        </div>
      </div>
    );
  };

  // ── Render: Add / Edit / Rotate Modal ─────────────────────────────────────

  const modalTitle = modalState
    ? modalState.mode === 'create'
      ? bi('添加池化 API Key', 'Add Pooled API Key')
      : modalState.mode === 'rotate'
        ? bi('轮换池化 API Key', 'Rotate Pooled API Key')
        : bi('编辑池化凭据与配额', 'Edit Pooled Credential & Quotas')
    : '';

  return (
    <div
      className={`acf-cred-pool-root${compact ? ' acf-cred-pool-root--compact' : ''}`}
      data-testid="credential-pool-panel"
    >
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as PoolSectionKey)}
        items={[
          {
            key: 'inventory',
            label: (
              <Space size={6}>
                <KeyOutlined />
                <span>
                  {bi(
                    '供应商凭据池与实时配额',
                    'Provider Pools & Key Inventory',
                  )}
                </span>
                {poolData ? (
                  <Tag>{poolData.summary.totalKeys}</Tag>
                ) : null}
              </Space>
            ),
            children: renderInventoryTab(),
          },
          {
            key: 'simulator',
            label: (
              <Space size={6}>
                <ExperimentOutlined />
                <span>
                  {bi(
                    '路由与缓存亲和模拟 (Dry-Run)',
                    'Route & Cache-Affinity Simulator',
                  )}
                </span>
              </Space>
            ),
            children: renderSimulatorTab(),
          },
        ]}
      />

      {/* Add / Edit / Rotate Key Modal */}
      <Modal
        open={modalState !== null}
        title={modalTitle}
        destroyOnHidden
        onCancel={closeModal}
        onOk={() => void handleSaveModal()}
        confirmLoading={savingModal}
        okText={
          modalState?.mode === 'rotate'
            ? bi('立即轮换密钥', 'Rotate Key Now')
            : modalState?.mode === 'edit'
              ? bi('保存变更', 'Save Changes')
              : bi('加密并添加', 'Encrypt & Add')
        }
        cancelText={bi('取消', 'Cancel')}
        okButtonProps={{ 'data-testid': 'pool-modal-submit-btn' } as ButtonProps}
        width={600}
      >
        {modalState ? (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <div className="acf-cred-pool-secret-banner">
              <SafetyCertificateOutlined style={{ marginTop: 2 }} />
              <span>
                {bi(
                  '原始 API Key 仅用于服务端加密入库，提交后立即从前端清空且永不再回显明文；界面仅展示脱敏掩码与 SHA-256 指纹前缀。',
                  'Raw API keys are encrypted server-side on save, cleared immediately from this form on submit/close, and never displayed again. Only the masked key and SHA-256 prefix are shown.',
                )}
              </span>
            </div>

            {modalError ? (
              <Alert type="error" showIcon title={modalError} />
            ) : null}

            {modalState.mode !== 'create' && modalState.existingKeyMask ? (
              <div className="acf-cred-pool-identity-box">
                <Space size={8} wrap>
                  <Text strong>{modalState.label}</Text>
                  <span className="acf-cred-pool-provider-id-chip">
                    {modalState.providerId}
                  </span>
                </Space>
                <Space size={8} wrap>
                  <span className="acf-cred-pool-key-mask-chip">
                    <LockOutlined />
                    {modalState.existingKeyMask}
                  </span>
                  {modalState.existingSha256Prefix ? (
                    <span className="acf-cred-pool-key-sha">
                      sha256:{modalState.existingSha256Prefix}
                    </span>
                  ) : null}
                </Space>
              </div>
            ) : null}

            {modalState.mode !== 'rotate' ? (
              <div className="acf-cred-pool-modal-grid">
                <div className="acf-cred-pool-field">
                  <label
                    className="acf-cred-pool-field-label"
                    htmlFor="pool-modal-provider"
                  >
                    {bi('供应商 ID (providerId)', 'Provider ID')}
                  </label>
                  <AutoComplete
                    id="pool-modal-provider"
                    value={modalState.providerId}
                    disabled={modalState.mode === 'edit'}
                    options={knownProviderIds.map((id) => ({ value: id }))}
                    onChange={(val) =>
                      setModalState((prev) =>
                        prev ? { ...prev, providerId: val } : prev,
                      )
                    }
                    placeholder="openai"
                    data-testid="pool-modal-provider-input"
                  />
                </div>

                <div className="acf-cred-pool-field">
                  <label
                    className="acf-cred-pool-field-label"
                    htmlFor="pool-modal-label"
                  >
                    {bi('凭据名称标签 (label)', 'Credential Label')}
                  </label>
                  <Input
                    id="pool-modal-label"
                    value={modalState.label}
                    maxLength={POOL_KEY_BOUNDS.labelMaxLen}
                    placeholder={bi(
                      '例如 OpenAI Enterprise 主号 #1',
                      'e.g. OpenAI Enterprise Primary #1',
                    )}
                    onChange={(e) =>
                      setModalState((prev) =>
                        prev ? { ...prev, label: e.target.value } : prev,
                      )
                    }
                    data-testid="pool-modal-label-input"
                  />
                </div>
              </div>
            ) : null}

            {/* Raw API Key Input (Never prefilled with keyMask; always cleared on submit/close) */}
            <div className="acf-cred-pool-field">
              <label
                className="acf-cred-pool-field-label"
                htmlFor="pool-modal-apikey"
              >
                {modalState.mode === 'create'
                  ? bi('原始 API Key（必填，加密存储）', 'Raw API Key (required)')
                  : modalState.mode === 'rotate'
                    ? bi('新原始 API Key（必填，替换现有密钥）', 'New Raw API Key (required)')
                    : bi(
                        '替换 API Key（可选，留空则保持当前密钥不变）',
                        'Rotate API Key (optional — leave blank to keep current key)',
                      )}
              </label>
              <Input.Password
                id="pool-modal-apikey"
                value={rawApiKey}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={bi(
                  '粘贴真实上游 API Key（勿填脱敏掩码）',
                  'Paste raw upstream API key (never a masked literal)',
                )}
                onChange={(e) => setRawApiKey(e.target.value)}
                data-testid="pool-modal-apikey-input"
              />
            </div>

            {modalState.mode !== 'rotate' ? (
              <>
                <div className="acf-cred-pool-modal-grid">
                  <div className="acf-cred-pool-field">
                    <label
                      className="acf-cred-pool-field-label"
                      htmlFor="pool-modal-tier"
                    >
                      {bi('账号等级 (accountTier)', 'Account Tier')}
                    </label>
                    <Select
                      id="pool-modal-tier"
                      value={modalState.accountTier}
                      onChange={(val) =>
                        setModalState((prev) =>
                          prev ? { ...prev, accountTier: val } : prev,
                        )
                      }
                      options={LLM_POOL_ACCOUNT_TIERS.map((tier) => ({
                        value: tier,
                        label: accountTierLabel(tier),
                      }))}
                    />
                  </div>

                  <div className="acf-cred-pool-field">
                    <label
                      className="acf-cred-pool-field-label"
                      htmlFor="pool-modal-baseurl"
                    >
                      {bi(
                        '自定义 Base URL（可选，防 SSRF 校验）',
                        'Base URL Override (optional http/https)',
                      )}
                    </label>
                    <Input
                      id="pool-modal-baseurl"
                      value={modalState.baseUrlOverride}
                      placeholder="https://api.openai.com/v1"
                      onChange={(e) =>
                        setModalState((prev) =>
                          prev ? { ...prev, baseUrlOverride: e.target.value } : prev,
                        )
                      }
                    />
                  </div>
                </div>

                <div className="acf-cred-pool-modal-grid">
                  <div className="acf-cred-pool-field">
                    <label
                      className="acf-cred-pool-field-label"
                      htmlFor="pool-modal-weight"
                    >
                      {bi(
                        `路由权重 (${POOL_KEY_BOUNDS.weightMin}..${POOL_KEY_BOUNDS.weightMax})`,
                        `Weight (${POOL_KEY_BOUNDS.weightMin}..${POOL_KEY_BOUNDS.weightMax})`,
                      )}
                    </label>
                    <InputNumber
                      id="pool-modal-weight"
                      min={POOL_KEY_BOUNDS.weightMin}
                      max={POOL_KEY_BOUNDS.weightMax}
                      value={modalState.weight}
                      onChange={(val) =>
                        setModalState((prev) =>
                          prev
                            ? {
                                ...prev,
                                weight:
                                  typeof val === 'number'
                                    ? Math.round(val)
                                    : POOL_KEY_BOUNDS.weightDefault,
                              }
                            : prev,
                        )
                      }
                      style={{ width: '100%' }}
                    />
                  </div>

                  <div className="acf-cred-pool-field">
                    <label
                      className="acf-cred-pool-field-label"
                      htmlFor="pool-modal-priority"
                    >
                      {bi(
                        '优先级（数值越小越优先）',
                        'Priority (lower = higher priority)',
                      )}
                    </label>
                    <InputNumber
                      id="pool-modal-priority"
                      min={POOL_KEY_BOUNDS.priorityMin}
                      max={POOL_KEY_BOUNDS.priorityMax}
                      value={modalState.priority}
                      onChange={(val) =>
                        setModalState((prev) =>
                          prev
                            ? {
                                ...prev,
                                priority:
                                  typeof val === 'number'
                                    ? Math.round(val)
                                    : POOL_KEY_BOUNDS.priorityDefault,
                              }
                            : prev,
                        )
                      }
                      style={{ width: '100%' }}
                    />
                  </div>
                </div>

                <div className="acf-cred-pool-modal-grid">
                  <div className="acf-cred-pool-field">
                    <label
                      className="acf-cred-pool-field-label"
                      htmlFor="pool-modal-rpm"
                    >
                      {bi('每分钟请求上限 (RPM)', 'RPM Limit')}
                    </label>
                    <InputNumber
                      id="pool-modal-rpm"
                      min={POOL_KEY_BOUNDS.rpmLimitMin}
                      max={POOL_KEY_BOUNDS.rpmLimitMax}
                      value={modalState.rpmLimit}
                      onChange={(val) =>
                        setModalState((prev) =>
                          prev
                            ? {
                                ...prev,
                                rpmLimit:
                                  typeof val === 'number'
                                    ? Math.round(val)
                                    : POOL_KEY_BOUNDS.rpmLimitDefault,
                              }
                            : prev,
                        )
                      }
                      style={{ width: '100%' }}
                    />
                  </div>

                  <div className="acf-cred-pool-field">
                    <label
                      className="acf-cred-pool-field-label"
                      htmlFor="pool-modal-tpm"
                    >
                      {bi('每分钟 Token 上限 (TPM)', 'TPM Limit')}
                    </label>
                    <InputNumber
                      id="pool-modal-tpm"
                      min={POOL_KEY_BOUNDS.tpmLimitMin}
                      max={POOL_KEY_BOUNDS.tpmLimitMax}
                      step={10000}
                      value={modalState.tpmLimit}
                      onChange={(val) =>
                        setModalState((prev) =>
                          prev
                            ? {
                                ...prev,
                                tpmLimit:
                                  typeof val === 'number'
                                    ? Math.round(val)
                                    : POOL_KEY_BOUNDS.tpmLimitDefault,
                              }
                            : prev,
                        )
                      }
                      style={{ width: '100%' }}
                    />
                  </div>
                </div>

                <div className="acf-cred-pool-modal-grid">
                  <div className="acf-cred-pool-field">
                    <label
                      className="acf-cred-pool-field-label"
                      htmlFor="pool-modal-budget"
                    >
                      {bi(
                        '每日预算上限 (USD，留空表示不限)',
                        'Daily Budget Cap (USD, blank = unlimited)',
                      )}
                    </label>
                    <InputNumber
                      id="pool-modal-budget"
                      min={0}
                      max={1_000_000}
                      step={5}
                      precision={2}
                      value={modalState.dailyBudgetUsd}
                      onChange={(val) =>
                        setModalState((prev) =>
                          prev
                            ? {
                                ...prev,
                                dailyBudgetUsd:
                                  typeof val === 'number' && Number.isFinite(val)
                                    ? val
                                    : null,
                              }
                            : prev,
                        )
                      }
                      placeholder={bi('不限制', 'Unlimited')}
                      style={{ width: '100%' }}
                    />
                  </div>

                  <div className="acf-cred-pool-field">
                    <span className="acf-cred-pool-field-label">
                      {bi('参与路由调度', 'Routing Participation')}
                    </span>
                    <div style={{ paddingTop: 4 }}>
                      <Switch
                        checked={modalState.enabled}
                        onChange={(checked) =>
                          setModalState((prev) =>
                            prev ? { ...prev, enabled: checked } : prev,
                          )
                        }
                        checkedChildren={bi('启用', 'Enabled')}
                        unCheckedChildren={bi('停用', 'Disabled')}
                      />
                    </div>
                  </div>
                </div>
              </>
            ) : null}
          </Space>
        ) : null}
      </Modal>
    </div>
  );
}

export default CredentialPoolPanel;
