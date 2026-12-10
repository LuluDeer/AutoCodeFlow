import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 升格申请状态（与迁移 `chk_memory_promotion_request_status` 同值域）。 */
export type MemoryPromotionStatus = "pending" | "approved" | "rejected";

/**
 * `memory_promotion_request` 表：私人记忆升格为团队记忆的审批实体。
 *
 * 物理列 snake_case、TS 属性 camelCase（与 `memory` / `employee` 实体同款）。
 * 索引只在迁移 1790000000225 的 DDL 声明；实体不挂 `@Index`，避免
 * index-drift 守卫看到两套命名（见 memory.entity.ts 头注）。
 *
 * `decidedBy` 记的是 ADMIN 的 `username`（varchar(64)），不是 user id；
 * `promotedMemoryId` 桥接审批生成的 `scope='team'` 记忆行。
 */
@Entity("memory_promotion_request")
export class MemoryPromotionRequest {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "memory_id", type: "uuid" })
  memoryId: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** `users.id` 是 integer，不是 uuid。 */
  @Column({ name: "requester_user_id", type: "int" })
  requesterUserId: number;

  /** 审批时快照：员工 projectId ?? DEFAULT_PROJECT_ID，无 FK。 */
  @Column({ name: "team_id", type: "uuid" })
  teamId: string;

  @Column({ name: "status", type: "varchar", length: 16, default: "pending" })
  status: MemoryPromotionStatus;

  @Column({ name: "reason", type: "varchar", length: 500, nullable: true })
  reason: string | null;

  @Column({
    name: "decision_note",
    type: "varchar",
    length: 500,
    nullable: true,
  })
  decisionNote: string | null;

  @Column({ name: "decided_at", type: "timestamptz", nullable: true })
  decidedAt: Date | null;

  @Column({ name: "decided_by", type: "varchar", length: 64, nullable: true })
  decidedBy: string | null;

  @Column({ name: "promoted_memory_id", type: "uuid", nullable: true })
  promotedMemoryId: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
