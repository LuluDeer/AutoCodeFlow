import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from "typeorm";

export const AI_DEFAULTS_REASONING_EFFORTS = ["low", "medium", "high"] as const;
export type AiDefaultsReasoningEffort =
  (typeof AI_DEFAULTS_REASONING_EFFORTS)[number];

export const AI_DEFAULTS_LOCKABLE_FIELDS = [
  "modelPresetId",
  "modelRef",
  "temperature",
  "topP",
  "maxTokens",
  "reasoningEffort",
] as const;
export type AiDefaultsLockableField =
  (typeof AI_DEFAULTS_LOCKABLE_FIELDS)[number];

export interface AiSamplingParams {
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  reasoningEffort?: AiDefaultsReasoningEffort;
}

/**
 * `project_ai_defaults` entity (migration `1790000000437-AddProjectAiDefaultsAndUserPrefs`).
 *
 * Physical columns use snake_case; TypeScript properties use camelCase.
 * All indexes are declared exclusively in the migration DDL (no `@Index` on entity).
 * `updated_by` aligns with `users.id` (`integer`).
 */
@Entity("project_ai_defaults")
export class ProjectAiDefaults {
  @PrimaryColumn({ name: "project_id", type: "uuid" })
  projectId: string;

  @Column({ name: "default_model_preset_id", type: "uuid", nullable: true })
  defaultModelPresetId: string | null;

  @Column({
    name: "default_model_ref",
    type: "varchar",
    length: 160,
    nullable: true,
  })
  defaultModelRef: string | null;

  @Column({
    name: "default_params",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  defaultParams: AiSamplingParams;

  @Column({ name: "system_prompt_addendum", type: "text", nullable: true })
  systemPromptAddendum: string | null;

  @Column({
    name: "locked_fields",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  lockedFields: AiDefaultsLockableField[];

  @Column({ name: "updated_by", type: "integer", nullable: true })
  updatedBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
