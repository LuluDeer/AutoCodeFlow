import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 换班申请状态封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const SHIFT_SWAP_STATUSES = [
  "pending_peer",
  "pending_admin",
  "approved",
  "rejected",
  "cancelled",
] as const;
export type ShiftSwapStatus = (typeof SHIFT_SWAP_STATUSES)[number];

/**
 * 换班申请（`shift_swaps`，迁移 1790000000308）。
 *
 * 状态机：
 *   pending_peer --accept--> pending_admin --approve--> approved
 *   pending_peer --reject--> rejected
 *   pending_peer|pending_admin --cancel--> cancelled
 *   pending_admin --admin_reject--> rejected
 *
 * 归属口径：`requesterUserId` / `targetUserId` 为内部用户 id（users.id），
 * 与 JWT 的 `user.id`（int）直接比较。可见性：申请人 / 目标人 / ADMIN。
 *
 * 管理员批准（approved）在同一事务内落一条 `oncall_overrides`，并把覆盖行
 * 主键回填到 `overrideId`；覆盖写入失败整笔回滚。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致，本仓唯一落库约定）。
 */
@Entity("shift_swaps")
@Index("idx_shift_swaps_requester_created", ["requesterUserId", "createdAt"])
@Index("idx_shift_swaps_target_status", ["targetUserId", "status"])
@Index("idx_shift_swaps_schedule_start", ["scheduleId", "startsAt"])
export class ShiftSwap {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属值班表 id（oncall_schedules.id）。 */
  @Column({ type: "uuid" })
  scheduleId: string;

  /** 发起换班的用户 id。 */
  @Column({ type: "int" })
  requesterUserId: number;

  /** 被请求接班的用户 id。 */
  @Column({ type: "int" })
  targetUserId: number;

  /** 换班窗口开始（含）。 */
  @Column({ type: "timestamptz" })
  startsAt: Date;

  /** 换班窗口结束（不含）。 */
  @Column({ type: "timestamptz" })
  endsAt: Date;

  /** 申请原因（可空）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  reason: string | null;

  @Column({ type: "varchar", length: 16, default: "pending_peer" })
  status: ShiftSwapStatus;

  /** 对方（target）确认 / 拒绝时刻。 */
  @Column({ type: "timestamptz", nullable: true })
  peerRespondedAt: Date | null;

  /** 管理员审批人 id。 */
  @Column({ type: "int", nullable: true })
  adminDecidedByUserId: number | null;

  /** 管理员审批时刻。 */
  @Column({ type: "timestamptz", nullable: true })
  adminDecidedAt: Date | null;

  /** 管理员审批备注（可空）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  adminNote: string | null;

  /** 批准后落地的值班覆盖行 id（oncall_overrides.id）。 */
  @Column({ type: "uuid", nullable: true })
  overrideId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
