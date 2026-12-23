import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 目标状态（R40-S1）：
 *  · `active`        推进中；
 *  · `waiting_user`  等待人工澄清 / 输入，不被执行侧误杀；
 *  · `paused`       人工暂停；
 *  · `completed`     终态：已收口；
 *  · `cancelled`     终态：已放弃。
 */
export type GoalStatus =
  "active" | "waiting_user" | "paused" | "completed" | "cancelled";

/** 目标优先级（值域由迁移 CHECK 与 DTO IsIn 双收口）。 */
export type GoalPriority = "low" | "normal" | "high" | "urgent";

export const GOAL_STATUSES: readonly GoalStatus[] = [
  "active",
  "waiting_user",
  "paused",
  "completed",
  "cancelled",
];

export const GOAL_PRIORITIES: readonly GoalPriority[] = [
  "low",
  "normal",
  "high",
  "urgent",
];

/** 终态集合：终态目标不再接受状态流转。 */
export const GOAL_TERMINAL_STATUSES: readonly GoalStatus[] = [
  "completed",
  "cancelled",
];

/**
 * `employee_goals` 表：员工跨天 / 跨会话的长目标（R40-S1）。
 *
 * Goal 是工作项之上的「目标 + 里程碑」聚合层，不替代 work_item / 编排图，
 * 也不新建执行引擎。列名沿用本仓 camelCase 直落 PG 约定（实体属性名 = 库列名），
 * 命名 `@Index` 与迁移 DDL 逐字一致（check-index-drift 守卫）。
 */
@Entity("employee_goals")
@Index("idx_employee_goals_employee", ["employeeId", "status"])
@Index("idx_employee_goals_creator", ["creatorUserId"])
export class EmployeeGoal {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 归属员工（`employee.id`，ON DELETE CASCADE）。 */
  @Column({ type: "uuid" })
  employeeId: string;

  /** 目标标题（一句话）。 */
  @Column({ type: "varchar", length: 200 })
  title: string;

  /** 目标说明 / 验收标准（text）。 */
  @Column({ type: "text" })
  objective: string;

  @Column({ type: "varchar", length: 20, default: "active" })
  status: GoalStatus;

  @Column({ type: "varchar", length: 16, default: "normal" })
  priority: GoalPriority;

  /** 截止时间；NULL = 未设定。 */
  @Column({ type: "timestamptz", nullable: true })
  dueAt: Date | null;

  /** 创建者用户 id（`users.id` 为 integer；NULL = 机器面 / 直调）。 */
  @Column({ type: "integer", nullable: true })
  creatorUserId: number | null;

  /** 创建者用户名（审计可追溯）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  creatorName: string | null;

  /** 里程碑完成进度（0..100，服务端按里程碑重算，不接受客户端传值）。 */
  @Column({ type: "integer", default: 0 })
  progress: number;

  /** 最近一次进展小结（可空）。 */
  @Column({ type: "text", nullable: true })
  latestSummary: string | null;

  /** 乐观锁版本：每次条件更新 +1（ADR-026）。 */
  @Column({ type: "integer", default: 1 })
  version: number;

  /** 收口时间（completed / cancelled 时写入）。 */
  @Column({ type: "timestamptz", nullable: true })
  completedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
