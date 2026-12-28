// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1138 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { unwrapPgReturningRows } from "../../common/utils/pg-returning.util";
import { AuditService } from "../audit/audit.service";
import { NotificationService } from "../notification/notification.service";
import {
  buildDailySeriesWithForecast,
  computeBurnRateForecast,
  DEFAULT_FORECAST_HISTORY_DAYS,
  DEFAULT_FORECAST_HORIZON_DAYS,
  DEFAULT_MIN_SPIKE_MICRO_USD,
  DEFAULT_SPIKE_MULTIPLIER,
  detectSpendSpike,
  formatCyclePeriodKey,
  formatUtcHourKey,
  gatewayBudgetPeriodWindow,
  isBudgetAlertScope,
  matchAlertRuleForPool,
  MAX_FORECAST_HISTORY_DAYS,
  normalizeThresholdsPct,
  roundUsd,
  type BudgetAlertScope,
  type BurnRateRiskLevel,
  type DailySpendPoint,
} from "./budget-forecast.util";
import type {
  BudgetAlertRuleDto,
  BudgetAlertRuleListDto,
  BudgetForecastOverviewDto,
  BudgetForecastPoolDto,
  DeleteBudgetAlertRuleResponseDto,
  EvaluateBudgetAlertsResultDto,
  TriggeredBudgetAlertDto,
  UpsertBudgetAlertRuleDto,
} from "./dto/budget-forecast.dto";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const PRIOR_7D_HOURS = 7 * 24 - 1;
const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RISK_PRIORITY: Readonly<Record<BurnRateRiskLevel, number>> = {
  over_pace: 0,
  at_risk: 1,
  watch: 2,
  ok: 3,
};

const SCOPE_ORDER: Readonly<Record<BudgetAlertScope, number>> = {
  global: 0,
  api_key: 1,
  employee: 2,
  project: 3,
};

interface AlertRuleDbRow {
  id: string;
  scope: string;
  target_id: string | null;
  thresholds_pct: unknown;
  spike_multiplier: string | number;
  min_spike_micro_usd: string | number;
  enabled: boolean;
  updated_by: number | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface GatewayPolicyDbRow {
  apiKeyId: number;
  spendCapPeriod: "day" | "month" | "total";
  spendCapMicroUsd: string | number;
  keyName: string | null;
  keyPrefix: string | null;
}

interface KeySpendDbRow {
  apiKeyId: number;
  spendMicroUsd: string | number;
}

interface KeyDailyDbRow {
  apiKeyId: number;
  day: string;
  spendMicroUsd: string | number;
}

interface KeyHourlySpikeDbRow {
  apiKeyId: number;
  lastHourMicroUsd: string | number;
  prior7dMicroUsd: string | number;
}

interface GlobalDailyDbRow {
  day: string;
  spendMicroUsd: string | number;
}

interface EmployeeAllocationDbRow {
  id: string;
  employeeId: string;
  periodStart: Date | string;
  periodEnd: Date | string;
  amountRu: string | number;
  reserved: string | number;
  settled: string | number;
  employeeName: string | null;
  projectId: string | null;
  projectName: string | null;
}

interface EmployeeDailyCostDbRow {
  employeeId: string;
  day: string;
  spendRu: string | number;
}

interface DeliveryDedupDbRow {
  id: string;
  ruleId: string;
  targetKey: string;
  periodKey: string;
  alertKind: string;
  deliveredAt: Date | string;
}

interface CandidateAlert {
  ruleId: string;
  scope: BudgetAlertScope;
  targetKey: string;
  targetLabel: string;
  periodKey: string;
  alertKind: string;
  severity: "warning" | "critical";
  detail: Record<string, unknown>;
}

interface KeySpikeStat {
  lastHourMicroUsd: number;
  avgHourly7dMicroUsd: number;
}

interface CollectedBudgetState {
  pools: BudgetForecastPoolDto[];
  keySpikeStats: Map<number, KeySpikeStat>;
  keyNameById: Map<number, string>;
  globalLastHourMicroUsd: number;
  globalAvgHourly7dMicroUsd: number;
}

function toIsoString(raw: Date | string | null | undefined): string {
  if (!raw) return "";
  if (raw instanceof Date) return raw.toISOString();
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? String(raw) : parsed.toISOString();
}

function safeBigInt(raw: unknown): bigint {
  try {
    const text =
      typeof raw === "string" ? raw.trim() : String(raw ?? "0").trim();
    if (!text) return 0n;
    const n = BigInt(text.split(".")[0] || "0");
    return n > 0n ? n : 0n;
  } catch {
    return 0n;
  }
}

function safeNonNegativeNum(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function clampDays(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_FORECAST_HISTORY_DAYS;
  }
  return Math.min(MAX_FORECAST_HISTORY_DAYS, Math.max(1, Math.trunc(raw)));
}

function mapRuleRow(row: AlertRuleDbRow): BudgetAlertRuleDto {
  let thresholdsPct: number[];
  try {
    thresholdsPct = normalizeThresholdsPct(row.thresholds_pct);
  } catch {
    thresholdsPct = [70, 90];
  }
  const spikeMultiplier = Number(row.spike_multiplier);
  const minSpikeMicroUsd = Number(row.min_spike_micro_usd);
  return {
    id: String(row.id),
    scope: isBudgetAlertScope(row.scope) ? row.scope : "global",
    targetId: row.target_id ? String(row.target_id) : null,
    thresholdsPct,
    spikeMultiplier:
      Number.isFinite(spikeMultiplier) && spikeMultiplier > 0
        ? spikeMultiplier
        : DEFAULT_SPIKE_MULTIPLIER,
    minSpikeMicroUsd:
      Number.isFinite(minSpikeMicroUsd) && minSpikeMicroUsd >= 0
        ? Math.trunc(minSpikeMicroUsd)
        : DEFAULT_MIN_SPIKE_MICRO_USD,
    enabled: Boolean(row.enabled),
    updatedBy:
      row.updated_by !== null && row.updated_by !== undefined
        ? Number(row.updated_by)
        : null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

/**
 * W46-3（E4）：预算燃尽率预测、多级去重软阈值预警与突增异常检测服务。
 *
 * - `getForecastOverview`：聚合网关 API Key 预算池与员工/项目周期预算池，
 *   输出燃尽预测列表、风险计数与近 N 天日消费 + 未来 7 天预测序列；
 * - `evaluateAlertsNow`：按 `budget_alert_rules` 巡检阈值越线与突增，
 *   非 dryRun 时通过 `budget_alert_deliveries` 唯一索引原子去重落库，
 *   并 fail-open 触发审计日志与通知渠道；
 * - `listRules` / `upsertRule` / `deleteRule`：预警规则完整 CRUD。
 */
@Injectable()
export class BudgetForecastService {
  private readonly logger = new Logger(BudgetForecastService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    @Inject(AuditService)
    private readonly audit?: AuditService | null,
    @Optional()
    @Inject(NotificationService)
    private readonly notifications?: NotificationService | null,
    @Optional()
    @Inject(LeaderGateService)
    private readonly leaderGate?: LeaderGateService | null,
  ) {}

  /** 每 15 分钟自动巡检（仅 cron Leader 实例执行；fail-open 捕获异常）。 */
  @Cron("*/15 * * * *", { timeZone: "UTC" })
  async handleScheduledAlertEvaluation(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    try {
      const result = await this.evaluateAlertsNow(false);
      if (result.deliveredCount > 0) {
        this.logger.warn(
          `[budget-forecast] scheduled evaluation delivered ${result.deliveredCount} alert(s) (deduplicated=${result.deduplicatedCount})`,
        );
      }
    } catch (err: unknown) {
      this.logger.warn(
        `[budget-forecast] scheduled evaluation failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * 聚合当前活跃预算池的燃尽预测总览、风险计数汇总与近 N 天日消费 + 未来预测点。
   */
  async getForecastOverview(opts?: {
    scope?: string;
    days?: number;
    now?: Date;
  }): Promise<BudgetForecastOverviewDto> {
    const scope = this.parseScopeFilter(opts?.scope);
    const days = clampDays(opts?.days);
    const now = opts?.now ?? new Date();

    const [rules, state, dailyMap] = await Promise.all([
      this.loadEnabledRulesSafe(),
      this.collectBudgetState(now, scope),
      this.loadGlobalDailySpend(days, now),
    ]);

    // 根据生效规则（无规则时采用默认 3x / $1 门限）标记突增状态
    const pools = state.pools.map((pool) => {
      if (pool.scope !== "api_key") return pool;
      const matched = matchAlertRuleForPool(rules, "api_key", pool.targetId);
      const spike = detectSpendSpike({
        lastHourSpend: pool.lastHourSpend,
        avgHourlySpend7d: pool.avgHourlySpend7d,
        multiplier: matched?.spikeMultiplier ?? DEFAULT_SPIKE_MULTIPLIER,
        minThreshold: matched?.minSpikeMicroUsd ?? DEFAULT_MIN_SPIKE_MICRO_USD,
      });
      return {
        ...pool,
        spikeRatio: spike.ratio,
        isSpike: spike.isSpike,
      };
    });

    pools.sort((a, b) => {
      const riskDiff = RISK_PRIORITY[a.riskLevel] - RISK_PRIORITY[b.riskLevel];
      if (riskDiff !== 0) return riskDiff;
      if (b.utilizationPct !== a.utilizationPct) {
        return b.utilizationPct - a.utilizationPct;
      }
      return a.targetKey.localeCompare(b.targetKey);
    });

    let overPaceCount = 0;
    let atRiskCount = 0;
    let watchCount = 0;
    let okCount = 0;
    let spikeCount = 0;
    for (const pool of pools) {
      if (pool.riskLevel === "over_pace") overPaceCount++;
      else if (pool.riskLevel === "at_risk") atRiskCount++;
      else if (pool.riskLevel === "watch") watchCount++;
      else okCount++;
      if (pool.isSpike) spikeCount++;
    }

    const series = buildDailySeriesWithForecast(
      dailyMap,
      days,
      DEFAULT_FORECAST_HORIZON_DAYS,
      now,
    );

    return {
      generatedAt: now.toISOString(),
      scope,
      days,
      summary: {
        totalPools: pools.length,
        overPaceCount,
        atRiskCount,
        watchCount,
        okCount,
        spikeCount,
        avgDailyBurnMicroUsd: series.avgDailyBurnMicroUsd,
      },
      pools,
      dailySeries: series.dailySeries,
      forecastPoints: series.forecastPoints,
    };
  }

  /**
   * 立即巡检全部启用预警规则：检查多级软阈值越线与小时突增异常。
   * - `dryRun = true`：仅计算并预览是否会被去重，不落库也不发通知；
   * - `dryRun = false`：经 `budget_alert_deliveries` 唯一索引原子去重落库，
   *   新落库的条目触发审计日志与可选通知。
   */
  async evaluateAlertsNow(
    dryRun = false,
    now: Date = new Date(),
  ): Promise<EvaluateBudgetAlertsResultDto> {
    const enabledRules = await this.loadEnabledRulesStrict();
    if (enabledRules.length === 0) {
      return {
        evaluatedAt: now.toISOString(),
        dryRun,
        rulesEvaluated: 0,
        poolsChecked: 0,
        triggeredCount: 0,
        deliveredCount: 0,
        deduplicatedCount: 0,
        alerts: [],
      };
    }

    const state = await this.collectBudgetState(now, "global");
    const candidates: CandidateAlert[] = [];
    const hourPeriodKey = formatUtcHourKey(now);
    const spikeCheckedApiKeys = new Set<number>();

    // 1. 针对所有活跃预算池检查软阈值越线 + 网关池突增
    for (const pool of state.pools) {
      const rule = matchAlertRuleForPool(
        enabledRules,
        pool.scope,
        pool.targetId,
      );
      if (!rule) continue;

      for (const threshold of rule.thresholdsPct) {
        if (pool.utilizationPct >= threshold) {
          candidates.push({
            ruleId: rule.id,
            scope: pool.scope,
            targetKey: pool.targetKey,
            targetLabel: pool.label,
            periodKey: pool.periodKey,
            alertKind: `threshold_${threshold}`,
            severity:
              threshold >= 90 || pool.utilizationPct >= 100
                ? "critical"
                : "warning",
            detail: {
              thresholdPct: threshold,
              utilizationPct: pool.utilizationPct,
              periodElapsedPct: pool.periodElapsedPct,
              spent: pool.spent,
              cap: pool.cap,
              unit: pool.unit,
              burnRatePerDay: pool.burnRatePerDay,
              projectedPeriodEndSpend: pool.projectedPeriodEndSpend,
              projectedExhaustionAt: pool.projectedExhaustionAt,
              riskLevel: pool.riskLevel,
            },
          });
        }
      }

      if (pool.scope === "api_key") {
        const keyId = Number(pool.targetId);
        if (Number.isInteger(keyId)) spikeCheckedApiKeys.add(keyId);
        const spike = detectSpendSpike({
          lastHourSpend: pool.lastHourSpend,
          avgHourlySpend7d: pool.avgHourlySpend7d,
          multiplier: rule.spikeMultiplier,
          minThreshold: rule.minSpikeMicroUsd,
        });
        if (spike.isSpike) {
          candidates.push({
            ruleId: rule.id,
            scope: "api_key",
            targetKey: pool.targetKey,
            targetLabel: pool.label,
            periodKey: hourPeriodKey,
            alertKind: "spike",
            severity: "critical",
            detail: {
              lastHourMicroUsd: spike.lastHourSpend,
              avgHourly7dMicroUsd: spike.avgHourlySpend7d,
              ratio: spike.ratio,
              multiplier: spike.multiplier,
              minThresholdMicroUsd: spike.minThreshold,
            },
          });
        }
      }
    }

    // 2. 补充检查未配预算上限但近期有活跃消费的 API Key（命中精确/域级 api_key 规则时）
    for (const [apiKeyId, stat] of state.keySpikeStats.entries()) {
      if (spikeCheckedApiKeys.has(apiKeyId)) continue;
      const targetId = String(apiKeyId);
      const rule = matchAlertRuleForPool(enabledRules, "api_key", targetId);
      if (!rule || rule.scope !== "api_key") continue;
      const spike = detectSpendSpike({
        lastHourSpend: stat.lastHourMicroUsd,
        avgHourlySpend7d: stat.avgHourly7dMicroUsd,
        multiplier: rule.spikeMultiplier,
        minThreshold: rule.minSpikeMicroUsd,
      });
      if (spike.isSpike) {
        candidates.push({
          ruleId: rule.id,
          scope: "api_key",
          targetKey: `api_key:${apiKeyId}`,
          targetLabel:
            state.keyNameById.get(apiKeyId) ?? `API Key #${apiKeyId}`,
          periodKey: hourPeriodKey,
          alertKind: "spike",
          severity: "critical",
          detail: {
            lastHourMicroUsd: spike.lastHourSpend,
            avgHourly7dMicroUsd: spike.avgHourlySpend7d,
            ratio: spike.ratio,
            multiplier: spike.multiplier,
            minThresholdMicroUsd: spike.minThreshold,
          },
        });
      }
    }

    // 3. 全局规则：汇总整个 LLM 网关的近 1 小时消费突增检测
    const globalRule = enabledRules.find(
      (r) => r.scope === "global" && !r.targetId,
    );
    if (globalRule) {
      const globalSpike = detectSpendSpike({
        lastHourSpend: state.globalLastHourMicroUsd,
        avgHourlySpend7d: state.globalAvgHourly7dMicroUsd,
        multiplier: globalRule.spikeMultiplier,
        minThreshold: globalRule.minSpikeMicroUsd,
      });
      if (globalSpike.isSpike) {
        candidates.push({
          ruleId: globalRule.id,
          scope: "global",
          targetKey: "global",
          targetLabel: "全局 LLM 网关",
          periodKey: hourPeriodKey,
          alertKind: "spike",
          severity: "critical",
          detail: {
            lastHourMicroUsd: globalSpike.lastHourSpend,
            avgHourly7dMicroUsd: globalSpike.avgHourlySpend7d,
            ratio: globalSpike.ratio,
            multiplier: globalSpike.multiplier,
            minThresholdMicroUsd: globalSpike.minThreshold,
          },
        });
      }
    }

    const alerts: TriggeredBudgetAlertDto[] = [];
    let deliveredCount = 0;
    let deduplicatedCount = 0;

    if (dryRun) {
      const existing = await this.loadExistingDeliveriesMap(
        enabledRules.map((r) => r.id),
      );
      for (const c of candidates) {
        const key = `${c.ruleId}|${c.targetKey}|${c.periodKey}|${c.alertKind}`;
        const prev = existing.get(key);
        const deduplicated = Boolean(prev);
        if (deduplicated) deduplicatedCount++;
        alerts.push({
          ...c,
          delivered: false,
          deduplicated,
          deliveryId: prev?.id ?? null,
          deliveredAt: prev ? toIsoString(prev.deliveredAt) : null,
        });
      }
    } else {
      for (const c of candidates) {
        const inserted = await this.insertDeliveryAtomic(c);
        if (inserted) {
          deliveredCount++;
          alerts.push({
            ...c,
            delivered: true,
            deduplicated: false,
            deliveryId: inserted.id,
            deliveredAt: toIsoString(inserted.deliveredAt),
          });
          await this.dispatchAlertSideEffects(c, inserted.id);
        } else {
          deduplicatedCount++;
          alerts.push({
            ...c,
            delivered: false,
            deduplicated: true,
            deliveryId: null,
            deliveredAt: null,
          });
        }
      }
    }

    return {
      evaluatedAt: now.toISOString(),
      dryRun,
      rulesEvaluated: enabledRules.length,
      poolsChecked: state.pools.length,
      triggeredCount: candidates.length,
      deliveredCount,
      deduplicatedCount,
      alerts,
    };
  }

  /** 列出全部预算预警规则（可选按 scope 过滤）。 */
  async listRules(scope?: string): Promise<BudgetAlertRuleListDto> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (scope !== undefined && scope !== null && scope !== "") {
      if (!isBudgetAlertScope(scope)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `非法预警规则范围：${scope}`,
        });
      }
      params.push(scope);
      clauses.push(`"scope" = $${params.length}`);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = (await this.dataSource.query(
      `SELECT "id", "scope", "target_id", "thresholds_pct", "spike_multiplier",
              "min_spike_micro_usd", "enabled", "updated_by", "created_at", "updated_at"
         FROM "budget_alert_rules"
         ${whereSql}
        ORDER BY "updated_at" DESC`,
      params,
    )) as AlertRuleDbRow[];

    const items = (Array.isArray(rows) ? rows : [])
      .map(mapRuleRow)
      .sort((a, b) => {
        const scopeDiff = SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope];
        if (scopeDiff !== 0) return scopeDiff;
        return b.updatedAt.localeCompare(a.updatedAt);
      });

    return { items, total: items.length };
  }

  /** 新增或幂等更新预算预警规则（按 id 更新，或按 `(scope, target_id)` Upsert）。 */
  async upsertRule(
    dto: UpsertBudgetAlertRuleDto,
    actorUserId?: number | null,
  ): Promise<BudgetAlertRuleDto> {
    if (!isBudgetAlertScope(dto?.scope)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `非法预警规则范围：${String(dto?.scope ?? "")}`,
      });
    }
    const rawTarget =
      typeof dto.targetId === "string" ? dto.targetId.trim() : "";
    const targetId = rawTarget.length > 0 ? rawTarget : null;
    if (dto.scope === "global" && targetId !== null) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "global 范围的预算预警规则不允许指定 targetId",
      });
    }

    let thresholdsPct: number[];
    try {
      thresholdsPct = normalizeThresholdsPct(dto.thresholdsPct);
    } catch (err: unknown) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: err instanceof Error ? err.message : "thresholdsPct 参数非法",
      });
    }

    const spikeMultiplier =
      dto.spikeMultiplier !== undefined
        ? Number(dto.spikeMultiplier)
        : DEFAULT_SPIKE_MULTIPLIER;
    if (
      !Number.isFinite(spikeMultiplier) ||
      spikeMultiplier <= 0 ||
      spikeMultiplier > 1000
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "spikeMultiplier 必须在 (0, 1000] 范围内",
      });
    }

    const minSpikeMicroUsd =
      dto.minSpikeMicroUsd !== undefined
        ? Number(dto.minSpikeMicroUsd)
        : DEFAULT_MIN_SPIKE_MICRO_USD;
    if (!Number.isSafeInteger(minSpikeMicroUsd) || minSpikeMicroUsd < 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "minSpikeMicroUsd 必须为非负整数",
      });
    }

    const enabled = dto.enabled !== undefined ? Boolean(dto.enabled) : true;
    const updatedBy =
      typeof actorUserId === "number" && Number.isSafeInteger(actorUserId)
        ? actorUserId
        : null;

    if (dto.id) {
      const cleanId = dto.id.trim();
      if (!UUID_SHAPE_RE.test(cleanId)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `非法规则 ID：${dto.id}`,
        });
      }
      const rawUpdated: unknown = await this.dataSource.query(
        `UPDATE "budget_alert_rules"
            SET "scope" = $2,
                "target_id" = $3,
                "thresholds_pct" = $4::jsonb,
                "spike_multiplier" = $5::numeric,
                "min_spike_micro_usd" = $6::bigint,
                "enabled" = $7,
                "updated_by" = $8,
                "updated_at" = now()
          WHERE "id" = $1::uuid
          RETURNING "id", "scope", "target_id", "thresholds_pct", "spike_multiplier",
                    "min_spike_micro_usd", "enabled", "updated_by", "created_at", "updated_at"`,
        [
          cleanId,
          dto.scope,
          targetId,
          JSON.stringify(thresholdsPct),
          spikeMultiplier.toFixed(2),
          String(minSpikeMicroUsd),
          enabled,
          updatedBy,
        ],
      );
      const updated = unwrapPgReturningRows<AlertRuleDbRow>(rawUpdated);

      if (updated.length === 0) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: `预算预警规则不存在：${cleanId}`,
        });
      }
      return mapRuleRow(updated[0]);
    }

    const rawRows: unknown = await this.dataSource.query(
      `INSERT INTO "budget_alert_rules"
         ("scope", "target_id", "thresholds_pct", "spike_multiplier",
          "min_spike_micro_usd", "enabled", "updated_by", "created_at", "updated_at")
       VALUES ($1, $2, $3::jsonb, $4::numeric, $5::bigint, $6, $7, now(), now())
       ON CONFLICT ("scope", COALESCE("target_id", ''))
       DO UPDATE SET
         "thresholds_pct" = EXCLUDED."thresholds_pct",
         "spike_multiplier" = EXCLUDED."spike_multiplier",
         "min_spike_micro_usd" = EXCLUDED."min_spike_micro_usd",
         "enabled" = EXCLUDED."enabled",
         "updated_by" = EXCLUDED."updated_by",
         "updated_at" = now()
       RETURNING "id", "scope", "target_id", "thresholds_pct", "spike_multiplier",
                 "min_spike_micro_usd", "enabled", "updated_by", "created_at", "updated_at"`,
      [
        dto.scope,
        targetId,
        JSON.stringify(thresholdsPct),
        spikeMultiplier.toFixed(2),
        String(minSpikeMicroUsd),
        enabled,
        updatedBy,
      ],
    );
    const rows = unwrapPgReturningRows<AlertRuleDbRow>(rawRows);

    return mapRuleRow(rows[0]);
  }

  /** 删除指定预算预警规则（级联清理其投递记录）。 */
  async deleteRule(id: string): Promise<DeleteBudgetAlertRuleResponseDto> {
    const cleanId = (id ?? "").trim();
    if (!UUID_SHAPE_RE.test(cleanId)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `非法规则 ID：${String(id ?? "")}`,
      });
    }
    const rawRows: unknown = await this.dataSource.query(
      `DELETE FROM "budget_alert_rules" WHERE "id" = $1::uuid RETURNING "id"`,
      [cleanId],
    );
    const rows = unwrapPgReturningRows<{ id: string }>(rawRows);

    if (rows.length === 0) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `预算预警规则不存在：${cleanId}`,
      });
    }
    return { deleted: true, id: String(rows[0].id) };
  }

  private parseScopeFilter(raw: string | undefined): BudgetAlertScope {
    if (!raw || !raw.trim()) return "global";
    const trimmed = raw.trim();
    if (!isBudgetAlertScope(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `非法预算预测范围：${raw}`,
      });
    }
    return trimmed;
  }

  private async tryQuery<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    try {
      const rows: unknown = await this.dataSource.query(sql, params);
      return Array.isArray(rows) ? (rows as T[]) : [];
    } catch (err: unknown) {
      this.logger.warn(
        `[budget-forecast] optional query degraded to empty: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async loadEnabledRulesSafe(): Promise<BudgetAlertRuleDto[]> {
    const rows = await this.tryQuery<AlertRuleDbRow>(
      `SELECT "id", "scope", "target_id", "thresholds_pct", "spike_multiplier",
              "min_spike_micro_usd", "enabled", "updated_by", "created_at", "updated_at"
         FROM "budget_alert_rules"
        WHERE "enabled" = true
        ORDER BY "created_at" ASC`,
    );
    return rows.map(mapRuleRow);
  }

  private async loadEnabledRulesStrict(): Promise<BudgetAlertRuleDto[]> {
    const rows = (await this.dataSource.query(
      `SELECT "id", "scope", "target_id", "thresholds_pct", "spike_multiplier",
              "min_spike_micro_usd", "enabled", "updated_by", "created_at", "updated_at"
         FROM "budget_alert_rules"
        WHERE "enabled" = true
        ORDER BY "created_at" ASC`,
    )) as AlertRuleDbRow[];
    return (Array.isArray(rows) ? rows : []).map(mapRuleRow);
  }

  private async loadGlobalDailySpend(
    days: number,
    now: Date,
  ): Promise<Map<string, bigint>> {
    const since = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
        (days - 1) * DAY_MS,
    );
    const rows = await this.tryQuery<GlobalDailyDbRow>(
      `SELECT (("createdAt" AT TIME ZONE 'UTC')::date)::text AS "day",
              COALESCE(SUM("costMicroUsd"), 0)::text AS "spendMicroUsd"
         FROM "llm_gateway_call_logs"
        WHERE "createdAt" >= $1
        GROUP BY ("createdAt" AT TIME ZONE 'UTC')::date
        ORDER BY "day" ASC`,
      [since],
    );
    const map = new Map<string, bigint>();
    for (const row of rows) {
      if (row.day) {
        map.set(String(row.day).slice(0, 10), safeBigInt(row.spendMicroUsd));
      }
    }
    return map;
  }

  private async collectBudgetState(
    now: Date,
    scopeFilter: BudgetAlertScope,
  ): Promise<CollectedBudgetState> {
    const wantGateway = scopeFilter === "global" || scopeFilter === "api_key";
    const wantAllocations =
      scopeFilter === "global" ||
      scopeFilter === "employee" ||
      scopeFilter === "project";

    const [gatewayResult, allocationPools] = await Promise.all([
      wantGateway
        ? this.collectGatewayPools(now)
        : Promise.resolve({
            pools: [] as BudgetForecastPoolDto[],
            keySpikeStats: new Map<number, KeySpikeStat>(),
            keyNameById: new Map<number, string>(),
            globalLastHourMicroUsd: 0,
            globalAvgHourly7dMicroUsd: 0,
          }),
      wantAllocations
        ? this.collectEmployeeAndProjectPools(now, scopeFilter)
        : Promise.resolve([] as BudgetForecastPoolDto[]),
    ]);

    return {
      pools: [...gatewayResult.pools, ...allocationPools],
      keySpikeStats: gatewayResult.keySpikeStats,
      keyNameById: gatewayResult.keyNameById,
      globalLastHourMicroUsd: gatewayResult.globalLastHourMicroUsd,
      globalAvgHourly7dMicroUsd: gatewayResult.globalAvgHourly7dMicroUsd,
    };
  }

  private async collectGatewayPools(now: Date): Promise<CollectedBudgetState> {
    const oneHourAgo = new Date(now.getTime() - HOUR_MS);
    const sevenDaysAgo = new Date(now.getTime() - 7 * DAY_MS);

    const [policies, dailyRows, hourlyRows, allKeyRows] = await Promise.all([
      this.tryQuery<GatewayPolicyDbRow>(
        `SELECT p."apiKeyId" AS "apiKeyId",
                p."spendCapPeriod" AS "spendCapPeriod",
                p."spendCapMicroUsd"::text AS "spendCapMicroUsd",
                k."name" AS "keyName",
                k."keyPrefix" AS "keyPrefix"
           FROM "llm_gateway_key_policies" p
           LEFT JOIN "api_keys" k ON k."id" = p."apiKeyId"
          WHERE p."enabled" = true
            AND p."spendCapPeriod" IS NOT NULL
            AND p."spendCapMicroUsd" IS NOT NULL
            AND p."spendCapMicroUsd" > 0`,
      ),
      this.tryQuery<KeyDailyDbRow>(
        `SELECT "apiKeyId",
                (("createdAt" AT TIME ZONE 'UTC')::date)::text AS "day",
                COALESCE(SUM("costMicroUsd"), 0)::text AS "spendMicroUsd"
           FROM "llm_gateway_call_logs"
          WHERE "createdAt" >= $1
          GROUP BY "apiKeyId", ("createdAt" AT TIME ZONE 'UTC')::date
          ORDER BY "day" ASC`,
        [sevenDaysAgo],
      ),
      this.tryQuery<KeyHourlySpikeDbRow>(
        `SELECT "apiKeyId",
                COALESCE(SUM(CASE WHEN "createdAt" >= $1 THEN "costMicroUsd" ELSE 0 END), 0)::text AS "lastHourMicroUsd",
                COALESCE(SUM(CASE WHEN "createdAt" >= $2 AND "createdAt" < $1 THEN "costMicroUsd" ELSE 0 END), 0)::text AS "prior7dMicroUsd"
           FROM "llm_gateway_call_logs"
          WHERE "createdAt" >= $2
          GROUP BY "apiKeyId"`,
        [oneHourAgo, sevenDaysAgo],
      ),
      this.tryQuery<{ id: number; name: string | null }>(
        `SELECT "id", "name" FROM "api_keys"`,
      ),
    ]);

    const keyNameById = new Map<number, string>();
    for (const k of allKeyRows) {
      const id = Number(k.id);
      if (Number.isInteger(id) && k.name) keyNameById.set(id, String(k.name));
    }

    const dailySeriesByKey = new Map<number, DailySpendPoint[]>();
    for (const row of dailyRows) {
      const id = Number(row.apiKeyId);
      if (!Number.isInteger(id) || !row.day) continue;
      const list = dailySeriesByKey.get(id) ?? [];
      list.push({
        date: String(row.day).slice(0, 10),
        spend: Number(safeBigInt(row.spendMicroUsd)),
      });
      dailySeriesByKey.set(id, list);
    }

    const keySpikeStats = new Map<number, KeySpikeStat>();
    let globalLastHourMicroUsd = 0;
    let globalPrior7dMicroUsd = 0;
    for (const row of hourlyRows) {
      const id = Number(row.apiKeyId);
      const lastHour = Number(safeBigInt(row.lastHourMicroUsd));
      const prior7d = Number(safeBigInt(row.prior7dMicroUsd));
      globalLastHourMicroUsd += lastHour;
      globalPrior7dMicroUsd += prior7d;
      if (Number.isInteger(id)) {
        keySpikeStats.set(id, {
          lastHourMicroUsd: lastHour,
          avgHourly7dMicroUsd: prior7d / PRIOR_7D_HOURS,
        });
      }
    }

    // 按去重后的预算周期汇总各 Key 当前窗口消费
    const periodsNeeded = new Set<"day" | "month" | "total">();
    for (const p of policies) {
      if (
        p.spendCapPeriod === "day" ||
        p.spendCapPeriod === "month" ||
        p.spendCapPeriod === "total"
      ) {
        periodsNeeded.add(p.spendCapPeriod);
      }
    }

    const spendByPeriod = new Map<
      "day" | "month" | "total",
      Map<number, number>
    >();
    const windowByPeriod = new Map<
      "day" | "month" | "total",
      ReturnType<typeof gatewayBudgetPeriodWindow>
    >();

    await Promise.all(
      [...periodsNeeded].map(async (period) => {
        const win = gatewayBudgetPeriodWindow(period, now);
        windowByPeriod.set(period, win);
        const rows = win.periodStart
          ? await this.tryQuery<KeySpendDbRow>(
              `SELECT "apiKeyId",
                      COALESCE(SUM("costMicroUsd"), 0)::text AS "spendMicroUsd"
                 FROM "llm_gateway_call_logs"
                WHERE "createdAt" >= $1
                GROUP BY "apiKeyId"`,
              [win.periodStart],
            )
          : await this.tryQuery<KeySpendDbRow>(
              `SELECT "apiKeyId",
                      COALESCE(SUM("costMicroUsd"), 0)::text AS "spendMicroUsd"
                 FROM "llm_gateway_call_logs"
                GROUP BY "apiKeyId"`,
            );
        const byKey = new Map<number, number>();
        for (const r of rows) {
          const id = Number(r.apiKeyId);
          if (Number.isInteger(id)) {
            byKey.set(id, Number(safeBigInt(r.spendMicroUsd)));
          }
        }
        spendByPeriod.set(period, byKey);
      }),
    );

    const pools: BudgetForecastPoolDto[] = [];
    for (const p of policies) {
      const apiKeyId = Number(p.apiKeyId);
      const cap = Number(safeBigInt(p.spendCapMicroUsd));
      if (!Number.isInteger(apiKeyId) || cap <= 0) continue;
      const period = p.spendCapPeriod;
      const win =
        windowByPeriod.get(period) ?? gatewayBudgetPeriodWindow(period, now);
      const spent = spendByPeriod.get(period)?.get(apiKeyId) ?? 0;
      const forecast = computeBurnRateForecast({
        spent,
        cap,
        periodStart: win.periodStart,
        periodEnd: win.periodEnd,
        now,
        recentDailySeries: dailySeriesByKey.get(apiKeyId),
      });
      const spikeStat = keySpikeStats.get(apiKeyId) ?? {
        lastHourMicroUsd: 0,
        avgHourly7dMicroUsd: 0,
      };
      const label =
        (p.keyName && p.keyName.trim()) ||
        keyNameById.get(apiKeyId) ||
        (p.keyPrefix
          ? `${p.keyPrefix} (#${apiKeyId})`
          : `API Key #${apiKeyId}`);
      if (p.keyName) keyNameById.set(apiKeyId, label);

      pools.push({
        scope: "api_key",
        targetId: String(apiKeyId),
        targetKey: `api_key:${apiKeyId}`,
        label,
        periodType: period,
        periodKey: win.periodKey,
        periodStart: win.periodStart ? win.periodStart.toISOString() : null,
        periodEnd: win.periodEnd ? win.periodEnd.toISOString() : null,
        unit: "micro_usd",
        spent,
        cap,
        spentUsd: roundUsd(spent),
        capUsd: roundUsd(cap),
        ...forecast,
        lastHourSpend: spikeStat.lastHourMicroUsd,
        avgHourlySpend7d: Math.round(spikeStat.avgHourly7dMicroUsd * 100) / 100,
        spikeRatio: 0,
        isSpike: false,
      });
    }

    return {
      pools,
      keySpikeStats,
      keyNameById,
      globalLastHourMicroUsd,
      globalAvgHourly7dMicroUsd: globalPrior7dMicroUsd / PRIOR_7D_HOURS,
    };
  }

  private async collectEmployeeAndProjectPools(
    now: Date,
    scopeFilter: BudgetAlertScope,
  ): Promise<BudgetForecastPoolDto[]> {
    const sevenDaysAgo = new Date(now.getTime() - 7 * DAY_MS);

    const [allocRows, empDailyRows] = await Promise.all([
      this.tryQuery<EmployeeAllocationDbRow>(
        `SELECT b."id",
                b."scope_id" AS "employeeId",
                lower(b."period") AS "periodStart",
                upper(b."period") AS "periodEnd",
                b."amount_ru"::text AS "amountRu",
                b."reserved"::text AS "reserved",
                b."settled"::text AS "settled",
                e."name" AS "employeeName",
                e."project_id" AS "projectId",
                pr."name" AS "projectName"
           FROM "budget_allocation" b
           LEFT JOIN "employee" e ON e."id" = b."scope_id"
           LEFT JOIN "projects" pr ON pr."id" = e."project_id"
          WHERE b."scope" = 'employee'
            AND b."amount_ru" > 0
            AND b."period" @> $1::timestamptz`,
        [now.toISOString()],
      ),
      this.tryQuery<EmployeeDailyCostDbRow>(
        `SELECT "scope_id" AS "employeeId",
                (("created_at" AT TIME ZONE 'UTC')::date)::text AS "day",
                COALESCE(SUM("amount_ru"), 0)::text AS "spendRu"
           FROM "employee_cost_event"
          WHERE "scope" = 'assigned_employee'
            AND "created_at" >= $1
          GROUP BY "scope_id", ("created_at" AT TIME ZONE 'UTC')::date
          ORDER BY "day" ASC`,
        [sevenDaysAgo.toISOString()],
      ),
    ]);

    const empDailyByEmployee = new Map<string, DailySpendPoint[]>();
    for (const row of empDailyRows) {
      if (!row.employeeId || !row.day) continue;
      const list = empDailyByEmployee.get(row.employeeId) ?? [];
      list.push({
        date: String(row.day).slice(0, 10),
        spend: safeNonNegativeNum(row.spendRu),
      });
      empDailyByEmployee.set(row.employeeId, list);
    }

    const pools: BudgetForecastPoolDto[] = [];
    const projectAgg = new Map<
      string,
      {
        projectId: string;
        projectName: string;
        spent: number;
        cap: number;
        periodStart: Date;
        periodEnd: Date;
        dailyByDate: Map<string, number>;
      }
    >();

    for (const row of allocRows) {
      const cap = safeNonNegativeNum(row.amountRu);
      if (cap <= 0) continue;
      const spent =
        safeNonNegativeNum(row.settled) + safeNonNegativeNum(row.reserved);
      const startDate = new Date(row.periodStart);
      const endDate = new Date(row.periodEnd);
      if (
        Number.isNaN(startDate.getTime()) ||
        Number.isNaN(endDate.getTime())
      ) {
        continue;
      }

      const empSeries = empDailyByEmployee.get(row.employeeId);

      if (scopeFilter === "global" || scopeFilter === "employee") {
        const forecast = computeBurnRateForecast({
          spent,
          cap,
          periodStart: startDate,
          periodEnd: endDate,
          now,
          recentDailySeries: empSeries,
        });
        pools.push({
          scope: "employee",
          targetId: row.employeeId,
          targetKey: `employee:${row.employeeId}`,
          label:
            (row.employeeName && row.employeeName.trim()) ||
            `员工 ${row.employeeId.slice(0, 8)}`,
          periodType: "cycle",
          periodKey: formatCyclePeriodKey(startDate, endDate),
          periodStart: startDate.toISOString(),
          periodEnd: endDate.toISOString(),
          unit: "ru",
          spent: Math.round(spent * 10_000) / 10_000,
          cap: Math.round(cap * 10_000) / 10_000,
          spentUsd: null,
          capUsd: null,
          ...forecast,
          lastHourSpend: 0,
          avgHourlySpend7d: 0,
          spikeRatio: 0,
          isSpike: false,
        });
      }

      if (
        row.projectId &&
        (scopeFilter === "global" || scopeFilter === "project")
      ) {
        const existing = projectAgg.get(row.projectId);
        if (!existing) {
          const dailyByDate = new Map<string, number>();
          for (const pt of empSeries ?? []) {
            dailyByDate.set(
              pt.date,
              (dailyByDate.get(pt.date) ?? 0) + pt.spend,
            );
          }
          projectAgg.set(row.projectId, {
            projectId: row.projectId,
            projectName:
              (row.projectName && row.projectName.trim()) ||
              `项目 ${row.projectId.slice(0, 8)}`,
            spent,
            cap,
            periodStart: startDate,
            periodEnd: endDate,
            dailyByDate,
          });
        } else {
          existing.spent += spent;
          existing.cap += cap;
          if (startDate.getTime() < existing.periodStart.getTime()) {
            existing.periodStart = startDate;
          }
          if (endDate.getTime() > existing.periodEnd.getTime()) {
            existing.periodEnd = endDate;
          }
          for (const pt of empSeries ?? []) {
            existing.dailyByDate.set(
              pt.date,
              (existing.dailyByDate.get(pt.date) ?? 0) + pt.spend,
            );
          }
        }
      }
    }

    if (scopeFilter === "global" || scopeFilter === "project") {
      for (const proj of projectAgg.values()) {
        const series: DailySpendPoint[] = [...proj.dailyByDate.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([date, spend]) => ({ date, spend }));
        const forecast = computeBurnRateForecast({
          spent: proj.spent,
          cap: proj.cap,
          periodStart: proj.periodStart,
          periodEnd: proj.periodEnd,
          now,
          recentDailySeries: series,
        });
        pools.push({
          scope: "project",
          targetId: proj.projectId,
          targetKey: `project:${proj.projectId}`,
          label: proj.projectName,
          periodType: "cycle",
          periodKey: formatCyclePeriodKey(proj.periodStart, proj.periodEnd),
          periodStart: proj.periodStart.toISOString(),
          periodEnd: proj.periodEnd.toISOString(),
          unit: "ru",
          spent: Math.round(proj.spent * 10_000) / 10_000,
          cap: Math.round(proj.cap * 10_000) / 10_000,
          spentUsd: null,
          capUsd: null,
          ...forecast,
          lastHourSpend: 0,
          avgHourlySpend7d: 0,
          spikeRatio: 0,
          isSpike: false,
        });
      }
    }

    return pools;
  }

  private async loadExistingDeliveriesMap(
    ruleIds: readonly string[],
  ): Promise<Map<string, DeliveryDedupDbRow>> {
    const map = new Map<string, DeliveryDedupDbRow>();
    if (ruleIds.length === 0) return map;
    const rows = await this.tryQuery<DeliveryDedupDbRow>(
      `SELECT "id",
              "rule_id" AS "ruleId",
              "target_key" AS "targetKey",
              "period_key" AS "periodKey",
              "alert_kind" AS "alertKind",
              "delivered_at" AS "deliveredAt"
         FROM "budget_alert_deliveries"
        WHERE "rule_id" = ANY($1::uuid[])`,
      [ruleIds],
    );
    for (const row of rows) {
      const key = `${row.ruleId}|${row.targetKey}|${row.periodKey}|${row.alertKind}`;
      map.set(key, row);
    }
    return map;
  }

  private async insertDeliveryAtomic(
    candidate: CandidateAlert,
  ): Promise<{ id: string; deliveredAt: Date | string } | null> {
    const rows = (await this.dataSource.query(
      `INSERT INTO "budget_alert_deliveries"
         ("rule_id", "target_key", "period_key", "alert_kind", "detail_json")
       VALUES ($1::uuid, $2, $3, $4, $5::jsonb)
       ON CONFLICT ("rule_id", "target_key", "period_key", "alert_kind") DO NOTHING
       RETURNING "id", "delivered_at" AS "deliveredAt"`,
      [
        candidate.ruleId,
        candidate.targetKey,
        candidate.periodKey,
        candidate.alertKind,
        JSON.stringify(candidate.detail),
      ],
    )) as Array<{ id: string; deliveredAt: Date | string }>;

    if (!Array.isArray(rows) || rows.length === 0) return null;
    return {
      id: String(rows[0].id),
      deliveredAt: rows[0].deliveredAt,
    };
  }

  private async dispatchAlertSideEffects(
    candidate: CandidateAlert,
    deliveryId: string,
  ): Promise<void> {
    if (this.audit) {
      try {
        await this.audit.log({
          action: "cost_attribution.budget_alert_triggered",
          resource: "budget_alert",
          resourceId: candidate.targetKey,
          detail: {
            deliveryId,
            ruleId: candidate.ruleId,
            scope: candidate.scope,
            targetKey: candidate.targetKey,
            targetLabel: candidate.targetLabel,
            periodKey: candidate.periodKey,
            alertKind: candidate.alertKind,
            severity: candidate.severity,
            ...candidate.detail,
          },
          result: "success",
        });
      } catch (err: unknown) {
        this.logger.warn(
          `[budget-forecast] alert audit failed (fail-open): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (this.notifications) {
      try {
        const isSpike = candidate.alertKind === "spike";
        const title = isSpike
          ? `[预算突增告警] ${candidate.targetLabel} 消费异常飙升`
          : `[预算阈值预警] ${candidate.targetLabel} 触及 ${candidate.alertKind.replace("threshold_", "")}%`;
        const content = isSpike
          ? `对象：${candidate.targetLabel}（${candidate.targetKey}）\n窗口：${candidate.periodKey}\n近 1 小时消费：$${roundUsd(Number(candidate.detail.lastHourMicroUsd ?? 0))}\n7 天小时均值：$${roundUsd(Number(candidate.detail.avgHourly7dMicroUsd ?? 0))}\n突增倍数：${String(candidate.detail.ratio ?? 0)}x（阈值 ${String(candidate.detail.multiplier ?? 0)}x）`
          : `对象：${candidate.targetLabel}（${candidate.targetKey}）\n周期：${candidate.periodKey}\n当前使用率：${String(candidate.detail.utilizationPct ?? 0)}%（阈值 ${String(candidate.detail.thresholdPct ?? 0)}%）\n风险等级：${String(candidate.detail.riskLevel ?? "")}\n预计耗尽时刻：${String(candidate.detail.projectedExhaustionAt ?? "暂不耗尽")}`;

        await this.notifications.sendAll({
          title,
          content,
          level: candidate.severity === "critical" ? "critical" : "warning",
          vars: {
            targetKey: candidate.targetKey,
            targetLabel: candidate.targetLabel,
            periodKey: candidate.periodKey,
            alertKind: candidate.alertKind,
            deliveryId,
          },
        });
      } catch (err: unknown) {
        this.logger.warn(
          `[budget-forecast] notification dispatch failed (fail-open): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }
}
