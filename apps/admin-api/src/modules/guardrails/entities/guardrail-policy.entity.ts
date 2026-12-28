import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  GuardrailAction,
  GuardrailDirection,
  GuardrailRule,
} from "../constants";

/**
 * 内容安全护栏策略（`guardrail_policies`，迁移 1790000000306）。
 *
 * 一行 = 一条输入 / 输出内容策略；`rules` 为 jsonb 规则数组，服务层负责
 * 校验与编译。`builtin` 为 true 的策略只允许改 `enabled` / `priority`，
 * 不可删除（由 service 强制）。
 */
@Entity("guardrail_policies")
@Index("uq_guardrail_policies_name", ["name"], { unique: true })
@Index("idx_guardrail_policies_enabled_priority", ["enabled", "priority"])
export class GuardrailPolicy {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 120 })
  name: string;

  @Column({ type: "text", nullable: true })
  description: string | null;

  @Column({ type: "varchar", length: 16, default: "both" })
  direction: GuardrailDirection;

  @Column({ type: "varchar", length: 16, default: "block" })
  action: GuardrailAction;

  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @Column({ type: "boolean", default: false })
  builtin: boolean;

  @Column({ type: "jsonb" })
  rules: GuardrailRule[];

  @Column({ type: "int", default: 0 })
  priority: number;

  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
