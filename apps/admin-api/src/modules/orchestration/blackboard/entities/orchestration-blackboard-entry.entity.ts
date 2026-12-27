import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** Allowed semantic kinds for shared multi-agent blackboard entries. */
export const BLACKBOARD_ENTRY_KINDS = [
  "fact",
  "hypothesis",
  "artifact_ref",
  "decision",
  "review_verdict",
] as const;

export type BlackboardEntryKind = (typeof BLACKBOARD_ENTRY_KINDS)[number];

/** Allowed structured peer-review verdict outcomes. */
export const BLACKBOARD_REVIEW_VERDICTS = [
  "approve",
  "request_changes",
  "escalate",
] as const;

export type BlackboardReviewVerdict =
  (typeof BLACKBOARD_REVIEW_VERDICTS)[number];

/**
 * `orchestration_blackboard_entries` entity
 * (migration `1790000000431-AddOrchestrationBlackboard`).
 *
 * Physical columns use snake_case while TypeScript properties use camelCase.
 * Indexes and unique constraints are declared exclusively in the migration DDL
 * so `check-index-drift` never observes property/column naming drift.
 */
@Entity("orchestration_blackboard_entries")
export class OrchestrationBlackboardEntry {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "run_id", type: "uuid" })
  runId: string;

  @Column({ name: "entry_key", type: "varchar", length: 120 })
  entryKey: string;

  @Column({
    name: "entry_kind",
    type: "varchar",
    length: 24,
    default: "fact",
  })
  entryKind: BlackboardEntryKind;

  @Column({ name: "version", type: "integer", default: 1 })
  version: number;

  @Column({
    name: "value_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  valueJson: Record<string, unknown>;

  @Column({ name: "summary", type: "varchar", length: 500, nullable: true })
  summary: string | null;

  @Column({
    name: "producer_node_key",
    type: "varchar",
    length: 120,
    nullable: true,
  })
  producerNodeKey: string | null;

  @Column({ name: "producer_employee_id", type: "uuid", nullable: true })
  producerEmployeeId: string | null;

  @Column({
    name: "review_verdict",
    type: "varchar",
    length: 24,
    nullable: true,
  })
  reviewVerdict: BlackboardReviewVerdict | null;

  /**
   * PostgreSQL `numeric(4,3)` is serialized as a string by `pg`; service
   * projection converts it to a finite number (or `null`) on read.
   */
  @Column({
    name: "confidence",
    type: "numeric",
    precision: 4,
    scale: 3,
    nullable: true,
  })
  confidence: string | null;

  /** Aligns with `users.id` (`integer` / SERIAL). */
  @Column({ name: "updated_by", type: "integer", nullable: true })
  updatedBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
