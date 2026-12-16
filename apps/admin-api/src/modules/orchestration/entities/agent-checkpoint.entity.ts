import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** `agent_checkpoint.kind`（chk_checkpoint_kind）。 */
export const CHECKPOINT_KINDS = [
  "before_tool",
  "after_tool",
  "await_approval",
  "node_done",
  "node_failed",
] as const;
export type CheckpointKind = (typeof CHECKPOINT_KINDS)[number];

/**
 * P4-A · `agent_checkpoint` 表：节点级检查点（迁移 1790000000245，任务书 §2.4）。
 *
 * `run_id` 列名沿用 DDL，但外键指向 **agent_run.id**（不是 orchestration_run）。
 * 检查点与 `node_run.checkpoint_seq` 必须同事务提交；恢复只读已提交的 max(seq)。
 * numeric(18,4) / bigint 由 pg 驱动以字符串返回，TS 用 string | null。
 * 索引/唯一约束只在迁移 DDL 声明，实体不挂 @Index / @Unique（仓库惯例，
 * check-index-drift 校验）。列名 snake_case（DDL 原样），TS 属性 camelCase。
 */
@Entity("agent_checkpoint")
export class AgentCheckpoint {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** DDL 名为 run_id，实际引用 agent_run(id)。 */
  @Column({ name: "run_id", type: "uuid" }) runId: string;

  @Column({ name: "node_run_id", type: "uuid" }) nodeRunId: string;

  @Column({ type: "int" }) seq: number;

  @Column({ type: "int" }) attempt: number;

  @Column({ type: "varchar", length: 24 }) kind: CheckpointKind;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  cursor: Record<string, unknown>;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  payload: Record<string, unknown>;

  @Column({ name: "event_seq", type: "int", nullable: true })
  eventSeq: number | null;

  @Column({ name: "lease_fencing_token", type: "bigint", nullable: true })
  leaseFencingToken: string | null;

  @Column({
    name: "budget_reserved_ru",
    type: "numeric",
    precision: 18,
    scale: 4,
    nullable: true,
  })
  budgetReservedRu: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
