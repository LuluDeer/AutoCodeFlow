import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 快照统计范围封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const OPERATION_QUALITY_SCOPES = ["all", "project", "user"] as const;
export type OperationQualityScope = (typeof OPERATION_QUALITY_SCOPES)[number];

/**
 * 客观运行质量周期快照（`operation_quality_snapshots`，迁移 1790000000314）。
 *
 * 一行 = 一次在 `[periodStart, periodEnd)` 时间窗上基于真实执行记录聚合出的
 * 质量快照；空数据全 0 与空数组，不造样例。列名逐字 camelCase。
 */
@Entity("operation_quality_snapshots")
@Index("idx_operation_quality_snapshots_scope_period_start", [
  "scope",
  "scopeId",
  "periodStart",
])
@Index("idx_operation_quality_snapshots_created_at", ["createdAt"])
export class OperationQualitySnapshot {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 16, default: "all" })
  scope: OperationQualityScope;

  @Column({ type: "varchar", length: 64, nullable: true })
  scopeId: string | null;

  @Column({ type: "timestamptz" })
  periodStart: Date;

  @Column({ type: "timestamptz" })
  periodEnd: Date;

  @Column({ type: "int", default: 0 })
  totalExecutions: number;

  @Column({ type: "int", default: 0 })
  succeeded: number;

  @Column({ type: "int", default: 0 })
  failed: number;

  @Column({ type: "int", default: 0 })
  timeout: number;

  @Column({ type: "numeric", precision: 5, scale: 2, default: 0 })
  successRate: number;

  @Column({ type: "int", nullable: true })
  avgDurationMs: number | null;

  @Column({ type: "jsonb", default: () => "'[]'" })
  topFailures: unknown[];

  @Column({ type: "jsonb", default: () => "'[]'" })
  degradedTools: unknown[];

  @Column({ type: "varchar", length: 64, nullable: true })
  generatedByUserId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
