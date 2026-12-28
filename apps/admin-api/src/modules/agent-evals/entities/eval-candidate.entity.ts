import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from "typeorm";

/** 候选来源封闭值域（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const EVAL_CANDIDATE_SOURCES = ["production", "feedback"] as const;
export type EvalCandidateSource = (typeof EVAL_CANDIDATE_SOURCES)[number];

/** 候选状态封闭值域（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const EVAL_CANDIDATE_STATUSES = [
  "pending",
  "accepted",
  "rejected",
] as const;
export type EvalCandidateStatus = (typeof EVAL_CANDIDATE_STATUSES)[number];

/**
 * 线上失败 → 评测候选池（`eval_candidates`，迁移 1790000000334）。
 *
 * 一行 = 从线上执行失败或用户差评收敛出的待评审候选；`problemSummary` 与
 * `citedText` 在写入前统一经过既有脱敏工具，不落原始凭据。
 * `(source, sourceId)` 唯一保证来源扫描重复执行幂等；接受时写
 * `status=accepted` 与 `acceptedCaseId`，驳回时写 `status=rejected`。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致，本仓唯一落库约定）；命名索引与 DDL
 * 名称/表/列序/唯一性逐字一致（`scripts/check-index-drift.mjs`）。
 */
@Entity("eval_candidates")
@Unique("uq_eval_candidates_source_source_id", ["source", "sourceId"])
@Index("idx_eval_candidates_status_created", ["status", "createdAt"])
export class EvalCandidate {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 16 })
  source: EvalCandidateSource;

  /** 来源侧稳定业务键；跨表来源以 `<table>:<id>` 前缀隔离。 */
  @Column({ type: "varchar", length: 128 })
  sourceId: string;

  /** 关联会话（若有），可空。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  sessionId: string | null;

  /** 已脱敏的问题摘要。 */
  @Column({ type: "text" })
  problemSummary: string;

  /** 已脱敏的引用片段，可空。 */
  @Column({ type: "text", nullable: true })
  citedText: string | null;

  /** 来源侧原因机器码（差评原因标签 / 反馈类别），可空。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  reasonCode: string | null;

  @Column({ type: "varchar", length: 16, default: "pending" })
  status: EvalCandidateStatus;

  /** 接受后生成的评测用例 id，可空。 */
  @Column({ type: "uuid", nullable: true })
  acceptedCaseId: string | null;

  /** 生成该候选的管理员 id（String(user.id)），可空。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  createdByUserId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
