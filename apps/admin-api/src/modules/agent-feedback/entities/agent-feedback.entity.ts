import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  FeedbackRating,
  FeedbackReasonTag,
} from "../agent-feedback.constants";

/**
 * AI 回答反馈（`agent_feedback`，迁移 1790000000298）。
 *
 * 一行 = 某用户对某条 AI 回答的一次评价：`rating` 为 up / down，`reasonTags`
 * 是差评原因的机器码数组（最多 5 项），`comment` 可选。
 *
 * 归属口径：`userId` 是 `String(user.id)`（varchar(64)，与 shift-handoff /
 * privacy_requests 同款字符串落库），读 / 改 / 删一律按它过滤隔离，越权访问
 * 他人反馈一律 404（不暴露存在性）。
 *
 * 重复提交口径：`(sessionId, messageRef, userId)` 上有**部分唯一索引**
 * （`WHERE "messageRef" IS NOT NULL`）。有 `messageRef` 的反馈（即针对具体
 * 消息的那一条）同一用户重复提交时服务层改为 UPDATE（upsert），库级唯一索引
 * 兜住并发双写；不带 `messageRef` 的自由反馈不参与去重。
 *
 * 索引只在迁移 DDL 声明（`scripts/check-index-drift.mjs` 要求实体显式命名的
 * `@Index` 与 DDL 的 名称/表/列序/唯一性 逐字一致）。
 */
@Entity("agent_feedback")
@Index("idx_agent_feedback_user_created", ["userId", "createdAt"])
@Index("idx_agent_feedback_employee_created", ["employeeId", "createdAt"])
@Index("idx_agent_feedback_rating_created", ["rating", "createdAt"])
@Index(
  "uq_agent_feedback_session_message_user",
  ["sessionId", "messageRef", "userId"],
  { unique: true, where: `"messageRef" IS NOT NULL` },
)
export class AgentFeedback {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 关联的会话 id（`agent_sessions.sessionId` 口径，varchar(64)）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  sessionId: string | null;

  /** 会话内的消息定位（`agent_session_steps.id` 或客户端消息 id，最长 128）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  messageRef: string | null;

  @Column({ type: "varchar", length: 8 })
  rating: FeedbackRating;

  /** 差评原因机器码（最多 5 项；up 时允许为空数组）。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  reasonTags: FeedbackReasonTag[];

  /** 自由评论（最长 1000；管理面读端会再截断 + 脱敏）。 */
  @Column({ type: "varchar", length: 1000, nullable: true })
  comment: string | null;

  /** 归属用户（`String(users.id)`）。 */
  @Column({ type: "varchar", length: 64 })
  userId: string;

  /** 归属数字员工（可空；`employee.id`）。 */
  @Column({ type: "uuid", nullable: true })
  employeeId: string | null;

  /** 回答所用模型标识（可空；`varchar(128)`）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  model: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
