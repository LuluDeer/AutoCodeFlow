import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { AgentSessionCheckpointSnapshot } from "../agent-checkpoint-snapshot";

/**
 * W19 checkpoint slice：会话步级检查点。
 *
 * 一行 = 某会话在某一时刻的**只读**快照（`snapshotJson` 存当时的 steps 摘要）。
 * 创建检查点 / rewind / fork 都只往本表 + 新会话写，绝不改源会话的任何行。
 */
@Entity("agent_session_checkpoints")
@Index("idx_agent_session_checkpoints_sessionId_createdAt", [
  "sessionId",
  "createdAt",
])
@Index("idx_agent_session_checkpoints_sessionId_seq", ["sessionId", "seq"])
export class AgentSessionCheckpoint {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  sessionId: string;

  /** 创建检查点时源会话的最大 step seq；空会话为 0。 */
  @Column({ type: "int" })
  seq: number;

  @Column({ type: "varchar", length: 200, nullable: true })
  label: string | null;

  /** 有界快照：steps（seq/role/content/toolCalls 摘要）+ messageCount。 */
  @Column({ type: "jsonb" })
  snapshotJson: AgentSessionCheckpointSnapshot;

  /** 创建者（`user:<username>` / `user:<id>`）；内部无主体调用为 null。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
