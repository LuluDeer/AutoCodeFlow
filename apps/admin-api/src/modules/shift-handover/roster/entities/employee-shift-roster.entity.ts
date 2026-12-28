import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** Supported operational SRE/Ops duty role slots for digital employees. */
export const SHIFT_ROLE_SLOTS = [
  "primary_oncall",
  "secondary_backup",
  "release_watch",
  "security_watch",
  "night_ops",
] as const;

export type ShiftRoleSlot = (typeof SHIFT_ROLE_SLOTS)[number];

/**
 * Digital employee 24x7 shift roster schedule (`employee_shift_rosters`, migration 449).
 *
 * Conventions:
 *  - `createdBy` is `integer` aligned with `users.id` (SERIAL / `AuthUser.id`);
 *  - All indexes are declared exclusively in migration 449 DDL (no `@Index` or
 *    `@Unique` decorators on this entity, preserving `check-index-drift`);
 *  - `daysOfWeek` stores sorted unique day indices `0..6` (`0=Sun..6=Sat`);
 *  - `endMinute <= startMinute` represents an overnight wrap into the next day;
 *  - Free-text columns (`name`, `handoffChannel`) are scrubbed via
 *    `sanitizeSecrets` (redaction before truncation) prior to persistence.
 */
@Entity("employee_shift_rosters")
export class EmployeeShiftRoster {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** Human-readable operational shift label (1..160 chars, scrubbed). */
  @Column({ name: "name", type: "varchar", length: 160 })
  name: string;

  /** Optional project scope (null = creator/admin scoped). */
  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** Assigned digital employee UUID (`employee.id`). */
  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** Operational duty slot (`primary_oncall` | `secondary_backup` | `release_watch` | `security_watch` | `night_ops`). */
  @Column({
    name: "role_slot",
    type: "varchar",
    length: 64,
    default: "primary_oncall",
  })
  roleSlot: ShiftRoleSlot;

  /** IANA timezone identifier in which `daysOfWeek`/`startMinute`/`endMinute` are expressed. */
  @Column({ name: "timezone", type: "varchar", length: 64, default: "UTC" })
  timezone: string;

  /** Active weekdays in `timezone` (`0=Sun..6=Sat`, sorted unique integers). */
  @Column({
    name: "days_of_week",
    type: "jsonb",
    default: () => "'[1,2,3,4,5]'::jsonb",
  })
  daysOfWeek: number[];

  /** Shift start time in minutes from local midnight (`0..1439`). */
  @Column({ name: "start_minute", type: "integer" })
  startMinute: number;

  /** Shift end time in minutes from local midnight (`1..1440`; `<= startMinute` wraps overnight). */
  @Column({ name: "end_minute", type: "integer" })
  endMinute: number;

  /** Whether this shift participates in active 7x24 coverage evaluation. */
  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  /** Optional operational channel destination for shift handoff briefings (scrubbed). */
  @Column({
    name: "handoff_channel",
    type: "varchar",
    length: 120,
    nullable: true,
  })
  handoffChannel: string | null;

  /** Creator user ID (aligned with `users.id`, integer). */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
