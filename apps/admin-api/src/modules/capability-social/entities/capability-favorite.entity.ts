import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * `capability_favorite` 表：用户对能力的个人收藏（R38 / P1-1）。
 *
 * 迁移 `1790000000256-CreateCapabilityMarketSocial` 为唯一 DDL 事实源；实体不挂
 * `@Index`（理由见 `capability-review.entity.ts` 头注）。
 *
 * 收藏是个人书签，**不是授权**：不参与 grantState / 安装 / 可见性判定，只影响
 * "我的收藏"列表与星标态。
 */
@Entity("capability_favorite")
export class CapabilityFavorite {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 被收藏的能力（`capabilities.id`，外键 ON DELETE CASCADE）。 */
  @Column({ name: "capability_id", type: "uuid" })
  capabilityId: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1）。 */
  @Column({ name: "user_id", type: "int" })
  userId: number;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
