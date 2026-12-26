import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

export const AGENT_FOLLOWUP_DISMISSAL_REASONS = [
  "completed",
  "handed_over",
  "dismissed",
] as const;
export type AgentFollowupDismissalReason =
  (typeof AGENT_FOLLOWUP_DISMISSAL_REASONS)[number];

/**
 * 跟进待办去重抑制记录实体（`agent_followup_todo_dismissals`，迁移 `1790000000423`）。
 *
 * 约定：
 *  - 当带有 `dedupe_key` 的跟进项被交接（14 天）、完成（30 天）或忽略/软删除（30 天）时，
 *    落一条带 `suppress_until` 的抑制窗口记录；
 *  - 后续巡检或会话以同一 `dedupe_key` 再次提报时命中未过期窗口即跳过重提；
 *  - 全部索引在迁移 DDL 中声明，实体侧不声明 `@Index`。
 */
@Entity("agent_followup_todo_dismissals")
export class AgentFollowupTodoDismissal {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 归属用户 ID（对齐 `users.id`，integer）。 */
  @Column({ name: "owner_user_id", type: "integer" })
  ownerUserId: number;

  /** 可选来源触发器 ID（uuid）。 */
  @Column({ name: "trigger_id", type: "uuid", nullable: true })
  triggerId: string | null;

  /** 去重键（最长 180 字符）。 */
  @Column({ name: "dedupe_key", type: "varchar", length: 180 })
  dedupeKey: string;

  /** 抑制原因：`completed` | `handed_over` | `dismissed`。 */
  @Column({ name: "reason", type: "varchar", length: 24 })
  reason: AgentFollowupDismissalReason;

  /** 抑制截止时间（`now < suppress_until` 期间阻止同键重提）。 */
  @Column({ name: "suppress_until", type: "timestamptz" })
  suppressUntil: Date;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
