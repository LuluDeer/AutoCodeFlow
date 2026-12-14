import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";
import type { JoinPolicy } from "./orchestration-node.entity";

/** `merge_decision.status`（chk_merge_status）。 */
export const MERGE_DECISION_STATUSES = [
  "proposed",
  "decided",
  "applied",
  "superseded",
  "cancelled",
] as const;
export type MergeDecisionStatus = (typeof MERGE_DECISION_STATUSES)[number];

/** `merge_decision.decided_by`（DDL CHECK）：brain / human / manager。 */
export const MERGE_DECIDED_BY = ["brain", "human", "manager"] as const;
export type MergeDecidedBy = (typeof MERGE_DECIDED_BY)[number];

/**
 * P4-A · `merge_decision` 表：join 裁决引用（迁移 1790000000245，任务书 §2.4）。
 *
 * 不复制裁决引擎：只存 `decision_id` 引用 employee_decision，理由/政策版本/
 * 红档 fail-closed 由 employee_decision 承担。`branch_results` 的 DDL 默认值
 * 是 `[]`，故 TS 用 unknown[]。索引/唯一约束只在迁移 DDL 声明，实体不挂
 * @Index / @Unique（仓库惯例，check-index-drift 校验）。列名 snake_case
 * （DDL 原样），TS 属性 camelCase。
 */
@Entity("merge_decision")
export class MergeDecision {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "run_id", type: "uuid" }) runId: string;

  @Column({ name: "node_run_id", type: "uuid" }) nodeRunId: string;

  @Column({ name: "join_policy", type: "varchar", length: 8 })
  joinPolicy: JoinPolicy;

  @Column({
    name: "branch_results",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  branchResults: unknown[];

  @Column({ name: "decision_id", type: "uuid", nullable: true })
  decisionId: string | null;

  @Column({ type: "varchar", length: 128, nullable: true })
  chosen: string | null;

  @Column({ type: "text", nullable: true }) rationale: string | null;

  @Column({ name: "decided_by", type: "varchar", length: 16, nullable: true })
  decidedBy: MergeDecidedBy | null;

  @Column({
    name: "policy_version",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  policyVersion: string | null;

  @Column({ name: "sla_at", type: "timestamptz", nullable: true })
  slaAt: Date | null;

  @Column({ type: "varchar", length: 16, default: "proposed" })
  status: MergeDecisionStatus;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @Column({ name: "decided_at", type: "timestamptz", nullable: true })
  decidedAt: Date | null;
}
