import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * W19-compaction：`agent_session_compactions` 账本（迁移 1790000000338）。
 *
 * 一行 = 一次摘要式上下文压缩：把 seq ∈ [startSeq, endSeq] 中列在
 * `shadowedSeqs` 的步骤交给 summaryText 替代。原 agent_steps 行不改，
 * 账本只记「哪些步被这一条摘要遮蔽」。
 */
@Entity("agent_session_compactions")
@Index("idx_agent_session_compactions_sessionId_createdAt", [
  "sessionId",
  "createdAt",
])
export class AgentSessionCompaction {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  sessionId: string;

  @Column({ type: "int" })
  startSeq: number;

  @Column({ type: "int" })
  endSeq: number;

  @Column({ type: "jsonb", default: () => "'[]'" })
  shadowedSeqs: number[];

  @Column({ type: "text" })
  summaryText: string;

  @Column({ type: "int" })
  tokenBefore: number;

  @Column({ type: "int" })
  tokenAfter: number;

  @Column({ type: "varchar", length: 128, nullable: true })
  model: string | null;

  @Column({ type: "varchar", length: 16, default: "ok" })
  status: string;

  /** 触发者（`user:<username>` 或内部标识；可空）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
