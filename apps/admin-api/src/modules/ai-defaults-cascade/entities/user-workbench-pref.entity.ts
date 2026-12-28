import { Column, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";

import type { AiSamplingParams } from "./project-ai-defaults.entity";

/**
 * `user_workbench_prefs` entity (migration `1790000000437-AddProjectAiDefaultsAndUserPrefs`).
 *
 * Physical columns use snake_case; TypeScript properties use camelCase.
 * All indexes are declared exclusively in the migration DDL (no `@Index` on entity).
 * `user_id` aligns strictly with `users.id` (`integer`).
 */
@Entity("user_workbench_prefs")
export class UserWorkbenchPref {
  @PrimaryColumn({ name: "user_id", type: "integer" })
  userId: number;

  @Column({
    name: "pinned_preset_ids",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  pinnedPresetIds: string[];

  @Column({ name: "ephemeral_by_default", type: "boolean", default: false })
  ephemeralByDefault: boolean;

  @Column({
    name: "default_sampling_params",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  defaultSamplingParams: AiSamplingParams;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
