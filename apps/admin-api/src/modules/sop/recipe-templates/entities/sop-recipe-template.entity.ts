import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  SopRecipeCategory,
  SopRecipeParamSchema,
  SopRecipeRiskLevel,
  SopRecipeStepSpec,
} from "../sop-recipes.util";

/**
 * `sop_recipe_templates` entity (migration `1790000000451-AddSopRecipeTemplates`).
 *
 * Physical columns use snake_case; TypeScript properties use camelCase.
 * All indexes — including unique `uq_sop_recipe_templates_slug` on `slug` — are
 * declared exclusively in the migration DDL (ZERO `@Index`, `@Unique`, or
 * column-level `unique: true` on this entity).
 * `created_by` is strictly `integer`, aligned with `users.id`.
 */
@Entity("sop_recipe_templates")
export class SopRecipeTemplate {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "slug", type: "varchar", length: 80 })
  slug: string;

  @Column({ name: "name", type: "varchar", length: 160 })
  name: string;

  @Column({ name: "category", type: "varchar", length: 48 })
  category: SopRecipeCategory;

  @Column({ name: "description", type: "text", default: "" })
  description: string;

  @Column({ name: "version", type: "integer", default: 1 })
  version: number;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  @Column({ name: "params_schema_json", type: "jsonb", default: () => "'[]'" })
  paramsSchemaJson: SopRecipeParamSchema[];

  @Column({ name: "steps_json", type: "jsonb", default: () => "'[]'" })
  stepsJson: SopRecipeStepSpec[];

  @Column({
    name: "default_risk_level",
    type: "varchar",
    length: 16,
    default: "low",
  })
  defaultRiskLevel: SopRecipeRiskLevel;

  @Column({ name: "is_builtin", type: "boolean", default: false })
  isBuiltin: boolean;

  @Column({ name: "usage_count", type: "integer", default: 0 })
  usageCount: number;

  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
