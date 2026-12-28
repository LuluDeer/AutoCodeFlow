// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1062 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import { AuditService } from "../../audit/audit.service";
import { SystemConfigService } from "../../config/config.service";
import {
  computeCallCostMicroUsd,
  createPriceBook,
  loadModelPriceRows,
  lookupModelPrice,
  mergeConfigPrices,
  MODEL_PRICES_CONFIG_KEYS,
  type PriceBook,
} from "../../cost-attribution/cost-attribution.pricing";
import { AiKeyPoolService, type AiKeyView } from "../ai-key-pool.service";
import {
  AiProviderBudgetService,
  providerBudgetWindowStart,
  usdToMicroUsd,
  type ProviderBudgetStatus,
} from "../ai-provider-budget.service";
import {
  AiProviderHealthService,
  type ProviderHealthView,
} from "../ai-provider-health";
import type { AiProviderEntry } from "../ai-providers";
import { AiService } from "../ai.service";
import { AiUsageLedger } from "../entities/ai-usage-ledger.entity";
import {
  AUDIT_ACTION_CIRCUIT,
  AUDIT_RESOURCE_PROVIDER_HEALTH,
  BURN_SPIKE_CRITICAL_MULTIPLIER,
  BURN_SPIKE_MULTIPLIER_THRESHOLD,
  clampCircuitTtlSeconds,
  clampWindowHours,
  computeBurnMultiplier,
  computeErrorRate,
  computePercentile,
  computeProjectedExhaustionHours,
  DEFAULT_CIRCUIT_TTL_SECONDS,
  DEFAULT_HALF_OPEN_PROBE_TTL_MS,
  DEFAULT_HALF_OPEN_TTL_SECONDS,
  deriveStatusLevel,
  MAX_CIRCUIT_STORE_ENTRIES,
  MIN_DAY_ELAPSED_HOURS_FOR_RATE,
  PROVIDER_ID_RE,
  resolveCircuitRecord,
  round2,
  sanitizeBaseUrlHost,
  sanitizeCircuitReason,
  type CircuitActor,
  type CircuitState,
  type ProviderCircuitRecord,
  type ProviderCircuitUpdateResponse,
  type ProviderHealthBoardItem,
  type ProviderHealthBoardResponse,
  type ProviderQuotaBurnItem,
  type QuotaBurnBoardResponse,
  type QuotaBurnSpikeAlert,
  type UpdateProviderCircuitInput,
} from "./provider-health.types";

interface BoardTelemetrySqlRow {
  providerId: string;
  calls5m: string;
  failed5m: string;
  calls1h: string;
  failed1h: string;
  p50TtftMs: string | number | null;
  p95TtftMs: string | number | null;
  genTokensOut: string;
  genDurationMs: string;
}

interface BoardTelemetryAggregate {
  calls5m: number;
  failed5m: number;
  calls1h: number;
  failed1h: number;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  avgTps: number | null;
}

interface BurnLedgerSqlRow {
  providerId: string;
  model: string;
  windowTokensIn: string;
  windowTokensOut: string;
  windowCachedTokens: string;
  windowCalls: string;
  recentTokensIn: string;
  recentTokensOut: string;
  recentCachedTokens: string;
  recentCalls: string;
  baselineTokensIn: string;
  baselineTokensOut: string;
  baselineCachedTokens: string;
  baselineCalls: string;
}

interface ProviderBurnAccumulator {
  windowSpendMicroUsd: bigint;
  recentSpendMicroUsd: bigint;
  baselineSpendMicroUsd: bigint;
  windowTokens: number;
  recentTokens: number;
  baselineTokens: number;
  windowCalls: number;
  unpricedCalls: number;
}

function toSafeNumber(value: bigint): number {
  if (value <= 0n) return 0;
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  return Number(value > max ? max : value);
}

function toNonNegativeInt(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

function toNullableRoundedMs(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

/**
 * Live Model Provider Health Circuit-Breaker & Quota Burn Board service.
 *
 * Orchestrates real-time provider telemetry, key-pool health, bounded-TTL
 * manual/auto circuit breaking, rolling hourly quota burn rate, exhaustion ETA
 * projections, and burn-spike alerts with zero schema migrations.
 */
@Injectable()
export class ProviderHealthBoardService {
  private readonly logger = new Logger(ProviderHealthBoardService.name);

  /** Bounded in-memory circuit-breaker state per normalized provider ID. */
  private readonly circuits = new Map<string, ProviderCircuitRecord>();

  constructor(
    private readonly aiService: AiService,
    private readonly keyPool: AiKeyPoolService,
    private readonly providerHealth: AiProviderHealthService,
    @InjectRepository(AiUsageLedger)
    private readonly ledgerRepo: Repository<AiUsageLedger>,
    private readonly systemConfig: SystemConfigService,
    @Optional()
    private readonly budgetService?: AiProviderBudgetService,
    @Optional()
    @Inject(AuditService)
    private readonly auditService?: AuditService,
  ) {}

  /**
   * Returns the live operational health board across all configured AI providers
   * and their key pools, telemetry, circuit state, and daily budget exhaustion ETA.
   */
  async getHealthBoard(options?: {
    nowMs?: number;
  }): Promise<ProviderHealthBoardResponse> {
    const nowMs = options?.nowMs ?? Date.now();
    const nowDate = new Date(nowMs);

    const [{ providers }, healthSnap, telemetryByProvider] = await Promise.all([
      this.aiService.listProviderViews(),
      this.safeHealthSnapshot(nowMs),
      this.queryBoardTelemetry(nowDate),
    ]);

    const budgetStatuses = await this.safeBudgetStatuses(
      providers.map((p) => p.id),
      nowDate,
    );

    const healthBy = new Map<string, ProviderHealthView>(
      healthSnap.map((h) => [h.providerId.trim().toLowerCase(), h]),
    );
    const budgetBy = new Map<string, ProviderBudgetStatus>(
      budgetStatuses.map((b) => [b.providerId.trim().toLowerCase(), b]),
    );

    const items: ProviderHealthBoardItem[] = await Promise.all(
      providers.map((entry) =>
        this.buildBoardItem(
          entry,
          nowMs,
          nowDate,
          healthBy.get(entry.id.trim().toLowerCase()) ?? null,
          telemetryByProvider.get(entry.id.trim().toLowerCase()) ?? null,
          budgetBy.get(entry.id.trim().toLowerCase()) ?? null,
        ),
      ),
    );

    let healthyCount = 0;
    let degradedCount = 0;
    let criticalCount = 0;
    let openCircuitCount = 0;

    for (const item of items) {
      if (item.statusLevel === "healthy") healthyCount += 1;
      else if (item.statusLevel === "degraded") degradedCount += 1;
      else criticalCount += 1;

      if (item.circuitState === "open") openCircuitCount += 1;
    }

    return {
      providers: items,
      totalProviders: items.length,
      healthyCount,
      degradedCount,
      criticalCount,
      openCircuitCount,
      generatedAt: nowDate.toISOString(),
    };
  }

  /**
   * Manually trips, resets, or moves a configured provider's circuit breaker
   * into `half_open` probe state with bounded TTL, syncing key-pool cooldowns
   * and recording an audit trail entry (`ai.provider_health.circuit`).
   */
  async updateCircuit(
    rawProviderId: string,
    input: UpdateProviderCircuitInput,
    actor?: CircuitActor,
    options?: { nowMs?: number },
  ): Promise<ProviderCircuitUpdateResponse> {
    const trimmed =
      typeof rawProviderId === "string" ? rawProviderId.trim() : "";
    if (!trimmed || !PROVIDER_ID_RE.test(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "Invalid providerId format (allowed: a-z, 0-9, '.', '_', '-', max 64 chars)",
      });
    }

    const { providers } = await this.aiService.listProviderViews();
    const matched = providers.find(
      (p) => p.id.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (!matched) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `AI provider "${trimmed}" not found`,
      });
    }

    const canonicalId = matched.id;
    const normalizedId = canonicalId.trim().toLowerCase();
    const nowMs = options?.nowMs ?? Date.now();
    const reason = sanitizeCircuitReason(input.reason);

    const [keys, inCooldown, healthSnap] = await Promise.all([
      this.safeListKeyViews(canonicalId),
      this.safeIsInCooldown(canonicalId, nowMs),
      this.safeHealthSnapshot(nowMs),
    ]);
    const healthView =
      healthSnap.find(
        (h) => h.providerId.trim().toLowerCase() === normalizedId,
      ) ?? null;

    const previousState = this.resolveLiveCircuitState(
      normalizedId,
      keys,
      healthView,
      inCooldown,
      nowMs,
    );

    let nextState: CircuitState;
    let ttlSeconds: number | null = null;
    let expiresAtMs: number | null = null;
    let affectedKeys = 0;

    if (input.action === "trip") {
      ttlSeconds = clampCircuitTtlSeconds(
        input.ttlSeconds,
        DEFAULT_CIRCUIT_TTL_SECONDS,
      );
      expiresAtMs = nowMs + ttlSeconds * 1_000;
      const probeTtlMs = Math.min(
        DEFAULT_HALF_OPEN_PROBE_TTL_MS,
        ttlSeconds * 1_000,
      );
      nextState = "open";

      this.saveCircuitRecord(
        normalizedId,
        {
          providerId: canonicalId,
          state: "open",
          reason,
          source: "manual",
          ttlSeconds,
          probeTtlMs,
          trippedAtMs: nowMs,
          expiresAtMs,
          updatedAtMs: nowMs,
          updatedBy: actor?.username ?? null,
        },
        nowMs,
      );

      await this.safeRecordProviderFailure(
        canonicalId,
        "manual_circuit_trip",
        ttlSeconds,
      );

      for (const key of keys) {
        if (key.status !== "ok") continue;
        try {
          await this.keyPool.reportFailure(
            canonicalId,
            key.fingerprint,
            "manual_circuit_trip",
            {
              classification: "cooldown",
              reason: reason ?? "manual_circuit_trip",
              retryAfterMs: ttlSeconds * 1_000,
            },
          );
          affectedKeys += 1;
        } catch (err) {
          this.logger.warn(
            `Failed to cool down key ${key.fingerprint} for provider=${canonicalId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      if (typeof this.keyPool.clearAffinity === "function") {
        try {
          this.keyPool.clearAffinity(canonicalId);
        } catch {
          // Best-effort affinity invalidation.
        }
      }
    } else if (input.action === "reset") {
      nextState = "closed";
      this.circuits.delete(normalizedId);

      await this.safeRecordProviderSuccess(canonicalId);

      const recoverableKeys = keys.filter(
        (k) => k.status === "cooldown" || k.status === "exhausted",
      );
      if (recoverableKeys.length > 0) {
        try {
          await this.keyPool.resetCooldown(canonicalId);
          affectedKeys = recoverableKeys.length;
        } catch (err) {
          this.logger.warn(
            `Failed to reset key cooldowns for provider=${canonicalId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } else {
      // half_open probe state
      ttlSeconds = clampCircuitTtlSeconds(
        input.ttlSeconds,
        DEFAULT_HALF_OPEN_TTL_SECONDS,
      );
      expiresAtMs = nowMs + ttlSeconds * 1_000;
      nextState = "half_open";

      this.saveCircuitRecord(
        normalizedId,
        {
          providerId: canonicalId,
          state: "half_open",
          reason,
          source: "manual",
          ttlSeconds,
          probeTtlMs: 0,
          trippedAtMs: null,
          expiresAtMs,
          updatedAtMs: nowMs,
          updatedBy: actor?.username ?? null,
        },
        nowMs,
      );

      // Clear provider-level cooldown so probe traffic is permitted.
      await this.safeRecordProviderSuccess(canonicalId);

      // If no active key is currently available, release a single candidate key for probing.
      const activeKeys = keys.filter((k) => k.status === "ok");
      if (activeKeys.length === 0) {
        const probeCandidate = this.selectHalfOpenProbeKey(keys);
        if (probeCandidate) {
          try {
            await this.keyPool.resetCooldown(
              canonicalId,
              probeCandidate.fingerprint,
            );
            affectedKeys = 1;
          } catch (err) {
            this.logger.warn(
              `Failed to release probe key ${probeCandidate.fingerprint} for provider=${canonicalId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
    }

    const updatedAt = new Date(nowMs).toISOString();
    const expiresAt =
      expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : null;

    await this.writeCircuitAudit({
      actor,
      providerId: canonicalId,
      action: input.action,
      previousState,
      circuitState: nextState,
      reason,
      ttlSeconds,
      expiresAt,
      affectedKeys,
    });

    return {
      providerId: canonicalId,
      action: input.action,
      previousState,
      circuitState: nextState,
      reason,
      ttlSeconds,
      expiresAt,
      affectedKeys,
      updatedAt,
    };
  }

  /**
   * Computes rolling hourly burn rate (micro-USD/hr & tokens/hr) per provider
   * from `ai_usage_ledger` (fail-open empty if table is missing), projected
   * budget exhaustion ETA, and burn-spike alerts (`burnMultiplier >= 2.0`).
   */
  async getQuotaBurn(
    windowHoursRaw?: number,
    options?: { nowMs?: number },
  ): Promise<QuotaBurnBoardResponse> {
    const windowHours = clampWindowHours(windowHoursRaw);
    const nowMs = options?.nowMs ?? Date.now();
    const nowDate = new Date(nowMs);
    const generatedAt = nowDate.toISOString();

    const recentWindowHours = windowHours >= 2 ? 1 : 0.25;
    const baselineWindowHours = windowHours - recentWindowHours;
    const windowStart = new Date(nowMs - windowHours * 3_600_000);
    const recentStart = new Date(nowMs - recentWindowHours * 3_600_000);

    const ledgerRows = await this.queryBurnLedgerRows(windowStart, recentStart);
    if (ledgerRows === null) {
      // Fail-open empty when `ai_usage_ledger` table is missing or unreadable.
      return {
        windowHours,
        generatedAt,
        totalHourlyBurnMicroUsd: 0,
        totalHourlyTokens: 0,
        spikeAlertCount: 0,
        providers: [],
        alerts: [],
      };
    }

    const [{ providers }, priceBook] = await Promise.all([
      this.aiService.listProviderViews(),
      this.loadPriceBook(),
    ]);

    const accumulators = new Map<string, ProviderBurnAccumulator>();
    for (const row of ledgerRows) {
      const pid = (row.providerId ?? "").trim().toLowerCase();
      if (!pid) continue;

      const model = (row.model ?? "").trim();
      const lookupKey = model ? `${pid}/${model}` : pid;
      const price = lookupModelPrice(priceBook, lookupKey);

      const windowIn = toNonNegativeInt(row.windowTokensIn);
      const windowOut = toNonNegativeInt(row.windowTokensOut);
      const windowCached = toNonNegativeInt(row.windowCachedTokens);
      const windowCalls = toNonNegativeInt(row.windowCalls);

      const recentIn = toNonNegativeInt(row.recentTokensIn);
      const recentOut = toNonNegativeInt(row.recentTokensOut);
      const recentCached = toNonNegativeInt(row.recentCachedTokens);

      const baselineIn = toNonNegativeInt(row.baselineTokensIn);
      const baselineOut = toNonNegativeInt(row.baselineTokensOut);
      const baselineCached = toNonNegativeInt(row.baselineCachedTokens);

      const windowCost = computeCallCostMicroUsd(windowIn, windowOut, price, {
        cachedInputTokens: windowCached,
      });
      const recentCost = computeCallCostMicroUsd(recentIn, recentOut, price, {
        cachedInputTokens: recentCached,
      });
      const baselineCost = computeCallCostMicroUsd(
        baselineIn,
        baselineOut,
        price,
        {
          cachedInputTokens: baselineCached,
        },
      );

      let acc = accumulators.get(pid);
      if (!acc) {
        acc = {
          windowSpendMicroUsd: 0n,
          recentSpendMicroUsd: 0n,
          baselineSpendMicroUsd: 0n,
          windowTokens: 0,
          recentTokens: 0,
          baselineTokens: 0,
          windowCalls: 0,
          unpricedCalls: 0,
        };
        accumulators.set(pid, acc);
      }

      acc.windowSpendMicroUsd += windowCost ?? 0n;
      acc.recentSpendMicroUsd += recentCost ?? 0n;
      acc.baselineSpendMicroUsd += baselineCost ?? 0n;
      acc.windowTokens += windowIn + windowOut;
      acc.recentTokens += recentIn + recentOut;
      acc.baselineTokens += baselineIn + baselineOut;
      acc.windowCalls += windowCalls;
      if (windowCost === null) {
        acc.unpricedCalls += windowCalls;
      }
    }

    const providerEntryByNorm = new Map<string, AiProviderEntry>(
      providers.map((p) => [p.id.trim().toLowerCase(), p]),
    );

    const allNormIds = new Set<string>();
    for (const normId of providerEntryByNorm.keys()) allNormIds.add(normId);
    for (const normId of accumulators.keys()) allNormIds.add(normId);

    const budgetStatuses = await this.safeBudgetStatuses(
      Array.from(allNormIds),
      nowDate,
    );
    const budgetBy = new Map<string, ProviderBudgetStatus>(
      budgetStatuses.map((b) => [b.providerId.trim().toLowerCase(), b]),
    );
    for (const normId of budgetBy.keys()) allNormIds.add(normId);

    const burnItems: ProviderQuotaBurnItem[] = [];
    const alerts: QuotaBurnSpikeAlert[] = [];

    for (const normId of Array.from(allNormIds).sort((a, b) =>
      a.localeCompare(b),
    )) {
      const entry = providerEntryByNorm.get(normId);
      const acc = accumulators.get(normId);
      const budget = budgetBy.get(normId) ?? null;

      const providerId = entry?.id ?? normId;
      const providerName = entry?.label?.trim() || providerId;
      const baseUrlHost = sanitizeBaseUrlHost(entry?.baseUrl);

      const windowSpendMicroUsd = toSafeNumber(acc?.windowSpendMicroUsd ?? 0n);
      const recentSpendMicroUsd = toSafeNumber(acc?.recentSpendMicroUsd ?? 0n);
      const baselineSpendMicroUsd = toSafeNumber(
        acc?.baselineSpendMicroUsd ?? 0n,
      );
      const windowTokens = acc?.windowTokens ?? 0;
      const recentTokens = acc?.recentTokens ?? 0;
      const baselineTokens = acc?.baselineTokens ?? 0;
      const windowCalls = acc?.windowCalls ?? 0;
      const unpricedCalls = acc?.unpricedCalls ?? 0;

      const hourlyBurnMicroUsd = round2(windowSpendMicroUsd / windowHours);
      const hourlyTokens = round2(windowTokens / windowHours);
      const recentHourlyBurnMicroUsd = round2(
        recentSpendMicroUsd / recentWindowHours,
      );
      const baselineHourlyBurnMicroUsd = round2(
        baselineSpendMicroUsd / baselineWindowHours,
      );
      const recentHourlyTokens = round2(recentTokens / recentWindowHours);
      const baselineHourlyTokens = round2(baselineTokens / baselineWindowHours);

      const burnMultiplier = computeBurnMultiplier({
        recentHourlyBurnMicroUsd,
        baselineHourlyBurnMicroUsd,
        windowSpendMicroUsd,
        recentHourlyTokens,
        baselineHourlyTokens,
      });
      const isBurnSpike = burnMultiplier >= BURN_SPIKE_MULTIPLIER_THRESHOLD;

      const spendTodayMicroUsd = toNonNegativeInt(budget?.dailySpendMicroUsd);
      const spendMonthMicroUsd = toNonNegativeInt(budget?.monthlySpendMicroUsd);
      const dailyBudgetMicroUsd =
        budget && budget.enabled && budget.dailyBudgetUsd != null
          ? toSafeNumber(usdToMicroUsd(budget.dailyBudgetUsd))
          : null;
      const monthlyBudgetMicroUsd =
        budget && budget.enabled && budget.monthlyBudgetUsd != null
          ? toSafeNumber(usdToMicroUsd(budget.monthlyBudgetUsd))
          : null;

      const projectedDailyExhaustionHours = computeProjectedExhaustionHours(
        dailyBudgetMicroUsd,
        spendTodayMicroUsd,
        hourlyBurnMicroUsd,
      );
      const projectedMonthlyExhaustionHours = computeProjectedExhaustionHours(
        monthlyBudgetMicroUsd,
        spendMonthMicroUsd,
        hourlyBurnMicroUsd,
      );

      const projectedExhaustionHours = this.minNullableHours(
        projectedDailyExhaustionHours,
        projectedMonthlyExhaustionHours,
      );
      const projectedExhaustionAt =
        projectedExhaustionHours !== null
          ? new Date(nowMs + projectedExhaustionHours * 3_600_000).toISOString()
          : null;

      burnItems.push({
        providerId,
        providerName,
        baseUrlHost,
        windowHours,
        windowSpendMicroUsd,
        windowTokens,
        windowCalls,
        unpricedCalls,
        hourlyBurnMicroUsd,
        hourlyTokens,
        recentHourlyBurnMicroUsd,
        baselineHourlyBurnMicroUsd,
        recentHourlyTokens,
        baselineHourlyTokens,
        burnMultiplier,
        isBurnSpike,
        spendTodayMicroUsd,
        dailyBudgetMicroUsd,
        spendMonthMicroUsd,
        monthlyBudgetMicroUsd,
        projectedDailyExhaustionHours,
        projectedMonthlyExhaustionHours,
        projectedExhaustionHours,
        projectedExhaustionAt,
      });

      if (isBurnSpike) {
        const severity =
          burnMultiplier >= BURN_SPIKE_CRITICAL_MULTIPLIER ||
          (projectedExhaustionHours !== null && projectedExhaustionHours <= 4)
            ? "critical"
            : "warning";
        const etaSuffix =
          projectedExhaustionHours !== null
            ? `; projected budget exhaustion in ${projectedExhaustionHours}h`
            : "";
        alerts.push({
          providerId,
          providerName,
          severity,
          burnMultiplier,
          recentHourlyBurnMicroUsd,
          baselineHourlyBurnMicroUsd,
          recentHourlyTokens,
          baselineHourlyTokens,
          projectedExhaustionHours,
          message: `Provider "${providerName}" burn rate spiked ${burnMultiplier}x above baseline${etaSuffix}`,
        });
      }
    }

    alerts.sort((a, b) => {
      if (b.burnMultiplier !== a.burnMultiplier) {
        return b.burnMultiplier - a.burnMultiplier;
      }
      return a.providerId.localeCompare(b.providerId);
    });

    const totalHourlyBurnMicroUsd = round2(
      burnItems.reduce((sum, item) => sum + item.hourlyBurnMicroUsd, 0),
    );
    const totalHourlyTokens = round2(
      burnItems.reduce((sum, item) => sum + item.hourlyTokens, 0),
    );

    return {
      windowHours,
      generatedAt,
      totalHourlyBurnMicroUsd,
      totalHourlyTokens,
      spikeAlertCount: alerts.length,
      providers: burnItems,
      alerts,
    };
  }

  /**
   * Reads the effective in-memory circuit record for a provider at `nowMs`,
   * applying TTL auto-recovery (`open` -> `half_open` -> `closed`).
   */
  getCircuitRecord(
    providerId: string,
    nowMs: number = Date.now(),
  ): ProviderCircuitRecord | null {
    const normalizedId = providerId.trim().toLowerCase();
    if (!normalizedId) return null;
    const raw = this.circuits.get(normalizedId);
    const resolved = resolveCircuitRecord(raw, nowMs);
    if (resolved.transitioned) {
      if (resolved.record) {
        this.circuits.set(normalizedId, resolved.record);
      } else {
        this.circuits.delete(normalizedId);
      }
    }
    return resolved.record;
  }

  private async buildBoardItem(
    entry: AiProviderEntry,
    nowMs: number,
    nowDate: Date,
    healthView: ProviderHealthView | null,
    telemetry: BoardTelemetryAggregate | null,
    budget: ProviderBudgetStatus | null,
  ): Promise<ProviderHealthBoardItem> {
    const normalizedId = entry.id.trim().toLowerCase();
    const [keys, inCooldown] = await Promise.all([
      this.safeListKeyViews(entry.id),
      this.safeIsInCooldown(entry.id, nowMs),
    ]);

    const activeKeys = keys.filter((k) => k.status === "ok").length;
    const cooledDownKeys = keys.filter(
      (k) => k.status === "cooldown" || k.status === "exhausted",
    ).length;
    const disabledKeys = keys.filter((k) => k.status === "disabled").length;

    const circuitState = this.resolveLiveCircuitState(
      normalizedId,
      keys,
      healthView,
      inCooldown,
      nowMs,
    );

    const errorRate5m = telemetry
      ? computeErrorRate(telemetry.failed5m, telemetry.calls5m)
      : 0;
    const errorRate1h = telemetry
      ? computeErrorRate(telemetry.failed1h, telemetry.calls1h)
      : 0;

    let p50TtftMs = telemetry?.p50TtftMs ?? null;
    let p95TtftMs = telemetry?.p95TtftMs ?? null;
    let avgTps = telemetry?.avgTps ?? null;

    if (p50TtftMs === null || p95TtftMs === null || avgTps === null) {
      const fallback = this.readKeyResponsivenessFallback(entry.id, keys);
      if (p50TtftMs === null) p50TtftMs = fallback.p50TtftMs;
      if (p95TtftMs === null) p95TtftMs = fallback.p95TtftMs;
      if (avgTps === null) avgTps = fallback.avgTps;
    }

    const spendTodayMicroUsd = toNonNegativeInt(budget?.dailySpendMicroUsd);
    const dailyBudgetMicroUsd =
      budget && budget.enabled && budget.dailyBudgetUsd != null
        ? toSafeNumber(usdToMicroUsd(budget.dailyBudgetUsd))
        : null;

    const dayStartMs = budget?.dayWindowStart
      ? Date.parse(budget.dayWindowStart)
      : providerBudgetWindowStart("day", nowDate).getTime();
    const safeDayStartMs = Number.isFinite(dayStartMs)
      ? dayStartMs
      : providerBudgetWindowStart("day", nowDate).getTime();
    const elapsedHoursToday = Math.max(
      (nowMs - safeDayStartMs) / 3_600_000,
      MIN_DAY_ELAPSED_HOURS_FOR_RATE,
    );
    const effectiveHourlyBurn =
      spendTodayMicroUsd > 0 ? spendTodayMicroUsd / elapsedHoursToday : 0;
    const projectedExhaustionHours = computeProjectedExhaustionHours(
      dailyBudgetMicroUsd,
      spendTodayMicroUsd,
      effectiveHourlyBurn,
    );

    const statusLevel = deriveStatusLevel({
      circuitState,
      activeKeys,
      cooledDownKeys,
      disabledKeys,
      errorRate5m,
      errorRate1h,
      spendTodayMicroUsd,
      dailyBudgetMicroUsd,
      projectedExhaustionHours,
    });

    return {
      providerId: entry.id,
      providerName: entry.label?.trim() || entry.id,
      baseUrlHost: sanitizeBaseUrlHost(entry.baseUrl),
      circuitState,
      activeKeys,
      cooledDownKeys,
      disabledKeys,
      errorRate5m,
      errorRate1h,
      p50TtftMs,
      p95TtftMs,
      avgTps,
      spendTodayMicroUsd,
      dailyBudgetMicroUsd,
      projectedExhaustionHours,
      statusLevel,
    };
  }

  private resolveLiveCircuitState(
    normalizedId: string,
    keys: readonly AiKeyView[],
    healthView: ProviderHealthView | null,
    inCooldown: boolean,
    nowMs: number,
  ): CircuitState {
    const manualOrAuto = this.getCircuitRecord(normalizedId, nowMs);
    if (manualOrAuto) {
      return manualOrAuto.state;
    }

    if (inCooldown || healthView?.inCooldown) {
      return "open";
    }

    const activeKeys = keys.filter((k) => k.status === "ok").length;
    const cooledDownKeys = keys.filter(
      (k) => k.status === "cooldown" || k.status === "exhausted",
    ).length;
    if (keys.length > 0 && activeKeys === 0 && cooledDownKeys > 0) {
      return "open";
    }

    if (
      healthView &&
      healthView.consecutiveFailures > 0 &&
      healthView.cooldownUntil
    ) {
      const cooldownEndMs = Date.parse(healthView.cooldownUntil);
      if (
        Number.isFinite(cooldownEndMs) &&
        nowMs >= cooldownEndMs &&
        nowMs < cooldownEndMs + DEFAULT_HALF_OPEN_PROBE_TTL_MS
      ) {
        return "half_open";
      }
    }

    return "closed";
  }

  private saveCircuitRecord(
    normalizedId: string,
    record: ProviderCircuitRecord,
    nowMs: number,
  ): void {
    this.pruneCircuits(nowMs);
    if (
      !this.circuits.has(normalizedId) &&
      this.circuits.size >= MAX_CIRCUIT_STORE_ENTRIES
    ) {
      let oldestKey: string | null = null;
      let oldestUpdated = Number.POSITIVE_INFINITY;
      for (const [k, v] of this.circuits.entries()) {
        if (v.updatedAtMs < oldestUpdated) {
          oldestUpdated = v.updatedAtMs;
          oldestKey = k;
        }
      }
      if (oldestKey) this.circuits.delete(oldestKey);
    }
    this.circuits.set(normalizedId, record);
  }

  private pruneCircuits(nowMs: number): void {
    for (const [key, value] of this.circuits.entries()) {
      const resolved = resolveCircuitRecord(value, nowMs);
      if (resolved.transitioned) {
        if (resolved.record) {
          this.circuits.set(key, resolved.record);
        } else {
          this.circuits.delete(key);
        }
      }
    }
  }

  private selectHalfOpenProbeKey(keys: readonly AiKeyView[]): AiKeyView | null {
    const candidates = keys.filter(
      (k) => k.status === "cooldown" || k.status === "exhausted",
    );
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      if (a.consecutiveFailures !== b.consecutiveFailures) {
        return a.consecutiveFailures - b.consecutiveFailures;
      }
      const aUntil = a.cooldownUntil ? Date.parse(a.cooldownUntil) : 0;
      const bUntil = b.cooldownUntil ? Date.parse(b.cooldownUntil) : 0;
      if (aUntil !== bUntil) return aUntil - bUntil;
      return a.fingerprint.localeCompare(b.fingerprint);
    });
    return candidates[0];
  }

  private readKeyResponsivenessFallback(
    providerId: string,
    keys: readonly AiKeyView[],
  ): {
    p50TtftMs: number | null;
    p95TtftMs: number | null;
    avgTps: number | null;
  } {
    if (typeof this.keyPool.getKeyResponsiveness !== "function") {
      return { p50TtftMs: null, p95TtftMs: null, avgTps: null };
    }
    const ttfts: number[] = [];
    const tpsValues: number[] = [];
    for (const key of keys) {
      try {
        const snap = this.keyPool.getKeyResponsiveness(
          providerId,
          key.fingerprint,
        );
        if (!snap) continue;
        if (
          typeof snap.ewmaTtftMs === "number" &&
          Number.isFinite(snap.ewmaTtftMs) &&
          snap.ewmaTtftMs >= 0
        ) {
          ttfts.push(snap.ewmaTtftMs);
        }
        if (
          typeof snap.ewmaTps === "number" &&
          Number.isFinite(snap.ewmaTps) &&
          snap.ewmaTps > 0
        ) {
          tpsValues.push(snap.ewmaTps);
        }
      } catch {
        // Ignore single-key responsiveness errors.
      }
    }
    return {
      p50TtftMs: computePercentile(ttfts, 0.5),
      p95TtftMs: computePercentile(ttfts, 0.95),
      avgTps:
        tpsValues.length > 0
          ? round2(tpsValues.reduce((s, v) => s + v, 0) / tpsValues.length)
          : null,
    };
  }

  private minNullableHours(a: number | null, b: number | null): number | null {
    if (a === null) return b;
    if (b === null) return a;
    return Math.min(a, b);
  }

  private async queryBoardTelemetry(
    nowDate: Date,
  ): Promise<Map<string, BoardTelemetryAggregate>> {
    const out = new Map<string, BoardTelemetryAggregate>();
    const fiveMinAgo = new Date(nowDate.getTime() - 5 * 60_000);
    const oneHourAgo = new Date(nowDate.getTime() - 60 * 60_000);

    try {
      const rows = (await this.ledgerRepo.query(
        `SELECT "providerId",
                COUNT(*) FILTER (WHERE "createdAt" >= $1 AND "status" IN ('succeeded', 'failed'))::bigint AS "calls5m",
                COUNT(*) FILTER (WHERE "createdAt" >= $1 AND "status" = 'failed')::bigint AS "failed5m",
                COUNT(*) FILTER (WHERE "status" IN ('succeeded', 'failed'))::bigint AS "calls1h",
                COUNT(*) FILTER (WHERE "status" = 'failed')::bigint AS "failed1h",
                PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY "ttftMs") FILTER (WHERE "ttftMs" IS NOT NULL AND "ttftMs" >= 0) AS "p50TtftMs",
                PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY "ttftMs") FILTER (WHERE "ttftMs" IS NOT NULL AND "ttftMs" >= 0) AS "p95TtftMs",
                COALESCE(SUM("tokensOut"::bigint) FILTER (WHERE "generationDurationMs" IS NOT NULL AND "generationDurationMs" > 0 AND "tokensOut"::bigint > 0), 0)::bigint AS "genTokensOut",
                COALESCE(SUM("generationDurationMs"::bigint) FILTER (WHERE "generationDurationMs" IS NOT NULL AND "generationDurationMs" > 0 AND "tokensOut"::bigint > 0), 0)::bigint AS "genDurationMs"
         FROM "ai_usage_ledger"
         WHERE "createdAt" >= $2
         GROUP BY "providerId"`,
        [fiveMinAgo, oneHourAgo],
      )) as BoardTelemetrySqlRow[];

      if (!Array.isArray(rows)) return out;
      for (const row of rows) {
        const pid = (row.providerId ?? "").trim().toLowerCase();
        if (!pid) continue;
        const genTokensOut = toNonNegativeInt(row.genTokensOut);
        const genDurationMs = toNonNegativeInt(row.genDurationMs);
        out.set(pid, {
          calls5m: toNonNegativeInt(row.calls5m),
          failed5m: toNonNegativeInt(row.failed5m),
          calls1h: toNonNegativeInt(row.calls1h),
          failed1h: toNonNegativeInt(row.failed1h),
          p50TtftMs: toNullableRoundedMs(row.p50TtftMs),
          p95TtftMs: toNullableRoundedMs(row.p95TtftMs),
          avgTps:
            genDurationMs > 0 && genTokensOut > 0
              ? round2((genTokensOut * 1_000) / genDurationMs)
              : null,
        });
      }
      return out;
    } catch (err) {
      this.logger.warn(
        `Failed to query ai_usage_ledger board telemetry (fail-open empty): ${err instanceof Error ? err.message : String(err)}`,
      );
      return out;
    }
  }

  private async queryBurnLedgerRows(
    windowStart: Date,
    recentStart: Date,
  ): Promise<BurnLedgerSqlRow[] | null> {
    try {
      const rows = (await this.ledgerRepo.query(
        `SELECT "providerId",
                "model",
                COALESCE(SUM("tokensIn"::bigint), 0)::bigint AS "windowTokensIn",
                COALESCE(SUM("tokensOut"::bigint), 0)::bigint AS "windowTokensOut",
                COALESCE(SUM("cachedTokens"::bigint), 0)::bigint AS "windowCachedTokens",
                COUNT(*)::bigint AS "windowCalls",
                COALESCE(SUM("tokensIn"::bigint) FILTER (WHERE "createdAt" >= $2), 0)::bigint AS "recentTokensIn",
                COALESCE(SUM("tokensOut"::bigint) FILTER (WHERE "createdAt" >= $2), 0)::bigint AS "recentTokensOut",
                COALESCE(SUM("cachedTokens"::bigint) FILTER (WHERE "createdAt" >= $2), 0)::bigint AS "recentCachedTokens",
                COUNT(*) FILTER (WHERE "createdAt" >= $2)::bigint AS "recentCalls",
                COALESCE(SUM("tokensIn"::bigint) FILTER (WHERE "createdAt" < $2), 0)::bigint AS "baselineTokensIn",
                COALESCE(SUM("tokensOut"::bigint) FILTER (WHERE "createdAt" < $2), 0)::bigint AS "baselineTokensOut",
                COALESCE(SUM("cachedTokens"::bigint) FILTER (WHERE "createdAt" < $2), 0)::bigint AS "baselineCachedTokens",
                COUNT(*) FILTER (WHERE "createdAt" < $2)::bigint AS "baselineCalls"
         FROM "ai_usage_ledger"
         WHERE "createdAt" >= $1
           AND "status" = 'succeeded'
         GROUP BY "providerId", "model"`,
        [windowStart, recentStart],
      )) as BurnLedgerSqlRow[];
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      this.logger.warn(
        `Failed to query ai_usage_ledger quota burn (fail-open empty): ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private async loadPriceBook(): Promise<PriceBook> {
    const book = createPriceBook();
    try {
      const rows = (await this.ledgerRepo.query(
        'SELECT "provider", "model", "inputMicroUsdPer1k", "outputMicroUsdPer1k", "effectiveFrom" FROM "model_prices" ORDER BY "effectiveFrom" DESC LIMIT 10000',
      )) as unknown[];
      if (Array.isArray(rows)) {
        loadModelPriceRows(rows, book);
      }
    } catch {
      // Fail-open to system_configs model prices when model_prices table is unavailable.
    }

    const configRows: Array<{ key: string; value: string }> = [];
    for (const key of MODEL_PRICES_CONFIG_KEYS) {
      try {
        const cfg = await this.systemConfig.findOne(key);
        if (cfg?.value) configRows.push({ key, value: cfg.value });
      } catch {
        // Ignore absent config keys.
      }
    }
    if (configRows.length > 0) {
      mergeConfigPrices(book, configRows);
    }
    return book;
  }

  private async safeHealthSnapshot(
    nowMs: number,
  ): Promise<ProviderHealthView[]> {
    try {
      return await this.providerHealth.snapshot(nowMs);
    } catch {
      return [];
    }
  }

  private async safeIsInCooldown(
    providerId: string,
    nowMs: number,
  ): Promise<boolean> {
    try {
      return await this.providerHealth.isInCooldown(providerId, nowMs);
    } catch {
      return false;
    }
  }

  private async safeListKeyViews(providerId: string): Promise<AiKeyView[]> {
    try {
      return await this.keyPool.listKeyViews(providerId);
    } catch (err) {
      this.logger.warn(
        `Failed to list keys for provider=${providerId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private async safeBudgetStatuses(
    providerIds: readonly string[],
    nowDate: Date,
  ): Promise<ProviderBudgetStatus[]> {
    if (!this.budgetService) return [];
    try {
      return await this.budgetService.getProviderBudgetStatuses({
        providerIds,
        now: nowDate,
      });
    } catch (err) {
      this.logger.warn(
        `Failed to load provider budget statuses (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private async safeRecordProviderFailure(
    providerId: string,
    errorKind: string,
    ttlSecondsOverride?: number,
  ): Promise<void> {
    try {
      await this.providerHealth.recordFailure(
        providerId,
        errorKind,
        ttlSecondsOverride,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to record failure for provider=${providerId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async safeRecordProviderSuccess(providerId: string): Promise<void> {
    try {
      await this.providerHealth.recordSuccess(providerId);
    } catch (err) {
      this.logger.warn(
        `Failed to clear cooldown for provider=${providerId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async writeCircuitAudit(params: {
    actor?: CircuitActor;
    providerId: string;
    action: string;
    previousState: CircuitState;
    circuitState: CircuitState;
    reason: string | null;
    ttlSeconds: number | null;
    expiresAt: string | null;
    affectedKeys: number;
  }): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.log({
        userId: params.actor?.userId,
        username: params.actor?.username,
        action: AUDIT_ACTION_CIRCUIT,
        resource: AUDIT_RESOURCE_PROVIDER_HEALTH,
        resourceId: params.providerId,
        detail: {
          providerId: params.providerId,
          action: params.action,
          previousState: params.previousState,
          circuitState: params.circuitState,
          reason: params.reason,
          ttlSeconds: params.ttlSeconds,
          expiresAt: params.expiresAt,
          affectedKeys: params.affectedKeys,
        },
        ip: params.actor?.ip,
        result: "success",
      });
    } catch (err) {
      this.logger.warn(
        `Failed to write audit log (${AUDIT_ACTION_CIRCUIT}) for provider=${params.providerId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
