import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 风险接受单状态封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const COMPLIANCE_WAIVER_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "cancelled",
  "expired",
] as const;
export type ComplianceWaiverStatus =
  (typeof COMPLIANCE_WAIVER_STATUSES)[number];

/** 读面有效状态：approved 且 expiresAt <= now 时对外表现为 expired。 */
export type ComplianceWaiverEffectiveStatus = ComplianceWaiverStatus;

/**
 * 合规巡检风险接受 / 豁免单（`compliance_check_waivers`，迁移 1790000000321）。
 *
 * 索引声明与迁移 DDL 同名同列（`scripts/check-index-drift.mjs` 静态对账）：
 *  - `uq_compliance_check_waivers_pending_result`：同一 result 仅一个 pending；
 *  - `uq_compliance_check_waivers_approved_result`：同一 result 仅一个 approved；
 *    过期 approved 由服务层写前 / 读前条件 UPDATE 收敛为 expired 后再复用槽位；
 *  - `idx_compliance_check_waivers_run` / `idx_compliance_check_waivers_status`：
 *    读面按 runId / status 过滤。
 */
@Entity("compliance_check_waivers")
@Index("uq_compliance_check_waivers_pending_result", ["resultId"], {
  unique: true,
  where: "\"status\" = 'pending'",
})
@Index("uq_compliance_check_waivers_approved_result", ["resultId"], {
  unique: true,
  where: "\"status\" = 'approved'",
})
@Index("idx_compliance_check_waivers_run", ["runId"])
@Index("idx_compliance_check_waivers_status", ["status"])
export class ComplianceCheckWaiver {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 被豁免的巡检结果项 id（`compliance_check_results.id`）。 */
  @Column({ type: "uuid" })
  resultId: string;

  /** 结果所属巡检运行 id（可见性按运行发起人判定）。 */
  @Column({ type: "uuid" })
  runId: string;

  /** 运行来源模板 id（可空，模板删除后历史单仍保留）。 */
  @Column({ type: "uuid", nullable: true })
  templateId: string | null;

  @Column({ type: "varchar", length: 16, default: "pending" })
  status: ComplianceWaiverStatus;

  @Column({ type: "text" })
  reason: string;

  @Column({ type: "varchar", length: 64 })
  requestedByUserId: string;

  @Column({ type: "varchar", length: 64, nullable: true })
  requestedByUsername: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  decidedByUserId: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  decidedByUsername: string | null;

  @Column({ type: "timestamptz", nullable: true })
  decidedAt: Date | null;

  @Column({ type: "text", nullable: true })
  decisionNote: string | null;

  @Column({ type: "timestamptz" })
  expiresAt: Date;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
