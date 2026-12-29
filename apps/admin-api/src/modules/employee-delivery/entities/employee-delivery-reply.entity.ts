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
