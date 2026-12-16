import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** `orchestration_run.state`（chk_orch_run_state）。 */
export const ORCHESTRATION_RUN_STATES = [
  "created",
  "running",
  "paused",
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
] as const;
export type OrchestrationRunState = (typeof ORCHESTRATION_RUN_STATES)[number];

/**
 * P4-A · `orchestration_run` 表：一次图运行实例（迁移 1790000000244，任务书 §2.3）。
 *
 * run 用 `idempotency_key` 幂等；`graph_version` 锁定图版本，不回写历史 run。
 * 索引/唯一约束只在迁移 DDL 声明，实体不挂 @Index / @Unique（仓库惯例，
 * check-index-drift 校验）。列名 snake_case（DDL 原样），TS 属性 camelCase。
 */
@Entity("orchestration_run")
export class OrchestrationRun {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "graph_id", type: "uuid" }) graphId: string;

  @Column({ name: "graph_version", type: "int" }) graphVersion: number;

  @Column({ name: "root_work_item_id", type: "uuid" }) rootWorkItemId: string;

  @Column({ name: "trace_id", type: "varchar", length: 128 }) traceId: string;

  @Column({ type: "varchar", length: 16, default: "created" })
  state: OrchestrationRunState;

  @Column({ name: "idempotency_key", type: "varchar", length: 256 })
  idempotencyKey: string;

  @Column({
    name: "context_snapshot",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  contextSnapshot: Record<string, unknown>;

  @Column({ name: "started_at", type: "timestamptz", nullable: true })
  startedAt: Date | null;

  @Column({ name: "finished_at", type: "timestamptz", nullable: true })
  finishedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
