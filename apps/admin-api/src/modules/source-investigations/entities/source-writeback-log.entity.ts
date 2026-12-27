import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

export const SOURCE_WRITEBACK_ORIGINS = ["manual", "rule"] as const;

export type SourceWritebackOrigin = (typeof SOURCE_WRITEBACK_ORIGINS)[number];

export const SOURCE_WRITEBACK_OUTCOMES = [
  "preview",
  "succeeded",
  "failed",
  "blocked",
] as const;

export type SourceWritebackOutcome = (typeof SOURCE_WRITEBACK_OUTCOMES)[number];

/**
 * Append-only governed writeback execution log entity (`source_writeback_logs`,
 * Migration 445).
 *
 * Invariants:
 *  - Rows are strictly append-only in service logic (never updated or deleted
 *    directly; parent cascade handles cleanup via FK `ON DELETE CASCADE`);
 *  - `executedBy` is `integer NULL` aligned with `users.id` (NEVER uuid);
 *  - `redactedComment` ALWAYS passes through `sanitizeSecrets` before persistence;
 *  - All indexes are declared exclusively in Migration 445 DDL (ZERO `@Index`
 *    or `@Unique` decorators on this entity).
 */
@Entity("source_writeback_logs")
export class SourceWritebackLog {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** Parent investigation UUID (`FK ON DELETE CASCADE`). */
  @Column({ name: "investigation_id", type: "uuid" })
  investigationId: string;

  @Column({
    name: "origin",
    type: "varchar",
    length: 24,
    default: "manual",
  })
  origin: SourceWritebackOrigin;

  @Column({ name: "target_url", type: "varchar", length: 512, nullable: true })
  targetUrl: string | null;

  @Column({ name: "payload_sha256", type: "varchar", length: 64 })
  payloadSha256: string;

  @Column({ name: "redacted_comment", type: "text" })
  redactedComment: string;

  @Column({
    name: "target_status",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  targetStatus: string | null;

  @Column({ name: "dry_run", type: "boolean", default: false })
  dryRun: boolean;

  @Column({ name: "http_status", type: "integer", nullable: true })
  httpStatus: number | null;

  @Column({ name: "outcome", type: "varchar", length: 24 })
  outcome: SourceWritebackOutcome;

  /** Aligned with `users.id` (integer primary key, NEVER uuid). */
  @Column({ name: "executed_by", type: "integer", nullable: true })
  executedBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
