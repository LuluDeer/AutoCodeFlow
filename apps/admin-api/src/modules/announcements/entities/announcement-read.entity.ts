import { Column, Entity, Index, PrimaryGeneratedColumn } from "typeorm";

/**
 * 公告已读回执（`announcement_reads`，迁移 1790000000304）。
 *
 * 一行 = 某个用户对某条公告的一次已读；`(announcementId, userId)` 唯一约束
 * 保证幂等写入（先查后插 + 唯一约束兜底）。`userId` 为 varchar(64)，与
 * `announcements.createdByUserId` 及任务域历史 id 口径一致（服务层按
 * `String(user.id)` 比较）。
 */
@Entity("announcement_reads")
@Index(
  "uq_announcement_reads_announcement_user",
  ["announcementId", "userId"],
  {
    unique: true,
  },
)
@Index("idx_announcement_reads_user_announcement", ["userId", "announcementId"])
export class AnnouncementRead {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  announcementId: string;

  @Column({ type: "varchar", length: 64 })
  userId: string;

  @Column({ type: "timestamptz", default: () => "now()" })
  readAt: Date;
}
