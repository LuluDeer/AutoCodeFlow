import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 复核项决定：
 *  · `pending` 未裁决；
 *  · `keep`    保留授权（不触碰 employee_grant）；
 *  · `revoke`  撤销授权（同一事务内把 employee_grant.status active→revoked）。
 */
export const ACCESS_REVIEW_ITEM_DECISIONS = [
  "pending",
  "keep",
  "revoke",
] as const;

export type AccessReviewItemDecision =
  (typeof ACCESS_REVIEW_ITEM_DECISIONS)[number];

/** 裁决端点允许提交的动作（pending 是初始态，不能由客户端写入）。 */
export const ACCESS_REVIEW_DECISION_ACTIONS = ["keep", "revoke"] as const;
export type AccessReviewDecisionAction =
  (typeof ACCESS_REVIEW_DECISION_ACTIONS)[number];

/**
 * `access_review_items` 表：启动复核时对 `employee_grant` 的**只读快照** + 裁决结果。
 *
 * 快照列（employeeName / userId / userName / capabilitySubset / scopeJson /
 * expiryAt）在启动时从 employee_grant ⋈ employee ⋈ users 复制，之后不随源行
 * 变化——复核结论必须能回答「当时看到的是什么」。`grantId` 保留指向源授权，
 * revoke 时据此做条件写；`UNIQUE(campaignId, grantId)` 保证一场活动里同一授权
 * 只出现一次（迁移 320 的 UNIQUE 约束 `uq_access_review_items_campaign_grant`）。
 *
 * 索引**同时**在实体与迁移 320 声明：本表属性名 = 物理列名（无 rename），
 * 两处逐字一致，由 `scripts/check-index-drift.mjs` 静态比对。
 */
@Entity("access_review_items")
@Index("uq_access_review_items_campaign_grant", ["campaignId", "grantId"], {
  unique: true,
})
@Index("idx_access_review_items_campaign_employee", [
  "campaignId",
  "employeeName",
  "createdAt",
])
@Index("idx_access_review_items_campaign_decision", ["campaignId", "decision"])
export class AccessReviewItem {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "campaignId", type: "uuid" })
  campaignId: string;

  @Column({ name: "grantId", type: "uuid" })
  grantId: string;

  @Column({ name: "employeeId", type: "uuid" })
  employeeId: string;

  @Column({ name: "employeeName", type: "varchar", length: 160 })
  employeeName: string;

  @Column({ name: "userId", type: "int", nullable: true })
  userId: number | null;

  @Column({ name: "userName", type: "varchar", length: 64, nullable: true })
  userName: string | null;

  @Column({
    name: "capabilitySubset",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  capabilitySubset: string[];

  @Column({
    name: "scopeJson",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  scopeJson: Record<string, unknown>;

  @Column({ name: "expiryAt", type: "timestamptz", nullable: true })
  expiryAt: Date | null;

  @Column({ type: "varchar", length: 16, default: "pending" })
  decision: AccessReviewItemDecision;

  @Column({ name: "decidedByUserId", type: "int", nullable: true })
  decidedByUserId: number | null;

  @Column({
    name: "decidedByUsername",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  decidedByUsername: string | null;

  @Column({ name: "decidedAt", type: "timestamptz", nullable: true })
  decidedAt: Date | null;

  @Column({ type: "varchar", length: 1000, nullable: true })
  note: string | null;

  @CreateDateColumn({ name: "createdAt", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updatedAt", type: "timestamptz" })
  updatedAt: Date;
}
