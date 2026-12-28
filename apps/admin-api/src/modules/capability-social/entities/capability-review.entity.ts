import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * `capability_review` 表：用户对某个能力的一条评价（R38 / P1-1）。
 *
 * 迁移 `1790000000256-CreateCapabilityMarketSocial` 是唯一 DDL 事实源；实体不挂
 * `@Index`（与 `employee-favorite.entity.ts` 同款取舍：DDL 用物理列名、`@Index`
 * 用属性路径，两套声明会给 index-drift 守卫制造假漂移）。
 *
 * ## 唯一性
 *
 * `UNIQUE (capability_id, user_id)`：一个用户对一个能力**只有一条**评价。再次提交是
 * 覆盖（改评分/改评论），不是新增——所以实体层不存在"多条我的评价"这种形态。
 *
 * ## 评价不是授权
 *
 * 它不参与能力可见性、安装、managed 策略的任何判定，只是读面的市场化信息。
 */
@Entity("capability_review")
export class CapabilityReview {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 被评价的能力（`capabilities.id`，外键 ON DELETE CASCADE）。 */
  @Column({ name: "capability_id", type: "uuid" })
  capabilityId: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1，与 `employee_favorite` 同口径）。 */
  @Column({ name: "user_id", type: "int" })
  userId: number;

  /** 1..5（值域由迁移的 CHECK 兜住；service 在落库前再守一次）。 */
  @Column({ type: "smallint" })
  rating: number;

  /** 一句话评论；没有就留 NULL（空串在 service 侧归一成 NULL）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  comment: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
