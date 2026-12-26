import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { SystemConfigService } from "../config/config.service";
import {
  computeCallCostMicroUsd,
  createPriceBook,
  loadModelPriceRows,
  lookupModelPrice,
  mergeConfigPrices,
  microUsdToUsd,
  MODEL_PRICES_CONFIG_KEYS,
  type PriceBook,
} from "../cost-attribution/cost-attribution.pricing";
import { AiUsageLedger } from "./entities/ai-usage-ledger.entity";
import { AiOpsError } from "./ai-ops.errors";

/** Provider 级预算配置在 `system_configs` 中的键名。 */
export const AI_PROVIDER_BUDGETS_CONFIG_KEY = "ai.provider.budgets";

/** 预算告警百分比默认值。 */
export const DEFAULT_BUDGET_WARN_THRESHOLD_PERCENT = 80;

/** 预算快照内存短缓存 TTL（避免每次调用直打 PG；保存规则时立即失效）。 */
const BUDGET_CACHE_TTL_MS = 15_000;
const MAX_PROVIDER_BUDGET_RULES = 100;
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** UTC+8 偏移（毫秒），与 `ai-quota.util.ts` / 网关预算窗口同口径。 */
const UTC8_OFFSET_MS = 8 * 3_600_000;

/** 单个 Provider 的日/月预算上限配置。 */
export interface ProviderBudgetRule {
  providerId: string;
  /** 日花费上限（USD，>0；null = 不限制）。 */
  dailyBudgetUsd: number | null;
  /** 月花费上限（USD，>0；null = 不限制）。 */
  monthlyBudgetUsd: number | null;
  /** 是否启用（默认 true）。 */
  enabled: boolean;
  /** 告警阈值百分比（1..100，默认 80）。 */
  warnThresholdPercent: number;
  /** 可选备注。 */
  note: string | null;
}

/** 写入 Provider 预算规则的宽松入参形态。 */
export interface ProviderBudgetRuleInput {
  providerId: string;
  dailyBudgetUsd?: number | null;
  monthlyBudgetUsd?: number | null;
  enabled?: boolean;
  warnThresholdPercent?: number;
  note?: string | null;
}

export type ProviderBudgetHealthState =
  "ok" | "warning" | "exceeded" | "unlimited";

/** Provider 窗口预算实时评估视图（配置上限 + 当前日/月实耗）。 */
export interface ProviderBudgetStatus {
  providerId: string;
  enabled: boolean;
  dailyBudgetUsd: number | null;
  monthlyBudgetUsd: number | null;
  warnThresholdPercent: number;
  note: string | null;
  dailySpendUsd: number;
  monthlySpendUsd: number;
  dailySpendMicroUsd: string;
  monthlySpendMicroUsd: string;
  dailyTokens: number;
  monthlyTokens: number;
  dailyCalls: number;
  monthlyCalls: number;
  unpricedMonthlyCalls: number;
  dailyUtilizationPercent: number | null;
  monthlyUtilizationPercent: number | null;
  overDailyBudget: boolean;
  overMonthlyBudget: boolean;
  overBudget: boolean;
  status: ProviderBudgetHealthState;
  dayWindowStart: string;
  monthWindowStart: string;
  evaluatedAt: string;
}

/**
 * Provider 级预算超限出池异常（HTTP 429）。
 *
 * 抛出 HTTP 429 既向调用方清晰表达预算限流，也允许外层备选链将其视为可切换错误，
 * 自动切换到未超预算的备选 Provider。
 */
export class AiProviderBudgetExceededError extends HttpException {
  readonly errorCode = "AI_PROVIDER_BUDGET_EXCEEDED";
  readonly statusCode = HttpStatus.TOO_MANY_REQUESTS;
  readonly providerId: string;
  readonly reason: string;

  constructor(providerId: string, reason = "provider_budget_exceeded") {
    const message = `Provider「${providerId}」已达到窗口预算上限，已自动出池`;
    super(
      {
        errorCode: "AI_PROVIDER_BUDGET_EXCEEDED",
        message,
        params: { providerId, reason },
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
    this.providerId = providerId;
    this.reason = reason;
  }
}

interface LedgerAggregateRow {
  providerId: string;
  model: string;
  dayTokensIn: string;
  dayTokensOut: string;
  dayCalls: string;
  monthTokensIn: string;
  monthTokensOut: string;
  monthCalls: string;
}

interface ProviderSpendAccumulator {
  dailyMicroUsd: bigint;
  monthlyMicroUsd: bigint;
  dailyTokens: number;
  monthlyTokens: number;
  dailyCalls: number;
  monthlyCalls: number;
  unpricedMonthlyCalls: number;
}

interface BudgetEvaluationCache {
  expiresAt: number;
  rulesByProvider: Map<string, ProviderBudgetRule>;
  spendByProvider: Map<string, ProviderSpendAccumulator>;
  dayWindowStart: Date;
  monthWindowStart: Date;
  evaluatedAt: Date;
}

/** 计算 UTC+8 日历日 / 日历月起点（与配额桶同口径）。 */
export function providerBudgetWindowStart(
  period: "day" | "month",
  now: Date = new Date(),
): Date {
  const shifted = new Date(now.getTime() + UTC8_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  const d = shifted.getUTCDate();
  const localStart = period === "day" ? Date.UTC(y, m, d) : Date.UTC(y, m, 1);
  return new Date(localStart - UTC8_OFFSET_MS);
}

/** USD 金额转微美元整数（1 USD = 1_000_000 微美元）。 */
export function usdToMicroUsd(usd: number): bigint {
  if (!Number.isFinite(usd) || usd <= 0) return 0n;
  return BigInt(Math.round(usd * 1_000_000));
}

function parsePositiveUsd(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 1_000_000) / 1_000_000;
}

function parseWarnPercent(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_BUDGET_WARN_THRESHOLD_PERCENT;
  return Math.min(100, Math.max(1, Math.round(n)));
}

function normalizeRuleLoose(
  raw: unknown,
  fallbackProviderId = "",
): ProviderBudgetRule | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const providerId = (
    typeof obj.providerId === "string" ? obj.providerId : fallbackProviderId
  )
    .trim()
    .toLowerCase();
  if (!PROVIDER_ID_RE.test(providerId)) return null;
  const noteRaw = typeof obj.note === "string" ? obj.note.trim() : "";
  return {
    providerId,
    dailyBudgetUsd: parsePositiveUsd(obj.dailyBudgetUsd),
    monthlyBudgetUsd: parsePositiveUsd(obj.monthlyBudgetUsd),
    enabled: obj.enabled !== false,
    warnThresholdPercent: parseWarnPercent(obj.warnThresholdPercent),
    note: noteRaw ? noteRaw.slice(0, 200) : null,
  };
}

/**
 * 容错解析 `system_configs["ai.provider.budgets"]`。
 * 支持 `{ budgets: [...] }`、数组 `[...]` 以及对象映射 `{ [providerId]: {...} }` 三种形态。
 */
export function parseProviderBudgetsConfig(
  raw: string | null | undefined,
): ProviderBudgetRule[] {
  const text = (raw ?? "").trim();
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }

  const out: ProviderBudgetRule[] = [];
  const seen = new Set<string>();
  const pushRule = (rule: ProviderBudgetRule | null) => {
    if (!rule || seen.has(rule.providerId)) return;
    if (out.length >= MAX_PROVIDER_BUDGET_RULES) return;
    seen.add(rule.providerId);
    out.push(rule);
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) pushRule(normalizeRuleLoose(item));
    return out;
  }

  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.budgets)) {
      for (const item of record.budgets) pushRule(normalizeRuleLoose(item));
      return out;
    }
    for (const [key, value] of Object.entries(record)) {
      pushRule(normalizeRuleLoose(value, key));
    }
  }
  return out;
}

function utilizationPercent(
  spendMicroUsd: bigint,
  budgetUsd: number | null,
): number | null {
  if (budgetUsd == null || budgetUsd <= 0) return null;
  const capMicro = usdToMicroUsd(budgetUsd);
  if (capMicro <= 0n) return null;
  const pct = (Number(spendMicroUsd) / Number(capMicro)) * 100;
  return Math.round(pct * 100) / 100;
}

/**
 * W47-1（E1）：Provider 级窗口预算出池服务。
 *
 * - 规则存储：`system_configs` 键 `ai.provider.budgets`（日/月 USD 上限 + 启用位 + 告警阈值）；
 * - 实耗计算：SQL 聚合 `ai_usage_ledger` 当日 / 当月成功调用 token，结合 `model_prices` 与
 *   `system_configs` 价目表折算微美元花费（未登记单价的模型不编造金额，计入 `unpricedMonthlyCalls`）；
 * - 热路径判定：`isProviderOverBudget(providerId)` 带短 TTL 内存快照，无配置规则时零 DB 查询，
 *   异常时 fail-open 放行不拖垮主链路。
 */
@Injectable()
export class AiProviderBudgetService {
  private readonly logger = new Logger(AiProviderBudgetService.name);
  private cache: BudgetEvaluationCache | null = null;

  constructor(
    @InjectRepository(AiUsageLedger)
    private readonly ledgerRepo: Repository<AiUsageLedger>,
    private readonly systemConfig: SystemConfigService,
  ) {}

  invalidateCache(): void {
    this.cache = null;
  }

  /** 读取已配置的 Provider 预算规则列表。 */
  async getBudgetRules(): Promise<ProviderBudgetRule[]> {
    try {
      const cfg = await this.systemConfig.findOne(
        AI_PROVIDER_BUDGETS_CONFIG_KEY,
      );
      return parseProviderBudgetsConfig(cfg?.value);
    } catch (err) {
      this.logger.warn(
        `读取 ${AI_PROVIDER_BUDGETS_CONFIG_KEY} 失败：${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  /** 校验并整体保存 Provider 预算规则，立即刷新缓存并返回最新状态列表。 */
  async saveBudgetRules(
    inputs: readonly ProviderBudgetRuleInput[],
  ): Promise<ProviderBudgetStatus[]> {
    if (!Array.isArray(inputs)) {
      throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
        detail: "budgets 必须是数组",
      });
    }
    if (inputs.length > MAX_PROVIDER_BUDGET_RULES) {
      throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
        detail: `最多配置 ${MAX_PROVIDER_BUDGET_RULES} 条 Provider 预算规则`,
      });
    }

    const normalized: ProviderBudgetRule[] = [];
    const seen = new Set<string>();

    for (let i = 0; i < inputs.length; i += 1) {
      const raw = inputs[i];
      if (!raw || typeof raw !== "object") {
        throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
          detail: `第 ${i + 1} 条规则必须是对象`,
        });
      }
      const providerId =
        typeof raw.providerId === "string"
          ? raw.providerId.trim().toLowerCase()
          : "";
      if (!PROVIDER_ID_RE.test(providerId)) {
        throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
          detail: `第 ${i + 1} 条 providerId 非法（允许 a-z0-9._-）`,
        });
      }
      if (seen.has(providerId)) {
        throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
          detail: `providerId「${providerId}」重复配置`,
        });
      }
      seen.add(providerId);

      const dailyBudgetUsd = this.validateOptionalUsd(
        raw.dailyBudgetUsd,
        "dailyBudgetUsd",
        i,
      );
      const monthlyBudgetUsd = this.validateOptionalUsd(
        raw.monthlyBudgetUsd,
        "monthlyBudgetUsd",
        i,
      );
      if (
        raw.warnThresholdPercent !== undefined &&
        (!Number.isFinite(raw.warnThresholdPercent) ||
          raw.warnThresholdPercent < 1 ||
          raw.warnThresholdPercent > 100)
      ) {
        throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
          detail: `第 ${i + 1} 条 warnThresholdPercent 必须为 1..100`,
        });
      }
      const note =
        raw.note == null
          ? null
          : typeof raw.note === "string"
            ? raw.note.trim().slice(0, 200) || null
            : null;

      normalized.push({
        providerId,
        dailyBudgetUsd,
        monthlyBudgetUsd,
        enabled: raw.enabled !== false,
        warnThresholdPercent: parseWarnPercent(raw.warnThresholdPercent),
        note,
      });
    }

    await this.systemConfig.upsert({
      key: AI_PROVIDER_BUDGETS_CONFIG_KEY,
      value: JSON.stringify({ budgets: normalized }),
      description: "Provider 级日/月花费预算上限配置（W47-1）",
      isSecret: false,
    });
    this.invalidateCache();

    return this.getProviderBudgetStatuses({ forceRefresh: true });
  }

  private validateOptionalUsd(
    raw: number | null | undefined,
    field: string,
    index: number,
  ): number | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
      throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
        detail: `第 ${index + 1} 条 ${field} 必须为正数或空`,
      });
    }
    return Math.round(raw * 1_000_000) / 1_000_000;
  }

  /**
   * 判定某 Provider 当前是否已超出日或月预算（用于自动出池）。
   * 未配置启用预算或查询异常时 fail-open 返回 false。
   */
  async isProviderOverBudget(providerId: string, now?: Date): Promise<boolean> {
    const pid = providerId.trim().toLowerCase();
    if (!pid) return false;
    try {
      const snap = await this.loadEvaluationSnapshot({ now });
      const rule = snap.rulesByProvider.get(pid);
      if (!rule || !rule.enabled) return false;
      if (rule.dailyBudgetUsd == null && rule.monthlyBudgetUsd == null) {
        return false;
      }
      const spend = snap.spendByProvider.get(pid);
      const dailyMicro = spend?.dailyMicroUsd ?? 0n;
      const monthlyMicro = spend?.monthlyMicroUsd ?? 0n;
      if (
        rule.dailyBudgetUsd != null &&
        dailyMicro >= usdToMicroUsd(rule.dailyBudgetUsd)
      ) {
        return true;
      }
      if (
        rule.monthlyBudgetUsd != null &&
        monthlyMicro >= usdToMicroUsd(rule.monthlyBudgetUsd)
      ) {
        return true;
      }
      return false;
    } catch (err) {
      this.logger.warn(
        `预算出池检查失败（provider=${pid}，fail-open 放行）：${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  /** 查询全部（或指定）Provider 的预算配置与当前窗口实耗状态。 */
  async getProviderBudgetStatuses(options?: {
    providerIds?: readonly string[];
    providerId?: string | null;
    forceRefresh?: boolean;
    now?: Date;
  }): Promise<ProviderBudgetStatus[]> {
    const snap = await this.loadEvaluationSnapshot({
      forceRefresh: options?.forceRefresh,
      now: options?.now,
      alwaysQuerySpend: true,
    });

    const filterPid = options?.providerId?.trim().toLowerCase() || "";
    const allIds = new Set<string>();
    for (const pid of snap.rulesByProvider.keys()) allIds.add(pid);
    for (const pid of snap.spendByProvider.keys()) allIds.add(pid);
    for (const rawId of options?.providerIds ?? []) {
      const pid = rawId.trim().toLowerCase();
      if (pid) allIds.add(pid);
    }
    if (filterPid) {
      allIds.add(filterPid);
    }

    const out: ProviderBudgetStatus[] = [];
    for (const pid of Array.from(allIds).sort((a, b) => a.localeCompare(b))) {
      if (filterPid && pid !== filterPid) continue;
      out.push(this.buildStatus(pid, snap));
    }
    return out;
  }

  private buildStatus(
    providerId: string,
    snap: BudgetEvaluationCache,
  ): ProviderBudgetStatus {
    const rule = snap.rulesByProvider.get(providerId);
    const spend = snap.spendByProvider.get(providerId);

    const enabled = rule?.enabled ?? false;
    const dailyBudgetUsd = rule?.dailyBudgetUsd ?? null;
    const monthlyBudgetUsd = rule?.monthlyBudgetUsd ?? null;
    const warnThresholdPercent =
      rule?.warnThresholdPercent ?? DEFAULT_BUDGET_WARN_THRESHOLD_PERCENT;
    const note = rule?.note ?? null;

    const dailyMicro = spend?.dailyMicroUsd ?? 0n;
    const monthlyMicro = spend?.monthlyMicroUsd ?? 0n;
    const dailyUtil = utilizationPercent(dailyMicro, dailyBudgetUsd);
    const monthlyUtil = utilizationPercent(monthlyMicro, monthlyBudgetUsd);

    const overDailyBudget =
      enabled &&
      dailyBudgetUsd != null &&
      dailyMicro >= usdToMicroUsd(dailyBudgetUsd);
    const overMonthlyBudget =
      enabled &&
      monthlyBudgetUsd != null &&
      monthlyMicro >= usdToMicroUsd(monthlyBudgetUsd);
    const overBudget = overDailyBudget || overMonthlyBudget;

    let status: ProviderBudgetHealthState = "unlimited";
    if (enabled && (dailyBudgetUsd != null || monthlyBudgetUsd != null)) {
      if (overBudget) {
        status = "exceeded";
      } else if (
        (dailyUtil != null && dailyUtil >= warnThresholdPercent) ||
        (monthlyUtil != null && monthlyUtil >= warnThresholdPercent)
      ) {
        status = "warning";
      } else {
        status = "ok";
      }
    }

    return {
      providerId,
      enabled,
      dailyBudgetUsd,
      monthlyBudgetUsd,
      warnThresholdPercent,
      note,
      dailySpendUsd: microUsdToUsd(dailyMicro),
      monthlySpendUsd: microUsdToUsd(monthlyMicro),
      dailySpendMicroUsd: dailyMicro.toString(),
      monthlySpendMicroUsd: monthlyMicro.toString(),
      dailyTokens: spend?.dailyTokens ?? 0,
      monthlyTokens: spend?.monthlyTokens ?? 0,
      dailyCalls: spend?.dailyCalls ?? 0,
      monthlyCalls: spend?.monthlyCalls ?? 0,
      unpricedMonthlyCalls: spend?.unpricedMonthlyCalls ?? 0,
      dailyUtilizationPercent: dailyUtil,
      monthlyUtilizationPercent: monthlyUtil,
      overDailyBudget,
      overMonthlyBudget,
      overBudget,
      status,
      dayWindowStart: snap.dayWindowStart.toISOString(),
      monthWindowStart: snap.monthWindowStart.toISOString(),
      evaluatedAt: snap.evaluatedAt.toISOString(),
    };
  }

  private async loadEvaluationSnapshot(opts: {
    forceRefresh?: boolean;
    now?: Date;
    alwaysQuerySpend?: boolean;
  }): Promise<BudgetEvaluationCache> {
    const nowDate = opts.now ?? new Date();
    const nowMs = nowDate.getTime();
    const canUseCache =
      !opts.forceRefresh &&
      !opts.now &&
      this.cache !== null &&
      this.cache.expiresAt > nowMs &&
      (!opts.alwaysQuerySpend || this.cache.spendByProvider.size > 0);

    if (canUseCache && this.cache) {
      return this.cache;
    }

    const rules = await this.getBudgetRules();
    const rulesByProvider = new Map(rules.map((r) => [r.providerId, r]));
    const dayWindowStart = providerBudgetWindowStart("day", nowDate);
    const monthWindowStart = providerBudgetWindowStart("month", nowDate);

    const hasActiveBudget = rules.some(
      (r) =>
        r.enabled && (r.dailyBudgetUsd != null || r.monthlyBudgetUsd != null),
    );
    const spendByProvider =
      hasActiveBudget || opts.alwaysQuerySpend
        ? await this.queryWindowSpend(dayWindowStart, monthWindowStart)
        : new Map<string, ProviderSpendAccumulator>();

    const snapshot: BudgetEvaluationCache = {
      expiresAt: nowMs + BUDGET_CACHE_TTL_MS,
      rulesByProvider,
      spendByProvider,
      dayWindowStart,
      monthWindowStart,
      evaluatedAt: nowDate,
    };

    if (!opts.now) {
      this.cache = snapshot;
    }
    return snapshot;
  }

  private async queryWindowSpend(
    dayStart: Date,
    monthStart: Date,
  ): Promise<Map<string, ProviderSpendAccumulator>> {
    const byProvider = new Map<string, ProviderSpendAccumulator>();
    const [ledgerRows, priceBook] = await Promise.all([
      this.queryLedgerAggregates(dayStart, monthStart),
      this.loadPriceBook(),
    ]);

    for (const row of ledgerRows) {
      const pid = (row.providerId ?? "").trim().toLowerCase();
      if (!pid) continue;
      const model = (row.model ?? "").trim();
      const dayIn = Number(row.dayTokensIn) || 0;
      const dayOut = Number(row.dayTokensOut) || 0;
      const dayCalls = Number(row.dayCalls) || 0;
      const monthIn = Number(row.monthTokensIn) || 0;
      const monthOut = Number(row.monthTokensOut) || 0;
      const monthCalls = Number(row.monthCalls) || 0;

      const lookupKey = model ? `${pid}/${model}` : pid;
      const price = lookupModelPrice(priceBook, lookupKey);
      const dayCost = computeCallCostMicroUsd(dayIn, dayOut, price);
      const monthCost = computeCallCostMicroUsd(monthIn, monthOut, price);

      let acc = byProvider.get(pid);
      if (!acc) {
        acc = {
          dailyMicroUsd: 0n,
          monthlyMicroUsd: 0n,
          dailyTokens: 0,
          monthlyTokens: 0,
          dailyCalls: 0,
          monthlyCalls: 0,
          unpricedMonthlyCalls: 0,
        };
        byProvider.set(pid, acc);
      }

      acc.dailyMicroUsd += dayCost ?? 0n;
      acc.monthlyMicroUsd += monthCost ?? 0n;
      acc.dailyTokens += dayIn + dayOut;
      acc.monthlyTokens += monthIn + monthOut;
      acc.dailyCalls += dayCalls;
      acc.monthlyCalls += monthCalls;
      if (monthCost === null) {
        acc.unpricedMonthlyCalls += monthCalls;
      }
    }

    return byProvider;
  }

  private async queryLedgerAggregates(
    dayStart: Date,
    monthStart: Date,
  ): Promise<LedgerAggregateRow[]> {
    try {
      const rows = (await this.ledgerRepo.query(
        `SELECT "providerId",
                "model",
                COALESCE(SUM("tokensIn"::bigint) FILTER (WHERE "createdAt" >= $1), 0)::bigint AS "dayTokensIn",
                COALESCE(SUM("tokensOut"::bigint) FILTER (WHERE "createdAt" >= $1), 0)::bigint AS "dayTokensOut",
                COALESCE(COUNT(*) FILTER (WHERE "createdAt" >= $1), 0)::bigint AS "dayCalls",
                COALESCE(SUM("tokensIn"::bigint), 0)::bigint AS "monthTokensIn",
                COALESCE(SUM("tokensOut"::bigint), 0)::bigint AS "monthTokensOut",
                COUNT(*)::bigint AS "monthCalls"
         FROM "ai_usage_ledger"
         WHERE "createdAt" >= $2
           AND "status" = 'succeeded'
         GROUP BY "providerId", "model"`,
        [dayStart.toISOString(), monthStart.toISOString()],
      )) as LedgerAggregateRow[];
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      this.logger.warn(
        `查询 ai_usage_ledger 预算消耗失败（按 0 降级）：${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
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
      // model_prices 表不存在或不可读时降级到 system_configs 单价表
    }

    const configRows: Array<{ key: string; value: string }> = [];
    for (const key of MODEL_PRICES_CONFIG_KEYS) {
      try {
        const cfg = await this.systemConfig.findOne(key);
        if (cfg?.value) configRows.push({ key, value: cfg.value });
      } catch {
        // 忽略单键读取失败
      }
    }
    if (configRows.length > 0) {
      mergeConfigPrices(book, configRows);
    }
    return book;
  }
}
