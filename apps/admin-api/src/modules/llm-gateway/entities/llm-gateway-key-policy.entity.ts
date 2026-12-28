import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { microUsdTransformer } from "./model-price.entity";

/**
 * W4-1：网关 Key 维度策略（一行一把 `api_keys.id`）。
 *
 * 迁移 1790000000281 是唯一 DDL 事实源；实体不挂额外索引。
 *
 * - `allowedModels`：模型白名单；空 / NULL = 不限（跟随网关注册表）。
 * - `requestsPerMinute`：每分钟调用限额；NULL = 不限速。
 * - `enabled`：显式停用位；false 时该 Key 在网关面 403。
 * - `spendCapPeriod` / `spendCapMicroUsd`：窗口花费预算上限；NULL = 不设上限。
 *
 * 策略行只存配置与开关，不存密钥 / 请求正文。
 */
@Entity("llm_gateway_key_policies")
@Index("uq_llm_gateway_policies_api_key", ["apiKeyId"], { unique: true })
export class LlmGatewayKeyPolicy {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** `api_keys.id`（integer，与既有凭据表对齐）。 */
  @Column({ type: "int" })
  apiKeyId: number;

  /** 模型白名单；NULL / 空数组 = 不限。JSONB 存字符串数组。 */
  @Column({ type: "jsonb", nullable: true })
  allowedModels: string[] | null;

  /** 每分钟调用限额；NULL = 不限速。 */
  @Column({ type: "int", nullable: true })
  requestsPerMinute: number | null;

  /** 在途并发调用上限；NULL / ≤0 = 不限并发。 */
  @Column({ type: "int", nullable: true })
  maxConcurrentRequests: number | null;

  /** 是否启用网关策略；缺省 true。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 预算窗口：day / month / total（UTC+8 日界 / 月界）；NULL = 不设上限。 */
  @Column({ type: "varchar", length: 16, nullable: true })
  spendCapPeriod: "day" | "month" | "total" | null;

  /** 窗口预算上限（微美元，整数）；NULL = 不设上限。 */
  @Column({ type: "bigint", nullable: true, transformer: microUsdTransformer })
  spendCapMicroUsd: number | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
