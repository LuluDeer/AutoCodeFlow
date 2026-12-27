import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const TOPIC_TARGET_KINDS = ["employee", "sop", "task"] as const;
export type TopicTargetKind = (typeof TOPIC_TARGET_KINDS)[number];

export const TOPIC_SESSION_STRATEGIES = ["new", "reuse_or_steer"] as const;
export type TopicSessionStrategy = (typeof TOPIC_SESSION_STRATEGIES)[number];

export const TOPIC_FILTER_OPS = [
  "exists",
  "eq",
  "neq",
  "contains",
  "prefix",
  "in",
  "gt",
  "gte",
  "lt",
  "lte",
] as const;
export type TopicFilterOp = (typeof TOPIC_FILTER_OPS)[number];

export interface TopicFilterRule {
  path: string;
  op: TopicFilterOp;
  value?: string | number | boolean | string[];
}

/**
 * `agent_topic_subscriptions` entity (migration `1790000000432-AddAgentTopicSubscriptions`).
 *
 * Physical columns use snake_case; TypeScript properties use camelCase.
 * All indexes are declared exclusively in the migration DDL (no `@Index` on entity)
 * to avoid index drift false positives. `created_by` aligns with `users.id` (`integer`).
 */
@Entity("agent_topic_subscriptions")
export class AgentTopicSubscription {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  @Column({ name: "description", type: "text", nullable: true })
  description: string | null;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  @Column({ name: "topic_pattern", type: "varchar", length: 160 })
  topicPattern: string;

  @Column({
    name: "filter_rules",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  filterRules: TopicFilterRule[];

  @Column({ name: "target_kind", type: "varchar", length: 24 })
  targetKind: TopicTargetKind;

  @Column({ name: "target_id", type: "uuid" })
  targetId: string;

  @Column({
    name: "session_strategy",
    type: "varchar",
    length: 24,
    default: "new",
  })
  sessionStrategy: TopicSessionStrategy;

  @Column({ name: "prompt_template", type: "text", nullable: true })
  promptTemplate: string | null;

  @Column({ name: "max_cascade_depth", type: "integer", default: 3 })
  maxCascadeDepth: number;

  @Column({ name: "cooldown_sec", type: "integer", default: 60 })
  cooldownSec: number;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  @Column({ name: "last_matched_at", type: "timestamptz", nullable: true })
  lastMatchedAt: Date | null;

  @Column({ name: "match_count", type: "integer", default: 0 })
  matchCount: number;

  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
