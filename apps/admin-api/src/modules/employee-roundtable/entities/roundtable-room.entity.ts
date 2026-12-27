import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** Moderator dispatch modes for multi-digital-employee roundtables. */
export const ROUNDTABLE_MODERATOR_MODES = [
  "mention",
  "round_robin",
  "debate",
] as const;
export type RoundtableModeratorMode =
  (typeof ROUNDTABLE_MODERATOR_MODES)[number];

/** Lifecycle states for a technical roundtable decision room. */
export const ROUNDTABLE_ROOM_STATUSES = [
  "active",
  "concluded",
  "archived",
] as const;
export type RoundtableRoomStatus = (typeof ROUNDTABLE_ROOM_STATUSES)[number];

/** Live dispatch telemetry states per participating digital employee. */
export const ROUNDTABLE_DISPATCH_STATUSES = [
  "idle",
  "queued",
  "speaking",
  "replied",
  "failed",
] as const;
export type RoundtableDispatchStatus =
  (typeof ROUNDTABLE_DISPATCH_STATUSES)[number];

/** Structured action item extracted into roundtable Decision Minutes. */
export interface RoundtableMinutesActionItem {
  id: string;
  title: string;
  ownerEmployeeId: string | null;
  ownerLabel: string;
  priority: "high" | "medium" | "low";
  sourceTurnId: string | null;
}

/** Per-participant contribution telemetry inside Decision Minutes. */
export interface RoundtableMinutesParticipantStat {
  employeeId: string;
  displayName: string;
  roleLabel: string;
  turnCount: number;
  dispatchStatus: RoundtableDispatchStatus;
  lastLatencyMs: number | null;
  stances: {
    support: number;
    concern: number;
    proposal: number;
    neutral: number;
  };
}

/** Structured Decision Minutes persisted in `roundtable_rooms.minutes_json`. */
export interface RoundtableMinutes {
  schemaVersion: "roundtable-minutes.v1";
  roomId: string;
  title: string;
  topic: string;
  moderatorMode: RoundtableModeratorMode;
  roundsCompleted: number;
  generatedAt: string;
  summary: string;
  consensus: string[];
  dissents: string[];
  risks: string[];
  actionItems: RoundtableMinutesActionItem[];
  participantStats: RoundtableMinutesParticipantStat[];
  markdown: string;
  contentSha256: string;
  scrubbed: true;
}

/**
 * Roundtable decision room entity (`roundtable_rooms`, migration 444).
 *
 * Conventions:
 *  - `createdBy` is `integer` aligned with `users.id` (SERIAL, never `uuid`);
 *  - All indexes are declared exclusively in migration 444 DDL (no `@Index`
 *    or `@Unique` decorators on this entity, preserving `check-index-drift`);
 *  - All text fields (`title`, `topic`, `minutesJson`) are scrubbed via
 *    `sanitizeSecrets` prior to persistence.
 */
@Entity("roundtable_rooms")
export class RoundtableRoom {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** Optional project scope (null = creator/admin scoped). */
  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** Concise technical roundtable title (1..200 chars, scrubbed). */
  @Column({ name: "title", type: "varchar", length: 200 })
  title: string;

  /** Detailed incident/release/security decision topic (scrubbed). */
  @Column({ name: "topic", type: "text" })
  topic: string;

  /** Routing strategy (`mention` | `round_robin` | `debate`). */
  @Column({
    name: "moderator_mode",
    type: "varchar",
    length: 24,
    default: "mention",
  })
  moderatorMode: RoundtableModeratorMode;

  /** Hard upper bound on discussion rounds (1..20, default 6). */
  @Column({ name: "max_rounds", type: "integer", default: 6 })
  maxRounds: number;

  /** Number of completed human-initiated rounds so far (0..maxRounds). */
  @Column({ name: "current_round", type: "integer", default: 0 })
  currentRound: number;

  /** Lifecycle state (`active` | `concluded` | `archived`). */
  @Column({ name: "status", type: "varchar", length: 24, default: "active" })
  status: RoundtableRoomStatus;

  /** Persisted structured Decision Minutes JSON once concluded. */
  @Column({ name: "minutes_json", type: "jsonb", nullable: true })
  minutesJson: RoundtableMinutes | null;

  /** SHA-256 hex digest of scrubbed `minutesJson.markdown`. */
  @Column({
    name: "minutes_sha256",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  minutesSha256: string | null;

  /** Creator user ID (aligned with `users.id`, integer). */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  /** Timestamp when the room transitioned to `concluded`. */
  @Column({ name: "concluded_at", type: "timestamptz", nullable: true })
  concludedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
