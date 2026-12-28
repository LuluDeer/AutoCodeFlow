import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  type ValueTransformer,
} from "typeorm";
import type { PricingTierConfig } from "../../cost-attribution/detailed-pricing.util";

/** PG bigint → JS number（微美元量级远小于 2^53），写库转十进制整数串。 */
export const microUsdTransformer: ValueTransformer = {
  to: (value: number | string | bigint | null | undefined) =>
    value == null ? value : BigInt(value).toString(),
  from: (value: string | number | null | undefined) =>
    value == null ? value : Number(value),
};

/**
 * W16-2：模型单价表（`(provider, model)` 唯一；迁移 1790000000324 为唯一 DDL 事实源）。
 *
 * 单价单位 = 微美元 / 1000 token（1 USD = 1_000_000 微美元）。
 * 索引名与迁移 DDL 的 `uq_model_prices_provider_model` 逐字一致。
 */
@Entity("model_prices")
@Index("uq_model_prices_provider_model", ["provider", "model"], {
  unique: true,
})
export class ModelPrice {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** AI 提供方注册表标识；长度与 DDL varchar(64) 对齐。 */
  @Column({ type: "varchar", length: 64 })
  provider: string;

  /** 模型名；长度与 DDL varchar(128) 对齐。 */
  @Column({ type: "varchar", length: 128 })
  model: string;

  /** 输入单价（微美元 / 1k 计费单位）；整数运算，向上取整。 */
  @Column({ type: "bigint", transformer: microUsdTransformer })
  inputMicroUsdPer1k: number;

  /** 输出单价（微美元 / 1k 计费单位）；整数运算，向上取整。 */
  @Column({ type: "bigint", transformer: microUsdTransformer })
  outputMicroUsdPer1k: number;

  /** W47-2 Prompt Cache 读单价（微美元 / 1k token）；NULL 时计费回落 inputMicroUsdPer1k。 */
  @Column({
    type: "bigint",
    nullable: true,
    transformer: microUsdTransformer,
  })
  cacheReadMicroUsdPer1k?: number | null;

  /** W47-2 Prompt Cache 写单价（微美元 / 1k token）；NULL 时计费回落 inputMicroUsdPer1k。 */
  @Column({
    type: "bigint",
    nullable: true,
    transformer: microUsdTransformer,
  })
  cacheWriteMicroUsdPer1k?: number | null;

  /** W47-2 长上下文阶梯定价数组（JSONB；按总输入 token 匹配最高档位）。 */
  @Column({ type: "jsonb", nullable: true })
  tieredPricing?: PricingTierConfig[] | null;

  /** 生效时间；同时作为台账 `pricingVersion` 快照值。 */
  @Column({ type: "timestamptz", default: () => "now()" })
  effectiveFrom: Date;
}
