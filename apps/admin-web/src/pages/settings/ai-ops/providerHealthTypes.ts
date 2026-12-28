/**
 * Live Model Provider Health & Quota Burn Board types, constants, and formatters.
 *
 * Mirrors `apps/admin-api/src/modules/ai/provider-health/provider-health.types.ts`
 * and `dto/provider-health.dto.ts`. Re-exported strictly via `export type` from
 * `apps/admin-web/src/api/providerHealth.ts` to keep `check-web-type-drift` at 0.
 */

export type ProviderHealthBiFn = (zh: string, en: string) => string;

export const CIRCUIT_STATES = ['closed', 'half_open', 'open'] as const;
export type CircuitState = (typeof CIRCUIT_STATES)[number];

export const CIRCUIT_ACTIONS = ['trip', 'reset', 'half_open'] as const;
export type CircuitAction = (typeof CIRCUIT_ACTIONS)[number];

export const PROVIDER_STATUS_LEVELS = [
  'healthy',
  'degraded',
  'critical',
] as const;
export type ProviderStatusLevel = (typeof PROVIDER_STATUS_LEVELS)[number];

export const BURN_ALERT_SEVERITIES = ['warning', 'critical'] as const;
export type BurnAlertSeverity = (typeof BURN_ALERT_SEVERITIES)[number];

export const QUOTA_BURN_WINDOW_PRESETS = [6, 24, 72, 168] as const;
export type QuotaBurnWindowHours = (typeof QUOTA_BURN_WINDOW_PRESETS)[number];

export const MIN_CIRCUIT_TTL_SECONDS = 30;
export const MAX_CIRCUIT_TTL_SECONDS = 86_400;
export const DEFAULT_CIRCUIT_TTL_SECONDS = 300;
export const DEFAULT_HALF_OPEN_TTL_SECONDS = 120;
export const MAX_CIRCUIT_REASON_LENGTH = 300;

export interface ProviderHealthBoardItem {
  providerId: string;
  providerName: string;
  baseUrlHost: string;
  circuitState: CircuitState;
  activeKeys: number;
  cooledDownKeys: number;
  disabledKeys: number;
  errorRate5m: number;
  errorRate1h: number;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  avgTps: number | null;
  spendTodayMicroUsd: number;
  dailyBudgetMicroUsd: number | null;
  projectedExhaustionHours: number | null;
  statusLevel: ProviderStatusLevel;
}

export interface ProviderHealthBoardResponse {
  providers: ProviderHealthBoardItem[];
  totalProviders: number;
  healthyCount: number;
  degradedCount: number;
  criticalCount: number;
  openCircuitCount: number;
  generatedAt: string;
}

export interface UpdateProviderCircuitPayload {
  action: CircuitAction;
  reason?: string;
  ttlSeconds?: number;
}

export interface ProviderCircuitUpdateResponse {
  providerId: string;
  action: CircuitAction;
  previousState: CircuitState;
  circuitState: CircuitState;
  reason: string | null;
  ttlSeconds: number | null;
  expiresAt: string | null;
  affectedKeys: number;
  updatedAt: string;
}

export interface ProviderQuotaBurnItem {
  providerId: string;
  providerName: string;
  baseUrlHost: string;
  windowHours: number;
  windowSpendMicroUsd: number;
  windowTokens: number;
  windowCalls: number;
  unpricedCalls: number;
  hourlyBurnMicroUsd: number;
  hourlyTokens: number;
  recentHourlyBurnMicroUsd: number;
  baselineHourlyBurnMicroUsd: number;
  recentHourlyTokens: number;
  baselineHourlyTokens: number;
  burnMultiplier: number;
  isBurnSpike: boolean;
  spendTodayMicroUsd: number;
  dailyBudgetMicroUsd: number | null;
  spendMonthMicroUsd: number;
  monthlyBudgetMicroUsd: number | null;
  projectedDailyExhaustionHours: number | null;
  projectedMonthlyExhaustionHours: number | null;
  projectedExhaustionHours: number | null;
  projectedExhaustionAt: string | null;
}

export interface QuotaBurnSpikeAlert {
  providerId: string;
  providerName: string;
  severity: BurnAlertSeverity;
  burnMultiplier: number;
  recentHourlyBurnMicroUsd: number;
  baselineHourlyBurnMicroUsd: number;
  recentHourlyTokens: number;
  baselineHourlyTokens: number;
  projectedExhaustionHours: number | null;
  message: string;
}

export interface QuotaBurnBoardResponse {
  windowHours: number;
  generatedAt: string;
  totalHourlyBurnMicroUsd: number;
  totalHourlyTokens: number;
  spikeAlertCount: number;
  providers: ProviderQuotaBurnItem[];
  alerts: QuotaBurnSpikeAlert[];
}

export function formatMicroUsd(microUsd: number | null | undefined): string {
  if (microUsd == null || !Number.isFinite(microUsd)) return '—';
  const usd = microUsd / 1_000_000;
  if (usd === 0) return '$0.00';
  const abs = Math.abs(usd);
  if (abs < 0.01) return `$${usd.toFixed(4)}`;
  if (abs < 100) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(1)}`;
}

export function formatErrorRatePct(ratio: number | null | undefined): string {
  if (ratio == null || !Number.isFinite(ratio)) return '—';
  const pct = Math.max(0, Math.min(100, ratio * 100));
  return `${pct.toFixed(1)}%`;
}

export function formatCompactNumber(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.round(value));
}

export function formatTtftMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatTps(tps: number | null | undefined): string {
  if (tps == null || !Number.isFinite(tps)) return '—';
  return `${tps.toFixed(1)} tok/s`;
}

export function formatExhaustionEta(
  hours: number | null | undefined,
  bi: ProviderHealthBiFn,
): string {
  if (hours == null || !Number.isFinite(hours)) {
    return bi('无耗尽风险', 'No ETA');
  }
  if (hours <= 0) {
    return bi('已耗尽', 'Exhausted');
  }
  if (hours < 1) {
    const mins = Math.max(1, Math.round(hours * 60));
    return bi(`约 ${mins} 分钟`, `~${mins}m`);
  }
  if (hours < 48) {
    return bi(`约 ${hours.toFixed(1)} 小时`, `~${hours.toFixed(1)}h`);
  }
  const days = hours / 24;
  return bi(`约 ${days.toFixed(1)} 天`, `~${days.toFixed(1)}d`);
}

export function computeBudgetUsagePct(
  spendMicroUsd: number,
  dailyBudgetMicroUsd: number | null,
): number | null {
  if (
    dailyBudgetMicroUsd == null ||
    !Number.isFinite(dailyBudgetMicroUsd) ||
    dailyBudgetMicroUsd <= 0
  ) {
    return null;
  }
  const raw = (spendMicroUsd / dailyBudgetMicroUsd) * 100;
  return Math.max(0, Math.min(100, Math.round(raw * 10) / 10));
}

export function circuitStateLabel(
  state: CircuitState,
  bi: ProviderHealthBiFn,
): string {
  switch (state) {
    case 'closed':
      return bi('闭合 (Closed)', 'Closed');
    case 'half_open':
      return bi('半开探测 (Half-Open)', 'Half-Open');
    case 'open':
      return bi('已熔断 (Open)', 'Open');
  }
}

export function circuitActionLabel(
  action: CircuitAction,
  bi: ProviderHealthBiFn,
): string {
  switch (action) {
    case 'trip':
      return bi('手动熔断', 'Trip');
    case 'half_open':
      return bi('半开探测', 'Half-Open');
    case 'reset':
      return bi('恢复闭合', 'Reset');
  }
}

export function providerStatusLabel(
  status: ProviderStatusLevel,
  bi: ProviderHealthBiFn,
): string {
  switch (status) {
    case 'healthy':
      return bi('健康', 'Healthy');
    case 'degraded':
      return bi('降级', 'Degraded');
    case 'critical':
      return bi('严重异常', 'Critical');
  }
}
