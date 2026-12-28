import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const AUTOMATION_EVENT_SOURCES = [
  "task_failed",
  "sop_failed",
  "topic_event",
  "webhook_inbound",
  "email_inbound",
  "quota_alert",
  "drift_detected",
] as const;

export type AutomationEventSource = (typeof AUTOMATION_EVENT_SOURCES)[number];

export const AUTOMATION_CONDITION_OPS = [
  "eq",
  "neq",
  "contains",
  "starts_with",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
] as const;

export type AutomationConditionOp = (typeof AUTOMATION_CONDITION_OPS)[number];

export type AutomationConditionPrimitive = string | number | boolean;
export type AutomationConditionValue =
  AutomationConditionPrimitive | AutomationConditionPrimitive[];

export interface AutomationCondition {
  field: string;
  op: AutomationConditionOp;
  value: AutomationConditionValue;
}

export const AUTOMATION_ACTION_KINDS = [
  "trigger_sop",
  "wake_employee",
  "open_war_room",
  "emit_topic",
  "send_briefing",
] as const;

export type AutomationActionKind = (typeof AUTOMATION_ACTION_KINDS)[number];

export type AutomationActionConfig = Record<string, unknown>;

/**
 * `automation_event_rules` entity (migration `1790000000452-AddAutomationRules`).
 *
 * Physical columns use snake_case; TypeScript properties use camelCase.
 * All indexes are declared exclusively in the migration DDL (zero `@Index` /
 * `@Unique` decorators on entities) to avoid index drift false positives.
 * `created_by` aligns with `users.id` (`integer`).
 */
@Entity("automation_event_rules")
export class AutomationEventRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "name", type: "varchar", length: 160 })
  name: string;

  @Column({ name: "description", type: "text", nullable: true })
  description: string | null;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  @Column({ name: "enabled", type: "boolean", default: false })
  enabled: boolean;

  @Column({ name: "event_source", type: "varchar", length: 48 })
  eventSource: AutomationEventSource;

  @Column({ name: "event_pattern", type: "varchar", length: 160 })
  eventPattern: string;

  @Column({
    name: "conditions_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  conditionsJson: AutomationCondition[];

  @Column({ name: "action_kind", type: "varchar", length: 48 })
  actionKind: AutomationActionKind;

  @Column({
    name: "action_config_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  actionConfigJson: AutomationActionConfig;

  @Column({
    name: "dedup_key_template",
    type: "varchar",
    length: 160,
    nullable: true,
  })
  dedupKeyTemplate: string | null;

  @Column({ name: "cooldown_seconds", type: "integer", default: 300 })
  cooldownSeconds: number;

  @Column({ name: "max_fires_per_hour", type: "integer", default: 12 })
  maxFiresPerHour: number;

  @Column({ name: "fires_last_hour", type: "integer", default: 0 })
  firesLastHour: number;

  @Column({ name: "suppressed_count", type: "integer", default: 0 })
  suppressedCount: number;

  @Column({ name: "last_fired_at", type: "timestamptz", nullable: true })
  lastFiredAt: Date | null;

  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
