import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 里程碑状态（R40-S1）。 */
export type MilestoneStatus = "pending" | "in_progress" | "done" | "skipped";

export const MILESTONE_STATUSES: readonly MilestoneStatus[] = [
  "pending",
  "in_progress",
  "done",
  "skipped",
];

/**
 * `employee_goal_milestones` 表：目标下的里程碑 / 子任务项。
 *
 * `position` 为列表排序序号（同目标内按 position 升序）；`completedAt` 仅在
 * 里程碑进入 `done` 时写入，回退到 pending/in_progress 时清空。
 */
@Entity("employee_goal_milestones")
@Index("idx_goal_milestones_goal", ["goalId", "position"])
export class EmployeeGoalMilestone {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 所属目标（`employee_goals.id`，ON DELETE CASCADE）。 */
  @Column({ type: "uuid" })
  goalId: string;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "varchar", length: 16, default: "pending" })
  status: MilestoneStatus;

  /** 排序序号（越小越靠前）。 */
  @Column({ type: "integer", default: 0 })
  position: number;

  @Column({ type: "timestamptz", nullable: true })
  dueAt: Date | null;

  /** 补充备注（可空）。 */
  @Column({ type: "text", nullable: true })
  note: string | null;

  /** 完成时间（仅 done 时非空）。 */
  @Column({ type: "timestamptz", nullable: true })
  completedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
