import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** `agent_run.state`（chk_agent_run_state）。 */
export const AGENT_RUN_STATES = [
  "created",
  "running",
  "paused",
  "succeeded",
  "failed",
  "cancelled",
] as const;
export type AgentRunState = (typeof AGENT_RUN_STATES)[number];

/**
 * P4-A · `agent_run` 表：agent 节点的一次执行（迁移 1790000000244，任务书 §2.3）。
 *
 * `session_id` / `thread_id` 可空（脚本节点、未起会话的排队节点）；进入 running
 * 前必须补齐。索引/唯一约束只在迁移 DDL 声明，实体不挂 @Index / @Unique
 * （仓库惯例，check-index-drift 校验）。列名 snake_case（DDL 原样），
 * TS 属性 camelCase。
 */
@Entity("agent_run")
export class AgentRun {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "node_run_id", type: "uuid" }) nodeRunId: string;

  @Column({ name: "work_item_id", type: "uuid" }) workItemId: string;

  @Column({ name: "employee_id", type: "uuid" }) employeeId: string;

  @Column({ name: "clone_id", type: "uuid", nullable: true })
  cloneId: string | null;

  @Column({ name: "session_id", type: "uuid", nullable: true })
  sessionId: string | null;

  @Column({ name: "thread_id", type: "uuid", nullable: true })
  threadId: string | null;

  @Column({ type: "int" }) attempt: number;

  @Column({ type: "varchar", length: 16, default: "created" })
  state: AgentRunState;

  @Column({ name: "idempotency_key", type: "varchar", length: 256 })
  idempotencyKey: string;

  @Column({
    name: "input_snapshot",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  inputSnapshot: Record<string, unknown>;

  @Column({ type: "jsonb", nullable: true })
  output: Record<string, unknown> | null;

  @Column({ name: "checkpoint_seq", type: "int", default: 0 })
  checkpointSeq: number;

  @Column({ name: "error_code", type: "varchar", length: 64, nullable: true })
  errorCode: string | null;

  @Column({ name: "started_at", type: "timestamptz", nullable: true })
  startedAt: Date | null;

  @Column({ name: "finished_at", type: "timestamptz", nullable: true })
  finishedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
