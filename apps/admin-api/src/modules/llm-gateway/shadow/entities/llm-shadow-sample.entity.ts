import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";

import { microUsdTransformer } from "../../entities/model-price.entity";
import { LlmShadowRule } from "./llm-shadow-rule.entity";

/** 影子对照样本执行状态封闭值（与迁移 CHECK 逐字一致；不用 PG enum）。 */
export const LLM_SHADOW_SAMPLE_STATUSES = ["ok", "timeout", "error"] as const;
export type LlmShadowSampleStatus = (typeof LLM_SHADOW_SAMPLE_STATUSES)[number];

/**
 * LLM 网关灰度影子流量单次并排对照样本表（`llm_gateway_shadow_samples`，迁移 1790000000434）。
 *
 * 约定：
 *  - 物理列名 snake_case，TS 属性 camelCase；
 *  - `masked_diff_preview` 落库前必须经过统一密钥/凭据擦除与定长截断；
 *  - 全部索引只在迁移 DDL 声明，实体不挂 `@Index`（避免 index-drift 误报）。
 */
@Entity("llm_gateway_shadow_samples")
export class LlmShadowSample {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 关联影子规则 ID（`llm_gateway_shadow_rules.id`，级联删除）。 */
  @Column({ name: "rule_id", type: "uuid" })
  ruleId: string;

  @ManyToOne(() => LlmShadowRule, { onDelete: "CASCADE" })
  @JoinColumn({ name: "rule_id" })
  rule?: LlmShadowRule;

  /** 实际服务线上请求的主模型名。 */
  @Column({ name: "primary_model", type: "varchar", length: 160 })
  primaryModel: string;

  /** 并行镜像运行的影子候选模型名。 */
  @Column({ name: "shadow_model", type: "varchar", length: 160 })
  shadowModel: string;

  /** 主模型响应耗时（毫秒）。 */
  @Column({ name: "primary_latency_ms", type: "integer" })
  primaryLatencyMs: number;

  /** 影子模型响应耗时（毫秒）。 */
  @Column({ name: "shadow_latency_ms", type: "integer" })
  shadowLatencyMs: number;

  /** 主模型单次请求成本（微美元）。 */
  @Column({
    name: "primary_cost_micro_usd",
    type: "bigint",
    default: 0,
    transformer: microUsdTransformer,
  })
  primaryCostMicroUsd: number;

  /** 影子模型单次请求成本（微美元）。 */
  @Column({
    name: "shadow_cost_micro_usd",
    type: "bigint",
    default: 0,
    transformer: microUsdTransformer,
  })
  shadowCostMicroUsd: number;

  /** 主/影子模型的 `finish_reason` 是否一致。 */
  @Column({ name: "finish_reason_match", type: "boolean", default: true })
  finishReasonMatch: boolean;

  /** 影子模型输出是否通过结构化 Schema / JSON 校验。 */
  @Column({ name: "schema_valid", type: "boolean", default: true })
  schemaValid: boolean;

  /** 经敏感信息擦除后的响应差异摘要预览（可空，绝不存明文密钥）。 */
  @Column({ name: "masked_diff_preview", type: "text", nullable: true })
  maskedDiffPreview: string | null;

  /** 影子调用执行状态：`ok` / `timeout` / `error`。 */
  @Column({
    name: "status",
    type: "varchar",
    length: 24,
    default: "ok",
  })
  status: LlmShadowSampleStatus;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
