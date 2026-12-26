import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** `orchestration_graph.status`（chk_orch_graph_status）。 */
export const ORCHESTRATION_GRAPH_STATUSES = ["active", "archived"] as const;
export type OrchestrationGraphStatus =
  (typeof ORCHESTRATION_GRAPH_STATUSES)[number];

/**
 * P4-A · `orchestration_graph` 表：图定义（迁移 1790000000243，任务书 §2.2）。
 *
 * 图定义用 `dedupe_key` 幂等；`version` 只增不改，已启动 run 锁 graph_version。
 * 索引/唯一约束只在迁移 DDL 声明，实体不挂 @Index / @Unique（仓库惯例，
 * check-index-drift 校验）。列名 snake_case（DDL 原样），TS 属性 camelCase。
 */
@Entity("orchestration_graph")
export class OrchestrationGraph {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ type: "varchar", length: 128 }) name: string;

  @Column({ type: "int" }) version: number;

  @Column({ name: "owner_employee_id", type: "uuid" }) ownerEmployeeId: string;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  spec: Record<string, unknown>;

  @Column({
    name: "input_schema",
    type: "jsonb",
    nullable: true,
    default: () => "'{}'::jsonb",
  })
  inputSchema: Record<string, unknown> | null;

  @Column({ type: "varchar", length: 16, default: "active" })
  status: OrchestrationGraphStatus;

  @Column({ name: "dedupe_key", type: "varchar", length: 256 })
  dedupeKey: string;

  @Column({ name: "created_by", type: "int", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
