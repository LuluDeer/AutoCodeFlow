import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { GuardrailAction, GuardrailDirection } from "../constants";

/**
 * 内容安全护栏命中记录（`guardrail_hits`，迁移 1790000000306）。
 *
 * 一行 = 一次评估中某条规则的一次命中。`excerpt` 只存**脱敏后的片段**
 * （≤500 字符），不落原文。`policyId` 不设外键：策略删除后仍保留
 * `policyName` 与规则标签用于审计回溯。
 */
@Entity("guardrail_hits")
@Index("idx_guardrail_hits_created_at", ["createdAt"])
@Index("idx_guardrail_hits_policy_created", ["policyId", "createdAt"])
export class GuardrailHit {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid", nullable: true })
  policyId: string | null;

  @Column({ type: "varchar", length: 120 })
  policyName: string;

  @Column({ type: "varchar", length: 16 })
  direction: GuardrailDirection;

  @Column({ type: "varchar", length: 16 })
  action: GuardrailAction;

  @Column({ type: "varchar", length: 200 })
  ruleLabel: string;

  @Column({ type: "varchar", length: 500 })
  excerpt: string;

  @Column({ type: "varchar", length: 64, nullable: true })
  userId: string | null;

  @Column({ type: "varchar", length: 64, default: "evaluate" })
  source: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
