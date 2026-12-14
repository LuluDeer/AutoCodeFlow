import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** `orchestration_intervention.action`（chk_orch_intervention_action）。 */
export const ORCHESTRATION_INTERVENTION_ACTIONS = [
  "pause",
  "resume",
  "retry",
  "reassign",
  "takeover",
  "cancel",
] as const;
export type OrchestrationInterventionAction =
  (typeof ORCHESTRATION_INTERVENTION_ACTIONS)[number];

/**
 * P4-A · `orchestration_intervention` 表：人工干预留痕（迁移 1790000000245，任务书 §2.4）。
 *
 * 每次 pause / retry / reassign / takeover 写一条，带 before_state / after_state；
 * 同一 idempotency_key 重复提交只返回原行。索引/唯一约束只在迁移 DDL 声明，
 * 实体不挂 @Index / @Unique（仓库惯例，check-index-drift 校验）。列名
 * snake_case（DDL 原样），TS 属性 camelCase。
 */
@Entity("orchestration_intervention")
export class OrchestrationIntervention {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "run_id", type: "uuid" }) runId: string;

  @Column({ name: "node_run_id", type: "uuid", nullable: true })
  nodeRunId: string | null;

  @Column({ type: "varchar", length: 16 })
  action: OrchestrationInterventionAction;

  @Column({ name: "actor_user_id", type: "int" }) actorUserId: number;

  @Column({ name: "actor_employee_id", type: "uuid", nullable: true })
  actorEmployeeId: string | null;

  @Column({ name: "from_employee_id", type: "uuid", nullable: true })
  fromEmployeeId: string | null;

  @Column({ name: "to_employee_id", type: "uuid", nullable: true })
  toEmployeeId: string | null;

  @Column({ type: "text" }) reason: string;

  @Column({ name: "idempotency_key", type: "varchar", length: 256 })
  idempotencyKey: string;

  @Column({ name: "before_state", type: "varchar", length: 16 })
  beforeState: string;

  @Column({ name: "after_state", type: "varchar", length: 16 })
  afterState: string;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
