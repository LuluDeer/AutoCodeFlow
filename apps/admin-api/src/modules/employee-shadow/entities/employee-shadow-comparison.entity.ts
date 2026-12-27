import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";

import { EmployeeShadowCampaign } from "./employee-shadow-campaign.entity";

export const SHADOW_COMPARISON_VERDICTS = [
  "pending",
  "better",
  "equivalent",
  "regressed",
] as const;
export type ShadowComparisonVerdict =
  (typeof SHADOW_COMPARISON_VERDICTS)[number];

/** 人工复核可写入的终态裁决值。 */
export const SHADOW_REVIEWABLE_VERDICTS = [
  "better",
  "equivalent",
  "regressed",
] as const;
export type ShadowReviewableVerdict =
  (typeof SHADOW_REVIEWABLE_VERDICTS)[number];

/** 生产或影子运行中记录的单条工具调用摘要（落库前已完成凭据脱敏）。 */
export interface ShadowToolCallRecord {
  toolName: string;
  argsSummary?: string;
  mutating?: boolean;
  latencyMs?: number;
  costMicroUsd?: number;
}

/** 确定性差异评分引擎产出的结构化比对摘要。 */
export interface ShadowDivergenceSummary {
  addedTools: string[];
  removedTools: string[];
  argDiffCount: number;
  mutatingInterceptedCount: number;
  latencyDeltaMs: number;
  costDeltaMicroUsd: number;
  prodToolCount: number;
  shadowToolCount: number;
}

const numericColumnTransformer = {
  to: (value: number | null | undefined): number | null | undefined => value,
  from: (value: string | number | null | undefined): number => {
    if (value === null || value === undefined) return 0;
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  },
};

/**
 * 数字员工灰度影子演练样本比对表（`employee_shadow_comparisons`，迁移 1790000000433）。
 *
 * 约定：
 *  - 物理列名 snake_case，TS 属性 camelCase；
 *  - `reviewed_by` 为 `integer NULL`，对齐全仓 `users.id`（SERIAL）；
 *  - 全部索引只在迁移 DDL 声明，实体不挂 `@Index`（避免 index-drift 误报）。
 */
@Entity("employee_shadow_comparisons")
export class EmployeeShadowComparison {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "campaign_id", type: "uuid" })
  campaignId: string;

  @ManyToOne(() => EmployeeShadowCampaign, { onDelete: "CASCADE" })
  @JoinColumn({ name: "campaign_id" })
  campaign?: EmployeeShadowCampaign;

  @Column({ name: "source_event_ref", type: "varchar", length: 160 })
  sourceEventRef: string;

  @Column({ name: "prod_session_id", type: "uuid", nullable: true })
  prodSessionId: string | null;

  @Column({ name: "shadow_session_id", type: "uuid", nullable: true })
  shadowSessionId: string | null;

  @Column({
    name: "prod_tool_calls",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  prodToolCalls: ShadowToolCallRecord[];

  @Column({
    name: "shadow_intended_tool_calls",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  shadowIntendedToolCalls: ShadowToolCallRecord[];

  @Column({
    name: "divergence_score",
    type: "numeric",
    precision: 4,
    scale: 3,
    default: 0,
    transformer: numericColumnTransformer,
  })
  divergenceScore: number;

  @Column({
    name: "divergence_summary",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  divergenceSummary: ShadowDivergenceSummary;

  @Column({
    name: "verdict",
    type: "varchar",
    length: 24,
    default: "pending",
  })
  verdict: ShadowComparisonVerdict;

  @Column({
    name: "reviewer_note",
    type: "varchar",
    length: 500,
    nullable: true,
  })
  reviewerNote: string | null;

  @Column({ name: "reviewed_by", type: "integer", nullable: true })
  reviewedBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
