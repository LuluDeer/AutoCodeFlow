import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * Step-level evidence tag entity (`agent_step_tags`, migration 436).
 *
 * Conventions:
 *  - One row represents `(session_id, step_seq, user_id, tag)` — strictly isolated
 *    per user and deduplicated via unique index in migration 436;
 *  - `userId` is `integer` aligned with `users.id` (SERIAL);
 *  - All indexes (including the composite unique index) are declared exclusively
 *    in migration 436 DDL (NO `@Index` / `@Unique` decorators on this entity);
 *  - `note` is scrubbed via `sanitizeSecrets` before persistence.
 */
@Entity("agent_step_tags")
export class AgentStepTag {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** Target Agent session ID (`agent_sessions.id`, uuid). */
  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  /** 1-based step sequence number inside the session (`agent_steps.seq`). */
  @Column({ name: "step_seq", type: "integer" })
  stepSeq: number;

  /** Tag owner user ID (aligned with `users.id`, integer). */
  @Column({ name: "user_id", type: "integer" })
  userId: number;

  /** Normalized tag label (1..64 chars). */
  @Column({ name: "tag", type: "varchar", length: 64 })
  tag: string;

  /** Visual badge color token or hex string (1..24 chars, default `'blue'`). */
  @Column({ name: "color", type: "varchar", length: 24, default: "blue" })
  color: string;

  /** Optional secret-scrubbed evidence note (max 300 chars). */
  @Column({ name: "note", type: "varchar", length: 300, nullable: true })
  note: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
