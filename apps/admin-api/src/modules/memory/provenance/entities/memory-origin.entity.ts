import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * Wave 21（w21-memory-provenance）：记忆来源血缘账本 `memory_origins`（迁移 360）。
 *
 * 一行 = 一条记忆的一个来源（来源会话 + 消息序号 + 来源实体）。同一条记忆
 * 可以有多个来源：合并后保留多方出处（见 memory-provenance.util.ts 的
 * mergeOriginSets），按源会话遗忘时靠本表反查命中的 memoryId。
 *
 * 索引命名与迁移 DDL 逐字一致（scripts/check-index-drift.mjs 静态比对）。
 */
@Entity("memory_origins")
@Index("idx_memory_origins_memoryId", ["memoryId"])
@Index("idx_memory_origins_sessionId", ["sessionId"])
export class MemoryOrigin {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  memoryId: string;

  @Column({ type: "uuid" })
  sessionId: string;

  /** 来源会话里的消息序号；非消息型来源可为空。 */
  @Column({ type: "int", nullable: true })
  messageSeq: number | null;

  /** 来源类型（如 message / episode / consolidation）。 */
  @Column({ type: "varchar", length: 32 })
  sourceType: string;

  /** 来源实体 id（与 sourceType 配对）；无则空。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  sourceId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
