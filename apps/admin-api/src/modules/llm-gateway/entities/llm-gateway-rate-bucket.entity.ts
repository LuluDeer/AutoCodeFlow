import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W4-1：每分钟速率闸的 PG 原子计数桶（防多副本超卖）。
 *
 * 与 `ai_quota_buckets` 同口径：单行 `ON CONFLICT ... DO UPDATE ... WHERE
 * usedCalls < limit` 条件更新，原子预占；计数持久化，不依赖 Redis 存活。
 * 桶按分钟自然滚动，历史桶不清理（体积小、归因可回溯）。
 */
@Entity("llm_gateway_rate_buckets")
@Index("uq_llm_gateway_buckets_key_window", ["apiKeyId", "windowKey"], {
  unique: true,
})
export class LlmGatewayRateBucket {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** `api_keys.id`。 */
  @Column({ type: "int" })
  apiKeyId: number;

  /** 分钟桶键（本地时区 `YYYY-MM-DD HH:mm`，service 层生成）。 */
  @Column({ type: "varchar", length: 16 })
  windowKey: string;

  /** 本桶已占用调用次数；bigint，PG 驱动以字符串返回，service 层 Number() 收敛。 */
  @Column({ type: "bigint", default: 0 })
  usedCalls: string;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
