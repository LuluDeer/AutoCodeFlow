import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { AutomationEventSource } from "./automation-event-rule.entity";

export const AUTOMATION_EVALUATION_OUTCOMES = [
  "matched_fired",
  "suppressed_cooldown",
  "suppressed_rate_cap",
  "suppressed_dedup",
  "not_matched",
] as const;

export type AutomationEvaluationOutcome =
  (typeof AUTOMATION_EVALUATION_OUTCOMES)[number];

/**
 * `automation_rule_evaluations` entity (migration `1790000000452-AddAutomationRules`).
 *
 * Records individual evaluation outcomes (fired, suppressed by cooldown / rate cap /
 * dedup, or not matched) with SHA-256 dedup fingerprints and secret-scrubbed reasons.
 * All indexes are declared exclusively in the migration DDL (no `@Index` / `@Unique`).
 * Foreign key `rule_id` references `automation_event_rules(id) ON DELETE CASCADE`.
 */
@Entity("automation_rule_evaluations")
export class AutomationRuleEvaluation {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "rule_id", type: "uuid" })
  ruleId: string;

  @Column({ name: "event_source", type: "varchar", length: 48 })
  eventSource: AutomationEventSource;

  @Column({ name: "event_key", type: "varchar", length: 160 })
  eventKey: string;

  @Column({ name: "dedup_fingerprint", type: "varchar", length: 64 })
  dedupFingerprint: string;

  @Column({ name: "outcome", type: "varchar", length: 24 })
  outcome: AutomationEvaluationOutcome;

  @Column({ name: "reason", type: "text", nullable: true })
  reason: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
