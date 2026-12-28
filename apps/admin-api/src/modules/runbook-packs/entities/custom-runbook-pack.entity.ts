import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import type {
  RunbookPackCategory,
  RunbookPackManifest,
} from "../runbook-pack-manifest.util";

/**
 * `custom_runbook_packs` entity (migration `1790000000439-AddRunbookTemplatesAndPacks`).
 *
 * Physical columns use snake_case; TypeScript properties use camelCase.
 * All indexes — including unique `uq_custom_runbook_packs_slug` on `slug` — are
 * declared exclusively in the migration DDL (ZERO `@Index`, `@Unique`, or
 * column-level `unique: true` on this entity).
 * `created_by` is strictly `integer` aligned with `users.id`.
 */
@Entity("custom_runbook_packs")
export class CustomRunbookPack {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "slug", type: "varchar", length: 120 })
  slug: string;

  @Column({ name: "name", type: "varchar", length: 180 })
  name: string;

  @Column({ name: "category", type: "varchar", length: 40 })
  category: RunbookPackCategory;

  @Column({ name: "version", type: "varchar", length: 40 })
  version: string;

  @Column({ name: "description", type: "text", default: "" })
  description: string;

  @Column({ name: "manifest_json", type: "jsonb" })
  manifestJson: RunbookPackManifest;

  @Column({ name: "manifest_sha256", type: "varchar", length: 64 })
  manifestSha256: string;

  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
