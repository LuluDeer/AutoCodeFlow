import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  ApplyResult,
  PreflightReport,
  PromotionBundleStatus,
  PromotionEnvironment,
  PromotionManifest,
  RollbackResult,
  RollbackSnapshot,
} from "../env-promotion.types";

/**
 * `config_promotion_bundles` 实体（迁移 `1790000000415-AddConfigPromotions`）。
 *
 * 物理列名使用 snake_case，TS 属性使用 camelCase；索引只在迁移 DDL 中声明，
 * 实体不挂 `@Index`（与 `evidence-pack.entity.ts` / `employee.entity.ts` 同款取舍，
 * 避免 index-drift 守卫把属性路径与物理列名误判为漂移）。
 */
@Entity("config_promotion_bundles")
export class ConfigPromotionBundle {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "title", type: "varchar", length: 160 })
  title: string;

  @Column({ name: "source_env", type: "varchar", length: 16 })
  sourceEnv: PromotionEnvironment;

  @Column({ name: "target_env", type: "varchar", length: 16 })
  targetEnv: PromotionEnvironment;

  @Column({ name: "status", type: "varchar", length: 24, default: "draft" })
  status: PromotionBundleStatus;

  @Column({
    name: "schema_version",
    type: "varchar",
    length: 16,
    default: "1.0",
  })
  schemaVersion: string;

  @Column({ name: "content_hash", type: "varchar", length: 64 })
  contentHash: string;

  @Column({ name: "size_bytes", type: "integer", default: 0 })
  sizeBytes: number;

  @Column({ name: "item_count", type: "integer", default: 0 })
  itemCount: number;

  @Column({ name: "change_notes", type: "text", nullable: true })
  changeNotes: string | null;

  @Column({ name: "require_dual_control", type: "boolean", default: false })
  requireDualControl: boolean;

  @Column({ name: "bundle_json", type: "jsonb" })
  bundleJson: PromotionManifest;

  @Column({ name: "preflight_json", type: "jsonb", nullable: true })
  preflightJson: PreflightReport | null;

  @Column({ name: "rollback_snapshot_json", type: "jsonb", nullable: true })
  rollbackSnapshotJson: RollbackSnapshot | null;

  @Column({ name: "apply_result_json", type: "jsonb", nullable: true })
  applyResultJson: ApplyResult | null;

  @Column({ name: "rollback_result_json", type: "jsonb", nullable: true })
  rollbackResultJson: RollbackResult | null;

  @Column({ name: "created_by", type: "varchar", length: 64 })
  createdBy: string;

  @Column({
    name: "created_by_username",
    type: "varchar",
    length: 128,
    nullable: true,
  })
  createdByUsername: string | null;

  @Column({ name: "approved_by", type: "varchar", length: 64, nullable: true })
  approvedBy: string | null;

  @Column({
    name: "approved_by_username",
    type: "varchar",
    length: 128,
    nullable: true,
  })
  approvedByUsername: string | null;

  @Column({ name: "approved_at", type: "timestamptz", nullable: true })
  approvedAt: Date | null;

  @Column({ name: "approval_comment", type: "text", nullable: true })
  approvalComment: string | null;

  @Column({ name: "rejected_by", type: "varchar", length: 64, nullable: true })
  rejectedBy: string | null;

  @Column({
    name: "rejected_by_username",
    type: "varchar",
    length: 128,
    nullable: true,
  })
  rejectedByUsername: string | null;

  @Column({ name: "rejected_at", type: "timestamptz", nullable: true })
  rejectedAt: Date | null;

  @Column({ name: "rejection_reason", type: "text", nullable: true })
  rejectionReason: string | null;

  @Column({ name: "applied_by", type: "varchar", length: 64, nullable: true })
  appliedBy: string | null;

  @Column({
    name: "applied_by_username",
    type: "varchar",
    length: 128,
    nullable: true,
  })
  appliedByUsername: string | null;

  @Column({ name: "applied_at", type: "timestamptz", nullable: true })
  appliedAt: Date | null;

  @Column({
    name: "rolled_back_by",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  rolledBackBy: string | null;

  @Column({
    name: "rolled_back_by_username",
    type: "varchar",
    length: 128,
    nullable: true,
  })
  rolledBackByUsername: string | null;

  @Column({ name: "rolled_back_at", type: "timestamptz", nullable: true })
  rolledBackAt: Date | null;

  @Column({ name: "rollback_reason", type: "text", nullable: true })
  rollbackReason: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
