import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** Visibility scope for a saved filter view. */
export const SAVED_VIEW_SCOPES = ["private", "team"] as const;
export type SavedViewScope = (typeof SAVED_VIEW_SCOPES)[number];

/** Control-plane UI surfaces that support server-persisted saved filter views. */
export const SAVED_VIEW_SURFACES = [
  "workbench_sessions",
  "agent_sessions",
  "tasks",
  "executions",
  "approvals",
] as const;
export type SavedViewSurface = (typeof SAVED_VIEW_SURFACES)[number];

/**
 * Server-persisted saved filter view entity (`saved_filter_views`, migration 436).
 *
 * Conventions:
 *  - `ownerUserId` is `integer` aligned with `users.id` (SERIAL);
 *  - All indexes are declared exclusively in migration 436 DDL (no `@Index` / `@Unique`
 *    decorators on this entity, preserving `check-index-drift`);
 *  - `filtersJson` and `sortJson` are sanitized JSON objects (prototype keys stripped
 *    and secret patterns redacted before persistence).
 */
@Entity("saved_filter_views")
export class SavedFilterView {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** Owner user ID (aligned with `users.id`, integer). */
  @Column({ name: "owner_user_id", type: "integer" })
  ownerUserId: number;

  /** Optional project scope (null = workspace-level view). */
  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** Visibility scope: `private` (owner-only) or `team` (project/workspace shared). */
  @Column({ name: "scope", type: "varchar", length: 16, default: "private" })
  scope: SavedViewScope;

  /** Target control-plane surface where this filter preset applies. */
  @Column({ name: "surface", type: "varchar", length: 40 })
  surface: SavedViewSurface;

  /** Human-readable preset title (1..120 chars). */
  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  /** Optional icon identifier or short glyph (max 40 chars). */
  @Column({ name: "icon", type: "varchar", length: 40, nullable: true })
  icon: string | null;

  /** Sanitized filter criteria JSON object. */
  @Column({
    name: "filters_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  filtersJson: Record<string, unknown>;

  /** Optional sanitized sort specification JSON object. */
  @Column({ name: "sort_json", type: "jsonb", nullable: true })
  sortJson: Record<string, unknown> | null;

  /** Whether this view is pinned to the top of the surface filter bar. */
  @Column({ name: "pinned", type: "boolean", default: false })
  pinned: boolean;

  /** Explicit ascending display order within pinned / unpinned groups. */
  @Column({ name: "sort_order", type: "integer", default: 0 })
  sortOrder: number;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
