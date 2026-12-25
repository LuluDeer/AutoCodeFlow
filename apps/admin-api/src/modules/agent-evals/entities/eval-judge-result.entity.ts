import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from "typeorm";

/** 评测裁决来源封闭值域（默认 llm_judge）。 */
export const EVAL_JUDGE_RESULT_SOURCES = ["llm_judge"] as const;
export type EvalJudgeResultSource = (typeof EVAL_JUDGE_RESULT_SOURCES)[number];

/**
 * LLM Judge 单条裁决（`eval_judge_results`，迁移 1790000000342）。
 *
 * 一行 = 一次自动评分对一条评测结果（`caseResultId`）给出的结构化裁决：
 * `passed` 三态：true / false / null（null = 模型输出不可解析，降级为未判定，
 * 不编造结论）；`reason` 与 `evidenceQuote` 来自模型原话，解析失败时为 null。
 * `caseResultId` 唯一：同一结果重评覆盖先前裁决，不堆重复行。
 */
@Entity("eval_judge_results")
@Unique("uq_eval_judge_results_case_result", ["caseResultId"])
@Index("idx_eval_judge_results_run", ["runId"])
export class EvalJudgeResult {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  datasetId: string;

  @Column({ type: "uuid" })
  runId: string;

  @Column({ type: "uuid" })
  caseResultId: string;

  @Column({ type: "boolean", nullable: true })
  passed: boolean | null;

  @Column({ type: "text", nullable: true })
  reason: string | null;

  @Column({ type: "text", nullable: true })
  evidenceQuote: string | null;

  @Column({ type: "varchar", length: 128, nullable: true })
  judgeModel: string | null;

  @Column({ type: "varchar", length: 32, default: "llm_judge" })
  source: EvalJudgeResultSource;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
