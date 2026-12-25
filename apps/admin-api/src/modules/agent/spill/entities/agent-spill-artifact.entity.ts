import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * Wave 21（w21-spill）：`agent_spill_artifacts` 的 TypeORM 投影（迁移 356）。
 *
 * 一行 = 一次大工具结果的溢写记录：`path` 是受控目录下按 id 派生的绝对路径
 * （0600），`bytes` / `sha256` 是全文的 UTF-8 字节数与摘要，`expiresAt` 为空
 * 表示不过期。`toolCallId` / `toolName` 只做展示与追溯，不参与鉴权。
 */
@Entity("agent_spill_artifacts")
@Index("idx_agent_spill_artifacts_sessionId_createdAt", [
  "sessionId",
  "createdAt",
])
export class AgentSpillArtifact {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  sessionId: string;

  @Column({ type: "varchar", length: 128, nullable: true })
  toolCallId: string | null;

  @Column({ type: "varchar", length: 128, nullable: true })
  toolName: string | null;

  @Column({ type: "varchar", length: 1024 })
  path: string;

  @Column({ type: "int" })
  bytes: number;

  @Column({ type: "varchar", length: 64 })
  sha256: string;

  @Column({ type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
