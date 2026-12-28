import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * W49-5-ORCH-BE · `orchestration_graph_revisions` 表：编排图不可变版本快照
 * （迁移 `1790000000412`）。
 *
 * 约定：
 *  - 一行 = 单张编排图在某一版本号上的不可变声明式快照；
 *  - 全部索引与唯一约束 `(graph_id, version)` 均只在迁移 DDL 声明，实体不挂 `@Index` / `@Unique`
 *    （对齐仓库 `check-index-drift` 纪律）；
 *  - 物理列名全部 snake_case，TS 属性 camelCase；`actor_user_id` 为 `integer` 对齐 `users.id`。
 */
@Entity("orchestration_graph_revisions")
export class OrchestrationGraphRevision {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "graph_id", type: "uuid" })
  graphId: string;

  @Column({ name: "version", type: "integer" })
  version: number;

  @Column({ name: "snapshot_json", type: "jsonb" })
  snapshotJson: Record<string, unknown>;

  @Column({ name: "change_note", type: "varchar", length: 500, nullable: true })
  changeNote: string | null;

  @Column({ name: "actor_user_id", type: "integer", nullable: true })
  actorUserId: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
