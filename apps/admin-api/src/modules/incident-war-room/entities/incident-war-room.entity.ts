import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** Incident severity levels ordered from highest to lowest operational impact. */
export const INCIDENT_SEVERITIES = ["SEV1", "SEV2", "SEV3", "SEV4"] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];

/** Incident war-room operational lifecycle states. */
export const INCIDENT_WAR_ROOM_STATUSES = [
  "open",
  "mitigating",
  "monitoring",
  "resolved",
] as const;
export type IncidentWarRoomStatus = (typeof INCIDENT_WAR_ROOM_STATUSES)[number];

/** Follow-up remediation action item categories. */
export const INCIDENT_ACTION_ITEM_KINDS = [
  "sop",
  "monitor",
  "patch",
  "config",
] as const;
export type IncidentActionItemKind =
  (typeof INCIDENT_ACTION_ITEM_KINDS)[number];

/** Remediation action item completion states. */
export const INCIDENT_ACTION_ITEM_STATUSES = ["open", "done"] as const;
export type IncidentActionItemStatus =
  (typeof INCIDENT_ACTION_ITEM_STATUSES)[number];

/** Structured remediation action item stored inside `incident_war_rooms.action_items`. */
export interface IncidentActionItem {
  id: string;
  title: string;
  kind: IncidentActionItemKind;
  status: IncidentActionItemStatus;
  ownerNote?: string;
  targetRef?: string;
}

/**
 * Incident war-room entity (`incident_war_rooms`, migration 438).
 *
 * Conventions:
 *  - `leadUserId` and `createdBy` are `integer` aligned with `users.id` (SERIAL);
 *  - All indexes are declared exclusively in migration 438 DDL (no `@Index` or
 *    `@Unique` decorators on this entity, preserving `check-index-drift`);
 *  - All free-text columns (`title`, `summary`, `actionItems[*].*`) are scrubbed
 *    via `sanitizeSecrets` (redaction before truncation) before persistence.
 */
@Entity("incident_war_rooms")
export class IncidentWarRoom {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** Optional project scope (null = creator/lead/admin scoped). */
  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** Concise incident title (1..200 chars, scrubbed). */
  @Column({ name: "title", type: "varchar", length: 200 })
  title: string;

  /** Severity tier (`SEV1`..`SEV4`). */
  @Column({ name: "severity", type: "varchar", length: 16, default: "SEV2" })
  severity: IncidentSeverity;

  /** Current lifecycle status (`open` | `mitigating` | `monitoring` | `resolved`). */
  @Column({ name: "status", type: "varchar", length: 24, default: "open" })
  status: IncidentWarRoomStatus;

  /** Operational incident summary / impact notes (scrubbed). */
  @Column({ name: "summary", type: "text", default: "" })
  summary: string;

  /** Incident commander / lead user ID (aligned with `users.id`, integer). */
  @Column({ name: "lead_user_id", type: "integer", nullable: true })
  leadUserId: number | null;

  /** Linked task execution IDs. */
  @Column({
    name: "linked_execution_ids",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  linkedExecutionIds: string[];

  /** Linked agent session IDs. */
  @Column({
    name: "linked_session_ids",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  linkedSessionIds: string[];

  /** Linked multi-agent orchestration run IDs. */
  @Column({
    name: "linked_orchestration_run_ids",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  linkedOrchestrationRunIds: string[];

  /** Linked SOP IDs used for response or remediation. */
  @Column({
    name: "linked_sop_ids",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  linkedSopIds: string[];

  /** Participating digital employee IDs. */
  @Column({
    name: "participating_employee_ids",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  participatingEmployeeIds: string[];

  /** Remediation and follow-up action items checklist. */
  @Column({
    name: "action_items",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  actionItems: IncidentActionItem[];

  /** Creator user ID (aligned with `users.id`, integer). */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  /** Timestamp automatically stamped when status transitions to `resolved`. */
  @Column({ name: "resolved_at", type: "timestamptz", nullable: true })
  resolvedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
