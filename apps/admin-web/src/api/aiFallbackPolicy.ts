import { client } from './client';
import type { components } from '../types/generated/api-types';
import type { AiPurpose } from './ai';

/**
 * W44-5：用途级模型降级策略编排与 Dry-Run 模拟器 API 客户端。
 *
 * 对接后端 `AiFallbackController`（`/api/ai/fallbacks/policy`、`/api/ai/fallbacks/simulate`），
 * 鉴权由服务端 `@Roles(UserRole.ADMIN)` 强制裁决。
 */

export const FALLBACK_PURPOSES: readonly AiPurpose[] = [
  'agent',
  'analysis',
  'video',
] as const;

export const FALLBACK_STRATEGIES = [
  'sequential',
  'same_tier_first',
  'cost_optimized',
  'capability_strict',
] as const;
export type FallbackStrategy = (typeof FALLBACK_STRATEGIES)[number];

export const FALLBACK_EXHAUSTED_ACTIONS = [
  'error',
  'degrade_readonly_notice',
] as const;
export type FallbackOnExhausted = (typeof FALLBACK_EXHAUSTED_ACTIONS)[number];

export const FALLBACK_TIERS = ['fast', 'balanced', 'reasoning'] as const;
export type FallbackTier = (typeof FALLBACK_TIERS)[number];

export type FallbackTierMatch = 'exact' | 'downgrade' | 'upgrade' | 'unknown';

export type FallbackSkipReason =
  | 'disabled'
  | 'cooldown'
  | 'capability_mismatch'
  | 'unresolved';

export type FallbackTerminalReason =
  | 'retry_budget_exhausted'
  | 'latency_budget_exhausted'
  | 'all_candidates_exhausted';

export const MIN_MAX_RETRIES = 0;
export const MAX_MAX_RETRIES = 10;
export const DEFAULT_MAX_RETRIES = 3;

export const MIN_MAX_CHAIN_LATENCY_MS = 500;
export const MAX_MAX_CHAIN_LATENCY_MS = 600_000;
export const DEFAULT_MAX_CHAIN_LATENCY_MS = 45_000;

export const COMMON_CAPABILITY_TAGS = [
  'vision',
  'tools',
  'json',
  'video',
] as const;

export interface FallbackPolicy {
  strategy: FallbackStrategy;
  maxRetries: number;
  maxChainLatencyMs: number;
  onExhausted: FallbackOnExhausted;
  primaryTier?: FallbackTier;
  primaryCapabilities?: string[];
}

export const DEFAULT_FALLBACK_POLICY: FallbackPolicy = {
  strategy: 'sequential',
  maxRetries: DEFAULT_MAX_RETRIES,
  maxChainLatencyMs: DEFAULT_MAX_CHAIN_LATENCY_MS,
  onExhausted: 'error',
};

export interface AiFallbackPolicyView {
  purpose?: AiPurpose;
  policy?: FallbackPolicy;
  policies: Record<AiPurpose, FallbackPolicy>;
}

export interface SaveFallbackPolicyPayload {
  purpose: AiPurpose;
  strategy: FallbackStrategy;
  maxRetries?: number;
  maxChainLatencyMs?: number;
  onExhausted?: FallbackOnExhausted;
  primaryTier?: FallbackTier;
  primaryCapabilities?: string[];
}

export interface SimulateFallbackPayload {
  purpose: AiPurpose;
  requiredCapabilities?: string[];
  unavailableProviders?: string[];
  ignoreLiveCooldown?: boolean;
  primaryProvider?: string;
  primaryModel?: string;
  primaryTier?: FallbackTier;
  policyOverride?: Partial<FallbackPolicy>;
  simulatedAttemptLatencyMs?: number;
  fallbacksOverride?: components['schemas']['ExtendedFallbackEntryDto'][];
}

export interface SimulatedPrimary {
  provider: string;
  model?: string;
  tier?: FallbackTier;
  capabilities: string[];
  inCooldown: boolean;
}

export interface SimulatedCandidate {
  order: number;
  source: 'primary' | 'fallback';
  provider: string;
  model?: string;
  fallbackIndex: number;
  tier?: FallbackTier;
  tierMatch?: FallbackTierMatch;
  relativeCost?: number;
  capabilities: string[];
  priority?: number;
  inCooldown: boolean;
  selectionReason: string;
  withinRetryBudget: boolean;
  withinLatencyBudget: boolean;
}

export interface SkippedCandidate {
  source: 'primary' | 'fallback';
  provider: string;
  model?: string;
  fallbackIndex: number;
  reason: FallbackSkipReason;
  detail?: string;
  missingCapabilities?: string[];
}

export interface FallbackTerminalPrediction {
  hasExecutableCandidate: boolean;
  executableCount: number;
  truncatedByRetryBudget: number;
  truncatedByLatencyBudget: number;
  firstCandidateProvider: string | null;
  ifAllFailReason: FallbackTerminalReason;
  onExhausted: FallbackOnExhausted;
  degradeNotice: string | null;
  summary: string;
}

export interface SimulateFallbackResult {
  purpose: AiPurpose;
  policy: FallbackPolicy;
  primary: SimulatedPrimary;
  requiredCapabilities: string[];
  simulatedUnavailableProviders: string[];
  candidates: SimulatedCandidate[];
  skipped: SkippedCandidate[];
  terminalPrediction: FallbackTerminalPrediction;
}

export const aiFallbackPolicyApi = {
  getPolicy: (purpose?: AiPurpose, signal?: AbortSignal) => {
    const config: { params?: { purpose: AiPurpose }; signal?: AbortSignal } = {};
    if (purpose) config.params = { purpose };
    if (signal) config.signal = signal;
    return Object.keys(config).length > 0
      ? client.get<AiFallbackPolicyView>('/ai/fallbacks/policy', config)
      : client.get<AiFallbackPolicyView>('/ai/fallbacks/policy');
  },

  savePolicy: (data: SaveFallbackPolicyPayload) =>
    client.put<AiFallbackPolicyView>('/ai/fallbacks/policy', data),

  simulate: (data: SimulateFallbackPayload) =>
    client.post<SimulateFallbackResult>('/ai/fallbacks/simulate', data),
};
