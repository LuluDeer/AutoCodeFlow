import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 授权复核活动状态（W15-1）：
 *  · `draft`     已创建，尚未快照授权范围（可编辑后续字段）；
 *  · `active`    已启动，授权范围已快照，允许逐项裁决；
 *  · `completed` 已完成（允许残留 pending 项，完成时返回计数）；
 *  · `cancelled` 已取消（草稿或进行中均可取消，历史项保留）。
 */
export const ACCESS_REVIEW_CAMPAIGN_STATUSES = [
  "draft",
  "active",
  "completed",
  "cancelled",
] as const;

export type AccessReviewCampaignStatus =
  (typeof ACCESS_REVIEW_CAMPAIGN_STATUSES)[number];

/**
 * `access_review_campaigns` 表：企业数字员工授权的定期复核活动。
 *
 * 列口径：camelCase 直落 PG（与仓内新表约定一致，属性名 = 物理列名）。
 * 索引**同时**在实体与迁移 320 声明：本表属性名 = 物理列名（无 rename），
 * 两处逐字一致，由 `scripts/check-index-drift.mjs` 静态比对（名称/表/列序/唯一性）。
 *
 * 创建人 id/username 是**快照**而非外键：复核要留「谁发起」的事实，用户被删
 * 或改名后历史活动仍应可读。
 */
@Entity("access_review_campaigns")
@Index("idx_access_review_campaigns_status_createdAt", ["status", "createdAt"])
@Index("idx_access_review_campaigns_createdAt", ["createdAt"])
export class AccessReviewCampaign {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 160 })
  name: string;

  @Column({ type: "text", nullable: true })
  description: string | null;

  @Column({ type: "varchar", length: 16, default: "draft" })
  status: AccessReviewCampaignStatus;

  @Column({ name: "dueAt", type: "timestamptz", nullable: true })
  dueAt: Date | null;

  /** `users.id` 是 integer（与 employee_grant.user_id 同口径）。 */
  @Column({ name: "createdByUserId", type: "int" })
  createdByUserId: number;

  @Column({
    name: "createdByUsername",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  createdByUsername: string | null;

  @Column({ name: "startedAt", type: "timestamptz", nullable: true })
  startedAt: Date | null;

  @Column({ name: "completedAt", type: "timestamptz", nullable: true })
  completedAt: Date | null;

  @CreateDateColumn({ name: "createdAt", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updatedAt", type: "timestamptz" })
  updatedAt: Date;
}
