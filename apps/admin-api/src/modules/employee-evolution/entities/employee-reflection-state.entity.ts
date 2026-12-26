import { Column, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";

export const SALIENCE_SIGNAL_TYPES = [
  "failure",
  "rejection",
  "negative_feedback",
] as const;
export type SalienceSignalType = (typeof SALIENCE_SIGNAL_TYPES)[number];

/** 各异常信号的默认反思显著性增量。 */
export const SALIENCE_SIGNAL_WEIGHTS: Readonly<
  Record<SalienceSignalType, number>
> = {
  failure: 3,
  rejection: 2,
  negative_feedback: 2,
};

/** 触发建议反思的默认显著性阈值。 */
export const DEFAULT_SALIENCE_THRESHOLD = 10;

/** 两次反思之间的默认冷却时长（分钟）。 */
export const DEFAULT_REFLECTION_COOLDOWN_MINUTES = 60;

/**
 * 数字员工反思显著性状态表（`employee_reflection_states`，迁移 1790000000419）。
 *
 * 每个数字员工至多一行，以 `employee_id` 为主键，支持 `INSERT ... ON CONFLICT DO UPDATE`
 * 原子累加失败/拒绝/负向反馈显著性，并在反思完成后重置分数并写入冷却窗口。
 * 索引仅在迁移 DDL 声明，实体不挂 `@Index`。
 */
@Entity("employee_reflection_states")
export class EmployeeReflectionState {
  @PrimaryColumn({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @Column({ name: "salience_score", type: "double precision", default: 0 })
  salienceScore: number;

  @Column({ name: "failure_count", type: "int", default: 0 })
  failureCount: number;

  @Column({ name: "rejection_count", type: "int", default: 0 })
  rejectionCount: number;

  @Column({ name: "negative_feedback_count", type: "int", default: 0 })
  negativeFeedbackCount: number;

  @Column({ name: "last_reflected_at", type: "timestamptz", nullable: true })
  lastReflectedAt: Date | null;

  @Column({ name: "cooldown_until", type: "timestamptz", nullable: true })
  cooldownUntil: Date | null;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
