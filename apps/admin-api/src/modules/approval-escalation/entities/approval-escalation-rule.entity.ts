import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  ApprovalEscalationQuietHours,
  ApprovalEscalationRiskLevel,
  ApprovalEscalationTier,
} from "../approval-escalation.types";

/**
 * `approval_escalation_rules` 实体（迁移 `1790000000427-AddApprovalEscalationRules`）。
 *
 * 物理列采用 snake_case，TS 属性采用 camelCase；全部索引仅在迁移 DDL 中声明，
 * 实体类不挂 `@Index`（避免索引漂移检查将物理列名与属性名误报为漂移）。
 * `created_by` 对齐 `users.id`（integer）。
 */
@Entity("approval_escalation_rules")
export class ApprovalEscalationRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  @Column({ name: "description", type: "text", nullable: true })
  description: string | null;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  @Column({ name: "priority", type: "integer", default: 100 })
  priority: number;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  @Column({
    name: "risk_levels",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  riskLevels: ApprovalEscalationRiskLevel[];

  @Column({
    name: "tool_pattern",
    type: "varchar",
    length: 160,
    nullable: true,
  })
  toolPattern: string | null;

  @Column({
    name: "tiers",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  tiers: ApprovalEscalationTier[];

  @Column({ name: "quiet_hours", type: "jsonb", nullable: true })
  quietHours: ApprovalEscalationQuietHours | null;

  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
