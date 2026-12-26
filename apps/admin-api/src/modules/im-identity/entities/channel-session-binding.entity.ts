import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { ChannelRoutePlatform } from "./channel-route-rule.entity";

/** 终态回执投递状态（与迁移 `1790000000405` CHECK 约束一致）。 */
export const CHANNEL_RECEIPT_STATUSES = ["pending", "sent", "failed"] as const;
export type ChannelReceiptStatus = (typeof CHANNEL_RECEIPT_STATUSES)[number];

/**
 * `channel_session_bindings` 表：IM 外部线程 ↔ 数字员工会话绑定表（迁移 `1790000000405`）。
 *
 * 唯一约束 `(platform, external_chat_id, external_thread_id)` 落在迁移 DDL，
 * 保证同一 IM 讨论线程复用同一个员工会话 `session_id`，并承载终态结构化回执的
 * 最近一次投递状态与错误摘录。
 *
 * 索引只在迁移 DDL 声明（实体不挂 `@Index`）。
 */
@Entity("channel_session_bindings")
export class ChannelSessionBinding {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "platform", type: "varchar", length: 32 })
  platform: ChannelRoutePlatform;

  @Column({ name: "external_chat_id", type: "varchar", length: 160 })
  externalChatId: string;

  @Column({ name: "external_thread_id", type: "varchar", length: 160 })
  externalThreadId: string;

  /** 绑定的员工会话 ID（`agent_sessions.id`）。 */
  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  /** 路由命中的数字员工 ID（`employee.id`）。 */
  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** 发起/归属的平台用户 ID（对齐 `users.id` integer 主键）。 */
  @Column({ name: "user_id", type: "integer" })
  userId: number;

  /** 最近一次终态回执投递状态；未触发投递前为 NULL。 */
  @Column({
    name: "last_receipt_status",
    type: "varchar",
    length: 16,
    nullable: true,
  })
  lastReceiptStatus: ChannelReceiptStatus | null;

  /** 最近一次终态回执投递时间。 */
  @Column({ name: "last_receipt_at", type: "timestamptz", nullable: true })
  lastReceiptAt: Date | null;

  /** 最近一次回执投递失败原因（已脱敏、≤ 300 字符）。 */
  @Column({
    name: "last_receipt_error",
    type: "varchar",
    length: 300,
    nullable: true,
  })
  lastReceiptError: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
