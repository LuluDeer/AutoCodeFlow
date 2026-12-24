import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 复审记录状态值域（与迁移 CHECK、DTO 白名单同口径）。 */
export type KbDocReviewStatus = "pending" | "reviewed" | "snoozed";

export const KB_DOC_REVIEW_STATUSES: readonly KbDocReviewStatus[] = [
  "pending",
  "reviewed",
  "snoozed",
];

/** 默认复审周期：90 天（ensure 建记录与 review 推进共用）。 */
export const KB_DOC_REVIEW_CYCLE_DAYS = 90;

/** 延后合法区间：1~90 天。 */
export const KB_DOC_REVIEW_SNOOZE_MIN_DAYS = 1;
export const KB_DOC_REVIEW_SNOOZE_MAX_DAYS = 90;

/**
 * 知识库文档复审记录（`kb_doc_reviews`，迁移 1790000000301）。
 *
 * 一行 = 某篇 `kb_docs` 文档的复审责任与周期：
 *  - 唯一索引 `uq_kb_doc_reviews_doc` 保证一文档至多一条记录（ensure 幂等的库级兜底）；
 *  - `ownerUserId` 按契约固定 varchar(64)，服务层统一用 `String(users.id)` 落库与比对；
 *  - `status` 值域 pending / reviewed / snoozed（CHECK 同口径）；
 *  - `lastNotifiedAt` 供每日提醒 cron 做 7 天静默去重。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致，本仓唯一落库约定）。
 */
@Entity("kb_doc_reviews")
@Index("uq_kb_doc_reviews_doc", ["docId"], { unique: true })
@Index("idx_kb_doc_reviews_owner_due", ["ownerUserId", "dueAt"])
@Index("idx_kb_doc_reviews_status_due", ["status", "dueAt"])
export class KbDocReview {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 被复审的知识库文档（`kb_docs.id`）。 */
  @Column({ type: "uuid" })
  docId: string;

  /** 负责人用户 id（varchar(64) 形态，与 users.id 用 String() 对齐）。 */
  @Column({ type: "varchar", length: 64 })
  ownerUserId: string;

  /** 下次复审到期时间。 */
  @Column({ type: "timestamptz" })
  dueAt: Date;

  @Column({ type: "varchar", length: 16, default: "pending" })
  status: KbDocReviewStatus;

  @Column({ type: "timestamptz", nullable: true })
  lastReviewedAt: Date | null;

  /** 最近一次到期提醒时间；cron 据此做 7 天静默去重。 */
  @Column({ type: "timestamptz", nullable: true })
  lastNotifiedAt: Date | null;

  @Column({ type: "varchar", length: 500, nullable: true })
  notes: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  createdByUserId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
