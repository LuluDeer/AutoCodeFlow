import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from "typeorm";

/**
 * 评测结果（`eval_case_results`，迁移 1790000000307）。
 *
 * 一行 = 一次运行里对一条用例的输入 / 期望 / 评分标准快照 + 人工提交结果。
 * `(runId, caseId)` 唯一，防止同一用例在同一次运行里出现两条结果。
 * 用例后续被编辑或删除不影响历史运行（快照独立保存）。
 *
 * `passed` 为 NULL 表示尚未结算；非空即已结算（`settledAt` 同步写入）。
 * 运行仍为 `running` 时允许覆盖提交同一结果（纠正误判），运行终态后
 * service 以 `AGENT_EVAL_INVALID_STATE` 拦截。
 */
@Entity("eval_case_results")
@Unique("uq_eval_case_results_run_case", ["runId", "caseId"])
@Index("idx_eval_case_results_run", ["runId"])
export class EvalCaseResult {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  runId: string;

  @Column({ type: "uuid" })
  caseId: string;

  @Column({ type: "text" })
  inputSnapshot: string;

  @Column({ type: "text", nullable: true })
  expectedSnapshot: string | null;

  @Column({ type: "text", nullable: true })
  rubricSnapshot: string | null;

  @Column({ type: "int", default: 1 })
  weight: number;

  @Column({ type: "text", nullable: true })
  actualOutput: string | null;

  @Column({ type: "boolean", nullable: true })
  passed: boolean | null;

  @Column({ type: "int", nullable: true })
  score: number | null;

  @Column({ type: "varchar", length: 500, nullable: true })
  note: string | null;

  @Column({ type: "timestamptz", nullable: true })
  settledAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
