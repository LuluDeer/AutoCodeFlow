import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { RoundtableDispatchStatus } from "./roundtable-room.entity";

/** Seat listening mode (R16): passive = only directed signals; active = also plain group messages. */
export const ROUNDTABLE_LISTEN_MODES = ["passive", "active"] as const;
export type RoundtableListenMode = (typeof ROUNDTABLE_LISTEN_MODES)[number];

/** Seat notification level (R16): all = every message; important = important/directed; none = muted. */
export const ROUNDTABLE_NOTIFICATION_LEVELS = [
  "all",
  "important",
  "none",
] as const;
export type RoundtableNotificationLevel =
  (typeof ROUNDTABLE_NOTIFICATION_LEVELS)[number];

/**
 * Roundtable participant entity (`roundtable_participants`, migration 444).
 *
 * Represents one seated digital employee (2..6 per room) along with its role
 * perspective, live dispatch telemetry, latency, and turn count.
 *
 * Conventions:
 *  - All indexes (including unique `(room_id, employee_id)`) are declared
 *    exclusively in migration 444 DDL (no `@Index` or `@Unique` decorators);
 *  - Participants never expose cross-employee private memories into the room.
 */
@Entity("roundtable_participants")
export class RoundtableParticipant {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** Parent roundtable room UUID (`ON DELETE CASCADE`). */
  @Column({ name: "room_id", type: "uuid" })
  roomId: string;

  /** Participating digital employee UUID. */
  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** Role perspective label inside this roundtable (e.g. SRE, Security, DBA). */
  @Column({ name: "role_label", type: "varchar", length: 80 })
  roleLabel: string;

  /** Display name shown in transcripts & `@mention` routing (scrubbed). */
  @Column({ name: "display_name", type: "varchar", length: 120 })
  displayName: string;

  /** Latest dispatch execution state (`idle|queued|speaking|replied|failed`). */
  @Column({
    name: "dispatch_status",
    type: "varchar",
    length: 24,
    default: "idle",
  })
  dispatchStatus: RoundtableDispatchStatus;

  /** Latency in milliseconds of the most recent specialist turn generation. */
  @Column({ name: "last_latency_ms", type: "integer", nullable: true })
  lastLatencyMs: number | null;

  /** Total number of turns contributed by this participant in this room. */
  @Column({ name: "turn_count", type: "integer", default: 0 })
  turnCount: number;

  /** Deterministic seating order inside the room (0-indexed). */
  @Column({ name: "sort_order", type: "integer", default: 0 })
  sortOrder: number;

  /** R16 seat listening mode (migration 460): passive | active (default active). */
  @Column({
    name: "listen_mode",
    type: "varchar",
    length: 16,
    default: "active",
  })
  listenMode: RoundtableListenMode;

  /** R16 seat notification level (migration 460): all | important | none (default all). */
  @Column({
    name: "notification_level",
    type: "varchar",
    length: 16,
    default: "all",
  })
  notificationLevel: RoundtableNotificationLevel;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
