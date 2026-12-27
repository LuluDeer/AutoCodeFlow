/**
 * Shared types, bounds, and pure helpers for the LLM Provider Credential Pool
 * & Sticky-Cache Quota Router panel (`/api/admin/llm-gateway/credential-pool/*`).
 *
 * Kept separate from `src/api/credentialPool.ts` so `src/api/credentialPool.ts`
 * contains zero standalone interface/type declarations (`check-web-type-drift` = 0).
 */

export const LLM_POOL_ACCOUNT_TIERS = [
  'standard',
  'pro',
  'enterprise',
  'free_tier',
] as const;

export type LlmPoolAccountTier = (typeof LLM_POOL_ACCOUNT_TIERS)[number];

export const LLM_POOL_CIRCUIT_STATES = [
  'closed',
  'open',
  'half_open',
] as const;

export type LlmPoolCircuitState = (typeof LLM_POOL_CIRCUIT_STATES)[number];

export const LLM_POOL_ROUTING_STRATEGIES = [
  'sticky_cache_affinity',
  'least_utilized',
  'priority_failover',
  'weighted_round_robin',
] as const;

export type LlmPoolRoutingStrategy =
  (typeof LLM_POOL_ROUTING_STRATEGIES)[number];

export const LLM_POOL_SKIP_REASON_CODES = [
  'disabled',
  'circuit_open',
  'excluded_or_down',
  'rpm_exceeded',
  'tpm_exceeded',
  'daily_budget_exceeded',
] as const;

export type LlmPoolSkipReasonCode = (typeof LLM_POOL_SKIP_REASON_CODES)[number];

export const DEFAULT_POOL_PROVIDER_PRESETS = [
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'openrouter',
  'azure-openai',
] as const;

export const POOL_KEY_BOUNDS = {
  providerIdMaxLen: 80,
  labelMaxLen: 160,
  apiKeyMinLen: 8,
  apiKeyMaxLen: 4096,
  weightMin: 1,
  weightMax: 10000,
  weightDefault: 100,
  priorityMin: 0,
  priorityMax: 1000,
  priorityDefault: 10,
  rpmLimitMin: 1,
  rpmLimitMax: 1_000_000,
  rpmLimitDefault: 60,
  tpmLimitMin: 1,
  tpmLimitMax: 1_000_000_000,
  tpmLimitDefault: 120_000,
  dailyBudgetMicroUsdMin: 0,
  dailyBudgetMicroUsdMax: 1_000_000_000_000,
  stickyKeyMaxLen: 256,
  estimatedTokensMin: 0,
  estimatedTokensMax: 10_000_000,
  estimatedTokensDefault: 4000,
} as const;

export const MICRO_USD_PER_USD = 1_000_000;

export interface LlmPoolKeyViewDto {
  id: string;
  providerId: string;
  label: string;
  accountTier: LlmPoolAccountTier;
  keyMask: string;
  keyFingerprint: string;
  keySha256Prefix: string;
  baseUrlOverride: string | null;
  weight: number;
  priority: number;
  rpmLimit: number;
  tpmLimit: number;
  dailyBudgetMicroUsd: number | null;
  enabled: boolean;
  circuitState: LlmPoolCircuitState;
  effectiveCircuitState: LlmPoolCircuitState;
  inCooldown: boolean;
  cooldownUntil: string | null;
  consecutiveFailures: number;
  lastErrorCode: string | null;
  lastUsedAt: string | null;
  rpmUsed: number;
  tpmUsed: number;
  rpmUtilizationPct: number;
  tpmUtilizationPct: number;
  dailySpentMicroUsd: number;
  dailyBudgetUtilizationPct: number | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface LlmPoolProviderSummaryDto {
  providerId: string;
  totalKeys: number;
  enabledKeys: number;
  healthyKeys: number;
  openCircuitKeys: number;
  halfOpenKeys: number;
  disabledKeys: number;
  totalRpmLimit: number;
  totalRpmUsed: number;
  totalTpmLimit: number;
  totalTpmUsed: number;
  rpmUtilizationPct: number;
  tpmUtilizationPct: number;
  totalDailyBudgetMicroUsd: number | null;
  totalDailySpentMicroUsd: number;
}

export interface LlmPoolGlobalSummaryDto {
  totalProviders: number;
  totalKeys: number;
  enabledKeys: number;
  healthyKeys: number;
  openCircuitKeys: number;
  halfOpenKeys: number;
  disabledKeys: number;
  totalRpmUsed: number;
  totalRpmLimit: number;
  totalTpmUsed: number;
  totalTpmLimit: number;
}

export interface ListPoolKeysResponseDto {
  items: LlmPoolKeyViewDto[];
  providers: LlmPoolProviderSummaryDto[];
  summary: LlmPoolGlobalSummaryDto;
  generatedAt: string;
}

export interface ListPoolKeysParams {
  providerId?: string;
  accountTier?: LlmPoolAccountTier;
  enabled?: boolean;
  circuitState?: LlmPoolCircuitState;
}

export interface CreatePoolKeyPayload {
  providerId: string;
  label: string;
  apiKey: string;
  accountTier?: LlmPoolAccountTier;
  baseUrlOverride?: string | null;
  weight?: number;
  priority?: number;
  rpmLimit?: number;
  tpmLimit?: number;
  dailyBudgetMicroUsd?: number | null;
  enabled?: boolean;
}

export interface UpdatePoolKeyPayload {
  label?: string;
  accountTier?: LlmPoolAccountTier;
  apiKey?: string;
  baseUrlOverride?: string | null;
  weight?: number;
  priority?: number;
  rpmLimit?: number;
  tpmLimit?: number;
  dailyBudgetMicroUsd?: number | null;
  enabled?: boolean;
}

export interface DeletePoolKeyResponseDto {
  deleted: true;
  id: string;
  providerId: string;
  keyMask: string;
  keyFingerprint: string;
}

export interface ResetPoolKeyCircuitResponseDto {
  reset: true;
  previousCircuitState: LlmPoolCircuitState;
  previousConsecutiveFailures: number;
  key: LlmPoolKeyViewDto;
}

export interface SimulatePoolRoutePayload {
  providerId: string;
  strategy?: LlmPoolRoutingStrategy;
  stickyKey?: string | null;
  estimatedTokens?: number;
  simulatedDownKeyIds?: string[];
}

export interface SimulatedPoolCandidateDto {
  id: string;
  providerId: string;
  label: string;
  accountTier: LlmPoolAccountTier;
  keyMask: string;
  keyFingerprint: string;
  baseUrlOverride: string | null;
  weight: number;
  priority: number;
  effectiveCircuitState: LlmPoolCircuitState;
  rpmUsed: number;
  rpmLimit: number;
  tpmUsed: number;
  tpmLimit: number;
  utilizationScore: number;
  rank: number;
  selectionReason: string;
}

export interface SkippedPoolKeyDto {
  id: string;
  label: string;
  keyMask: string;
  keyFingerprint: string;
  accountTier: LlmPoolAccountTier;
  reasonCode: LlmPoolSkipReasonCode;
  reasonDetail: string;
  cooldownUntil: string | null;
}

export interface SimulatePoolRouteResponseDto {
  providerId: string;
  strategy: LlmPoolRoutingStrategy;
  stickyKeyHash: string | null;
  estimatedTokens: number;
  selectedKey: SimulatedPoolCandidateDto | null;
  cacheAffinityPreserved: boolean;
  affinityPreferredKeyId: string | null;
  fallbackOrder: SimulatedPoolCandidateDto[];
  skippedKeys: SkippedPoolKeyDto[];
  exhausted: boolean;
  decisionSummary: string;
  evaluatedAt: string;
}

export interface CredentialPoolPanelProps {
  /** Whether the current user has ADMIN privileges to manage pooled credentials. */
  canManage?: boolean;
  /** Compact density for embedded drawer/tab slots. */
  compact?: boolean;
}

export type PoolKeyModalMode = 'create' | 'edit' | 'rotate';

export interface ProviderPoolGroup {
  providerId: string;
  summary: LlmPoolProviderSummaryDto;
  keys: LlmPoolKeyViewDto[];
}

export type UtilizationTone = 'ok' | 'warn' | 'danger';

export interface PoolKeyDraftInput {
  mode: PoolKeyModalMode;
  providerId: string;
  label: string;
  apiKey: string;
  accountTier: LlmPoolAccountTier;
  baseUrlOverride: string;
  weight: number;
  priority: number;
  rpmLimit: number;
  tpmLimit: number;
  dailyBudgetUsd: number | null;
  enabled: boolean;
}

export type PoolKeyDraftValidationErrorCode =
  | 'provider_required'
  | 'provider_too_long'
  | 'label_required'
  | 'label_too_long'
  | 'apikey_required'
  | 'apikey_too_short'
  | 'apikey_too_long'
  | 'apikey_masked_literal'
  | 'base_url_invalid'
  | 'weight_out_of_range'
  | 'priority_out_of_range'
  | 'rpm_out_of_range'
  | 'tpm_out_of_range'
  | 'daily_budget_out_of_range';

/**
 * Clamp a percentage (0..100+) into a unit scale factor [0, 1] for GPU-composited
 * `transform: scaleX(...)` meter fills.
 */
export function clampMeterScaleX(pct: number | null | undefined): number {
  if (pct === null || pct === undefined || !Number.isFinite(pct) || pct <= 0) {
    return 0;
  }
  return Math.min(1, Math.round((pct / 100) * 10000) / 10000);
}

/** Semantic severity tone for RPM / TPM / daily budget utilization percentages. */
export function utilizationTone(pct: number | null | undefined): UtilizationTone {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return 'ok';
  if (pct >= 90) return 'danger';
  if (pct >= 70) return 'warn';
  return 'ok';
}

/** Format utilization percentage cleanly (clamped to 0+, 1 decimal when fractional). */
export function formatUtilizationPct(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '0%';
  const clamped = Math.max(0, pct);
  const rounded = Math.round(clamped * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

/** Format token / request counts compactly without relying on browser locale formatting. */
export function formatCompactCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000_000) {
    const n = abs / 1_000_000_000;
    return `${sign}${n >= 10 ? n.toFixed(0) : n.toFixed(1)}B`;
  }
  if (abs >= 1_000_000) {
    const n = abs / 1_000_000;
    return `${sign}${n >= 10 ? n.toFixed(0) : n.toFixed(1)}M`;
  }
  if (abs >= 1_000) {
    const n = abs / 1_000;
    return `${sign}${n >= 100 ? n.toFixed(0) : n.toFixed(1)}K`;
  }
  return `${sign}${Math.round(abs)}`;
}

/** Convert USD numeric input into integer micro-USD (1 USD = 1_000_000 micro-USD). */
export function usdToMicroUsd(usd: number | null | undefined): number | null {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return null;
  if (usd < 0) return null;
  return Math.round(usd * MICRO_USD_PER_USD);
}

/** Convert integer micro-USD into USD floating value (4 decimal precision). */
export function microUsdToUsd(microUsd: number | null | undefined): number | null {
  if (microUsd === null || microUsd === undefined || !Number.isFinite(microUsd)) {
    return null;
  }
  return Math.round((microUsd / MICRO_USD_PER_USD) * 10000) / 10000;
}

/** Render micro-USD as `$X.XX` / `$X.XXXX` without locale drift. */
export function formatMicroUsd(microUsd: number | null | undefined): string {
  if (microUsd === null || microUsd === undefined || !Number.isFinite(microUsd)) {
    return '—';
  }
  const usd = microUsd / MICRO_USD_PER_USD;
  if (usd === 0) return '$0.00';
  if (Math.abs(usd) < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

/**
 * Guard against accidentally submitting a masked key placeholder (`sk-***9a2f`,
 * `******`, `••••••`) during creation or rotation.
 */
export function looksLikeMaskedApiKey(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/\*{3,}/.test(trimmed)) return true;
  if (/•{3,}/.test(trimmed)) return true;
  if (/^[*•xX]+$/.test(trimmed)) return true;
  return false;
}

/** Check if an optional baseUrlOverride is a valid http(s) URL without embedded credentials. */
export function isValidBaseUrlOverride(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

/** Compute positive remaining cooldown duration in ms, or `null` if not cooling down. */
export function computeRemainingCooldownMs(
  cooldownUntil: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!cooldownUntil) return null;
  const targetMs = Date.parse(cooldownUntil);
  if (!Number.isFinite(targetMs)) return null;
  const delta = targetMs - nowMs;
  return delta > 0 ? delta : null;
}

/**
 * Validate a pool key create/edit/rotate draft against BE-4 DTO bounds before submitting.
 * Returns `null` when valid or a machine-readable validation error code.
 */
export function validatePoolKeyDraft(
  draft: PoolKeyDraftInput,
): PoolKeyDraftValidationErrorCode | null {
  const providerId = draft.providerId.trim();
  if (!providerId) return 'provider_required';
  if (providerId.length > POOL_KEY_BOUNDS.providerIdMaxLen) {
    return 'provider_too_long';
  }

  const label = draft.label.trim();
  if (!label) return 'label_required';
  if (label.length > POOL_KEY_BOUNDS.labelMaxLen) return 'label_too_long';

  const trimmedKey = draft.apiKey.trim();
  const keyRequired = draft.mode === 'create' || draft.mode === 'rotate';
  if (keyRequired && !trimmedKey) return 'apikey_required';
  if (trimmedKey) {
    if (looksLikeMaskedApiKey(trimmedKey)) return 'apikey_masked_literal';
    if (trimmedKey.length < POOL_KEY_BOUNDS.apiKeyMinLen) {
      return 'apikey_too_short';
    }
    if (trimmedKey.length > POOL_KEY_BOUNDS.apiKeyMaxLen) {
      return 'apikey_too_long';
    }
  }

  if (draft.mode !== 'rotate') {
    if (!isValidBaseUrlOverride(draft.baseUrlOverride)) {
      return 'base_url_invalid';
    }
    if (
      !Number.isInteger(draft.weight) ||
      draft.weight < POOL_KEY_BOUNDS.weightMin ||
      draft.weight > POOL_KEY_BOUNDS.weightMax
    ) {
      return 'weight_out_of_range';
    }
    if (
      !Number.isInteger(draft.priority) ||
      draft.priority < POOL_KEY_BOUNDS.priorityMin ||
      draft.priority > POOL_KEY_BOUNDS.priorityMax
    ) {
      return 'priority_out_of_range';
    }
    if (
      !Number.isInteger(draft.rpmLimit) ||
      draft.rpmLimit < POOL_KEY_BOUNDS.rpmLimitMin ||
      draft.rpmLimit > POOL_KEY_BOUNDS.rpmLimitMax
    ) {
      return 'rpm_out_of_range';
    }
    if (
      !Number.isInteger(draft.tpmLimit) ||
      draft.tpmLimit < POOL_KEY_BOUNDS.tpmLimitMin ||
      draft.tpmLimit > POOL_KEY_BOUNDS.tpmLimitMax
    ) {
      return 'tpm_out_of_range';
    }
    if (draft.dailyBudgetUsd !== null) {
      const micro = usdToMicroUsd(draft.dailyBudgetUsd);
      if (
        micro === null ||
        micro < POOL_KEY_BOUNDS.dailyBudgetMicroUsdMin ||
        micro > POOL_KEY_BOUNDS.dailyBudgetMicroUsdMax
      ) {
        return 'daily_budget_out_of_range';
      }
    }
  }

  return null;
}

function synthesizeProviderSummary(
  providerId: string,
  keys: readonly LlmPoolKeyViewDto[],
): LlmPoolProviderSummaryDto {
  let enabledKeys = 0;
  let healthyKeys = 0;
  let openCircuitKeys = 0;
  let halfOpenKeys = 0;
  let disabledKeys = 0;
  let totalRpmLimit = 0;
  let totalRpmUsed = 0;
  let totalTpmLimit = 0;
  let totalTpmUsed = 0;
  let totalDailySpentMicroUsd = 0;
  let budgetSum = 0;
  let hasBudget = false;

  for (const k of keys) {
    totalRpmLimit += k.rpmLimit;
    totalRpmUsed += k.rpmUsed;
    totalTpmLimit += k.tpmLimit;
    totalTpmUsed += k.tpmUsed;
    totalDailySpentMicroUsd += k.dailySpentMicroUsd;
    if (k.dailyBudgetMicroUsd !== null) {
      hasBudget = true;
      budgetSum += k.dailyBudgetMicroUsd;
    }
    if (!k.enabled) {
      disabledKeys += 1;
      continue;
    }
    enabledKeys += 1;
    if (k.effectiveCircuitState === 'open') {
      openCircuitKeys += 1;
    } else if (k.effectiveCircuitState === 'half_open') {
      halfOpenKeys += 1;
      healthyKeys += 1;
    } else {
      healthyKeys += 1;
    }
  }

  const rpmUtilizationPct =
    totalRpmLimit > 0
      ? Math.round((totalRpmUsed / totalRpmLimit) * 1000) / 10
      : 0;
  const tpmUtilizationPct =
    totalTpmLimit > 0
      ? Math.round((totalTpmUsed / totalTpmLimit) * 1000) / 10
      : 0;

  return {
    providerId,
    totalKeys: keys.length,
    enabledKeys,
    healthyKeys,
    openCircuitKeys,
    halfOpenKeys,
    disabledKeys,
    totalRpmLimit,
    totalRpmUsed,
    totalTpmLimit,
    totalTpmUsed,
    rpmUtilizationPct,
    tpmUtilizationPct,
    totalDailyBudgetMicroUsd: hasBudget ? budgetSum : null,
    totalDailySpentMicroUsd,
  };
}

/**
 * Group pooled credentials by `providerId`, matching server-provided summaries
 * and sorting keys deterministically (enabled first, priority asc, weight desc, label asc).
 */
export function groupKeysByProvider(
  items: readonly LlmPoolKeyViewDto[],
  providers: readonly LlmPoolProviderSummaryDto[],
): ProviderPoolGroup[] {
  const summaryMap = new Map<string, LlmPoolProviderSummaryDto>();
  for (const p of providers) {
    summaryMap.set(p.providerId, p);
  }

  const keysByProvider = new Map<string, LlmPoolKeyViewDto[]>();
  for (const item of items) {
    const bucket = keysByProvider.get(item.providerId);
    if (bucket) {
      bucket.push(item);
    } else {
      keysByProvider.set(item.providerId, [item]);
    }
  }

  const orderedIds = Array.from(keysByProvider.keys()).sort((a, b) =>
    a.localeCompare(b),
  );

  return orderedIds.map((providerId) => {
    const bucket = (keysByProvider.get(providerId) ?? []).slice().sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.weight !== b.weight) return b.weight - a.weight;
      return a.label.localeCompare(b.label);
    });
    const summary =
      summaryMap.get(providerId) ?? synthesizeProviderSummary(providerId, bucket);
    return {
      providerId,
      summary,
      keys: bucket,
    };
  });
}

/**
 * Format provider identifier into a human-friendly display name.
 */
export function formatProviderDisplayName(providerId: string): string {
  const normalized = providerId.trim().toLowerCase();
  switch (normalized) {
    case 'openai':
      return 'OpenAI';
    case 'anthropic':
      return 'Anthropic';
    case 'google':
      return 'Google';
    case 'deepseek':
      return 'DeepSeek';
    case 'openrouter':
      return 'OpenRouter';
    case 'azure-openai':
      return 'Azure OpenAI';
    default:
      return providerId;
  }
}
