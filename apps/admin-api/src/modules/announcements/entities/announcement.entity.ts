import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 公告优先级封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const ANNOUNCEMENT_PRIORITIES = [
  "normal",
  "important",
  "urgent",
] as const;
export type AnnouncementPriority = (typeof ANNOUNCEMENT_PRIORITIES)[number];

/** 公告受众类型封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const ANNOUNCEMENT_AUDIENCE_TYPES = ["all", "role", "project"] as const;
export type AnnouncementAudienceType =
  (typeof ANNOUNCEMENT_AUDIENCE_TYPES)[number];

/** 公告状态封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const ANNOUNCEMENT_STATUSES = [
  "draft",
  "published",
  "archived",
] as const;
export type AnnouncementStatus = (typeof ANNOUNCEMENT_STATUSES)[number];

/**
 * 公司公告（`announcements`，迁移 1790000000304）。
 *
 * 可见性口径：
 *  - 普通用户仅可见 `status=published` 且未过期（`expiresAt` 为空或晚于当前时间）
 *    且受众匹配的公告；
 *  - 受众类型：`all` 全员可见；`role` 匹配 `audienceRoles` 包含当前用户角色；
 *    `project` 匹配 `audienceProjectIds` 与用户所属项目有交集；
 *  - ADMIN 详情可见任意；列表默认同样走可见过滤，`scope=all` 可看全部。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致，本仓唯一落库约定）。
 */
@Entity("announcements")
@Index("idx_announcements_status_published", ["status", "publishedAt"])
@Index("idx_announcements_pinned_published", ["pinned", "publishedAt"])
export class Announcement {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "text" })
  content: string;

  @Column({ type: "varchar", length: 32, nullable: true })
  category: string | null;

  @Column({ type: "varchar", length: 16, default: "normal" })
  priority: AnnouncementPriority;

  @Column({ type: "varchar", length: 16, default: "all" })
  audienceType: AnnouncementAudienceType;

  /** 角色受众：用户角色字符串数组（jsonb）。 */
  @Column({ type: "jsonb" })
  audienceRoles: string[];

  /** 项目受众：项目 id 字符串数组（jsonb）。 */
  @Column({ type: "jsonb" })
  audienceProjectIds: string[];

  @Column({ type: "varchar", length: 16, default: "draft" })
  status: AnnouncementStatus;

  @Column({ type: "boolean", default: false })
  pinned: boolean;

  @Column({ type: "timestamptz", nullable: true })
  publishedAt: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
