import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const SOURCE_INVESTIGATION_KINDS = [
  "github",
  "gitlab",
  "jira",
  "sentry",
  "generic_rest",
] as const;

export type SourceInvestigationKind =
  (typeof SOURCE_INVESTIGATION_KINDS)[number];

export const SOURCE_INVESTIGATION_STATUSES = [
  "active",
  "paused_drift",
  "completed",
  "written_back",
  "closed",
] as const;

export type SourceInvestigationStatus =
  (typeof SOURCE_INVESTIGATION_STATUSES)[number];

export const SOURCE_INVESTIGATION_AUDIT_RESOURCE =
  "source_investigation_run" as const;

export const SOURCE_INVESTIGATION_AUDIT_ACTIONS = {
  CREATE: "source_investigation.create",
  RECONCILE: "source_investigation.reconcile",
  RESUME: "source_investigation.resume",
  WRITEBACK_EXECUTE: "source_investigation.writeback_execute",
} as const;

/**
 * Snapshot of external issue/alert facts captured at run start or during
 * mid-run drift reconciliation.
 */
export interface ExternalSourceFacts {
  state?: string | null;
  assignee?: string | null;
  assigneeIsBot?: boolean;
  priority?: string | null;
  labels?: string[];
  updatedAt?: string | null;
  [key: string]: unknown;
}

/**
 * External issue/alert auto-investigation run entity (`source_investigation_runs`,
 * Migration 445).
 *
 * Invariants:
 *  - `createdBy` is `integer NULL` aligned with `users.id` (NEVER uuid);
 *  - All indexes are declared exclusively in Migration 445 DDL (ZERO `@Index`
 *    or `@Unique` decorators on this entity).
 */
@Entity("source_investigation_runs")
export class SourceInvestigationRun {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "source_kind", type: "varchar", length: 32 })
  sourceKind: SourceInvestigationKind;

  @Column({ name: "external_item_key", type: "varchar", length: 160 })
  externalItemKey: string;

  @Column({
    name: "external_url",
    type: "varchar",
    length: 512,
    nullable: true,
  })
  externalUrl: string | null;

  @Column({ name: "title", type: "varchar", length: 240 })
  title: string;

  @Column({ name: "session_id", type: "uuid", nullable: true })
  sessionId: string | null;

  @Column({ name: "employee_id", type: "uuid", nullable: true })
  employeeId: string | null;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  @Column({
    name: "status",
    type: "varchar",
    length: 24,
    default: "active",
  })
  status: SourceInvestigationStatus;

  @Column({
    name: "start_facts_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  startFactsJson: ExternalSourceFacts;

  @Column({
    name: "latest_facts_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  latestFactsJson: ExternalSourceFacts;

  @Column({ name: "reconcile_stop_reason", type: "text", nullable: true })
  reconcileStopReason: string | null;

  @Column({ name: "draft_writeback_comment", type: "text", nullable: true })
  draftWritebackComment: string | null;

  @Column({
    name: "draft_target_status",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  draftTargetStatus: string | null;

  /** Aligned with `users.id` (integer primary key, NEVER uuid). */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
