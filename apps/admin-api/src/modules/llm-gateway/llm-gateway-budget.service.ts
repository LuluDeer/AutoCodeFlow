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

/** 向上取整 `n / 1000`（BigInt 整数运算，无浮点累计误差）。 */
function ceilDiv1000(n: bigint): bigint {
  return (n + 999n) / 1000n;
}

/** token 计数归一（非法 / 负数 → 0）。 */
function safeTokens(value: number | null | undefined): bigint {
  if (!Number.isFinite(value) || (value ?? 0) <= 0) return 0n;
  return BigInt(Math.floor(value as number));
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

/** 模型单价视图（与 `ModelPriceViewDto` 对齐）。 */
export interface ModelPriceView {
  id: string;
  provider: string;
  model: string;
  inputMicroUsdPer1k: number;
  outputMicroUsdPer1k: number;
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

  /**
   * 按模型单价估算本次调用成本（微美元）。
   * 支持 `provider/model` 与别名解析（无 provider 时按 model 查价）。
   */
  async estimateCostMicroUsd(
    model: string,
    promptTokens: number,
    completionTokens: number,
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
    if (!price) return { costMicroUsd: 0, pricingVersion: null };

    const input = ceilDiv1000(
      safeTokens(promptTokens) * safeMicroUsd(price.inputMicroUsdPer1k),
    );
    const output = ceilDiv1000(
      safeTokens(completionTokens) * safeMicroUsd(price.outputMicroUsdPer1k),
    );
    return {
      costMicroUsd: Number(input + output),
      pricingVersion: price.effectiveFrom.toISOString(),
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

  /** 管理面：读取全部模型单价。 */
  async listPrices(): Promise<ModelPriceView[]> {
    const rows = await this.priceRepo.find({
      order: { provider: "ASC", model: "ASC" },
    });
    return rows.map((r) => this.toPriceView(r));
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

    const existing = await this.priceRepo.findOne({
      where: { provider, model },
    });
    let row: ModelPrice;
    if (!existing) {
      // adr-026-exempt: 新建单价行首次落库 INSERT（新主键，不覆盖既有行状态）
      row = this.priceRepo.create({
        provider,
        model,
        inputMicroUsdPer1k: dto.inputMicroUsdPer1k,
        outputMicroUsdPer1k: dto.outputMicroUsdPer1k,
      });
      await this.priceRepo.save(row);
    } else {
      // adr-026-exempt: 管理员配置单价写，非并发状态流转
      await this.priceRepo.update(
        { id: existing.id },
        {
          inputMicroUsdPer1k: dto.inputMicroUsdPer1k,
          outputMicroUsdPer1k: dto.outputMicroUsdPer1k,
          effectiveFrom: new Date(),
        },
      );
      row = await this.priceRepo.findOneByOrFail({ id: existing.id });
    }

    await this.writeAudit({
      action: LLM_GATEWAY_PRICE_UPSERT_AUDIT_ACTION,
      resource: "model_price",
      resourceId: `${provider}/${model}`,
      detail: {
        provider,
        model,
        inputMicroUsdPer1k: dto.inputMicroUsdPer1k,
        outputMicroUsdPer1k: dto.outputMicroUsdPer1k,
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

    const aggregated = new Map<
      LlmBudgetPeriod,
      Map<number, { spend: bigint; calls: number }>
    >();
    for (const [period, start] of windows.entries()) {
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
      const rows: unknown = await this.logRepo.query(
        sql,
        start ? [start.toISOString()] : [],
      );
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
      aggregated.set(period, byKey);
    }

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

  private toPriceView(row: ModelPrice): ModelPriceView {
    return {
      id: row.id,
      provider: row.provider,
      model: row.model,
      inputMicroUsdPer1k: Number(row.inputMicroUsdPer1k),
      outputMicroUsdPer1k: Number(row.outputMicroUsdPer1k),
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
