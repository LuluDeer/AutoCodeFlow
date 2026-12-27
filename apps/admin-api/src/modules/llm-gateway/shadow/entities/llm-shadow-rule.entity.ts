import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import { microUsdTransformer } from "../../entities/model-price.entity";

/** 默认采样率（百分比整数，1..100）。 */
export const DEFAULT_LLM_SHADOW_SAMPLE_RATE_PCT = 10;
export const MIN_LLM_SHADOW_SAMPLE_RATE_PCT = 1;
export const MAX_LLM_SHADOW_SAMPLE_RATE_PCT = 100;

/** 默认单日影子流量预算上限（微美元：5_000_000 = $5.00）。 */
export const DEFAULT_LLM_SHADOW_MAX_DAILY_COST_MICRO_USD = 5_000_000;

/**
 * LLM 网关灰度影子流量镜像规则表（`llm_gateway_shadow_rules`，迁移 1790000000434）。
 *
 * 约定：
 *  - 物理列名 snake_case，TS 属性 camelCase；
 *  - `created_by` 为 `integer NULL`，对齐全仓 `users.id`（SERIAL）；
 *  - 全部索引只在迁移 DDL 声明，实体不挂 `@Index`（避免 index-drift 误报）。
 */
@Entity("llm_gateway_shadow_rules")
export class LlmShadowRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 规则名称（便于运营识别的简短标签）。 */
  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  /** 需镜像的网关源别名（如 `fast` / `balanced` / `reasoning`）。 */
  @Column({ name: "source_alias", type: "varchar", length: 120 })
  sourceAlias: string;

  /** 影子对照目标模型名（如候选降本或升级模型）。 */
  @Column({ name: "shadow_target_model", type: "varchar", length: 160 })
  shadowTargetModel: string;

  /** 采样率百分比（整数 1..100）。 */
  @Column({
    name: "sample_rate_pct",
    type: "integer",
    default: DEFAULT_LLM_SHADOW_SAMPLE_RATE_PCT,
  })
  sampleRatePct: number;

  /** 每日影子消耗预算上限（微美元；1 USD = 1_000_000）。 */
  @Column({
    name: "max_daily_cost_micro_usd",
    type: "bigint",
    default: DEFAULT_LLM_SHADOW_MAX_DAILY_COST_MICRO_USD,
    transformer: microUsdTransformer,
  })
  maxDailyCostMicroUsd: number;

  /** 当日累计影子成本（微美元），与 `spentDayKey` 联合做按日重置。 */
  @Column({
    name: "spent_today_micro_usd",
    type: "bigint",
    default: 0,
    transformer: microUsdTransformer,
  })
  spentTodayMicroUsd: number;

  /** `spentTodayMicroUsd` 对应的 UTC 自然日键（`YYYY-MM-DD`）。 */
  @Column({
    name: "spent_day_key",
    type: "varchar",
    length: 16,
    nullable: true,
  })
  spentDayKey: string | null;

  /** 是否启用镜像规则；触发每日预算上限或过期时自动置为 false。 */
  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  /** 可选过期时间（到达或超过该时间后自动停止采样并暂停规则）。 */
  @Column({ name: "expires_at", type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  /** 创建人 `users.id`（整型 SERIAL，非 UUID）。 */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
