import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 评测用例（`eval_cases`，迁移 1790000000307）。
 *
 * 一行 = 评测集下的一条用例：输入 / 期望输出（可选）/ 评分标准（可选）/
 * 权重（1~100，加权通过率用）/ 排序号。运行创建时按 `orderIndex` 升序
 * 快照到 `eval_case_results`，之后用例的修改不影响历史运行。
 */
@Entity("eval_cases")
@Index("idx_eval_cases_dataset_order", ["datasetId", "orderIndex"])
export class EvalCase {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  datasetId: string;

  @Column({ type: "text" })
  input: string;

  @Column({ type: "text", nullable: true })
  expectedOutput: string | null;

  @Column({ type: "text", nullable: true })
  rubric: string | null;

  @Column({ type: "int", default: 1 })
  weight: number;

  @Column({ type: "int", default: 0 })
  orderIndex: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
