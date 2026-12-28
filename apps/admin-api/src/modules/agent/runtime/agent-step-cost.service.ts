import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import type { DataSource } from "typeorm";

import {
  computeCallCostMicroUsd,
  type ModelPrice,
} from "../../cost-attribution/cost-attribution.pricing";
import type { AgentStepCostInput } from "./agent-step-meta";

/**
 * W40-6 / X-23：**写入时**按当次单价算这一步的成本（微美元整数）。
 *
 * ## 为什么在写入点算，而不是读报表时算
 *
 * 「这一步当时花了多少」是已发生的事实，而 `model_prices` 是**会变的配置**
 * （调价、换模型）。事后反算拿的是今天的价，得到的是看起来精确的错数：成本曲线
 * 会随每一次调价集体跳变，于是「改 prompt 之后质量掉了」与「单价变了」在数据上
 * 不可区分——这正是 X-23 要消灭的那种「做了但不生效」。
 *
 * ## 为什么读价目表的原始 SQL 而不是注入网关的价目服务
 *
 * 判据只需要「一次查价」，而网关侧服务是**请求链路上的网关**（预算闸、限流、
 * 路由）。把 agent 模块挂到网关服务上会让「写一条步骤」依赖「网关能装配」，
 * 那是本末倒置；这里只读一张表，与 cost-attribution.service 的既有读法同形态
 * （读 model_prices + 读失败即降级到「无价」）。
 *
 * 查价顺序与 W16-2 的 llm-gateway-budget.service **逐字一致**：
 * (provider, model) 复合键优先 ⇒ 回落 model 单列取 effectiveFrom 最新一条。
 * 取整规则不在本文件重写：直接复用 cost-attribution.pricing 的
 * computeCallCostMicroUsd（同一份向上取整实现）。两个写入口两套取整，
 * 会让同一笔调用在两个读面显示不同金额。
 *
 * ## 失败语义（三条都是硬约束）
 *
 *   · **永不抛出**：查价失败 / 表不存在 / 驱动异常一律返回 null，只 warn。
 *     记账是旁路，绝不能让「单价读不到」把步骤写入打断；
 *   · **无单价 ⇒ NULL，不是 0**：「不知道多少钱」与「不花钱」是两种事实，
 *     写成 0 会让成本汇总把未定价的调用算成免费；
 *   · **按 (provider, model) 缓存 60 秒**（含「查无此价」的负结果）：长会话每步
 *     一次查价会成为新的热路径；60 秒的时间窗远小于任何一次调价的生效尺度，
 *     而缓存键包含 provider/model ⇒ 同一会话内换模型立刻重新查。
 */

/** 价目缓存 TTL：覆盖「一轮会话内连发多步」，又不至于让调价延迟可见太久。 */
const PRICE_CACHE_TTL_MS = 60_000;

/** 缓存条目上限（会话是任意多的，缓存必须有界）。 */
const PRICE_CACHE_MAX_KEYS = 512;

const SQL_BY_PROVIDER_MODEL =
  'SELECT "inputMicroUsdPer1k", "outputMicroUsdPer1k" FROM "model_prices" ' +
  'WHERE "provider" = $1 AND "model" = $2 ' +
  'ORDER BY "effectiveFrom" DESC LIMIT 1';

const SQL_BY_MODEL =
  'SELECT "inputMicroUsdPer1k", "outputMicroUsdPer1k" FROM "model_prices" ' +
  'WHERE "model" = $1 ORDER BY "effectiveFrom" DESC LIMIT 1';

interface PriceRow {
  inputMicroUsdPer1k?: unknown;
  outputMicroUsdPer1k?: unknown;
}

/** PG 的 bigint 在本驱动里是字符串；负数/NaN 一律视为「没有这一行」。 */
function toPriceUnit(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return BigInt(Math.trunc(value));
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return null;
}

/** 行 → 单价（两列都必须可解析成非负整数，否则视为「没有这一行」）。 */
function toModelPrice(row: PriceRow | undefined): ModelPrice | null {
  if (!row || typeof row !== "object") return null;
  const inputMicroUsdPer1k = toPriceUnit(row.inputMicroUsdPer1k);
  const outputMicroUsdPer1k = toPriceUnit(row.outputMicroUsdPer1k);
  if (inputMicroUsdPer1k === null || outputMicroUsdPer1k === null) return null;
  return { inputMicroUsdPer1k, outputMicroUsdPer1k };
}

@Injectable()
export class AgentStepCostService {
  private readonly logger = new Logger(AgentStepCostService.name);

  /** key = "provider\u0000model"；value 含「查无此价」的负结果。 */
  private readonly cache = new Map<
    string,
    { expiresAt: number; price: ModelPrice | null }
  >();

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * 查价口（AgentStepCostResolver 契约：永不抛出）。
   *
   * model 缺失 ⇒ 直接 NULL（没有模型就没有可查的价，不必打库）。
   */
  async resolve(input: AgentStepCostInput): Promise<number | null> {
    const model = (input.model ?? "").trim();
    if (!model) return null;
    try {
      const price = await this.lookupPrice(
        (input.provider ?? "").trim(),
        model,
      );
      if (!price) return null;
      const cost = computeCallCostMicroUsd(
        input.tokensIn,
        input.tokensOut,
        price,
      );
      // bigint → number：单步成本远小于 2^53（同 microUsdTransformer 的判据）。
      return cost === null ? null : Number(cost);
    } catch (err: unknown) {
      const why = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `agent step cost lookup failed (bypass, costMicroUsd=NULL): ` +
          `model=${model} — ${why}`,
      );
      return null;
    }
  }

  /** 带 TTL 的价目缓存（含负结果）。 */
  private async lookupPrice(
    provider: string,
    model: string,
  ): Promise<ModelPrice | null> {
    const key = `${provider}\u0000${model}`;
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > now) return hit.price;

    const price = await this.queryPrice(provider, model);
    if (this.cache.size >= PRICE_CACHE_MAX_KEYS) this.cache.clear();
    this.cache.set(key, { expiresAt: now + PRICE_CACHE_TTL_MS, price });
    return price;
  }

  /** 两条查询：复合键优先，其次按 model 取最新生效价（与 W16-2 同序）。 */
  private async queryPrice(
    provider: string,
    model: string,
  ): Promise<ModelPrice | null> {
    if (provider) {
      const rows = (await this.dataSource.query(SQL_BY_PROVIDER_MODEL, [
        provider,
        model,
      ])) as PriceRow[] | undefined;
      const hit = toModelPrice(rows?.[0]);
      if (hit) return hit;
    }
    const rows = (await this.dataSource.query(SQL_BY_MODEL, [model])) as
      PriceRow[] | undefined;
    return toModelPrice(rows?.[0]);
  }
}
