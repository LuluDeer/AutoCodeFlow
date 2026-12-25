import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 会签逐人决策取值（与迁移 327 CHECK 约束同值）。 */
export const AGENT_APPROVAL_DECISION_VALUES = ["approve", "reject"] as const;
export type AgentApprovalDecisionValue =
  (typeof AGENT_APPROVAL_DECISION_VALUES)[number];

/**
 * W16-4 审批双人复核的逐人决策轨迹（迁移 327）。
 *
 * 每一行记录一位审批人对一张 `agent_approvals` 单的投票；
 * `UNIQUE ("approvalKey", "userId")` 既是「同一人不可重复批准」的硬约束，
 * 也让并发首票/复票可通过 `ON CONFLICT DO NOTHING` 幂等落库。
 *
 * 本表只记事实、不驱动会话恢复；真正的批准/拒绝副作用仍由
 * `ApprovalCenterService.decideOne` 在达到门槛后调用底层 `approvals.decide`。
 */
@Entity("agent_approval_decisions")
@Index("idx_agent_approval_decisions_approvalKey", ["approvalKey"])
@Index("uq_agent_approval_decisions_key_user", ["approvalKey", "userId"], {
  unique: true,
})
export class AgentApprovalDecision {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 目标审批单键（= `agent_approvals.approvalKey`，逻辑关联不建外键）。 */
  @Column({ type: "varchar", length: 128 })
  approvalKey: string;

  /** 审批人数字 id（JWT sub）。 */
  @Column({ type: "int" })
  userId: number;

  /** 审批人用户名（冗余留痕，便于轨迹直接展示）。 */
  @Column({ type: "varchar", length: 64 })
  username: string;

  @Column({ type: "varchar", length: 16 })
  decision: AgentApprovalDecisionValue;

  /** 审批意见（可空，≤1000 字符）。 */
  @Column({ type: "varchar", length: 1000, nullable: true })
  note: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
