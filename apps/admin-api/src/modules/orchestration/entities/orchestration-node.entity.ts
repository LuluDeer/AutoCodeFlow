import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** `orchestration_node.node_type`（chk_orch_node_type）：七类封闭值域。 */
export const ORCHESTRATION_NODE_TYPES = [
  "script",
  "sop",
  "agent_run",
  "employee_node",
  "human_approval",
  "wait_event",
  "merge_decision",
] as const;
export type OrchestrationNodeType = (typeof ORCHESTRATION_NODE_TYPES)[number];

/**
 * `join_policy`（chk_orch_node_join）：仅 `employee_node` / `merge_decision`
 * 节点允许非空；`all` / `any` / `brain` 三策略。
 */
export const JOIN_POLICIES = ["all", "any", "brain"] as const;
export type JoinPolicy = (typeof JOIN_POLICIES)[number];

/**
 * P4-A · `orchestration_node` 表：图节点定义（迁移 1790000000243，任务书 §2.2）。
 *
 * `node_key` 只在单图内唯一（uq_orch_node_key），跨图可重名。join 策略存本表，
 * 不写进 `Task.dependencies`（ADR-050）。索引/唯一约束只在迁移 DDL 声明，
 * 实体不挂 @Index / @Unique（仓库惯例，check-index-drift 校验）。列名
 * snake_case（DDL 原样），TS 属性 camelCase。
 */
@Entity("orchestration_node")
export class OrchestrationNode {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "graph_id", type: "uuid" }) graphId: string;

  @Column({ name: "node_key", type: "varchar", length: 64 }) nodeKey: string;

  @Column({ name: "node_type", type: "varchar", length: 24 })
  nodeType: OrchestrationNodeType;

  @Column({ name: "join_policy", type: "varchar", length: 8, nullable: true })
  joinPolicy: JoinPolicy | null;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  config: Record<string, unknown>;

  @Column({ name: "sla_ms", type: "int", nullable: true }) slaMs: number | null;

  @Column({ name: "max_attempts", type: "int", default: 1 })
  maxAttempts: number;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
