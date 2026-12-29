import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 交付回推目标会话类型（与迁移 1790000000462 CHECK 同值）。 */
export const EMPLOYEE_DELIVERY_SOURCE_KINDS = [
  "chat_group",
  "employee_session",
] as const;
export type EmployeeDeliverySourceKind =
  (typeof EMPLOYEE_DELIVERY_SOURCE_KINDS)[number];

/** 回推状态（DELIVERED = 已交付回推；RETURNED = 退回）。 */
export const EMPLOYEE_DELIVERY_STATUSES = ["delivered", "returned"] as const;
export type EmployeeDeliveryStatus =
  (typeof EMPLOYEE_DELIVERY_STATUSES)[number];

/**
 * 回执（外部通道投递）状态。
 *
 * 与 `delivery_status` 是**两个事实**，不要合并：
 *  - `delivery_status`：回推卡片本身是否落库（历史字段，保持兼容）；
 *  - `notice_status`：卡片的**外部通道**投递事实——群通知是否真的发出去了。
 *
 * 只有 `sent` 才能说「已通知到群里」；`pending` = 未知/未尝试；`failed` = 尝试过且失败，
 * 允许人工重放（POST /api/employee-deliveries/:id/notice/replay）。
 */
export const EMPLOYEE_DELIVERY_NOTICE_STATUSES = [
  "pending",
  "sent",
  "failed",
] as const;
export type EmployeeDeliveryNoticeStatus =
  (typeof EMPLOYEE_DELIVERY_NOTICE_STATUSES)[number];

/**
 * 交付回推记录（`employee_delivery_replies`，迁移 1790000000462）。
 *
 * 同一委派单 + 同一来源（source_kind, source_ref）只允许一行（命名唯一约束
 * `uq_employee_delivery_replies_source`），保证「回推一次、不重复插群消息」。
 * 不挂 @Index：索引/约束只在 DDL 声明（守 check-index-drift）。
 */
@Entity("employee_delivery_replies")
export class EmployeeDeliveryReply {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "delegation_id", type: "uuid" })
  delegationId: string;

  @Column({ name: "work_item_id", type: "uuid", nullable: true })
  workItemId: string | null;

  @Column({ name: "source_kind", type: "varchar", length: 16 })
  sourceKind: EmployeeDeliverySourceKind;

  @Column({ name: "source_ref", type: "varchar", length: 120 })
  sourceRef: string;

  @Column({
    name: "source_member_key",
    type: "varchar",
    length: 120,
    nullable: true,
  })
  sourceMemberKey: string | null;

  @Column({ name: "requested_by_user_id", type: "int", nullable: true })
  requestedByUserId: number | null;

  @Column({ name: "reply_message_id", type: "uuid", nullable: true })
  replyMessageId: string | null;

  @Column({
    name: "delivery_status",
    type: "varchar",
    length: 16,
    default: "delivered",
  })
  deliveryStatus: EmployeeDeliveryStatus;

  @Column({
    name: "notice_status",
    type: "varchar",
    length: 16,
    default: "pending",
  })
  noticeStatus: EmployeeDeliveryNoticeStatus;

  /** 最近一次群回执失败原因（成功/未尝试时为 NULL；有界截断）。 */
  @Column({ name: "notice_error", type: "text", nullable: true })
  noticeError: string | null;

  /** 最近一次回执尝试时间（未尝试为 NULL）。 */
  @Column({ name: "notice_attempted_at", type: "timestamptz", nullable: true })
  noticeAttemptedAt: Date | null;

  @Column({ name: "title", type: "varchar", length: 200 })
  title: string;

  @Column({ name: "summary", type: "text", nullable: true })
  summary: string | null;

  @Column({
    name: "deliverable_ids",
    type: "jsonb",
    nullable: true,
    default: () => "'[]'::jsonb",
  })
  deliverableIds: string[] | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
