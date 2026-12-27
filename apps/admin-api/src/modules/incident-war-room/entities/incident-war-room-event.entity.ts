import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** Allowed operational timeline event categories inside an incident war room. */
export const INCIDENT_WAR_ROOM_EVENT_KINDS = [
  "alert",
  "triage",
  "mitigation",
  "approval",
  "decision",
  "status_change",
  "note",
] as const;
export type IncidentWarRoomEventKind =
  (typeof INCIDENT_WAR_ROOM_EVENT_KINDS)[number];

/**
 * Chronological incident timeline event (`incident_war_room_events`, migration 438).
 *
 * Conventions:
 *  - `actorUserId` is `integer` aligned with `users.id` (SERIAL);
 *  - `actorEmployeeId` is `uuid` aligned with digital employee IDs;
 *  - All indexes are declared exclusively in migration 438 DDL (no `@Index` or
 *    `@Unique` decorators on this entity, preserving `check-index-drift`).
 */
@Entity("incident_war_room_events")
export class IncidentWarRoomEvent {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** Parent war room UUID (`ON DELETE CASCADE`). */
  @Column({ name: "war_room_id", type: "uuid" })
  warRoomId: string;

  /** Timeline event classification. */
  @Column({ name: "event_kind", type: "varchar", length: 32 })
  eventKind: IncidentWarRoomEventKind;

  /** Concise event headline (1..240 chars, scrubbed). */
  @Column({ name: "title", type: "varchar", length: 240 })
  title: string;

  /** Event detail body / evidence notes (scrubbed). */
  @Column({ name: "detail", type: "text", default: "" })
  detail: string;

  /** Optional correlation reference (e.g. execution ID, alert rule, approval ID). */
  @Column({ name: "source_ref", type: "varchar", length: 160, nullable: true })
  sourceRef: string | null;

  /** Human operator user ID (aligned with `users.id`, integer). */
  @Column({ name: "actor_user_id", type: "integer", nullable: true })
  actorUserId: number | null;

  /** Optional digital employee UUID associated with this event. */
  @Column({ name: "actor_employee_id", type: "uuid", nullable: true })
  actorEmployeeId: string | null;

  /** Operational timestamp when the event occurred. */
  @Column({ name: "occurred_at", type: "timestamptz" })
  occurredAt: Date;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
