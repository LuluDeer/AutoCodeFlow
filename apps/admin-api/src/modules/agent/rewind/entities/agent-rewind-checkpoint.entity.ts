import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

export const AGENT_REWIND_CHECKPOINT_KINDS = [
  "manual",
  "pre_tool",
  "post_plan",
  "auto",
] as const;

export type AgentRewindCheckpointKind =
  (typeof AGENT_REWIND_CHECKPOINT_KINDS)[number];

/**
 * 会话步级回溯检查点实体（`agent_rewind_checkpoints`，迁移 `1790000000430`）。
 *
 * 约定：
 *  - 全部索引均在迁移 DDL 中声明，实体侧不声明 `@Index`；
 *  - `createdBy` 对齐 `users.id`（integer，可空）；
 *  - 锚定到会话内的有效 `stepSeq`，记录截至该步的摘要与产出物列表，供回溯影响预览与
 *    非破坏性分支回溯复用。
 */
@Entity("agent_rewind_checkpoints")
export class AgentRewindCheckpoint {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  @Column({ name: "step_seq", type: "integer" })
  stepSeq: number;

  @Column({ name: "label", type: "varchar", length: 160 })
  label: string;

  @Column({ name: "kind", type: "varchar", length: 24, default: "manual" })
  kind: AgentRewindCheckpointKind;

  @Column({ name: "summary", type: "text", nullable: true })
  summary: string | null;

  @Column({
    name: "affected_artifacts",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  affectedArtifacts: string[];

  @Column({
    name: "metadata",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  metadata: Record<string, unknown>;

  /** 创建人用户 ID（对齐 `users.id`，integer，内部或未知主体为 null）。 */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
