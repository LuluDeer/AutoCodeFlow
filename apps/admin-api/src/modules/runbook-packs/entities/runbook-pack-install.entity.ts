import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";
import type {
  RunbookPackCreatedResources,
  RunbookPackInstallStatus,
} from "../runbook-pack-manifest.util";

/**
 * `runbook_pack_installs` entity (migration `1790000000439-AddRunbookTemplatesAndPacks`).
 *
 * Physical columns use snake_case; TypeScript properties use camelCase.
 * All indexes are declared exclusively in the migration DDL (ZERO `@Index` or
 * `@Unique` decorators on this entity).
 * `installed_by` is strictly `integer` aligned with `users.id`.
 */
@Entity("runbook_pack_installs")
export class RunbookPackInstall {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "pack_slug", type: "varchar", length: 120 })
  packSlug: string;

  @Column({ name: "pack_version", type: "varchar", length: 40 })
  packVersion: string;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  @Column({ name: "manifest_sha256", type: "varchar", length: 64 })
  manifestSha256: string;

  @Column({
    name: "status",
    type: "varchar",
    length: 24,
    default: "installed",
  })
  status: RunbookPackInstallStatus;

  @Column({
    name: "created_resources",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  createdResources: RunbookPackCreatedResources;

  @Column({ name: "installed_by", type: "integer", nullable: true })
  installedBy: number | null;

  @Column({
    name: "installed_at",
    type: "timestamptz",
    default: () => "now()",
  })
  installedAt: Date;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
