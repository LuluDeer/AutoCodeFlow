import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * Persisted digital employee shift handoff briefing (`employee_shift_handoff_briefs`, migration 449).
 *
 * Conventions:
 *  - `createdBy` is `integer` aligned with `users.id` (SERIAL / `AuthUser.id`);
 *  - All indexes are declared exclusively in migration 449 DDL (no `@Index` or
 *    `@Unique` decorators on this entity, preserving `check-index-drift`);
 *  - `summaryMarkdown` and `briefJson` are fully secret-scrubbed before persistence;
 *  - `contentSha256` stores the 64-char lowercase hex SHA-256 of UTF-8 `summaryMarkdown`.
 */
@Entity("employee_shift_handoff_briefs")
export class EmployeeShiftHandoffBrief {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** Optional project scope for this handoff briefing. */
  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** Outgoing digital employee UUID (nullable when starting a fresh watch). */
  @Column({ name: "outgoing_employee_id", type: "uuid", nullable: true })
  outgoingEmployeeId: string | null;

  /** Incoming digital employee UUID assuming operational watch. */
  @Column({ name: "incoming_employee_id", type: "uuid" })
  incomingEmployeeId: string;

  /** Lookback window in hours used to gather operational telemetry (1..168, default 12). */
  @Column({ name: "window_hours", type: "integer", default: 12 })
  windowHours: number;

  /** Deterministically rendered and secret-scrubbed Markdown shift handoff briefing. */
  @Column({ name: "summary_markdown", type: "text", default: "" })
  summaryMarkdown: string;

  /** Structured JSON snapshot matching `ShiftHandoffBriefJsonDto`. */
  @Column({
    name: "brief_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  briefJson: Record<string, unknown>;

  /** 64-character lowercase hex SHA-256 digest of UTF-8 `summaryMarkdown`. */
  @Column({ name: "content_sha256", type: "varchar", length: 64 })
  contentSha256: string;

  /** Operator user ID who generated the briefing (aligned with `users.id`, integer). */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
