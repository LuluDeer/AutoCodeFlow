import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import { inboundEmailBigIntTransformer } from "./inbound-email-trigger.entity";

export const INBOUND_EMAIL_DELIVERY_OUTCOMES = [
  "dispatched",
  "deduped",
  "rejected_sender",
  "rejected_auth",
  "rejected_filter",
  "dry_run",
] as const;

export type InboundEmailDeliveryOutcome =
  (typeof INBOUND_EMAIL_DELIVERY_OUTCOMES)[number];

/**
 * 入站认证邮件投递去重与审计流水实体（`inbound_email_deliveries`，迁移 1790000000447）。
 *
 * 约束：
 *  - `(trigger_id, message_id)` 唯一索引仅在迁移 DDL 声明，实体不挂 `@Index` / `@Unique`；
 *  - 仅存储脱敏后的发件人与主题摘要（`sender_redacted` / `subject_redacted`），绝不落盘原始敏感正文；
 *  - 外键 `trigger_id` 带 `ON DELETE CASCADE`，触发器删除时同步清理流水。
 */
@Entity("inbound_email_deliveries")
export class InboundEmailDelivery {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "trigger_id", type: "uuid" })
  triggerId: string;

  @Column({ name: "message_id", type: "varchar", length: 255 })
  messageId: string;

  @Column({
    name: "imap_uid",
    type: "bigint",
    nullable: true,
    transformer: inboundEmailBigIntTransformer,
  })
  imapUid: number | null;

  @Column({ name: "sender_redacted", type: "varchar", length: 200 })
  senderRedacted: string;

  @Column({ name: "subject_redacted", type: "varchar", length: 240 })
  subjectRedacted: string;

  @Column({ name: "spf_dkim_ok", type: "boolean", default: false })
  spfDkimOk: boolean;

  @Column({ name: "outcome", type: "varchar", length: 24 })
  outcome: InboundEmailDeliveryOutcome;

  @Column({ name: "session_id", type: "uuid", nullable: true })
  sessionId: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
