import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 投递类型闭包（与迁移 1790000000279 的 CHECK 同源）。 */
export const SKILL_DELIVERY_KINDS = ["upgrade", "recommend"] as const;
export type SkillDeliveryKind = (typeof SKILL_DELIVERY_KINDS)[number];

/**
 * `skill_recommend_deliveries` 表：推荐 / 升级提醒的去重投递记录（W3-6）。
 *
 * 迁移 1790000000279 是唯一 DDL 事实源；实体不挂 `@Index`（DDL 用物理列名、
 * `@Index` 用属性路径，两套声明会给 index-drift 守卫制造假漂移），与
 * `capability_installations` 同款取舍。
 */
@Entity("skill_recommend_deliveries")
export class SkillRecommendDelivery {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1）。 */
  @Column({ type: "int" })
  userId: number;

  @Column({ type: "uuid" })
  capabilityId: string;

  /** 提醒当时指向的技能版本；版本再次变化后允许再次投递。 */
  @Column({ type: "varchar", length: 64 })
  deliveredVersion: string;

  @Column({ type: "varchar", length: 24 })
  kind: SkillDeliveryKind;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
