import { Column, Entity, PrimaryGeneratedColumn } from "typeorm";
import type { JoinPolicy } from "./orchestration-node.entity";

/**
 * `orchestration_node_run.state`（chk_orch_node_run_state）。
 *
 * 注意：**没有 `pending`**；待执行用 `created` 表示。
 */
export const ORCHESTRATION_NODE_RUN_STATES = [
  "created",
  "queued",
  "running",
  "blocked",
  "escalated",
  "succeeded",
  "failed",
  "cancelled",
  "taken_over",
] as const;
export type OrchestrationNodeRunState =
  (typeof ORCHESTRATION_NODE_RUN_STATES)[number];

/**
 * P4-A · `orchestration_node_run` 表：节点实例事实源（迁移 1790000000244，任务书 §2.3）。
 *
 * 本表在 DDL 里**没有 created_at 列**（时间面只有 started_at / finished_at /
 * sla_at），故实体没有 createdAt 属性。索引/唯一约束只在迁移 DDL 声明，
 * 实体不挂 @Index / @Unique（仓库惯例，check-index-drift 校验）。列名
 * snake_case（DDL 原样），TS 属性 camelCase。
 */
@Entity("orchestration_node_run")
export class OrchestrationNodeRun {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "run_id", type: "uuid" }) runId: string;

  @Column({ name: "node_id", type: "uuid" }) nodeId: string;

  @Column({ type: "varchar", length: 16, default: "created" })
  state: OrchestrationNodeRunState;

  @Column({ type: "int", default: 1 }) attempt: number;

  @Column({ name: "join_policy", type: "varchar", length: 8, nullable: true })
  joinPolicy: JoinPolicy | null;

  @Column({ name: "assigned_employee_id", type: "uuid", nullable: true })
  assignedEmployeeId: string | null;

  @Column({ name: "assigned_clone_id", type: "uuid", nullable: true })
  assignedCloneId: string | null;

  @Column({ name: "owner_user_id", type: "int", nullable: true })
  ownerUserId: number | null;

  @Column({
    name: "input_snapshot",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  inputSnapshot: Record<string, unknown>;

  @Column({ type: "jsonb", nullable: true })
  result: Record<string, unknown> | null;

  @Column({ name: "checkpoint_seq", type: "int", default: 0 })
  checkpointSeq: number;

  @Column({ name: "budget_allocation_id", type: "uuid", nullable: true })
  budgetAllocationId: string | null;

  @Column({ name: "dedupe_key", type: "varchar", length: 256 })
  dedupeKey: string;

  @Column({ name: "sla_at", type: "timestamptz", nullable: true })
  slaAt: Date | null;

  @Column({ name: "started_at", type: "timestamptz", nullable: true })
  startedAt: Date | null;

  @Column({ name: "finished_at", type: "timestamptz", nullable: true })
  finishedAt: Date | null;
}
