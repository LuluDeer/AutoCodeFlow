import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { ComplianceCheckSeverity } from "../compliance-checks.constants";

/**
 * 合规巡检结果项（`compliance_check_results`，迁移 1790000000312）。
 *
 * 一行 = 发起巡检时按模板 `items` 快照生成的检查项：
 *  - `(runId, itemKey)` 唯一（库级唯一索引兜底）；
 *  - `title` / `description` / `severity` 均为发起时刻的快照，模板后续编辑
 *    不影响已发起的运行；
 *  - `passed` 三态：null = 未填写，true = 通过，false = 不通过；
 *  - `note` / `evidence` 为人工填写的说明与证据链接（evidence varchar(1000)）。
 */
@Entity("compliance_check_results")
@Index("uq_compliance_check_results_run_item", ["runId", "itemKey"], {
  unique: true,
})
@Index("idx_compliance_check_results_run", ["runId"])
export class ComplianceCheckResult {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  runId: string;

  @Column({ type: "varchar", length: 120 })
  itemKey: string;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "text", nullable: true })
  description: string | null;

  @Column({ type: "varchar", length: 16 })
  severity: ComplianceCheckSeverity;

  /** 三态：null 未填写 / true 通过 / false 不通过。 */
  @Column({ type: "boolean", nullable: true })
  passed: boolean | null;

  @Column({ type: "text", nullable: true })
  note: string | null;

  @Column({ type: "varchar", length: 1000, nullable: true })
  evidence: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  checkedByUserId: string | null;

  @Column({ type: "timestamptz", nullable: true })
  checkedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
