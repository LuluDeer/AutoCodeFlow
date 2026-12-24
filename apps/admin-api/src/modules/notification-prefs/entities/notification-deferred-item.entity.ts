import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 通知级别闭包（与迁移 1790000000280 的 CHECK 同源）。 */
export const NOTIFICATION_SEVERITIES = ["info", "warning", "critical"] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

/**
 * `notification_deferred_items` 表：DND 期被延迟合并的非关键通知缓冲（W3-6）。
 *
 * 行语义：某条站内通知在 DND 期未被即时强提醒，先记入本表，摘要任务到点聚合为一条
 * digest 通知。`digestedAt` 为 NULL 表示尚未汇总；成功聚合后回写，失败保留待下轮重试。
 */
@Entity("notification_deferred_items")
export class NotificationDeferredItem {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** `users.id` 是 integer。 */
  @Column({ type: "int" })
  userId: number;

  /** 原通知 kind（与 `user_notification.kind` 同口径，varchar 64）。 */
  @Column({ type: "varchar", length: 64 })
  kind: string;

  /** 原通知 payload（DB CHECK 保证是 JSON object）。 */
  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  payload: Record<string, unknown>;

  @Column({ type: "varchar", length: 16, default: "info" })
  severity: NotificationSeverity;

  /** 摘要预览标题（摘要列表前 N 条展示用），可空。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  summary: string | null;

  /** 汇总时刻；NULL = 待汇总。 */
  @Column({ type: "timestamptz", nullable: true })
  digestedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
