import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { ComplianceCheckRunStatus } from "../compliance-checks.constants";

/**
 * 合规巡检运行（`compliance_check_runs`，迁移 1790000000312）。
 *
 * 一行 = 某次按模板发起的巡检：
 *  - `templateId` / `templateName`：模板名称在发起时刻快照，模板后续改名或
 *    删除都不影响历史运行（模板删除端点因此无需外键阻塞）；
 *  - `status` 只允许 `in_progress | completed`（迁移 CHECK 同口径）；completed
 *    为终态，结果项不再可改；
 *  - `totalItems` / `passedItems` / `failedItems` 为聚合计数：每填写一个结果项
 *    重算一次，全部填写时自动完成并落终态（或由 complete 端点手动收口）。
 */
@Entity("compliance_check_runs")
@Index("idx_compliance_check_runs_template_created", [
  "templateId",
  "createdAt",
])
@Index("idx_compliance_check_runs_starter_created", [
  "startedByUserId",
  "createdAt",
])
export class ComplianceCheckRun {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 来源模板 id（模板可删除，历史运行保留快照）。 */
  @Column({ type: "uuid" })
  templateId: string;

  /** 发起时刻的模板名称快照。 */
  @Column({ type: "varchar", length: 160 })
  templateName: string;

  @Column({ type: "varchar", length: 16, default: "in_progress" })
  status: ComplianceCheckRunStatus;

  @Column({ type: "int", default: 0 })
  totalItems: number;

  @Column({ type: "int", default: 0 })
  passedItems: number;

  @Column({ type: "int", default: 0 })
  failedItems: number;

  /** 发起人用户 id（可见性与写权限口径：发起人或 ADMIN）。 */
  @Column({ type: "varchar", length: 64 })
  startedByUserId: string;

  @Column({ type: "timestamptz" })
  startedAt: Date;

  @Column({ type: "timestamptz", nullable: true })
  completedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
