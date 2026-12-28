import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  ModelPresetAccessGrants,
  ModelPresetParams,
} from "../model-presets.types";

/**
 * `model_presets` 实体（迁移 `1790000000425-AddModelPresetsAndRbac`）。
 *
 * 物理列使用 snake_case，TS 属性使用 camelCase；全部索引均由迁移 DDL 声明，
 * 实体不挂 `@Index`（避免 `check-index-drift` 误报）。
 */
@Entity("model_presets")
export class ModelPreset {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "slug", type: "varchar", length: 80 })
  slug: string;

  @Column({ name: "display_name", type: "varchar", length: 160 })
  displayName: string;

  @Column({ name: "description", type: "text", nullable: true })
  description: string | null;

  @Column({ name: "base_model_ref", type: "varchar", length: 160 })
  baseModelRef: string;

  @Column({
    name: "params_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  paramsJson: ModelPresetParams;

  @Column({ name: "system_prompt_prefix", type: "text", nullable: true })
  systemPromptPrefix: string | null;

  @Column({
    name: "bound_kb_doc_ids",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  boundKbDocIds: string[];

  @Column({ name: "guardrail_profile_id", type: "uuid", nullable: true })
  guardrailProfileId: string | null;

  @Column({
    name: "access_grants_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  accessGrantsJson: ModelPresetAccessGrants;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  @Column({ name: "version", type: "integer", default: 1 })
  version: number;

  @Column({ name: "created_by_user_id", type: "integer", nullable: true })
  createdByUserId: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
