import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * P4-A · `orchestration_edge` 表：显式图边（迁移 1790000000243，任务书 §2.2）。
 *
 * 边是编排事实源，`branch_key` / `condition` 不写进 `Task.dependencies`
 * （ADR-050）。索引/唯一约束只在迁移 DDL 声明，实体不挂 @Index / @Unique
 * （仓库惯例，check-index-drift 校验）。列名 snake_case（DDL 原样），
 * TS 属性 camelCase。
 */
@Entity("orchestration_edge")
export class OrchestrationEdge {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "graph_id", type: "uuid" }) graphId: string;

  @Column({ name: "from_node_id", type: "uuid" }) fromNodeId: string;

  @Column({ name: "to_node_id", type: "uuid" }) toNodeId: string;

  @Column({ name: "branch_key", type: "varchar", length: 64, nullable: true })
  branchKey: string | null;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  condition: Record<string, unknown>;

  @Column({
    name: "input_mapping",
    type: "jsonb",
    nullable: true,
    default: () => "'{}'::jsonb",
  })
  inputMapping: Record<string, unknown> | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
