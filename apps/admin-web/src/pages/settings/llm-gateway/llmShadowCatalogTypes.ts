/**
 * LLM Gateway Shadow-Traffic Canary & Model Catalog Auto-Sync / Off-Peak Tariff
 * shared types, constants, and pure calculation/formatting utilities.
 *
 * Mirrors:
 * - `apps/admin-api/src/modules/llm-gateway/shadow/**`
 * - `apps/admin-api/src/modules/llm-gateway/catalog-sync/**`
 *
 * All interface/type definitions live here and are re-exported strictly via
 * `export type` from `apps/admin-web/src/api/llmShadowCatalog.ts` to keep
 * `check-web-type-drift` at 0.
 */

export type LlmShadowCatalogBiFn = (zh: string, en: string) => string;

export type LlmShadowCatalogSectionKey = 'shadow' | 'catalog';

export interface LlmShadowAndCatalogPanelProps {
  /** Compact spacing mode when embedded inside nested settings tabs. */
  compact?: boolean;
  /** Initial active section tab (defaults to `'shadow'`). */
  defaultSection?: LlmShadowCatalogSectionKey;
}

// ── Shared Constants & Enums ────────────────────────────────────────────────

export const SHADOW_WINDOW_PRESETS = [6, 24, 72, 168] as const;
export type ShadowReportWindowHours = (typeof SHADOW_WINDOW_PRESETS)[number];

export const SHADOW_SAMPLE_STATUSES = ['ok', 'timeout', 'error'] as const;
export type ShadowSampleStatus = (typeof SHADOW_SAMPLE_STATUSES)[number];

export const SHADOW_AUTO_PAUSE_REASONS = ['daily_budget_exhausted'] as const;
export type ShadowAutoPauseReason = (typeof SHADOW_AUTO_PAUSE_REASONS)[number];

export const CATALOG_EFFORT_LEVELS = ['low', 'medium', 'high', 'max'] as const;
export type CatalogEffortLevel = (typeof CATALOG_EFFORT_LEVELS)[number];

export const CATALOG_PRICING_SOURCES = [
  'model_price_table',
  'bundled_catalog',
] as const;
export type CatalogPricingSource = (typeof CATALOG_PRICING_SOURCES)[number];

export const GATEWAY_SPEND_CAP_PERIODS = ['day', 'month', 'total'] as const;
export type GatewaySpendCapPeriod = (typeof GATEWAY_SPEND_CAP_PERIODS)[number];

export const CATALOG_DIFF_KINDS = [
  'all',
  'added',
  'updated',
  'skipped_locked',
  'unmatched',
] as const;
export type CatalogDiffFilterKind = (typeof CATALOG_DIFF_KINDS)[number];

export const MIN_SHADOW_SAMPLE_RATE_PCT = 1;
export const MAX_SHADOW_SAMPLE_RATE_PCT = 100;
export const DEFAULT_SHADOW_SAMPLE_RATE_PCT = 10;
export const DEFAULT_SHADOW_DAILY_CAP_MICRO_USD = 5_000_000; // $5.00 / day
export const MAX_SHADOW_NAME_LENGTH = 120;
export const MAX_SHADOW_ALIAS_LENGTH = 120;
export const MAX_SHADOW_MODEL_LENGTH = 160;

export const SHADOW_SOURCE_ALIAS_PRESETS = [
  'fast',
  'balanced',
  'reasoning',
  'coding',
  'default',
] as const;

export const DEFAULT_ESTIMATOR_INPUT_TOKENS = 1_000_000;
export const DEFAULT_ESTIMATOR_OUTPUT_TOKENS = 200_000;
export const DEFAULT_ESTIMATOR_CACHED_TOKENS = 0;

export const MICRO_USD_PER_USD = 1_000_000;

// ── Shadow-Traffic Canary Contracts (`/api/admin/llm-gateway/shadow`) ───────

export interface LlmShadowRuleView {
  id: string;
  name: string;
  sourceAlias: string;
  shadowTargetModel: string;
  sampleRatePct: number;
  maxDailyCostMicroUsd: number;
  spentTodayMicroUsd: number;
  spentDayKey: string | null;
  enabled: boolean;
  expiresAt: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface LlmShadowRuleListResponse {
  items: LlmShadowRuleView[];
  total: number;
}

export interface ListShadowRulesParams {
  sourceAlias?: string;
  enabled?: boolean;
  page?: number;
  pageSize?: number;
}

export interface CreateLlmShadowRulePayload {
  name: string;
  sourceAlias: string;
  shadowTargetModel: string;
  sampleRatePct?: number;
  maxDailyCostMicroUsd?: number;
  enabled?: boolean;
  expiresAt?: string | null;
}

export interface UpdateLlmShadowRulePayload {
  name?: string;
  sourceAlias?: string;
  shadowTargetModel?: string;
  sampleRatePct?: number;
  maxDailyCostMicroUsd?: number;
  enabled?: boolean;
  expiresAt?: string | null;
}

export interface DeleteLlmShadowRuleResponse {
  deleted: true;
  id: string;
}

export interface LlmShadowSampleView {
  id: string;
  ruleId: string;
  primaryModel: string;
  shadowModel: string;
  primaryLatencyMs: number;
  shadowLatencyMs: number;
  primaryCostMicroUsd: number;
  shadowCostMicroUsd: number;
  finishReasonMatch: boolean;
  schemaValid: boolean;
  maskedDiffPreview: string | null;
  status: ShadowSampleStatus;
  createdAt: string;
}

export interface RecordLlmShadowSamplePayload {
  primaryModel: string;
  shadowModel?: string;
  primaryLatencyMs: number;
  shadowLatencyMs: number;
  primaryCostMicroUsd?: number;
  shadowCostMicroUsd?: number;
  finishReasonMatch?: boolean;
  schemaValid?: boolean;
  maskedDiffPreview?: string | null;
  status?: ShadowSampleStatus;
}

export interface RecordLlmShadowSampleResponse {
  sample: LlmShadowSampleView;
  rule: LlmShadowRuleView;
  autoPaused: boolean;
  autoPauseReason: ShadowAutoPauseReason | null;
}

export interface LlmShadowReportRuleSummary {
  ruleId: string;
  name: string;
  sourceAlias: string;
  shadowTargetModel: string;
  enabled: boolean;
  sampleRatePct: number;
  maxDailyCostMicroUsd: number;
  spentTodayMicroUsd: number;
  expiresAt: string | null;
  sampleCount: number;
  primaryP50Ms: number;
  primaryP95Ms: number;
  shadowP50Ms: number;
  shadowP95Ms: number;
  /** Positive = shadow cheaper, negative = shadow costlier, 0 if primary total cost is 0. */
  estimatedSavingsPct: number;
  primaryTotalCostMicroUsd: number;
  shadowTotalCostMicroUsd: number;
  schemaPassRatePct: number;
  finishParityPct: number;
  errorRatePct: number;
  recentSamples: LlmShadowSampleView[];
}

export interface LlmShadowReportResponse {
  windowHours: number;
  generatedAt: string;
  rulesSummary: LlmShadowReportRuleSummary[];
}

export interface GetShadowReportsParams {
  ruleId?: string;
  sourceAlias?: string;
  windowHours?: number;
}

// ── Model Catalog Auto-Sync & Off-Peak Tariff (`/api/admin/llm-gateway/catalog`)

export interface BundledCatalogModel {
  modelPattern: string;
  family: string;
  vendor: string;
  contextWindow: number;
  maxOutputTokens: number;
  visionSupported: boolean;
  toolCallingSupported: boolean;
  reasoningSupported: boolean;
  promptCacheSupported: boolean;
  effortLevels: CatalogEffortLevel[];
  defaultInputMicroUsdPer1M: number;
  defaultOutputMicroUsdPer1M: number;
  defaultCacheReadMicroUsdPer1M: number | null;
}

export interface OffPeakTariffWindow {
  name?: string;
  modelPattern?: string;
  timezone: string;
  startTime: string;
  endTime: string;
  multiplier: number;
  daysOfWeek?: number[];
}

export interface ActiveOffPeakTemplate {
  name: string;
  modelPattern: string;
  timezone: string;
  startTime: string;
  endTime: string;
  multiplier: number;
  discountPercent: number;
  evaluatedLocalTime: string;
}

export interface ActiveOffPeakStatus {
  evaluatedAt: string;
  activeTemplates: ActiveOffPeakTemplate[];
}

export interface BundledCatalogResponse {
  catalogVersion: string;
  models: BundledCatalogModel[];
  offPeakTemplates: OffPeakTariffWindow[];
  activeOffPeakNow: ActiveOffPeakStatus;
}

export interface CatalogCapabilitySnapshot {
  contextWindow: number | null;
  visionSupported: boolean;
  maxOutputTokens: number | null;
  toolCallingSupported: boolean;
  reasoningSupported: boolean;
  promptCacheSupported: boolean;
  effortLevels: CatalogEffortLevel[];
  lockedByAdmin: boolean;
}

export interface CatalogSyncPayload {
  dryRun?: boolean;
  overwriteUnlockedOnly?: boolean;
  includeProviderProbe?: boolean;
  seedMissingPrices?: boolean;
}

export interface CatalogSyncDiffItem {
  capabilityKey: string;
  providerId: string;
  model: string;
  matchedPattern: string;
  family: string;
  vendor: string;
  before: CatalogCapabilitySnapshot | null;
  after: CatalogCapabilitySnapshot;
  changedFields: string[];
  defaultInputMicroUsdPer1M: number;
  defaultOutputMicroUsdPer1M: number;
  hasConfiguredPrice: boolean;
  priceSeeded?: boolean;
}

export interface CatalogSyncSkippedLockedItem {
  capabilityKey: string;
  providerId: string;
  model: string;
  matchedPattern: string;
  reason: 'locked_by_admin';
  current: CatalogCapabilitySnapshot;
  proposed: CatalogCapabilitySnapshot;
}

export interface CatalogSyncUnmatchedItem {
  capabilityKey: string;
  providerId: string;
  model: string;
  reason: 'no_bundled_pattern_match';
}

export interface CatalogSyncProbeResult {
  providerId: string;
  ok: boolean;
  discoveredModel: string | null;
  latencyMs: number;
  errorCode: string | null;
  message: string;
}

export interface CatalogSyncResponse {
  dryRun: boolean;
  catalogVersion: string;
  overwriteUnlockedOnly: boolean;
  added: CatalogSyncDiffItem[];
  updated: CatalogSyncDiffItem[];
  skippedLocked: CatalogSyncSkippedLockedItem[];
  unmatchedModels: CatalogSyncUnmatchedItem[];
  unchangedCount: number;
  probeResults?: CatalogSyncProbeResult[];
  syncedAt: string;
}

export interface TariffPreviewPayload {
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  at?: string;
  offPeakWindows?: OffPeakTariffWindow[];
}

export interface TariffPreviewPricingRates {
  inputMicroUsdPer1M: number;
  outputMicroUsdPer1M: number;
  cacheReadMicroUsdPer1M: number;
}

export interface TariffPreviewTokens {
  inputTokens: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface TariffPreviewOffPeak {
  isOffPeak: boolean;
  multiplier: number;
  discountPercent: number;
  evaluatedAt: string;
  evaluatedLocalTime: string;
  matchedWindow: OffPeakTariffWindow | null;
  matchedWindows: OffPeakTariffWindow[];
}

export interface TariffPreviewBaseCost {
  inputMicroUsd: number;
  outputMicroUsd: number;
  totalMicroUsd: number;
  totalUsd: number;
  cacheSavingsMicroUsd: number;
}

export interface TariffPreviewDiscountedCost {
  inputMicroUsd: number;
  outputMicroUsd: number;
  totalMicroUsd: number;
  totalUsd: number;
  offPeakSavingsMicroUsd: number;
  totalSavingsMicroUsd: number;
}

export interface TariffPreviewResponse {
  modelId: string;
  matchedPattern: string | null;
  pricingSource: CatalogPricingSource;
  pricingRates: TariffPreviewPricingRates;
  tokens: TariffPreviewTokens;
  offPeak: TariffPreviewOffPeak;
  baseCost: TariffPreviewBaseCost;
  discountedCost: TariffPreviewDiscountedCost;
}

export interface GatewaySelfServiceKeyLimit {
  apiKeyId: number;
  name: string;
  keyPrefix: string;
  scope: string;
  enabled: boolean;
  expiresAt: string | null;
  allowedModels: string[] | null;
  requestsPerMinute: number | null;
  maxConcurrentRequests: number | null;
  spendCapPeriod: GatewaySpendCapPeriod | null;
  spendCapMicroUsd: number | null;
  spendMicroUsd: number;
  remainingMicroUsd: number | null;
  utilizationRatio: number | null;
  callCount: number;
}

export interface GatewayMyLimitsResponse {
  userId: number;
  totalKeys: number;
  activeKeys: number;
  totalSpendMicroUsd: number;
  totalSpendUsd: number;
  keys: GatewaySelfServiceKeyLimit[];
  generatedAt: string;
}

// ── Unified View Models & Pure Helpers ──────────────────────────────────────

export interface NormalizedCatalogDiffRow {
  key: string;
  kind: Exclude<CatalogDiffFilterKind, 'all'>;
  capabilityKey: string;
  providerId: string;
  model: string;
  matchedPattern: string | null;
  family: string | null;
  vendor: string | null;
  before: CatalogCapabilitySnapshot | null;
  after: CatalogCapabilitySnapshot | null;
  changedFields: string[];
  defaultInputMicroUsdPer1M: number | null;
  defaultOutputMicroUsdPer1M: number | null;
  hasConfiguredPrice: boolean | null;
  priceSeeded: boolean;
  reason: string | null;
}

export interface LatencyDeltaSummary {
  deltaMs: number | null;
  label: string;
  direction: 'faster' | 'slower' | 'equal' | 'none';
}

export function formatMicroUsd(microUsd: number | null | undefined): string {
  if (microUsd == null || !Number.isFinite(microUsd)) return '—';
  const usd = microUsd / MICRO_USD_PER_USD;
  if (usd === 0) return '$0.00';
  const sign = usd < 0 ? '-' : '';
  const abs = Math.abs(usd);
  if (abs < 0.01) return `${sign}$${abs.toFixed(4)}`;
  if (abs < 100) return `${sign}$${abs.toFixed(2)}`;
  return `${sign}$${abs.toFixed(1)}`;
}

export function formatSignedMicroUsd(
  microUsd: number | null | undefined,
): string {
  if (microUsd == null || !Number.isFinite(microUsd)) return '—';
  if (microUsd === 0) return '$0.00';
  const formatted = formatMicroUsd(Math.abs(microUsd));
  return microUsd > 0 ? `+${formatted}` : `-${formatted}`;
}

export function formatPricePer1M(
  microUsdPer1M: number | null | undefined,
): string {
  if (microUsdPer1M == null || !Number.isFinite(microUsdPer1M)) return '—';
  const usd = microUsdPer1M / MICRO_USD_PER_USD;
  if (usd === 0) return '$0.00';
  if (usd < 0.1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export function microUsdToUsd(microUsd: number): number {
  if (!Number.isFinite(microUsd)) return 0;
  return Number((microUsd / MICRO_USD_PER_USD).toFixed(4));
}

export function usdToMicroUsd(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Math.round(usd * MICRO_USD_PER_USD);
}

export function formatPercent(
  pct: number | null | undefined,
  digits = 1,
): string {
  if (pct == null || !Number.isFinite(pct)) return '—';
  return `${pct.toFixed(digits)}%`;
}

export function formatCompactTokens(tokens: number | null | undefined): string {
  if (tokens == null || !Number.isFinite(tokens)) return '—';
  const abs = Math.abs(tokens);
  if (abs >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(2)}M`;
  }
  if (abs >= 1_000) {
    const k = tokens / 1_000;
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  return String(Math.round(tokens));
}

export function computeDailyBudgetUsagePct(
  spentMicroUsd: number,
  capMicroUsd: number,
): number {
  if (!Number.isFinite(capMicroUsd) || capMicroUsd <= 0) return 0;
  if (!Number.isFinite(spentMicroUsd) || spentMicroUsd <= 0) return 0;
  return Math.min(100, Math.round((spentMicroUsd / capMicroUsd) * 100));
}

export function isDailyBudgetExhausted(rule: {
  maxDailyCostMicroUsd: number;
  spentTodayMicroUsd: number;
}): boolean {
  return (
    rule.maxDailyCostMicroUsd > 0 &&
    rule.spentTodayMicroUsd >= rule.maxDailyCostMicroUsd
  );
}

export function computeLatencyDelta(
  primaryMs: number | null | undefined,
  shadowMs: number | null | undefined,
): LatencyDeltaSummary {
  if (
    primaryMs == null ||
    shadowMs == null ||
    !Number.isFinite(primaryMs) ||
    !Number.isFinite(shadowMs) ||
    (primaryMs === 0 && shadowMs === 0)
  ) {
    return { deltaMs: null, label: '—', direction: 'none' };
  }
  const deltaMs = Math.round(shadowMs - primaryMs);
  if (deltaMs === 0) {
    return { deltaMs: 0, label: '0ms', direction: 'equal' };
  }
  const abs = Math.abs(deltaMs);
  const formatted =
    abs >= 1000 ? `${(abs / 1000).toFixed(2)}s` : `${abs}ms`;
  return {
    deltaMs,
    label: deltaMs < 0 ? `-${formatted}` : `+${formatted}`,
    direction: deltaMs < 0 ? 'faster' : 'slower',
  };
}

/**
 * Projects 30-day cost delta (`shadow - primary`) in micro-USD from a rolling
 * report window. Negative values indicate projected monthly savings; positive
 * values indicate projected monthly overhead.
 */
export function computeProjectedMonthlyCostDeltaMicroUsd(
  primaryTotalCostMicroUsd: number,
  shadowTotalCostMicroUsd: number,
  windowHours: number,
): number | null {
  if (
    !Number.isFinite(primaryTotalCostMicroUsd) ||
    !Number.isFinite(shadowTotalCostMicroUsd) ||
    !Number.isFinite(windowHours) ||
    windowHours <= 0
  ) {
    return null;
  }
  if (primaryTotalCostMicroUsd === 0 && shadowTotalCostMicroUsd === 0) {
    return 0;
  }
  const windowDelta = shadowTotalCostMicroUsd - primaryTotalCostMicroUsd;
  return Math.round((windowDelta / windowHours) * 24 * 30);
}

export function isOvernightWindow(startTime: string, endTime: string): boolean {
  const start = parseHhMmToMinutes(startTime);
  const end = parseHhMmToMinutes(endTime);
  if (start == null || end == null) return false;
  return start > end;
}

export function parseHhMmToMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min)) return null;
  if (h === 24 && min === 0) return 1440;
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

const WEEKDAY_NAMES_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_NAMES_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const INTL_SHORT_WEEKDAY_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function formatDaysOfWeek(
  days: number[] | undefined,
  bi: LlmShadowCatalogBiFn,
): string {
  if (!days || days.length === 0 || days.length === 7) {
    return bi('每日', 'Daily');
  }
  const valid = [...new Set(days)]
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    .sort((a, b) => a - b);
  if (valid.length === 0 || valid.length === 7) {
    return bi('每日', 'Daily');
  }
  if (valid.join(',') === '1,2,3,4,5') {
    return bi('工作日 (周一至周五)', 'Weekdays (Mon-Fri)');
  }
  if (valid.join(',') === '0,6') {
    return bi('周末 (周六/周日)', 'Weekends (Sat-Sun)');
  }
  return valid
    .map((d) => bi(WEEKDAY_NAMES_ZH[d], WEEKDAY_NAMES_EN[d]))
    .join(', ');
}

function readTzParts(
  epochMs: number,
  timeZone: string,
): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
} | null {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
    });
    const parts = formatter.formatToParts(new Date(epochMs));
    const map = new Map<string, string>();
    for (const part of parts) {
      map.set(part.type, part.value);
    }
    const year = Number(map.get('year'));
    const month = Number(map.get('month'));
    const day = Number(map.get('day'));
    let hour = Number(map.get('hour'));
    if (hour === 24) hour = 0;
    const minute = Number(map.get('minute'));
    const weekday = INTL_SHORT_WEEKDAY_TO_INDEX[map.get('weekday') ?? ''] ?? 0;
    if (
      !Number.isFinite(year) ||
      !Number.isFinite(month) ||
      !Number.isFinite(day)
    ) {
      return null;
    }
    return { year, month, day, hour, minute, weekday };
  } catch {
    return null;
  }
}

/**
 * Computes a deterministic ISO-8601 UTC timestamp whose wall-clock time in
 * `window.timezone` falls cleanly inside `[startTime, endTime)` and satisfies
 * `daysOfWeek` (when constrained). Used by the interactive Off-Peak Tariff
 * Estimator so operators can simulate off-peak pricing at any hour of the day.
 */
export function computeSampleIsoForOffPeakWindow(
  window: OffPeakTariffWindow,
  referenceDate: Date = new Date(),
): string {
  const startMins = parseHhMmToMinutes(window.startTime) ?? 0;
  const endMinsRaw = parseHhMmToMinutes(window.endTime) ?? 1440;
  const adjustedEnd =
    endMinsRaw <= startMins ? endMinsRaw + 1440 : endMinsRaw;
  const duration = Math.max(1, adjustedEnd - startMins);
  const offsetInside = Math.min(30, Math.floor(duration / 2));
  const targetMinsOfDay = (startMins + offsetInside) % 1440;
  const targetHour = Math.floor(targetMinsOfDay / 60);
  const targetMinute = targetMinsOfDay % 60;

  const baseDate = new Date(
    Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate(),
      targetHour,
      targetMinute,
      0,
    ),
  );

  const allowedDays =
    window.daysOfWeek && window.daysOfWeek.length > 0
      ? new Set(window.daysOfWeek)
      : null;

  for (let dayOffset = 0; dayOffset < 8; dayOffset += 1) {
    const roughMs = baseDate.getTime() + dayOffset * 86_400_000;
    const tzProbe = readTzParts(roughMs, window.timezone);
    if (!tzProbe) {
      return new Date(roughMs).toISOString();
    }
    const desiredLocalAsUtc = Date.UTC(
      tzProbe.year,
      tzProbe.month - 1,
      tzProbe.day,
      targetHour,
      targetMinute,
      0,
    );
    const actualLocalAsUtc = Date.UTC(
      tzProbe.year,
      tzProbe.month - 1,
      tzProbe.day,
      tzProbe.hour,
      tzProbe.minute,
      0,
    );
    const refinedMs = roughMs + (desiredLocalAsUtc - actualLocalAsUtc);
    const verified = readTzParts(refinedMs, window.timezone);
    if (!verified) {
      return new Date(refinedMs).toISOString();
    }
    if (!allowedDays || allowedDays.has(verified.weekday)) {
      return new Date(refinedMs).toISOString();
    }
  }

  return baseDate.toISOString();
}

export function normalizeSyncDiffRows(
  syncResult: CatalogSyncResponse | null,
): NormalizedCatalogDiffRow[] {
  if (!syncResult) return [];
  const rows: NormalizedCatalogDiffRow[] = [];

  for (const item of syncResult.added) {
    rows.push({
      key: `added:${item.capabilityKey}`,
      kind: 'added',
      capabilityKey: item.capabilityKey,
      providerId: item.providerId,
      model: item.model,
      matchedPattern: item.matchedPattern,
      family: item.family,
      vendor: item.vendor,
      before: item.before,
      after: item.after,
      changedFields: item.changedFields,
      defaultInputMicroUsdPer1M: item.defaultInputMicroUsdPer1M,
      defaultOutputMicroUsdPer1M: item.defaultOutputMicroUsdPer1M,
      hasConfiguredPrice: item.hasConfiguredPrice,
      priceSeeded: Boolean(item.priceSeeded),
      reason: null,
    });
  }

  for (const item of syncResult.updated) {
    rows.push({
      key: `updated:${item.capabilityKey}`,
      kind: 'updated',
      capabilityKey: item.capabilityKey,
      providerId: item.providerId,
      model: item.model,
      matchedPattern: item.matchedPattern,
      family: item.family,
      vendor: item.vendor,
      before: item.before,
      after: item.after,
      changedFields: item.changedFields,
      defaultInputMicroUsdPer1M: item.defaultInputMicroUsdPer1M,
      defaultOutputMicroUsdPer1M: item.defaultOutputMicroUsdPer1M,
      hasConfiguredPrice: item.hasConfiguredPrice,
      priceSeeded: Boolean(item.priceSeeded),
      reason: null,
    });
  }

  for (const item of syncResult.skippedLocked) {
    rows.push({
      key: `locked:${item.capabilityKey}`,
      kind: 'skipped_locked',
      capabilityKey: item.capabilityKey,
      providerId: item.providerId,
      model: item.model,
      matchedPattern: item.matchedPattern,
      family: null,
      vendor: null,
      before: item.current,
      after: item.proposed,
      changedFields: [],
      defaultInputMicroUsdPer1M: null,
      defaultOutputMicroUsdPer1M: null,
      hasConfiguredPrice: null,
      priceSeeded: false,
      reason: item.reason,
    });
  }

  for (const item of syncResult.unmatchedModels) {
    rows.push({
      key: `unmatched:${item.capabilityKey}`,
      kind: 'unmatched',
      capabilityKey: item.capabilityKey,
      providerId: item.providerId,
      model: item.model,
      matchedPattern: null,
      family: null,
      vendor: null,
      before: null,
      after: null,
      changedFields: [],
      defaultInputMicroUsdPer1M: null,
      defaultOutputMicroUsdPer1M: null,
      hasConfiguredPrice: null,
      priceSeeded: false,
      reason: item.reason,
    });
  }

  return rows;
}

/**
 * Strips glob wildcards from a bundled catalog pattern to produce a clean
 * sample model ID for the interactive tariff estimator dropdown.
 */
export function patternToSampleModelId(pattern: string): string {
  const cleaned = pattern.replace(/\*+$/g, '').replace(/[-_]+$/g, '');
  return cleaned || pattern;
}

export function formatCapabilityFieldLabel(
  field: string,
  bi: LlmShadowCatalogBiFn,
): string {
  switch (field) {
    case 'contextWindow':
      return bi('上下文窗口', 'Context Window');
    case 'maxOutputTokens':
      return bi('最大输出', 'Max Output');
    case 'visionSupported':
      return bi('视觉理解', 'Vision');
    case 'toolCallingSupported':
      return bi('工具调用', 'Tool Calling');
    case 'reasoningSupported':
      return bi('深度推理', 'Reasoning');
    case 'promptCacheSupported':
      return bi('提示缓存', 'Prompt Cache');
    case 'effortLevels':
      return bi('推理档位', 'Effort Levels');
    default:
      return field;
  }
}
