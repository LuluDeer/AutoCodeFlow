import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { SystemConfigService } from "../config/config.service";
import { LlmGatewayAliasService } from "./llm-gateway-alias.service";
import {
  LLM_GATEWAY_ALIAS_KEYS,
  type ResolvedAlias,
} from "./llm-gateway-alias";
import { LlmGatewayBudgetService } from "./llm-gateway-budget.service";
import { LlmGatewayRoutingService } from "./llm-gateway-routing.service";
import { LlmGatewayCallLog } from "./entities/llm-gateway-call-log.entity";
import { LlmGatewayRoutingVariant } from "./entities/llm-gateway-routing-variant.entity";
import { modelRoutingError } from "./model-routing.errors";
import {
  normalizeRoutingVariants,
  pickRoutingVariant,
  routingHashKey,
  type LlmGatewayRoutingReason,
} from "./llm-gateway-routing-variants";
import {
  CONFIG_KEY_ROUTING_STRATEGIES,
  DEFAULT_ROUTING_STRATEGY,
  formatCanonicalTarget,
  LLM_GATEWAY_ROUTING_STRATEGIES_UPSERT_AUDIT_ACTION,
  lookupCapabilityEntry,
  lookupPriceEntry,
  normalizeRoutingStrategies,
  parseStoredRoutingStrategies,
  selectVariantByStrategy,
  type CandidateLatencyMetric,
  type CandidatePriceEntry,
  type LlmGatewayRoutingStrategy,
  type ResolvedStrategyCandidate,
  type StrategyCandidateEvaluation,
  type StrategyRequestProfile,
} from "./llm-gateway-strategy.util";

/** 路由变体整组保存的审计 action（与交接单 / 审计标签白名单共用）。 */
export const LLM_GATEWAY_ROUTING_VARIANTS_UPSERT_AUDIT_ACTION =
  "llm_gateway.routing_variants_upsert";

/** 路由变体管理面视图。 */
export interface RoutingVariantView {
  id: string;
  alias: string;
  model: string;
  weight: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 一个 alias 的整组路由变体视图。 */
export interface RoutingVariantGroupView {
  alias: string;
  totalWeight: number;
  variants: RoutingVariantView[];
}

/** 按变体聚合的调用统计行。 */
export interface RoutingVariantStatsRow {
  variant: string;
  calls: number;
  errors: number;
  errorRate: number;
  avgLatencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costMicroUsd: number;
  lastCalledAt: string | null;
}

/** 一次网关请求的别名 + 变体决策结果（供调用台账留痕）。 */
export interface RoutingVariantResolution extends ResolvedAlias {
  routingVariant: string | null;
  routingReason: LlmGatewayRoutingReason;
}

/** 别名变体组的详细评估结论（供 Dry-Run 与智能策略选路共用）。 */
export interface AliasVariantEvaluation {
  strategy: LlmGatewayRoutingStrategy;
  hasVariants: boolean;
  selected: {
    providerId: string | null;
    model: string;
    rawVariantModel: string;
  } | null;
  reason: LlmGatewayRoutingReason;
  candidatesEvaluated: StrategyCandidateEvaluation[];
  summary: string;
}

/** 管理面写操作的审计操作者信息。 */
export interface RoutingVariantActor {
  userId?: number;
  username?: string;
  ip?: string;
}

/** `fastest` 策略统计近期健康与延迟的时间窗口（24 小时）。 */
const RECENT_LATENCY_WINDOW_MS = 24 * 60 * 60 * 1000;
/** PERF-04：`fastest` 24h 延迟聚合指标缓存 TTL（30 秒）+ in-flight Promise 合流。 */
const RECENT_LATENCY_CACHE_TTL_MS = 30_000;

interface LatencyMetricsCacheEntry {
  value: Map<string, CandidateLatencyMetric>;
  expiresAt: number;
}

/**
 * W17-4 / W46-2：LLM 网关模型路由变体与智能策略服务。
 *
 * - 管理面：按 alias 读写整组变体（权重和 ≤ 100，非法 400）与选路策略
 *   （`weighted` / `cheapest` / `fastest` / `context_fit`），写审计（fail-open）；
 * - 网关面：`resolveRequest()` 按 alias 策略选变体（默认 `weighted` 100% 兼容）；
 * - 统计面：`getStats()` 按 `routingVariant` 聚合调用数 / 错误率。
 */
@Injectable()
export class LlmGatewayRoutingVariantsService {
  private readonly logger = new Logger(LlmGatewayRoutingVariantsService.name);
  private latencyCache: LatencyMetricsCacheEntry | null = null;
  private latencyInflight: Promise<Map<string, CandidateLatencyMetric>> | null =
    null;
  private latencyCacheEpoch = 0;

  constructor(
    @InjectRepository(LlmGatewayRoutingVariant)
    private readonly variantRepo: Repository<LlmGatewayRoutingVariant>,
    @InjectRepository(LlmGatewayCallLog)
    private readonly logRepo: Repository<LlmGatewayCallLog>,
    private readonly aliases: LlmGatewayAliasService,
    @Optional() private readonly audit?: AuditService | null,
    @Optional() private readonly systemConfig?: SystemConfigService | null,
    @Optional() private readonly routing?: LlmGatewayRoutingService | null,
    @Optional() private readonly budget?: LlmGatewayBudgetService | null,
  ) {}

  // ── 智能选路策略（system_configs: llmGateway.routingStrategies）────────

  /** 读取各 alias 的智能选路策略映射（缺行 / 脏 JSON 回落空表，fail-open）。 */
  async getRoutingStrategies(): Promise<
    Record<string, LlmGatewayRoutingStrategy>
  > {
    if (!this.systemConfig) return {};
    try {
      const row = await this.systemConfig.findOne(
        CONFIG_KEY_ROUTING_STRATEGIES,
      );
      const parsed: unknown = JSON.parse(row.value ?? "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }
      return parseStoredRoutingStrategies(parsed as Record<string, unknown>);
    } catch (err) {
      this.logger.warn(
        `读取网关选路策略失败，按默认 weighted 处理：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {};
    }
  }

  /** 读取单个 alias 的生效选路策略（缺省为 `weighted`）。 */
  async getStrategyForAlias(alias: string): Promise<LlmGatewayRoutingStrategy> {
    const map = await this.getRoutingStrategies();
    return map[alias] ?? DEFAULT_ROUTING_STRATEGY;
  }

  /** 管理面：校验并整体保存各 alias 的智能选路策略，留审计（fail-open）。 */
  async saveRoutingStrategies(
    input: unknown,
    actor?: RoutingVariantActor,
  ): Promise<Record<string, LlmGatewayRoutingStrategy>> {
    const configuredAliases = await this.aliases.getAliasesView();
    const allowedAliases = new Set<string>([
      ...LLM_GATEWAY_ALIAS_KEYS,
      ...Object.keys(configuredAliases),
    ]);
    const normalized = normalizeRoutingStrategies(input, allowedAliases);

    if (this.systemConfig) {
      await this.systemConfig.upsert({
        key: CONFIG_KEY_ROUTING_STRATEGIES,
        value: JSON.stringify(normalized),
        description:
          "W46-2 网关模型别名智能选路策略（weighted / cheapest / fastest / context_fit）",
        valueType: "json",
      });
    }

    await this.writeAudit({
      action: LLM_GATEWAY_ROUTING_STRATEGIES_UPSERT_AUDIT_ACTION,
      resource: "llm_gateway_routing_strategy",
      resourceId: CONFIG_KEY_ROUTING_STRATEGIES,
      detail: { strategies: normalized },
      userId: actor?.userId,
      username: actor?.username,
      ip: actor?.ip,
    });

    return normalized;
  }

  /** 管理面：读取指定 alias 的整组变体（alias 不存在 404 ALIAS_NOT_FOUND）。 */
  async getVariants(alias: string): Promise<RoutingVariantGroupView> {
    const target = this.requireAliasName(alias);
    await this.assertAliasExists(target);
    const rows = await this.variantRepo.find({
      where: { alias: target },
      order: { model: "ASC" },
    });
    return this.toGroupView(target, rows);
  }

  /**
   * 管理面：整组替换指定 alias 的变体。
   *
   * 校验：alias 必须存在于别名映射（否则 404 MODEL_ROUTING_ALIAS_NOT_FOUND）；
   * 载荷经 `normalizeRoutingVariants`（权重 0..100 整数、权重和 ≤ 100、model
   * 唯一非空）→ 非法 400 MODEL_ROUTING_INVALID_VARIANTS。写后留审计（fail-open）。
   */
  async replaceVariants(
    alias: string,
    input: unknown,
    actor?: RoutingVariantActor,
  ): Promise<RoutingVariantGroupView> {
    const target = this.requireAliasName(alias);
    await this.assertAliasExists(target);
    const normalized = normalizeRoutingVariants(input);
    const totalWeight = normalized.reduce((sum, v) => sum + v.weight, 0);

    const manager = this.variantRepo.manager;
    if (manager && typeof manager.transaction === "function") {
      await manager.transaction(async (tx) => {
        await tx.delete(LlmGatewayRoutingVariant, { alias: target });
        if (normalized.length > 0) {
          await tx.insert(
            LlmGatewayRoutingVariant,
            normalized.map((v) => ({
              alias: target,
              model: v.model,
              weight: v.weight,
              enabled: v.enabled,
            })),
          );
        }
      });
    } else {
      await this.variantRepo.delete({ alias: target });
      for (const v of normalized) {
        await this.variantRepo.save(
          this.variantRepo.create({
            alias: target,
            model: v.model,
            weight: v.weight,
            enabled: v.enabled,
          }),
        );
      }
    }

    await this.writeAudit({
      action: LLM_GATEWAY_ROUTING_VARIANTS_UPSERT_AUDIT_ACTION,
      resource: "llm_gateway_routing_variant",
      resourceId: target,
      // detail 只记配置数字与模型名，绝不记请求正文或密钥
      detail: {
        alias: target,
        totalWeight,
        variants: normalized.map((v) => ({
          model: v.model,
          weight: v.weight,
          enabled: v.enabled,
        })),
      },
      userId: actor?.userId,
      username: actor?.username,
      ip: actor?.ip,
    });

    const rows = await this.variantRepo.find({
      where: { alias: target },
      order: { model: "ASC" },
    });
    return this.toGroupView(target, rows);
  }

  /**
   * 网关面：别名解析 + 策略变体选择。
   *
   * - 请求直接点名 model（非 alias）→ routingReason=`explicit`，routingVariant=null；
   * - alias 无变体配置 → 原 alias 解析，routingReason=`single`，routingVariant=null；
   * - 有变体：
   *   - `weighted`（默认）：稳定哈希桶选 model（100% 兼容 W17-4）；
   *   - `cheapest` / `fastest` / `context_fit`：按能力筛选 + 策略评分选最优；
   *   - 全禁用 / 0 权重 / 桶落空 / 无通过能力筛选者 → `fallback`，回落原 alias 解析。
   */
  async resolveRequest(
    requested: string,
    apiKeyId: number,
    stickyKey: string | null,
    context?: StrategyRequestProfile,
  ): Promise<RoutingVariantResolution> {
    const base = await this.aliases.resolve(requested);
    if (!base.aliasKey) {
      return { ...base, routingVariant: null, routingReason: "explicit" };
    }

    let rows: LlmGatewayRoutingVariant[];
    try {
      rows = await this.variantRepo.find({ where: { alias: base.aliasKey } });
    } catch (err) {
      // 变体表不可读（迁移未完成 / 临时故障）→ 回落原 alias 解析，不阻断主链路
      this.logger.warn(
        `读取路由变体失败，按原 alias 解析处理：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { ...base, routingVariant: null, routingReason: "single" };
    }

    if (rows.length === 0) {
      return { ...base, routingVariant: null, routingReason: "single" };
    }

    const strategy = await this.getStrategyForAlias(base.aliasKey);
    if (strategy === "weighted") {
      const decision = pickRoutingVariant(
        rows,
        routingHashKey(apiKeyId, stickyKey),
      );
      if (!decision.variant) {
        return {
          ...base,
          routingVariant: null,
          routingReason: decision.reason,
        };
      }

      const target = await this.resolveVariantTarget(decision.variant, base);
      return {
        ...target,
        aliasKey: base.aliasKey,
        routingVariant: decision.variant,
        routingReason: decision.reason,
      };
    }

    const evaluation = await this.evaluateRowsWithStrategy(
      base,
      rows,
      strategy,
      apiKeyId,
      stickyKey,
      context ?? {},
    );
    if (!evaluation.selected) {
      return { ...base, routingVariant: null, routingReason: "fallback" };
    }
    return {
      providerId: evaluation.selected.providerId,
      model: evaluation.selected.model,
      aliasKey: base.aliasKey,
      routingVariant: evaluation.selected.rawVariantModel,
      routingReason: evaluation.reason,
    };
  }

  /**
   * 零副作用变体策略评估（供 Dry-Run 模拟器复用，保证与真实选路同源）。
   *
   * 绝不写库、绝不发上游请求、绝不扣限流桶。
   */
  async evaluateAliasVariants(
    base: ResolvedAlias,
    apiKeyId: number,
    stickyKey: string | null,
    context?: StrategyRequestProfile,
  ): Promise<AliasVariantEvaluation> {
    if (!base.aliasKey) {
      const target = formatCanonicalTarget(base.providerId, base.model);
      return {
        strategy: DEFAULT_ROUTING_STRATEGY,
        hasVariants: false,
        selected: null,
        reason: "explicit",
        candidatesEvaluated: [],
        summary: `显式模型 "${target}" 不走别名变体选路`,
      };
    }

    const strategy = await this.getStrategyForAlias(base.aliasKey);
    let rows: LlmGatewayRoutingVariant[] = [];
    try {
      rows = await this.variantRepo.find({ where: { alias: base.aliasKey } });
    } catch (err) {
      this.logger.warn(
        `Dry-Run 读取路由变体失败，按无变体处理：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    if (rows.length === 0) {
      const target = formatCanonicalTarget(base.providerId, base.model);
      return {
        strategy,
        hasVariants: false,
        selected: null,
        reason: "single",
        candidatesEvaluated: [],
        summary: `别名 "${base.aliasKey}" 未配置路由变体，直走基线目标 "${target}"（策略：${strategy}）`,
      };
    }

    return this.evaluateRowsWithStrategy(
      base,
      rows,
      strategy,
      apiKeyId,
      stickyKey,
      context ?? {},
    );
  }

  /** 清空近期延迟指标缓存（供测试 / 手动刷新）。 */
  clearLatencyMetricsCache(): void {
    this.latencyCacheEpoch += 1;
    this.latencyCache = null;
    this.latencyInflight = null;
  }

  /**
   * 读近期（24h）模型健康与延迟指标（纯只读查询，fail-open）。
   *
   * PERF-04：30s TTL 进程内缓存 + in-flight Promise 合流，避免每次 `fastest`
   * 请求触发 24h `llm_gateway_call_logs` 全表聚合扫描；DB 异常时仅本次冷启动
   * 兜底，不污染缓存。
   */
  async readRecentLatencyMetrics(): Promise<
    Map<string, CandidateLatencyMetric>
  > {
    const now = Date.now();
    if (this.latencyCache && this.latencyCache.expiresAt > now) {
      return new Map(this.latencyCache.value);
    }
    this.latencyCache = null;

    if (this.latencyInflight) {
      const shared = await this.latencyInflight;
      return new Map(shared);
    }

    const epochBefore = this.latencyCacheEpoch;
    const inflight = this.fetchRecentLatencyMetrics()
      .then(({ metrics, ok }) => {
        if (ok && this.latencyCacheEpoch === epochBefore) {
          this.latencyCache = {
            value: metrics,
            expiresAt: Date.now() + RECENT_LATENCY_CACHE_TTL_MS,
          };
        }
        return metrics;
      })
      .finally(() => {
        if (this.latencyInflight === inflight) {
          this.latencyInflight = null;
        }
      });

    this.latencyInflight = inflight;
    const metrics = await inflight;
    return new Map(metrics);
  }

  private async fetchRecentLatencyMetrics(): Promise<{
    metrics: Map<string, CandidateLatencyMetric>;
    ok: boolean;
  }> {
    const out = new Map<string, CandidateLatencyMetric>();
    try {
      const since = new Date(Date.now() - RECENT_LATENCY_WINDOW_MS);
      const raw: unknown = await this.logRepo.query(
        `SELECT "routingVariant" AS "variant",
                "modelResolved" AS "modelResolved",
                COUNT(*)::int AS "calls",
                COUNT(*) FILTER (WHERE "status" = 'error')::int AS "errors",
                COALESCE(ROUND(AVG("latencyMs") FILTER (WHERE "status" = 'ok')), 0)::int AS "avgOkLatencyMs",
                COALESCE(ROUND(AVG("latencyMs")), 0)::int AS "avgLatencyMs"
           FROM "llm_gateway_call_logs"
          WHERE "createdAt" >= $1
            AND ("routingVariant" IS NOT NULL OR "modelResolved" IS NOT NULL)
          GROUP BY "routingVariant", "modelResolved"`,
        [since],
      );
      if (!Array.isArray(raw)) return { metrics: out, ok: true };

      const acc = new Map<
        string,
        { calls: number; errors: number; weightedLatencySum: number }
      >();
      const merge = (
        key: string | null | undefined,
        calls: number,
        errors: number,
        latencyMs: number,
      ) => {
        const clean = (key ?? "").trim();
        if (!clean || calls <= 0) return;
        const prev = acc.get(clean) ?? {
          calls: 0,
          errors: 0,
          weightedLatencySum: 0,
        };
        prev.calls += calls;
        prev.errors += errors;
        prev.weightedLatencySum += latencyMs * calls;
        acc.set(clean, prev);
      };

      for (const row of raw as Array<Record<string, unknown>>) {
        const calls = Number(row.calls ?? 0);
        const errors = Number(row.errors ?? 0);
        const okLat = Number(row.avgOkLatencyMs ?? 0);
        const allLat = Number(row.avgLatencyMs ?? 0);
        const latencyMs = okLat > 0 ? okLat : allLat;
        const variant =
          typeof row.variant === "string" ? row.variant.trim() : null;
        const resolved =
          typeof row.modelResolved === "string"
            ? row.modelResolved.trim()
            : null;
        if (variant) merge(variant, calls, errors, latencyMs);
        if (resolved && resolved !== variant) {
          merge(resolved, calls, errors, latencyMs);
        }
      }

      for (const [key, v] of acc.entries()) {
        out.set(key, {
          calls: v.calls,
          errors: v.errors,
          errorRate:
            v.calls > 0 ? Math.round((v.errors / v.calls) * 10000) / 10000 : 0,
          avgLatencyMs:
            v.calls > 0 ? Math.round(v.weightedLatencySum / v.calls) : 0,
          providerAvailable: true,
        });
      }
      return { metrics: out, ok: true };
    } catch (err) {
      this.logger.warn(
        `读取近期延迟指标失败，按冷启动兜底：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { metrics: out, ok: false };
    }
  }

  private async evaluateRowsWithStrategy(
    base: ResolvedAlias,
    rows: LlmGatewayRoutingVariant[],
    strategy: LlmGatewayRoutingStrategy,
    apiKeyId: number,
    stickyKey: string | null,
    context: StrategyRequestProfile,
  ): Promise<AliasVariantEvaluation> {
    const [caps, prices, latencyMap, unavailableProviders] = await Promise.all([
      this.routing
        ? this.routing.readCapabilities().catch(() => ({}))
        : Promise.resolve({}),
      this.budget && (strategy === "cheapest" || strategy === "context_fit")
        ? this.budget.listPrices().catch((): CandidatePriceEntry[] => [])
        : Promise.resolve([] as CandidatePriceEntry[]),
      strategy === "fastest"
        ? this.readRecentLatencyMetrics()
        : Promise.resolve(new Map<string, CandidateLatencyMetric>()),
      strategy === "fastest" &&
      this.routing &&
      typeof this.routing.getUnavailableProviderIds === "function"
        ? this.routing
            .getUnavailableProviderIds()
            .catch(() => new Set<string>())
        : Promise.resolve(new Set<string>()),
    ]);

    const candidates: ResolvedStrategyCandidate[] = await Promise.all(
      rows.map(async (row) => {
        const resolved = await this.resolveVariantTarget(row.model, base);
        const target = formatCanonicalTarget(
          resolved.providerId,
          resolved.model,
        );
        const capability = lookupCapabilityEntry(
          resolved.providerId,
          resolved.model,
          caps,
        );
        const price = lookupPriceEntry(
          resolved.providerId,
          resolved.model,
          prices,
        );
        const rawLatency =
          latencyMap.get(row.model.trim()) ??
          latencyMap.get(target) ??
          latencyMap.get(resolved.model) ??
          null;
        const providerUnavailable =
          resolved.providerId != null &&
          unavailableProviders.has(resolved.providerId);
        const latency: CandidateLatencyMetric | null = providerUnavailable
          ? {
              calls: rawLatency?.calls ?? 0,
              errors: rawLatency?.errors ?? 0,
              errorRate: rawLatency?.errorRate ?? 0,
              avgLatencyMs: rawLatency?.avgLatencyMs ?? 0,
              providerAvailable: false,
            }
          : rawLatency;
        return {
          rawVariantModel: row.model,
          providerId: resolved.providerId,
          model: resolved.model,
          target,
          weight: Number(row.weight),
          enabled: row.enabled === true,
          capability,
          price,
          latency,
        };
      }),
    );

    const selection = selectVariantByStrategy(
      strategy,
      candidates,
      routingHashKey(apiKeyId, stickyKey),
      context,
    );

    return {
      strategy,
      hasVariants: true,
      selected: selection.selected
        ? {
            providerId: selection.selected.providerId,
            model: selection.selected.model,
            rawVariantModel: selection.selected.rawVariantModel,
          }
        : null,
      reason: selection.reason,
      candidatesEvaluated: selection.candidatesEvaluated,
      summary: selection.summary,
    };
  }

  /**
   * 管理面：按 routingVariant 聚合调用数与错误率。
   *
   * 错误 = `llm_gateway_call_logs.status <> 'ok'`（error / denied / rate_limited 均
   * 算非成功）；`errorRate` 是 0..1 的四位小数比例。传 `alias` 时限定该 alias
   * 的 modelRequested，并补齐该 alias 已配置但暂无调用的变体（calls=0）。
   */
  async getStats(alias?: string | null): Promise<RoutingVariantStatsRow[]> {
    const target = alias != null && alias.trim() ? alias.trim() : null;
    if (target) await this.assertAliasExists(target);

    const raw: unknown = await this.logRepo.query(
      `SELECT "routingVariant" AS "variant",
              COUNT(*)::int AS "calls",
              COUNT(*) FILTER (WHERE "status" <> 'ok')::int AS "errors",
              COALESCE(ROUND(AVG("latencyMs")), 0)::int AS "avgLatencyMs",
              COALESCE(SUM("promptTokens"), 0)::int AS "promptTokens",
              COALESCE(SUM("completionTokens"), 0)::int AS "completionTokens",
              COALESCE(SUM("costMicroUsd"), 0)::text AS "costMicroUsd",
              MAX("createdAt") AS "lastCalledAt"
         FROM "llm_gateway_call_logs"
        WHERE "routingVariant" IS NOT NULL
          AND ($1::text IS NULL OR "modelRequested" = $1)
        GROUP BY "routingVariant"
        ORDER BY "calls" DESC, "variant" ASC`,
      [target],
    );
    const rows = Array.isArray(raw)
      ? (raw as Array<Record<string, unknown>>)
      : [];
    const stats: RoutingVariantStatsRow[] = rows.map((row) => {
      const calls = Number(row.calls ?? 0);
      const errors = Number(row.errors ?? 0);
      const last = row.lastCalledAt;
      return {
        variant: String(row.variant ?? ""),
        calls,
        errors,
        errorRate: calls > 0 ? Math.round((errors / calls) * 10000) / 10000 : 0,
        avgLatencyMs: Number(row.avgLatencyMs ?? 0),
        promptTokens: Number(row.promptTokens ?? 0),
        completionTokens: Number(row.completionTokens ?? 0),
        costMicroUsd: Number(row.costMicroUsd ?? 0),
        lastCalledAt:
          last == null
            ? null
            : last instanceof Date
              ? last.toISOString()
              : String(last),
      };
    });

    if (target) {
      const configured = await this.variantRepo.find({
        where: { alias: target },
      });
      const seen = new Set(stats.map((row) => row.variant));
      for (const variant of configured) {
        if (seen.has(variant.model)) continue;
        stats.push({
          variant: variant.model,
          calls: 0,
          errors: 0,
          errorRate: 0,
          avgLatencyMs: 0,
          promptTokens: 0,
          completionTokens: 0,
          costMicroUsd: 0,
          lastCalledAt: null,
        });
      }
    }
    return stats;
  }

  private requireAliasName(alias: string): string {
    const target = (alias ?? "").trim();
    if (!target || target.length > 128) {
      throw modelRoutingError("MODEL_ROUTING_ALIAS_NOT_FOUND", {
        alias: target,
      });
    }
    return target;
  }

  private async assertAliasExists(alias: string): Promise<void> {
    const map = await this.aliases.getAliasesView();
    if (!Object.prototype.hasOwnProperty.call(map, alias)) {
      throw modelRoutingError("MODEL_ROUTING_ALIAS_NOT_FOUND", { alias });
    }
  }

  /**
   * 把命中的变体 model 解析为最终目标：`provider/model` 复合名直接拆；
   * 命中别名映射（变体 model 是另一个 alias）沿链解引用；否则沿用原 alias 的
   * providerId（变体 model 视为同 provider 的模型名）。
   */
  private async resolveVariantTarget(
    variantModel: string,
    base: ResolvedAlias,
  ): Promise<{ providerId: string | null; model: string }> {
    const trimmed = variantModel.trim();
    const slash = trimmed.indexOf("/");
    if (slash > 0 && slash < trimmed.length - 1) {
      return {
        providerId: trimmed.slice(0, slash),
        model: trimmed.slice(slash + 1),
      };
    }
    try {
      const resolved = await this.aliases.resolve(trimmed);
      if (resolved.aliasKey) {
        return { providerId: resolved.providerId, model: resolved.model };
      }
    } catch {
      // 变体名按普通模型名处理
    }
    return { providerId: base.providerId, model: trimmed };
  }

  private toGroupView(
    alias: string,
    rows: LlmGatewayRoutingVariant[],
  ): RoutingVariantGroupView {
    return {
      alias,
      totalWeight: rows.reduce((sum, row) => sum + Number(row.weight), 0),
      variants: rows.map((row) => ({
        id: row.id,
        alias: row.alias,
        model: row.model,
        weight: Number(row.weight),
        enabled: row.enabled,
        createdAt: this.toIso(row.createdAt),
        updatedAt: this.toIso(row.updatedAt),
      })),
    };
  }

  private toIso(value: Date | string | null | undefined): string {
    if (value == null) return "";
    return value instanceof Date ? value.toISOString() : String(value);
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `路由变体审计写入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
