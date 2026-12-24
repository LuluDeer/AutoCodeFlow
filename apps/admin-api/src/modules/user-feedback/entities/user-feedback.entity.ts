import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 反馈类别封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const USER_FEEDBACK_CATEGORIES = [
  "bug",
  "feature",
  "improvement",
  "question",
  "other",
] as const;
export type UserFeedbackCategory = (typeof USER_FEEDBACK_CATEGORIES)[number];

/** 反馈状态封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const USER_FEEDBACK_STATUSES = [
  "open",
  "triaged",
  "planned",
  "in_progress",
  "resolved",
  "closed",
] as const;
export type UserFeedbackStatus = (typeof USER_FEEDBACK_STATUSES)[number];

/** 反馈优先级封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const USER_FEEDBACK_PRIORITIES = [
  "low",
  "normal",
  "high",
  "urgent",
] as const;
export type UserFeedbackPriority = (typeof USER_FEEDBACK_PRIORITIES)[number];

/** 分诊目标状态：open 只能作为初始状态，不能作为 triage 目标。 */
export const USER_FEEDBACK_TRIAGE_STATUSES = [
  "triaged",
  "planned",
  "in_progress",
  "resolved",
  "closed",
] as const;
export type UserFeedbackTriageStatus =
  (typeof USER_FEEDBACK_TRIAGE_STATUSES)[number];

/**
 * 员工建议与问题反馈（`user_feedback`，迁移 1790000000309）。
 *
 * 一行 = 一条团队公开的反馈。可见性：反馈箱对所有已登录用户可见；匿名条目
 * 的 `createdByUserId` / `contact` 仅在响应中向创建者本人或 ADMIN 透出。
 *
 * 归属口径：`createdByUserId` / `triagedByUserId` 为 varchar(64)（与
 * `String(user.id)` 同口径）。`voteCount` 是 `user_feedback_votes` 的冗余
 * 计数，由投票事务内 `count(*)` 重算后回写。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致，本仓唯一落库约定）。
 */
@Entity("user_feedback")
@Index("idx_user_feedback_status_created", ["status", "createdAt"])
@Index("idx_user_feedback_category_created", ["category", "createdAt"])
@Index("idx_user_feedback_creator_created", ["createdByUserId", "createdAt"])
export class UserFeedback {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "text" })
  content: string;

  @Column({ type: "varchar", length: 32, default: "other" })
  category: UserFeedbackCategory;

  @Column({ type: "varchar", length: 16, default: "open" })
  status: UserFeedbackStatus;

  @Column({ type: "varchar", length: 16, default: "normal" })
  priority: UserFeedbackPriority;

  /** 匿名提交：非创建者且非 ADMIN 的响应中隐藏提交人与联系方式。 */
  @Column({ type: "boolean", default: false })
  anonymous: boolean;

  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  /** 可选联系方式（varchar(200)）；匿名条目仅创建者 / ADMIN 可见。 */
  @Column({ type: "varchar", length: 200, nullable: true })
  contact: string | null;

  /** 投票数冗余计数（事务内按 votes 表 count(*) 重算回写）。 */
  @Column({ type: "int", default: 0 })
  voteCount: number;

  /** 管理员分诊备注。 */
  @Column({ type: "text", nullable: true })
  adminNote: string | null;

  /** 首次分诊的管理员用户 id（后续分诊不覆盖）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  triagedByUserId: string | null;

  /** 首次分诊时间。 */
  @Column({ type: "timestamptz", nullable: true })
  triagedAt: Date | null;

  /** 解决 / 关闭时间；reopen 回活动状态时清空。 */
  @Column({ type: "timestamptz", nullable: true })
  resolvedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
