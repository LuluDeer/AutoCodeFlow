import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 请求类型（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export type PrivacyRequestType = "export" | "erasure";

/** 请求状态（与迁移 CHECK 约束同口径）。 */
export type PrivacyRequestStatus =
  "pending" | "approved" | "rejected" | "processing" | "completed" | "failed";

/** 请求类型值域（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const PRIVACY_REQUEST_TYPES: readonly PrivacyRequestType[] = [
  "export",
  "erasure",
];

/** 请求状态值域（与迁移 CHECK 约束同口径，顺序即前端选择器顺序）。 */
export const PRIVACY_REQUEST_STATUSES: readonly PrivacyRequestStatus[] = [
  "pending",
  "approved",
  "rejected",
  "processing",
  "completed",
  "failed",
];

/** 计入「同一 subject 只能有一条在途请求」的状态集合。 */
export const PRIVACY_ACTIVE_STATUSES: readonly PrivacyRequestStatus[] = [
  "pending",
  "approved",
  "processing",
];

/**
 * 数据合规请求（`privacy_requests`，迁移 1790000000302）。
 *
 * 一行 = 一次员工数据导出或匿名化删除：
 *  - `subjectUserId` 是数据主体（`users.id` 的字符串形态，varchar(64) 直落）；
 *  - `requestedByUserId` 是发起人；erasure 必须由另一名管理员审批；
 *  - `result` 存导出快照或删除摘要（应用层 5MB 上限 + DB CHECK 兜底）；
 *  - `approvedByUserId` / `approvedAt` 只在审批通过时写入；驳回只有审计。
 *
 * 并发口径：部分唯一索引 `uq_privacy_requests_active_subject` 从库级保证同一
 * subject 同时只有一条 pending/approved/processing，服务层检查只为给出 409
 * 语义（竞态由唯一索引兜底）。
 */
@Entity("privacy_requests")
@Index("idx_privacy_requests_subject_created", ["subjectUserId", "createdAt"])
@Index("idx_privacy_requests_status", ["status"])
@Index("uq_privacy_requests_active_subject", ["subjectUserId"], {
  unique: true,
  where: `"status" IN ('pending', 'approved', 'processing')`,
})
export class PrivacyRequest {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 数据主体 id（`users.id` 的字符串形态；保留 id 以维持审计可追溯）。 */
  @Column({ type: "varchar", length: 64 })
  subjectUserId: string;

  /** 发起人 id（`users.id` 的字符串形态）。 */
  @Column({ type: "varchar", length: 64 })
  requestedByUserId: string;

  @Column({ type: "varchar", length: 16 })
  type: PrivacyRequestType;

  @Column({ type: "varchar", length: 16, default: "pending" })
  status: PrivacyRequestStatus;

  /** 申请理由（可空）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  reason: string | null;

  /** 导出快照 / 删除摘要；未完成前为 NULL。 */
  @Column({ type: "jsonb", nullable: true })
  result: Record<string, unknown> | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  approvedByUserId: string | null;

  @Column({ type: "timestamptz", nullable: true })
  approvedAt: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  completedAt: Date | null;

  /** 失败原因（最长 500，执行失败时写入）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  errorMessage: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
