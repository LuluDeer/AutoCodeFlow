import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 交接单状态机：draft（可改）→ published（已发布待接收）→ acknowledged（接班人
 * 已接收）；cancelled 为保留终态（本轮无端点产生，DDL 已开档避免后续迁移）。
 */
export const SHIFT_HANDOFF_STATUSES = [
  "draft",
  "published",
  "acknowledged",
  "cancelled",
] as const;
export type ShiftHandoffStatus = (typeof SHIFT_HANDOFF_STATUSES)[number];

/** 交接快照里未结任务的明细上限（计数不受此限）。 */
export const SHIFT_HANDOFF_OPEN_TASK_LIMIT = 20;

/** 未结任务明细（快照用最小字段集）。 */
export interface ShiftHandoffOpenTaskRef {
  id: string;
  name: string;
  status: string;
}

/** 当前值班人（与 `OncallService.getCurrent` 的解析口径一致）。 */
export interface ShiftHandoffOncallDuty {
  scheduleId: string;
  name: string;
  userId: number | null;
  via: "override" | "rotation" | "none";
}

/**
 * 自动采集的交接快照。
 *
 * `degraded` 记录本轮采集失败的分区名——空数组 = 四个分区都拿到了真实数字。
 * 分区失败一律降级成 0 / 空列表并记名，绝不把失败伪装成「真的没有」。
 */
export interface ShiftHandoffContext {
  openTasks: { count: number; items: ShiftHandoffOpenTaskRef[] };
  pendingApprovals: { count: number };
  activeSessions: { count: number };
  oncall: ShiftHandoffOncallDuty[];
  collectedAt: string;
  degraded: string[];
}

/**
 * 班次交接单（`shift_handoffs`，迁移 1790000000296）。
 *
 * `fromUserId` / `toUserId` 是用户标识字符串（本表 varchar(64) 口径）。本仓
 * `users.id` 是整数，服务层统一以 `String(user.id)` 落库，因此「是不是交接人 /
 * 接班人」是一次字符串等值比较，不依赖调用方传数的形态。
 *
 * `context` / `summary` 只在 draft 阶段可改；状态迁移全部走条件 UPDATE
 * （ADR-026），并发重复 ack 只有一方生效。
 */
@Entity("shift_handoffs")
@Index("idx_shift_handoffs_team_handoffAt", ["teamKey", "handoffAt"])
@Index("idx_shift_handoffs_to_status", ["toUserId", "status"])
export class ShiftHandoff {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 团队标识（可空；空 = 未分级的值班交接）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  teamKey: string | null;

  /** 班次标签，如「2026-12-24 白班」。 */
  @Column({ type: "varchar", length: 64 })
  shiftLabel: string;

  /** 交班人（`String(users.id)`）。 */
  @Column({ type: "varchar", length: 64 })
  fromUserId: string;

  /** 接班人（`String(users.id)`）；可空，发布前必须补上。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  toUserId: string | null;

  @Column({ type: "varchar", length: 16, default: "draft" })
  status: ShiftHandoffStatus;

  /** 交接摘要（纯文本；draft 阶段可改）。 */
  @Column({ type: "text", default: "" })
  summary: string;

  /** 建单时自动采集的快照（失败分区记在 `degraded`）。 */
  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  context: ShiftHandoffContext;

  /** 交接时刻（缺省为建单时刻）。 */
  @Column({ type: "timestamptz" })
  handoffAt: Date;

  @Column({ type: "timestamptz", nullable: true })
  publishedAt: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  acknowledgedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
