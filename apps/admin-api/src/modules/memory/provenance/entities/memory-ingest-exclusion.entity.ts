import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * Wave 21（w21-memory-provenance）：记忆摄入排除 `memory_ingest_exclusions`
 * （迁移 360）。
 *
 * 一行 = 一个被按源遗忘的会话。sessionId 唯一：再次遗忘同一会话幂等复用；
 * 摄入前调 `MemoryProvenanceService.isExcluded(sessionId)`，为真则不得再摄入。
 */
@Entity("memory_ingest_exclusions")
@Index("uq_memory_ingest_exclusions_sessionId", ["sessionId"], {
  unique: true,
})
export class MemoryIngestExclusion {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  sessionId: string;

  /** 遗忘原因（≤500 字）；未提供为 NULL。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  reason: string | null;

  /** 操作者标识（用户 id 的字符串形态 / user:<username>）；系统调用为 NULL。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
