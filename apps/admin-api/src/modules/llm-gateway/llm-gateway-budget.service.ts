import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { estimateInputTokens } from "../ai/ai-quota.util";
import type { MultimodalMessage } from "../ai/ai.service";
import { ApiKey } from "../api-keys/entities/api-key.entity";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { LlmGatewayAliasService } from "./llm-gateway-alias.service";
import { LlmGatewayKeyPolicy } from "./entities/llm-gateway-key-policy.entity";
import { LlmGatewayCallLog } from "./entities/llm-gateway-call-log.entity";
import { ModelPrice } from "./entities/model-price.entity";
import { LlmGatewayError } from "./llm-gateway.errors";
import { gatewayCapRejectionParams } from "../../common/errors/budget-rejection";
import { llmBudgetError } from "./llm-budget.errors";
import {
  type LlmBudgetPeriod,
  type UpsertModelPriceDto,
} from "./dto/llm-gateway.dto";
import {
  calculateDetailedCostMicroUsd,
  normalizeTieredPricing,
  validateTieredPricingInput,
  type PricingTierConfig,
} from "../cost-attribution/detailed-pricing.util";

/** 审计 action（与交接单 / 审计标签白名单共用）。 */
export const LLM_GATEWAY_PRICE_UPSERT_AUDIT_ACTION = "llm_gateway.price_upsert";
export const LLM_GATEWAY_BUDGET_EXCEEDED_AUDIT_ACTION =
  "llm_gateway.budget_exceeded";

/**
 * 单价缺失告警响应头：值为 `1` 时表示本次请求的目标模型在 `model_prices` 里没有
 * 单价行，预授权上界因此按 0 计（无法预估 ⇒ 只看账本）。
 *
 * 头名沿用网关既有的 `x-llm-` 前缀（见 `x-llm-session`）。它**不改变**放行结论，
 * 只把「这一笔没记账成本」从静默变成客户端可见；同时服务端落一条带 apiKeyId /
 * windowStart 的 warn 日志。
 */
export const LLM_GATEWAY_PRICING_MISSING_HEADER = "x-llm-pricing-missing";

/**
 * 请求体没给 `max_tokens` 时，预授权按这个上限估输出 token。
 *
 * 口径：真实上界是 `req.maxTokens ?? route.maxTokens`（见 `ai.service`），但路由在
 * 预算闸之后才解析，闸里看不到；取仓内 `ai-providers.ts` 各路由 `maxTokens` 的最大
 * 值（4096）当兜底，宁可高估——预授权是保守闸，低估会漏放真实越界的那一笔。
 */
const DEFAULT_PREAUTH_COMPLETION_TOKENS = 4_096;

/** UTC+8 偏移（毫秒），与 `minuteBucketKey` 同口径。 */
const UTC8_OFFSET_MS = 8 * 3_600_000;

/** PERF-04：模型单价表热路径进程内缓存 TTL（60 秒），`upsertPrice` 立即清空失效。 */
const PRICE_CACHE_TTL_MS = 60_000;
/** PERF-04：按 `(provider, model)` 查价缓存条目上限。 */
const PRICE_LOOKUP_CACHE_MAX_SIZE = 1_000;

interface PriceLookupCacheEntry {
  value: ModelPrice | null;
  expiresAt: number;
}

interface PriceListCacheEntry {
  value: ModelPriceView[];
  expiresAt: number;
}

/** 微美元单价归一（非法 / 负数 → 0n）。 */
function safeMicroUsd(value: number | string | null | undefined): bigint {
  try {
    const n = BigInt(value ?? 0);
    return n > 0n ? n : 0n;
  } catch {
    return 0n;
  }
}

/**
 * 预算窗口起点（UTC+8）：day = 当日 00:00，month = 当月 1 日 00:00，
 * total = 无下界（返回 null）。以 UTC 瞬时存库，与 `minuteBucketKey` 同口径。
 */
export function budgetWindowStart(
  period: LlmBudgetPeriod,
  now: Date = new Date(),
): Date | null {
  if (period === "total") return null;
  const shifted = new Date(now.getTime() + UTC8_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  const d = shifted.getUTCDate();
  const localStart = period === "day" ? Date.UTC(y, m, d) : Date.UTC(y, m, 1);
  return new Date(localStart - UTC8_OFFSET_MS);
}

/** 成本估算结果（无价格时零成本 + null 版本）。 */
export interface CostEstimate {
  costMicroUsd: number;
  pricingVersion: string | null;
  /** W47-2 Prompt Cache 节省金额（微美元；未配置缓存单价或未命中时为 0 / 无价格时省略）。 */
  cacheSavingsMicroUsd?: number;
  /** W47-2 命中的长上下文阶梯下界 token 数（未命中阶梯时为 null / 无价格时省略）。 */
  appliedTierMinTokens?: number | null;
}

/** W47-2 调用后精确计费附加 token 用量（缓存读/写与推理 token）。 */
export interface CostEstimateExtraUsage {
  cachedInputTokens?: number | null;
  cacheWriteTokens?: number | null;
  reasoningTokens?: number | null;
}

/**
 * 预授权闸入参（X-14）：拦截点已解析完目标模型，这里只要估上界所需的三个量。
 */
export interface BudgetGateRequest {
  /** 解析后的目标模型（`provider/model` 或裸 model），同时作为 `callerRef` 归因值。 */
  model: string;
  /** 请求体 `max_tokens`；缺失 / 非法时按 {@link DEFAULT_PREAUTH_COMPLETION_TOKENS} 兜底。 */
  maxTokens?: number | null;
  /** 已映射的请求消息（`mapOpenAiMessages` 输出），用于粗估输入 token。 */
  messages?: readonly MultimodalMessage[];
}

/** 预授权闸结论（放行时返回；拒绝直接抛 `LLM_BUDGET_EXCEEDED`）。 */
export interface BudgetGateResult {
  /** 预授权是否生效（cap 为 NULL / 缺周期时恒 false，行为与旧版逐字相同）。 */
  preauthorized: boolean;
  /** 本次调用的成本上界（微美元）。单价缺失时为 0。 */
  estimateMicroUsd: number;
  /** 归因维度：复用现成的 `callerRef`（与 `ai_usage_ledger` 同口径），不扩维度。 */
  callerRef: string;
  /** 单价缺失 ⇒ 上界按 0 计，调用方须写 {@link LLM_GATEWAY_PRICING_MISSING_HEADER}。 */
  pricingMissing: boolean;
  /** 预算窗口起点（ISO；`total` 周期为 null）。 */
  windowStart: string | null;
}

/** 零副作用预算预检结论（供 W46-2 Dry-Run 模拟器只读使用，不写审计也不落台账）。 */
export interface BudgetPreflightPreview {
  allowed: boolean;
  reason: "ledger_exhausted" | "projected_over_cap" | null;
  estimatedCostMicroUsd: number;
  pricingMissing: boolean;
  capMicroUsd: number | null;
  spendMicroUsd: number | null;
  period: LlmBudgetPeriod | null;
  windowStart: string | null;
}

/** 模型单价视图（与 `ModelPriceViewDto` 对齐）。 */
export interface ModelPriceView {
  id: string;
  provider: string;
  model: string;
  inputMicroUsdPer1k: number;
  outputMicroUsdPer1k: number;
  cacheReadMicroUsdPer1k: number | null;
  cacheWriteMicroUsdPer1k: number | null;
  tieredPricing: PricingTierConfig[] | null;
  effectiveFrom: string;
}

/** 按 Key 汇总的窗口花费视图（与 `SpendSummaryRowDto` 对齐）。 */
export interface SpendSummaryRow {
  apiKeyId: number;
  name: string;
  keyPrefix: string;
  period: LlmBudgetPeriod | null;
  capMicroUsd: number | null;
  spendMicroUsd: number;
  callCount: number;
}

/**
 * W16-2：LLM 网关花费估算与预算熔断（R3/R8 结构思路）。
 *
 * - 成本：用 `model_prices` 的微美元 / 1k token 单价，BigInt 整数运算 + 向上取整；
 *   无价格时返回 `{costMicroUsd: 0, pricingVersion: null}`——这只影响**记账**，
 *   不再让预算闸静默放行（缺价改走 warning 头 + warn 日志，见
 *   {@link LLM_GATEWAY_PRICING_MISSING_HEADER}）。
 * - 熔断（X-14 预授权）：先按请求体 `max_tokens` + prompt 粗估**本次调用上界**，
 *   再按 Key 的 `spendCapPeriod` 汇总当前窗口 `llm_gateway_call_logs.costMicroUsd`；
 *   「账本已到顶（`sum + 1 > cap`）」或「加上本次上界就越界（`sum + est > cap`）」
 *   都拒绝并记 `llm_gateway.budget_exceeded` 审计；cap 为 NULL 放行。
 *   只看账本挡不住正在发生的那一笔，预授权补的就是这个缺口。
 * - 审计以 `@Optional()` 注入、fail-open，缺席 / 写失败不回滚主链路。
 */
@Injectable()
export class LlmGatewayBudgetService {
  private readonly logger = new Logger(LlmGatewayBudgetService.name);
  private readonly priceLookupCache = new Map<string, PriceLookupCacheEntry>();
  private readonly priceLookupInflight = new Map<
    string,
    Promise<ModelPrice | null>
  >();
  private priceListCache: PriceListCacheEntry | null = null;
  private priceListInflight: Promise<ModelPriceView[]> | null = null;
  private priceCacheEpoch = 0;

  constructor(
    @InjectRepository(ModelPrice)
    private readonly priceRepo: Repository<ModelPrice>,
    @InjectRepository(LlmGatewayKeyPolicy)
    private readonly policyRepo: Repository<LlmGatewayKeyPolicy>,
    @InjectRepository(LlmGatewayCallLog)
    private readonly logRepo: Repository<LlmGatewayCallLog>,
    @InjectRepository(ApiKey)
    private readonly apiKeyRepo: Repository<ApiKey>,
    @Optional() private readonly aliases?: LlmGatewayAliasService,
    @Optional() private readonly audit?: AuditService | null,
  ) {}

  /** 清空模型单价缓存（`upsertPrice` 写后自动调用，亦供测试重置）。 */
  clearPriceCache(): void {
    this.priceCacheEpoch += 1;
    this.priceLookupCache.clear();
    this.priceLookupInflight.clear();
    this.priceListCache = null;
    this.priceListInflight = null;
  }

  private async lookupPrice(
    provider: string | null,
    modelName: string,
  ): Promise<ModelPrice | null> {
    const cacheKey = `${provider ?? ""}\0${modelName}`;
    const now = Date.now();
    const cached = this.priceLookupCache.get(cacheKey);
    if (cached) {
      if (cached.expiresAt > now) {
        this.priceLookupCache.delete(cacheKey);
        this.priceLookupCache.set(cacheKey, cached);
        return cached.value;
      }
      this.priceLookupCache.delete(cacheKey);
    }

    const inflight = this.priceLookupInflight.get(cacheKey);
    if (inflight) return inflight;

    const epochBefore = this.priceCacheEpoch;
    const promise = (async (): Promise<ModelPrice | null> => {
      let price: ModelPrice | null = null;
      if (provider) {
        price = await this.priceRepo.findOne({
          where: { provider, model: modelName },
        });
      }
      if (!price) {
        price = await this.priceRepo.findOne({
          where: { model: modelName },
          order: { effectiveFrom: "DESC" },
        });
      }
      if (this.priceCacheEpoch === epochBefore) {
        this.writePriceLookupCache(
          cacheKey,
          price,
          Date.now() + PRICE_CACHE_TTL_MS,
        );
      }
      return price;
    })().finally(() => {
      if (this.priceLookupInflight.get(cacheKey) === promise) {
        this.priceLookupInflight.delete(cacheKey);
      }
    });

    this.priceLookupInflight.set(cacheKey, promise);
    return promise;
  }

  private writePriceLookupCache(
    cacheKey: string,
    value: ModelPrice | null,
    expiresAt: number,
  ): void {
    if (this.priceLookupCache.has(cacheKey)) {
      this.priceLookupCache.delete(cacheKey);
    } else if (this.priceLookupCache.size >= PRICE_LOOKUP_CACHE_MAX_SIZE) {
      const now = Date.now();
      for (const [k, entry] of this.priceLookupCache.entries()) {
        if (entry.expiresAt <= now) {
          this.priceLookupCache.delete(k);
        }
      }
      while (this.priceLookupCache.size >= PRICE_LOOKUP_CACHE_MAX_SIZE) {
        const oldestKey = this.priceLookupCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.priceLookupCache.delete(oldestKey);
      }
    }
    this.priceLookupCache.set(cacheKey, { value, expiresAt });
  }

  /**
   * 按模型单价估算本次调用成本（微美元；支持 Prompt Cache 读/写与长上下文阶梯定价）。
   * 支持 `provider/model` 与别名解析（无 provider 时按 model 查价）。
   */
  async estimateCostMicroUsd(
    model: string,
    promptTokens: number,
    completionTokens: number,
    extraUsage?: CostEstimateExtraUsage,
  ): Promise<CostEstimate> {
    const raw = (model ?? "").trim();
    if (!raw) return { costMicroUsd: 0, pricingVersion: null };

    let provider: string | null = null;
    let modelName = raw;
    const slash = raw.indexOf("/");
    if (slash > 0) {
      provider = raw.slice(0, slash);
      modelName = raw.slice(slash + 1);
    } else if (this.aliases) {
      try {
        const resolved = await this.aliases.resolve(raw);
        provider = resolved.providerId;
        modelName = resolved.model || raw;
      } catch {
        // 别名不可用（或普通模型名）时回落原名查价
      }
    }

    const price = await this.lookupPrice(provider, modelName);
    if (!price) return { costMicroUsd: 0, pricingVersion: null };

    const detailed = calculateDetailedCostMicroUsd(
      {
        promptTokens,
        completionTokens,
        cachedInputTokens: extraUsage?.cachedInputTokens,
        cacheWriteTokens: extraUsage?.cacheWriteTokens,
        reasoningTokens: extraUsage?.reasoningTokens,
      },
      price,
    );
    return {
      costMicroUsd: Number(detailed.costMicroUsd),
      pricingVersion: price.effectiveFrom.toISOString(),
      cacheSavingsMicroUsd: Number(detailed.cacheSavingsMicroUsd),
      appliedTierMinTokens: detailed.appliedTierMinTokens,
    };
  }

  /**
   * 预算闸（X-14 预授权）：cap 或周期缺失时放行，且不查库（与旧版一致）。
   *
   * 否则两条口径任一命中即拒：
   * ① 账本已到顶：`sum + 1 > cap`（旧口径，逐字保留）；
   * ② 加上本次上界就越界：`sum + est > cap`（预授权——挡正在发生的那一笔）。
   *
   * 上界 `est` = 单价 × (prompt 粗估 token + 请求体 `max_tokens`)；单价缺失时
   * `est = 0`，结论退化为 ①，但同时落 warn 日志并在返回值标记 `pricingMissing`，
   * 由调用方写 {@link LLM_GATEWAY_PRICING_MISSING_HEADER}——不再静默放行。
   *
   * `policy` 可选：调用方已调 `getPolicy` 时直接复用，避免重复读库。
   */
  async checkCap(
    apiKeyId: number,
    policy: LlmGatewayKeyPolicy | null | undefined,
    request: BudgetGateRequest,
  ): Promise<BudgetGateResult> {
    const callerRef = (request.model ?? "").trim();
    const resolved =
      policy !== undefined
        ? policy
        : await this.policyRepo.findOneBy({ apiKeyId });
    const cap = resolved?.spendCapMicroUsd;
    const period = resolved?.spendCapPeriod;
    if (cap == null || period == null) {
      return {
        preauthorized: false,
        estimateMicroUsd: 0,
        callerRef,
        pricingMissing: false,
        windowStart: null,
      };
    }

    const start = budgetWindowStart(period);
    const windowStart = start ? start.toISOString() : null;
    const { estimateMicroUsd, pricingMissing } =
      await this.estimateUpperBound(request);
    if (pricingMissing) {
      // 缺单价 ⇒ 上界按 0 计，只剩账本口径；但不许静默，留一条可归因的告警。
      this.logger.warn(
        `预授权上界按 0 计（单价缺失）：apiKeyId=${apiKeyId} windowStart=${
          windowStart ?? "total"
        } callerRef=${callerRef || "<empty>"} reason=pricing_missing`,
      );
    }

    const spend = await this.sumSpend(apiKeyId, start);
    const capBig = BigInt(cap);
    const ledgerExhausted = spend + 1n > capBig;
    const projectedOverCap = spend + safeMicroUsd(estimateMicroUsd) > capBig;
    if (!ledgerExhausted && !projectedOverCap) {
      return {
        preauthorized: true,
        estimateMicroUsd,
        callerRef,
        pricingMissing,
        windowStart,
      };
    }

    const spendMicroUsd = Number(spend);
    const capMicroUsd = Number(cap);
    const reason = ledgerExhausted ? "ledger_exhausted" : "projected_over_cap";
    await this.writeAudit({
      action: LLM_GATEWAY_BUDGET_EXCEEDED_AUDIT_ACTION,
      resource: "llm_gateway_key_policy",
      resourceId: String(apiKeyId),
      // detail 只记归因数字，绝不记请求 / 响应正文或密钥
      detail: {
        apiKeyId,
        period,
        capMicroUsd,
        spendMicroUsd,
        estimateMicroUsd,
        callerRef,
        reason,
      },
      result: "failure",
    });
    // W43-C：与员工预算账本层同形（layer / scopeId + 既有数字字段），统一拒绝形状。
    throw new LlmGatewayError(
      "LLM_BUDGET_EXCEEDED",
      gatewayCapRejectionParams({
        scopeId: String(apiKeyId),
        period,
        capMicroUsd,
        spendMicroUsd,
        estimateMicroUsd,
        reason,
      }),
    );
  }

  /**
   * 本次调用的成本上界（微美元）。
   *
   * 口径：
   * - prompt：复用仓内现成的 `estimateInputTokens`（字符数 / 4，向上取整、至少 1，
   *   多模态片段只计文本），与 AI 配额侧同源；
   * - 输出：请求体 `max_tokens`；缺失 / 非正 / 非安全整数时按
   *   {@link DEFAULT_PREAUTH_COMPLETION_TOKENS} 兜底。
   *
   * `pricingVersion === null` 即该目标模型无单价行，此时上界只能取 0。
   */
  private async estimateUpperBound(
    request: BudgetGateRequest,
  ): Promise<{ estimateMicroUsd: number; pricingMissing: boolean }> {
    const promptTokens = estimateInputTokens([...(request.messages ?? [])]);
    const maxTokens = request.maxTokens;
    const completionTokens =
      typeof maxTokens === "number" &&
      Number.isSafeInteger(maxTokens) &&
      maxTokens > 0
        ? maxTokens
        : DEFAULT_PREAUTH_COMPLETION_TOKENS;
    const estimate = await this.estimateCostMicroUsd(
      request.model ?? "",
      promptTokens,
      completionTokens,
    );
    return {
      estimateMicroUsd: estimate.costMicroUsd,
      pricingMissing: estimate.pricingVersion === null,
    };
  }

  /**
   * 零副作用预算与计价预检（W46-2 Dry-Run 专用）。
   *
   * 复用与 `checkCap` 相同的单价估算与窗口账本求和口径，但**绝不写审计、
   * 绝不落台账、绝不抛预算拒绝异常**，只返回结构化预检结论。
   */
  async previewBudgetPreflight(
    apiKeyId: number | null | undefined,
    policy: LlmGatewayKeyPolicy | null | undefined,
    request: {
      model: string;
      estimatedPromptTokens?: number | null;
      maxTokens?: number | null;
    },
  ): Promise<BudgetPreflightPreview> {
    const promptTokens =
      typeof request.estimatedPromptTokens === "number" &&
      Number.isFinite(request.estimatedPromptTokens) &&
      request.estimatedPromptTokens > 0
        ? Math.floor(request.estimatedPromptTokens)
        : 0;
    const maxTokens = request.maxTokens;
    const completionTokens =
      typeof maxTokens === "number" &&
      Number.isSafeInteger(maxTokens) &&
      maxTokens > 0
        ? maxTokens
        : DEFAULT_PREAUTH_COMPLETION_TOKENS;

    const estimate = await this.estimateCostMicroUsd(
      request.model ?? "",
      promptTokens,
      completionTokens,
    );
    const estimatedCostMicroUsd = estimate.costMicroUsd;
    const pricingMissing = estimate.pricingVersion === null;

    if (apiKeyId == null) {
      return {
        allowed: true,
        reason: null,
        estimatedCostMicroUsd,
        pricingMissing,
        capMicroUsd: null,
        spendMicroUsd: null,
        period: null,
        windowStart: null,
      };
    }

    const resolved =
      policy !== undefined
        ? policy
        : await this.policyRepo.findOneBy({ apiKeyId });
    const cap = resolved?.spendCapMicroUsd;
    const period = resolved?.spendCapPeriod;
    if (cap == null || period == null) {
      return {
        allowed: true,
        reason: null,
        estimatedCostMicroUsd,
        pricingMissing,
        capMicroUsd: null,
        spendMicroUsd: null,
        period: null,
        windowStart: null,
      };
    }

    const start = budgetWindowStart(period);
    const windowStart = start ? start.toISOString() : null;
    const spend = await this.sumSpend(apiKeyId, start);
    const capBig = BigInt(cap);
    const ledgerExhausted = spend + 1n > capBig;
    const projectedOverCap =
      spend + safeMicroUsd(estimatedCostMicroUsd) > capBig;
    const allowed = !ledgerExhausted && !projectedOverCap;

    return {
      allowed,
      reason: allowed
        ? null
        : ledgerExhausted
          ? "ledger_exhausted"
          : "projected_over_cap",
      estimatedCostMicroUsd,
      pricingMissing,
      capMicroUsd: Number(cap),
      spendMicroUsd: Number(spend),
      period,
      windowStart,
    };
  }

  /** 管理面 / 策略路由：读取全部模型单价（PERF-04：60s TTL + in-flight 合流）。 */
  async listPrices(): Promise<ModelPriceView[]> {
    const now = Date.now();
    if (this.priceListCache && this.priceListCache.expiresAt > now) {
      return [...this.priceListCache.value];
    }
    this.priceListCache = null;

    if (this.priceListInflight) {
      const list = await this.priceListInflight;
      return [...list];
    }

    const epochBefore = this.priceCacheEpoch;
    const promise = this.priceRepo
      .find({ order: { provider: "ASC", model: "ASC" } })
      .then((rows) => {
        const views = rows.map((r) => this.toPriceView(r));
        if (this.priceCacheEpoch === epochBefore) {
          this.priceListCache = {
            value: views,
            expiresAt: Date.now() + PRICE_CACHE_TTL_MS,
          };
        }
        return views;
      })
      .finally(() => {
        if (this.priceListInflight === promise) {
          this.priceListInflight = null;
        }
      });

    this.priceListInflight = promise;
    const list = await promise;
    return [...list];
  }

  /** 管理面：新增或更新 `(provider, model)` 单价，并写 `llm_gateway.price_upsert` 审计。 */
  async upsertPrice(dto: UpsertModelPriceDto): Promise<ModelPriceView> {
    const provider = (dto.provider ?? "").trim();
    const model = (dto.model ?? "").trim();
    if (!provider || provider.length > 64 || !model || model.length > 128) {
      throw llmBudgetError("LLM_BUDGET_INVALID_PRICE", {
        detail: "provider / model 非空且长度分别不超过 64 / 128",
      });
    }
    if (
      !Number.isSafeInteger(dto.inputMicroUsdPer1k) ||
      dto.inputMicroUsdPer1k < 0 ||
      !Number.isSafeInteger(dto.outputMicroUsdPer1k) ||
      dto.outputMicroUsdPer1k < 0
    ) {
      throw llmBudgetError("LLM_BUDGET_INVALID_PRICE", {
        detail: "输入 / 输出单价须为非负安全整数（微美元 / 1k token）",
      });
    }
    if (
      dto.cacheReadMicroUsdPer1k !== undefined &&
      dto.cacheReadMicroUsdPer1k !== null &&
      (!Number.isSafeInteger(dto.cacheReadMicroUsdPer1k) ||
        dto.cacheReadMicroUsdPer1k < 0)
    ) {
      throw llmBudgetError("LLM_BUDGET_INVALID_PRICE", {
        detail: "Prompt Cache 读单价须为非负安全整数或 null",
      });
    }
    if (
      dto.cacheWriteMicroUsdPer1k !== undefined &&
      dto.cacheWriteMicroUsdPer1k !== null &&
      (!Number.isSafeInteger(dto.cacheWriteMicroUsdPer1k) ||
        dto.cacheWriteMicroUsdPer1k < 0)
    ) {
      throw llmBudgetError("LLM_BUDGET_INVALID_PRICE", {
        detail: "Prompt Cache 写单价须为非负安全整数或 null",
      });
    }
    const tiersCheck = validateTieredPricingInput(dto.tieredPricing);
    if (tiersCheck.ok === false) {
      throw llmBudgetError("LLM_BUDGET_INVALID_PRICE", {
        detail: tiersCheck.reason,
      });
    }

    const existing = await this.priceRepo.findOne({
      where: { provider, model },
    });
    const resolvedCacheRead =
      dto.cacheReadMicroUsdPer1k !== undefined
        ? dto.cacheReadMicroUsdPer1k
        : (existing?.cacheReadMicroUsdPer1k ?? null);
    const resolvedCacheWrite =
      dto.cacheWriteMicroUsdPer1k !== undefined
        ? dto.cacheWriteMicroUsdPer1k
        : (existing?.cacheWriteMicroUsdPer1k ?? null);
    const resolvedTieredPricing =
      dto.tieredPricing !== undefined
        ? tiersCheck.value
        : normalizeTieredPricing(existing?.tieredPricing);

    let row: ModelPrice;
    if (!existing) {
      // adr-026-exempt: 新建单价行首次落库 INSERT（新主键，不覆盖既有行状态）
      row = this.priceRepo.create({
        provider,
        model,
        inputMicroUsdPer1k: dto.inputMicroUsdPer1k,
        outputMicroUsdPer1k: dto.outputMicroUsdPer1k,
        cacheReadMicroUsdPer1k: resolvedCacheRead,
        cacheWriteMicroUsdPer1k: resolvedCacheWrite,
        tieredPricing: resolvedTieredPricing,
      });
      row = await this.priceRepo.save(row);
    } else {
      // adr-026-exempt: 管理员配置单价写，非并发状态流转
      await this.priceRepo.update(
        { id: existing.id },
        {
          inputMicroUsdPer1k: dto.inputMicroUsdPer1k,
          outputMicroUsdPer1k: dto.outputMicroUsdPer1k,
          cacheReadMicroUsdPer1k: resolvedCacheRead,
          cacheWriteMicroUsdPer1k: resolvedCacheWrite,
          tieredPricing: resolvedTieredPricing,
          effectiveFrom: new Date(),
        },
      );
      row = await this.priceRepo.findOneByOrFail({ id: existing.id });
    }

    this.clearPriceCache();

    await this.writeAudit({
      action: LLM_GATEWAY_PRICE_UPSERT_AUDIT_ACTION,
      resource: "model_price",
      resourceId: `${provider}/${model}`,
      detail: {
        provider,
        model,
        inputMicroUsdPer1k: dto.inputMicroUsdPer1k,
        outputMicroUsdPer1k: dto.outputMicroUsdPer1k,
        cacheReadMicroUsdPer1k: resolvedCacheRead,
        cacheWriteMicroUsdPer1k: resolvedCacheWrite,
        tieredPricingCount: resolvedTieredPricing?.length ?? 0,
      },
    });
    return this.toPriceView(row);
  }

  /**
   * 管理面：按 Key 汇总窗口花费与调用次数。
   * 窗口优先取 `?period=`，否则取该 Key 的 `spendCapPeriod`，缺省 `total`。
   */
  async getSpendSummary(
    periodOverride?: LlmBudgetPeriod | null,
  ): Promise<SpendSummaryRow[]> {
    const [keys, policies] = await Promise.all([
      this.apiKeyRepo.find(),
      this.policyRepo.find(),
    ]);
    const policyByKey = new Map(policies.map((p) => [p.apiKeyId, p]));

    const windows = new Map<LlmBudgetPeriod, Date | null>();
    for (const key of keys) {
      const period =
        periodOverride ?? policyByKey.get(key.id)?.spendCapPeriod ?? "total";
      if (!windows.has(period)) windows.set(period, budgetWindowStart(period));
    }

    const aggregated = await this.aggregateSpendByWindows(windows);

    return keys
      .map((key) => {
        const policy = policyByKey.get(key.id);
        const period = periodOverride ?? policy?.spendCapPeriod ?? "total";
        const stat = aggregated.get(period)?.get(key.id);
        return {
          apiKeyId: key.id,
          name: key.name ?? "",
          keyPrefix: key.keyPrefix ?? "",
          period: policy?.spendCapPeriod ?? null,
          capMicroUsd:
            policy?.spendCapMicroUsd != null
              ? Number(policy.spendCapMicroUsd)
              : null,
          spendMicroUsd: Number(stat?.spend ?? 0n),
          callCount: stat?.calls ?? 0,
        };
      })
      .sort((a, b) => b.spendMicroUsd - a.spendMicroUsd);
  }

  /**
   * PERF-04：将 `day` / `month` / `total` 多周期串行扫描合并为单次聚合查询
   * （使用 PG `FILTER (WHERE l."createdAt" >= $n)`；不含 `total` 时自动加最早窗口
   * `WHERE` 剪枝）。遇不支持 `FILTER` 的旧驱动或单列 mock 时优雅回落。
   */
  private async aggregateSpendByWindows(
    windows: Map<LlmBudgetPeriod, Date | null>,
  ): Promise<
    Map<LlmBudgetPeriod, Map<number, { spend: bigint; calls: number }>>
  > {
    const aggregated = new Map<
      LlmBudgetPeriod,
      Map<number, { spend: bigint; calls: number }>
    >();
    if (windows.size === 0) return aggregated;

    if (windows.size === 1) {
      const [[period, start]] = [...windows.entries()];
      aggregated.set(period, await this.querySingleWindowSpend(start));
      return aggregated;
    }

    for (const period of windows.keys()) {
      aggregated.set(period, new Map());
    }

    const params: Date[] = [];
    const selectCols: string[] = ['l."apiKeyId"'];

    const dayStart = windows.get("day") ?? null;
    if (windows.has("day") && dayStart) {
      params.push(dayStart);
      const idx = params.length;
      selectCols.push(
        `COALESCE(SUM(l."costMicroUsd") FILTER (WHERE l."createdAt" >= $${idx}), 0)::text AS "daySpendMicroUsd"`,
        `COUNT(*) FILTER (WHERE l."createdAt" >= $${idx})::int AS "dayCallCount"`,
      );
    }

    const monthStart = windows.get("month") ?? null;
    if (windows.has("month") && monthStart) {
      params.push(monthStart);
      const idx = params.length;
      selectCols.push(
        `COALESCE(SUM(l."costMicroUsd") FILTER (WHERE l."createdAt" >= $${idx}), 0)::text AS "monthSpendMicroUsd"`,
        `COUNT(*) FILTER (WHERE l."createdAt" >= $${idx})::int AS "monthCallCount"`,
      );
    }

    if (windows.has("total")) {
      selectCols.push(
        `COALESCE(SUM(l."costMicroUsd"), 0)::text AS "totalSpendMicroUsd"`,
        `COUNT(*)::int AS "totalCallCount"`,
      );
    }

    let whereClause = "";
    if (!windows.has("total") && params.length > 0) {
      let earliestIdx = 1;
      let earliestTime = params[0].getTime();
      for (let i = 1; i < params.length; i += 1) {
        if (params[i].getTime() < earliestTime) {
          earliestTime = params[i].getTime();
          earliestIdx = i + 1;
        }
      }
      whereClause = `\n WHERE l."createdAt" >= $${earliestIdx}`;
    }

    const mergedSql = `SELECT ${selectCols.join(",\n       ")}
  FROM "llm_gateway_call_logs" l${whereClause}
 GROUP BY l."apiKeyId"`;

    try {
      const rows: unknown = await this.logRepo.query(mergedSql, params);
      if (!Array.isArray(rows)) return aggregated;
      for (const row of rows as Array<Record<string, unknown>>) {
        const id = Number(row.apiKeyId);
        if (!Number.isInteger(id)) continue;
        const hasMergedCols =
          "daySpendMicroUsd" in row ||
          "monthSpendMicroUsd" in row ||
          "totalSpendMicroUsd" in row;
        if (hasMergedCols) {
          if (windows.has("day")) {
            aggregated.get("day")?.set(id, {
              spend: safeMicroUsd(row.daySpendMicroUsd as string | number),
              calls: Number(row.dayCallCount ?? 0),
            });
          }
          if (windows.has("month")) {
            aggregated.get("month")?.set(id, {
              spend: safeMicroUsd(row.monthSpendMicroUsd as string | number),
              calls: Number(row.monthCallCount ?? 0),
            });
          }
          if (windows.has("total")) {
            aggregated.get("total")?.set(id, {
              spend: safeMicroUsd(row.totalSpendMicroUsd as string | number),
              calls: Number(row.totalCallCount ?? 0),
            });
          }
        } else {
          // 兼容返回旧单周期列名（spendMicroUsd / callCount）的测试替身
          const fallbackStat = {
            spend: safeMicroUsd(row.spendMicroUsd as string | number),
            calls: Number(row.callCount ?? 0),
          };
          for (const period of windows.keys()) {
            aggregated.get(period)?.set(id, fallbackStat);
          }
        }
      }
      return aggregated;
    } catch (err) {
      this.logger.warn(
        `花费汇总单 SQL 合并查询回落按窗口查询：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      const fallbackEntries = await Promise.all(
        [...windows.entries()].map(
          async ([period, start]) =>
            [period, await this.querySingleWindowSpend(start)] as const,
        ),
      );
      return new Map(fallbackEntries);
    }
  }

  private async querySingleWindowSpend(
    start: Date | null,
  ): Promise<Map<number, { spend: bigint; calls: number }>> {
    const sql = start
      ? `SELECT l."apiKeyId",
                COALESCE(SUM(l."costMicroUsd"), 0)::text AS "spendMicroUsd",
                COUNT(*)::int AS "callCount"
           FROM "llm_gateway_call_logs" l
          WHERE l."createdAt" >= $1
          GROUP BY l."apiKeyId"`
      : `SELECT l."apiKeyId",
                COALESCE(SUM(l."costMicroUsd"), 0)::text AS "spendMicroUsd",
                COUNT(*)::int AS "callCount"
           FROM "llm_gateway_call_logs" l
          GROUP BY l."apiKeyId"`;
    const rows: unknown = await this.logRepo.query(sql, start ? [start] : []);
    const byKey = new Map<number, { spend: bigint; calls: number }>();
    if (Array.isArray(rows)) {
      for (const row of rows as Array<Record<string, unknown>>) {
        const id = Number(row.apiKeyId);
        if (!Number.isInteger(id)) continue;
        byKey.set(id, {
          spend: safeMicroUsd(row.spendMicroUsd as string | number),
          calls: Number(row.callCount ?? 0),
        });
      }
    }
    return byKey;
  }

  private toPriceView(row: ModelPrice): ModelPriceView {
    return {
      id: row.id,
      provider: row.provider,
      model: row.model,
      inputMicroUsdPer1k: Number(row.inputMicroUsdPer1k),
      outputMicroUsdPer1k: Number(row.outputMicroUsdPer1k),
      cacheReadMicroUsdPer1k:
        row.cacheReadMicroUsdPer1k != null
          ? Number(row.cacheReadMicroUsdPer1k)
          : null,
      cacheWriteMicroUsdPer1k:
        row.cacheWriteMicroUsdPer1k != null
          ? Number(row.cacheWriteMicroUsdPer1k)
          : null,
      tieredPricing: normalizeTieredPricing(row.tieredPricing),
      effectiveFrom: row.effectiveFrom.toISOString(),
    };
  }

  private async sumSpend(
    apiKeyId: number,
    start: Date | null,
  ): Promise<bigint> {
    const sql = start
      ? `SELECT COALESCE(SUM("costMicroUsd"), 0)::text AS "spendMicroUsd"
           FROM "llm_gateway_call_logs"
          WHERE "apiKeyId" = $1 AND "createdAt" >= $2`
      : `SELECT COALESCE(SUM("costMicroUsd"), 0)::text AS "spendMicroUsd"
           FROM "llm_gateway_call_logs"
          WHERE "apiKeyId" = $1`;
    const rows: unknown = await this.logRepo.query(
      sql,
      // createdAt 为 timestamptz：直接传 Date 参数，由 pg 驱动按进程墙钟序列化（与 DEFAULT now() 同口径），
      // 不再手工 toISOString() 绑定到原始 SQL 参数上（check-timestamp-caliber 守卫）。
      start ? [apiKeyId, start] : [apiKeyId],
    );
    if (!Array.isArray(rows) || rows.length === 0) return 0n;
    return safeMicroUsd(
      (rows[0] as Record<string, unknown>).spendMicroUsd as string | number,
    );
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `预算审计写入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
