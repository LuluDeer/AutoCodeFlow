import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 评测运行状态封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const EVAL_RUN_STATUSES = ["running", "completed", "cancelled"] as const;
export type EvalRunStatus = (typeof EVAL_RUN_STATUSES)[number];

/** 评测运行模式封闭枚举：manual 人工发起 / auto 定时调度自动评分。 */
export const EVAL_RUN_MODES = ["manual", "auto"] as const;
export type EvalRunMode = (typeof EVAL_RUN_MODES)[number];

/**
 * 评测运行（`eval_runs`，迁移 1790000000307）。
 *
 * 一次运行 = 对评测集当前全部用例做快照并生成 `eval_case_results`。
 * 状态机：`running` → `completed`（全部结果已提交，条件更新）或
 * `cancelled`（人工取消，条件更新）；终态不可再提交结果。
 *
 * 聚合口径（加权）：
 *  - `settledCases` = 已提交结果（passed 非空）的用例数；
 *  - `passedCases` / `failedCases` = 已结算中 passed=true / false 的用例数；
 *  - `passRate` = 已结算用例中 passed 的权重之和 / 已结算权重之和 × 100，
 *    保留两位小数（无已结算样本时为 NULL）。
 */
@Entity("eval_runs")
@Index("idx_eval_runs_dataset_created", ["datasetId", "createdAt"])
export class EvalRun {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  datasetId: string;

  @Column({ type: "varchar", length: 16, default: "running" })
  status: EvalRunStatus;

  @Column({ type: "varchar", length: 16, default: "manual" })
  mode: EvalRunMode;

  @Column({ type: "int", default: 0 })
  totalCases: number;

  @Column({ type: "int", default: 0 })
  settledCases: number;

  @Column({ type: "int", default: 0 })
  passedCases: number;

  @Column({ type: "int", default: 0 })
  failedCases: number;

  @Column({ type: "numeric", precision: 5, scale: 2, nullable: true })
  passRate: number | null;

  @Column({ type: "varchar", length: 500, nullable: true })
  note: string | null;

  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @Column({ type: "timestamptz", default: () => "now()" })
  startedAt: Date;

  @Column({ type: "timestamptz", nullable: true })
  completedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
