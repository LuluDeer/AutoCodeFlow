import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { ServiceRequestStatus } from "../service-requests.constants";

/**
 * 服务台申请单（`service_requests`，迁移 1790000000311）。
 *
 * 一行 = 一名员工按模板提交的一次申请。`templateName` 是提交时的快照：
 * 模板后续改名或删除都不影响历史申请可读（模板删除不做引用阻断）。
 *
 * 状态机：
 *   submitted --approve--> approved --start--> in_progress --fulfill--> fulfilled
 *   submitted --reject--> rejected
 *   submitted | approved --cancel--> cancelled
 * 全部状态迁移走带前置状态谓词的条件 UPDATE（ADR-026），命中 0 行即 409。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）；索引与 DDL 同名同列。
 * W16-9 起增加 SLA 到期 / 超时 / 升级标记（迁移 1790000000332），
 * `breachedAt` 与 `escalationNotifiedAt` 均以条件写占位，防重复提醒。
 */
@Entity("service_requests")
@Index("idx_service_requests_requester_created", [
  "requesterUserId",
  "createdAt",
])
@Index("idx_service_requests_status_created", ["status", "createdAt"])
@Index("idx_service_requests_template", ["templateId"])
@Index("idx_service_requests_status_dueAt", ["status", "dueAt"])
export class ServiceRequest {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  templateId: string;

  /** 提交时的模板名快照（模板改名 / 删除后仍保留）。 */
  @Column({ type: "varchar", length: 160 })
  templateName: string;

  @Column({ type: "varchar", length: 64 })
  requesterUserId: string;

  @Column({ type: "varchar", length: 200 })
  title: string;

  /** 归一化后的表单值（按模板 fields 的 key 存储）。 */
  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  formData: Record<string, unknown>;

  @Column({ type: "varchar", length: 16, default: "submitted" })
  status: ServiceRequestStatus;

  /** 审批人（approve / reject 时写入）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  approverUserId: string | null;

  /** 审批时刻（approve / reject 时写入）。 */
  @Column({ type: "timestamptz", nullable: true })
  approvedAt: Date | null;

  /** 审批 / 驳回说明。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  decisionNote: string | null;

  /** 处理人（start 时写入；缺省为执行开始操作的管理员）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  assigneeUserId: string | null;

  /** 完成时刻（fulfill 时写入）。 */
  @Column({ type: "timestamptz", nullable: true })
  fulfilledAt: Date | null;

  /** 完成说明。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  fulfillNote: string | null;

  /** 承诺到期时刻（提交时按模板 slaHours 快照；null = 无 SLA）。 */
  @Column({ type: "timestamptz", nullable: true })
  dueAt: Date | null;

  /** 首次超时扫描时刻（条件写 ONLY NULL；null = 尚未标记超时）。 */
  @Column({ type: "timestamptz", nullable: true })
  breachedAt: Date | null;

  /** 首次升级通知占位时刻（条件写 ONLY NULL；null = 尚未升级）。 */
  @Column({ type: "timestamptz", nullable: true })
  escalationNotifiedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
