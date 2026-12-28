import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W3-2：配额周期预占桶（防超卖）。
 *
 * 为什么不用 Redis 计数：Redis 重启 / 淘汰会清零计数，导致周期内无限超支。
 * 预占用 PG 单行 `ON CONFLICT ... DO UPDATE ... WHERE used + est <= budget`
 * 条件更新，原子且持久；响应结算时再按实际 usage 修正本桶。
 *
 * `periodBucket`：day → `YYYY-MM-DD`；month → `YYYY-MM`（UTC+8 口径在 service 层生成）。
 */
@Entity("ai_quota_buckets")
@Index("uq_ai_quota_buckets_rule_bucket", ["ruleId", "periodBucket"], {
  unique: true,
})
export class AiQuotaBucket {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  ruleId: string;

  @Column({ type: "varchar", length: 16 })
  periodBucket: string;

  @Column({ type: "bigint", default: 0 })
  usedTokens: string;

  @Column({ type: "bigint", default: 0 })
  usedCalls: string;

  @UpdateDateColumn()
  updatedAt: Date;
}
