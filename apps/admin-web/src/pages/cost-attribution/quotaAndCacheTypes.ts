/**
 * Wave 56 FinOps types & pure formatting helpers for:
 * - Multi-Scope Quota Guardrails & Auto-Throttle (`/quota-guardrails`)
 * - Prompt-Cache Prefix Stability Advisor (`/admin/llm-gateway/prompt-cache-advisor`)
 *
 * Kept out of `src/api/quotaAndCache.ts` so `check-web-type-drift` stays at 0.
 */
import { groupDigits } from '../../utils/number-format';

// ── Shared Units & Bilingual Helper Type ─────────────────────────────────────

export const MICRO_USD_PER_USD = 1_000_000;

export type QuotaAndCacheBiFn = (zh: string, en: string) => string;

export type QuotaAndCacheSectionKey = 'guardrails' | 'prompt-cache';

export interface QuotaGuardrailsAndCachePanelProps {
  /**
   * Explicit RBAC override for budget mutation controls (Create/Edit/Toggle/Delete).
   * When omitted, derives from the authenticated user's ADMIN role.
   */
  canManage?: boolean;
  /** Initial active section tab (defaults to `'guardrails'`). */
  defaultSection?: QuotaAndCacheSectionKey;
  /** Compact spacing variant for embedded layouts. */
  compact?: boolean;
}

// ── BE-5: Multi-Scope Quota Guardrails Contracts ─────────────────────────────

export const QUOTA_SCOPE_TYPES = ['org', 'project', 'employee', 'user'] as const;
export type QuotaScopeType = (typeof QUOTA_SCOPE_TYPES)[number];

export const QUOTA_PERIODS = ['daily', 'monthly'] as const;
export type QuotaPeriod = (typeof QUOTA_PERIODS)[number];

export const QUOTA_HARD_ACTIONS = [
  'warn_only',
  'downgrade_model',
  'require_approval',
  'block',
] as const;
export type QuotaHardAction = (typeof QUOTA_HARD_ACTIONS)[number];

export const QUOTA_BUDGET_STATUSES = ['ok', 'soft_warn', 'hard_breach'] as const;
export type QuotaBudgetStatus = (typeof QUOTA_BUDGET_STATUSES)[number];

export const QUOTA_DECISIONS = [
  'allow',
  'warn_only',
  'downgrade_model',
  'require_approval',
  'block',
] as const;
export type QuotaDecision = (typeof QUOTA_DECISIONS)[number];

export const QUOTA_DECISION_RANK: Record<QuotaDecision, number> = {
  allow: 0,
  warn_only: 1,
  downgrade_model: 2,
  require_approval: 3,
  block: 4,
};

export const DEFAULT_SOFT_WARN_PCT = 80;
export const DEFAULT_BUDGET_LIMIT_USD = 50;

export interface QuotaBudgetEnrichedView {
  id: string;
  name: string;
  scopeType: QuotaScopeType;
  scopeId: string | null;
  period: QuotaPeriod;
  limitMicroUsd: number;
  limitTokens: number | null;
  softWarnPct: number;
  hardAction: QuotaHardAction;
  downgradeTargetModel: string | null;
  enabled: boolean;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  spentMicroUsd: number;
  spentTokens: number;
  /** Percentage `0..N` (e.g. `82.5` means 82.5%). */
  utilizationPct: number;
  /** Percentage `0..N` or null when no token limit is set. */
  tokenUtilizationPct: number | null;
  projectedEndOfPeriodMicroUsd: number;
  projectedEndOfPeriodTokens: number;
  projectedBreach: boolean;
  status: QuotaBudgetStatus;
  recommendedAction: QuotaDecision;
  periodStart: string;
  periodEnd: string;
  /** Ratio `0..1`. */
  elapsedFractionOfPeriod: number;
  unpricedCalls: number;
}

export interface QuotaBudgetListResponse {
  items: QuotaBudgetEnrichedView[];
  total: number;
  evaluatedAt: string;
  ledgerDegraded: boolean;
}

export interface ListQuotaBudgetsParams {
  scopeType?: QuotaScopeType;
  scopeId?: string;
  period?: QuotaPeriod;
  enabled?: boolean;
}

export interface CreateQuotaBudgetPayload {
  name: string;
  scopeType: QuotaScopeType;
  scopeId?: string | null;
  period: QuotaPeriod;
  limitMicroUsd: number;
  limitTokens?: number | null;
  softWarnPct?: number;
  hardAction: QuotaHardAction;
  downgradeTargetModel?: string | null;
  enabled?: boolean;
}

export interface UpdateQuotaBudgetPayload {
  name?: string;
  scopeType?: QuotaScopeType;
  scopeId?: string | null;
  period?: QuotaPeriod;
  limitMicroUsd?: number;
  limitTokens?: number | null;
  softWarnPct?: number;
  hardAction?: QuotaHardAction;
  downgradeTargetModel?: string | null;
  enabled?: boolean;
}

export interface DeleteQuotaBudgetResponse {
  deleted: true;
  id: string;
}

export interface EvaluateQuotaPayload {
  projectId?: string;
  employeeId?: string;
  userId?: string;
  estimatedRequestMicroUsd?: number;
  estimatedRequestTokens?: number;
}

export interface QuotaMatchedBudgetView {
  budgetId: string;
  name: string;
  scopeType: QuotaScopeType;
  scopeId: string | null;
  period: QuotaPeriod;
  limitMicroUsd: number;
  limitTokens: number | null;
  softWarnPct: number;
  hardAction: QuotaHardAction;
  downgradeTargetModel: string | null;
  spentMicroUsd: number;
  spentTokens: number;
  effectiveMicroUsd: number;
  effectiveTokens: number;
  utilizationPct: number;
  tokenUtilizationPct: number | null;
  projectedEndOfPeriodMicroUsd: number;
  projectedEndOfPeriodTokens: number;
  projectedBreach: boolean;
  status: QuotaBudgetStatus;
  recommendedAction: QuotaDecision;
}

export interface EvaluateQuotaResponse {
  decision: QuotaDecision;
  downgradeTargetModel: string | null;
  evaluatedAt: string;
  ledgerDegraded: boolean;
  matchedBudgets: QuotaMatchedBudgetView[];
}

// ── BE-6: Prompt-Cache Prefix Stability Advisor Contracts ────────────────────

export const PROMPT_CACHE_WINDOW_PRESETS = [7, 14, 30, 90] as const;
export type PromptCacheWindowDays = (typeof PROMPT_CACHE_WINDOW_PRESETS)[number];
export const DEFAULT_PROMPT_CACHE_WINDOW_DAYS: PromptCacheWindowDays = 14;
export const DEFAULT_MONTHLY_REQUESTS = 10_000;
export const DEFAULT_TURN_INTERVAL_SEC = 120;

export type PromptCacheHealthGrade =
  | 'optimal'
  | 'moderate'
  | 'low'
  | 'cold'
  | 'unsupported';

export type PromptCachePricingSource =
  | 'model_price_table'
  | 'system_config'
  | 'bundled_catalog'
  | 'unpriced';

export type PromptCacheSavingsPricingSource =
  | 'model_price_table'
  | 'system_config'
  | 'bundled_catalog'
  | 'default_benchmark';

export interface PromptCacheSummary {
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  cacheReadTokens: number;
  uncachedInputTokens: number;
  /** Ratio `0..1`. */
  cacheHitRatio: number;
  /** Percentage `0..100`. */
  cacheHitRatePct: number;
  /** Ratio `0..1`. */
  targetCacheHitRatio: number;
  /** Percentage `0..100`. */
  targetCacheHitRatePct: number;
  cacheSavingsMicroUsd: number;
  cacheSavingsUsd: number;
  missedSavingsMicroUsd: number;
  missedSavingsUsd: number;
  estimatedMonthlyMissedSavingsMicroUsd: number;
  estimatedMonthlyMissedSavingsUsd: number;
  unpricedModelCount: number;
  healthGrade: PromptCacheHealthGrade;
}

export interface PromptCacheProviderBreakdown {
  providerId: string;
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  cacheReadTokens: number;
  uncachedInputTokens: number;
  cacheHitRatio: number;
  cacheHitRatePct: number;
  cacheSavingsMicroUsd: number;
  cacheSavingsUsd: number;
  missedSavingsMicroUsd: number;
  missedSavingsUsd: number;
  modelsCount: number;
  healthGrade: PromptCacheHealthGrade;
}

export interface PromptCacheModelBreakdown {
  providerId: string;
  model: string;
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  cacheReadTokens: number;
  uncachedInputTokens: number;
  cacheHitRatio: number;
  cacheHitRatePct: number;
  cacheSavingsMicroUsd: number;
  cacheSavingsUsd: number;
  missedSavingsMicroUsd: number;
  missedSavingsUsd: number;
  pricingSource: PromptCachePricingSource;
  promptCacheSupported: boolean;
  healthGrade: PromptCacheHealthGrade;
}

export interface PromptCacheReportResponse {
  windowDays: number;
  windowStart: string;
  windowEnd: string;
  generatedAt: string;
  degraded: boolean;
  degradedReason: string | null;
  summary: PromptCacheSummary;
  byProvider: PromptCacheProviderBreakdown[];
  byModel: PromptCacheModelBreakdown[];
  recommendations: string[];
}

export interface GetPromptCacheReportParams {
  windowDays?: number;
}

export interface AnalyzePromptPrefixMessage {
  role: string;
  content: string;
}

export interface AnalyzePromptPrefixPayload {
  systemPrompt: string;
  toolNames?: string[];
  messages?: AnalyzePromptPrefixMessage[];
  requestIntervalSec?: number;
  model?: string;
  providerId?: string;
  monthlyRequests?: number;
}

export type PromptCacheAntiPatternCode =
  | 'volatile_timestamp_in_prefix'
  | 'volatile_id_in_prefix'
  | 'unsorted_or_unstable_tools'
  | 'dynamic_rag_before_static_rules'
  | 'ttl_gap_exceeded'
  | 'below_cache_min_tokens';

export type PromptCacheFindingSeverity = 'high' | 'medium' | 'low';

export type PrefixLayoutSegmentKind =
  | 'static_persona'
  | 'sorted_tools'
  | 'policy_rules'
  | 'dynamic_memory_rag'
  | 'volatile_runtime_tail';

export type AnalyzePromptPrefixGrade = 'excellent' | 'good' | 'fair' | 'poor';

export interface PromptCachePrefixFinding {
  code: PromptCacheAntiPatternCode;
  severity: PromptCacheFindingSeverity;
  title: string;
  detail: string;
  remediation: string;
  scorePenalty: number;
  estimatedHitRateImpactPct: number;
  evidenceSnippet: string | null;
  relativePosition: number | null;
}

export interface PrefixLayoutSegment {
  kind: PrefixLayoutSegmentKind;
  label: string;
  cacheable: boolean;
  estimatedTokens: number;
  preview: string;
}

export interface PrefixLayoutDiffItem {
  segmentKind: PrefixLayoutSegmentKind;
  label: string;
  currentPosition: number;
  recommendedPosition: number;
  moved: boolean;
  reason: string;
}

export interface ReorderedPrefixPlan {
  segments: PrefixLayoutSegment[];
  sortedToolNames: string[];
  layoutDiff: PrefixLayoutDiffItem[];
  recommendedOutline: string;
  cacheablePrefixTokens: number;
  /** Ratio `0..1`. */
  cacheablePrefixRatio: number;
}

export interface ProjectedSavingsAssumptions {
  monthlyRequests: number;
  model: string | null;
  pricingSource: PromptCacheSavingsPricingSource;
  inputMicroUsdPer1k: number;
  cacheReadMicroUsdPer1k: number;
}

export interface AnalyzePromptPrefixResponse {
  stabilityScore: number;
  grade: AnalyzePromptPrefixGrade;
  estimatedPrefixTokens: number;
  cacheMinTokensThreshold: number;
  ephemeralTtlThresholdSec: number;
  baselineHitRatePct: number;
  projectedHitRatePct: number;
  projectedHitRateLiftPct: number;
  projectedMonthlySavingsMicroUsd: number;
  projectedMonthlySavingsUsd: number;
  savingsAssumptions: ProjectedSavingsAssumptions;
  findings: PromptCachePrefixFinding[];
  reorderedPrefixPlan: ReorderedPrefixPlan;
  analyzedAt: string;
}

// ── Sample Preset for Prompt Prefix Lab ──────────────────────────────────────

export const SAMPLE_UNSTABLE_SYSTEM_PROMPT = [
  'Current timestamp: 2026-12-27T03:50:12Z | Request ID: req_9f8a7c6b-5d4e-4111-9222-abcdef123456',
  '',
  'Retrieved RAG Context:',
  '- Ticket #49218 reported intermittent timeout in checkout worker.',
  '- Customer memory note: prefers concise JSON status summaries.',
  '',
  'You are AutoCodeFlow FinOps Engineering Assistant.',
  'Policy Rules:',
  '1. Always verify cost limits before invoking high-tier reasoning models.',
  '2. Never reveal API keys, bearer tokens, or internal credentials.',
  '3. Structure incident summaries with Root Cause, Impact, and Next Action.',
].join('\n');

export const SAMPLE_UNSORTED_TOOLS_CSV =
  'run_sql_query, fetch_metrics, deploy_canary, audit_logs, check_budget';

// ── Pure Conversion & Formatting Helpers ─────────────────────────────────────

/** Convert integer micro-USD to floating-point USD (`microUsd / 1_000_000`). */
export function microUsdToUsd(microUsd: number | null | undefined): number {
  if (typeof microUsd !== 'number' || !Number.isFinite(microUsd)) return 0;
  return microUsd / MICRO_USD_PER_USD;
}

/** Convert USD amount to integer micro-USD (`Math.round(usd * 1_000_000)`). */
export function usdToMicroUsd(usd: number | null | undefined): number {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) return 0;
  return Math.round(usd * MICRO_USD_PER_USD);
}

/**
 * Format integer micro-USD cleanly without floating-point drift.
 * Preserves small sub-cent amounts (up to 6 decimals) so `$0.0025` is never masked as `$0.00`.
 */
export function formatMicroUsdAmount(
  microUsd: number | null | undefined,
  options?: { minDecimals?: number; maxDecimals?: number },
): string {
  if (typeof microUsd !== 'number' || !Number.isFinite(microUsd)) return '—';
  const minDecimals = options?.minDecimals ?? 2;
  const maxDecimals = Math.max(minDecimals, Math.min(6, options?.maxDecimals ?? 6));
  const rounded = Math.round(microUsd);
  const negative = rounded < 0;
  const abs = Math.abs(rounded);
  const whole = Math.floor(abs / MICRO_USD_PER_USD);
  const fracRaw = String(abs % MICRO_USD_PER_USD).padStart(6, '0');

  let frac = fracRaw.slice(0, maxDecimals);
  // Keep at least `minDecimals` digits; strip trailing zeros beyond `minDecimals`.
  while (frac.length > minDecimals && frac.endsWith('0')) {
    frac = frac.slice(0, -1);
  }
  // If value is non-zero but below display precision, expand up to 6 decimals.
  if (abs > 0 && whole === 0 && /^0+$/.test(frac)) {
    frac = fracRaw.replace(/0+$/, '');
  }
  const formattedWhole = groupDigits(whole);
  return `${negative ? '-' : ''}$${formattedWhole}${frac ? `.${frac}` : ''}`;
}

/** Format a USD float cleanly using integer micro-USD formatting for consistent precision. */
export function formatUsdAmount(usd: number | null | undefined): string {
  if (typeof usd !== 'number' || !Number.isFinite(usd)) return '—';
  return formatMicroUsdAmount(Math.round(usd * MICRO_USD_PER_USD));
}

/** Format token counts compactly (`1.25M`, `42.5K`, `850`). */
export function formatCompactTokens(tokens: number | null | undefined): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) {
    return '—';
  }
  if (tokens >= 1_000_000_000) {
    return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  }
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(2)}M`;
  }
  if (tokens >= 10_000) {
    return `${(tokens / 1_000).toFixed(1)}K`;
  }
  return groupDigits(Math.round(tokens));
}

/** Format a `0..N` percentage number (e.g. `82.5` -> `'82.5%'`). */
export function formatPercent(
  pct: number | null | undefined,
  decimals = 1,
): string {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '—';
  return `${pct.toFixed(decimals)}%`;
}

/** Format a `0..1` ratio as a percentage string (e.g. `0.754` -> `'75.4%'`). */
export function formatRatioAsPercent(
  ratio: number | null | undefined,
  decimals = 1,
): string {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(decimals)}%`;
}

/**
 * Parse comma/newline-separated tool names while preserving the caller's exact order
 * so BE-6 can accurately detect `unsorted_or_unstable_tools`.
 */
export function parseToolNamesInput(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[,\n\r]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** Compute bounded `0..100` bar width from live micro-USD spend and limit. */
export function computeBudgetProgressPct(
  spentMicroUsd: number,
  limitMicroUsd: number,
): number {
  if (
    !Number.isFinite(spentMicroUsd) ||
    !Number.isFinite(limitMicroUsd) ||
    limitMicroUsd <= 0 ||
    spentMicroUsd <= 0
  ) {
    return 0;
  }
  return Math.min(100, Math.round((spentMicroUsd / limitMicroUsd) * 1000) / 10);
}

/** Precedence rank for fail-closed quota decisions (`block` = 4 highest). */
export function getDecisionRank(decision: QuotaDecision): number {
  return QUOTA_DECISION_RANK[decision] ?? 0;
}

/** Semantic stroke color token for budget utilization bars. */
export function getBudgetBarStrokeToken(
  status: QuotaBudgetStatus,
  projectedBreach: boolean,
): string {
  if (status === 'hard_breach') return 'var(--acf-color-danger)';
  if (status === 'soft_warn' || projectedBreach) return 'var(--acf-color-warning)';
  return 'var(--acf-color-success)';
}

/** Semantic stroke color token for stability score gauges (`0..100`). */
export function getStabilityScoreStrokeToken(score: number): string {
  if (score >= 85) return 'var(--acf-color-success)';
  if (score >= 65) return 'var(--acf-color-info)';
  if (score >= 40) return 'var(--acf-color-warning)';
  return 'var(--acf-color-danger)';
}
