import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * 反馈投票（`user_feedback_votes`，迁移 1790000000309）。
 *
 * 一行 = 某用户对某条反馈的一次投票；`(feedbackId, userId)` 唯一索引保证
 * 同一用户对同一条反馈最多一票（并发兜底由该唯一索引收口）。toggle 语义
 * 在 service 事务内实现：存在则删（取消），不存在则插（投票）。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致，本仓唯一落库约定）。
 */
@Entity("user_feedback_votes")
@Index("uq_user_feedback_votes_feedback_user", ["feedbackId", "userId"], {
  unique: true,
})
@Index("idx_user_feedback_votes_feedback", ["feedbackId"])
export class UserFeedbackVote {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  feedbackId: string;

  /** 投票用户 id（`String(user.id)`）。 */
  @Column({ type: "varchar", length: 64 })
  userId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
