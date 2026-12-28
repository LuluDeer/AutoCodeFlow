import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import type { AiPurpose } from "../ai-providers";

/** 配额规则作用域维度：purpose（用途全局）/ user（指定调用方）/ provider（指定端点）。 */
export type AiQuotaTargetType = "purpose" | "user" | "provider";

/** 配额周期粒度。 */
export type AiQuotaPeriod = "day" | "month";

/**
 * W3-2：AI 调用配额规则。
 *
 * 匹配优先级由 service 层裁决（user > provider > purpose）；本表只存规则本身。
 * `targetId` 仅在 targetType 非 purpose 时有效（user = 调用方 id，provider = 端点 id）。
 * 预算以 token 为主（`tokenBudget`），可选 `callBudget` 限制调用次数；bigint 经
 * pg 驱动以字符串返回，service 层边界统一 Number() 收敛。
 */
@Entity("ai_quota_rules")
@Index("idx_ai_quota_rules_purpose", ["purpose"])
export class AiQuotaRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 16 })
  purpose: AiPurpose;

  @Column({ type: "varchar", length: 16, default: "purpose" })
  targetType: AiQuotaTargetType;

  @Column({ type: "varchar", length: 128, nullable: true })
  targetId: string | null;

  @Column({ type: "varchar", length: 8 })
  period: AiQuotaPeriod;

  @Column({ type: "bigint" })
  tokenBudget: string;

  @Column({ type: "bigint", nullable: true })
  callBudget: string | null;

  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
