import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const SHADOW_CAMPAIGN_STATUSES = [
  "active",
  "paused",
  "completed",
  "promoted",
  "aborted",
] as const;
export type ShadowCampaignStatus = (typeof SHADOW_CAMPAIGN_STATUSES)[number];

/** 可通过 PATCH 人工更新的演练活动状态（`promoted` 仅允许经 `promote-check` 门禁流转）。 */
export const SHADOW_CAMPAIGN_UPDATABLE_STATUSES = [
  "active",
  "paused",
  "completed",
  "aborted",
] as const;
export type ShadowCampaignUpdatableStatus =
  (typeof SHADOW_CAMPAIGN_UPDATABLE_STATUSES)[number];

export const DEFAULT_SHADOW_CAMPAIGN_SOURCES = [
  "inbound_trigger",
  "scheduled_trigger",
  "duty_patrol",
] as const;

export const DEFAULT_SHADOW_MAX_RUNS = 50;
export const DEFAULT_SHADOW_SAMPLE_RATE = 1.0;

const numericColumnTransformer = {
  to: (value: number | null | undefined): number | null | undefined => value,
  from: (value: string | number | null | undefined): number => {
    if (value === null || value === undefined) return 0;
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  },
};

/**
 * 数字员工灰度影子演练活动表（`employee_shadow_campaigns`，迁移 1790000000433）。
 *
 * 约定：
 *  - 物理列名 snake_case，TS 属性 camelCase；
 *  - `created_by` 为 `integer NULL`，对齐全仓 `users.id`（SERIAL）；
 *  - 全部索引只在迁移 DDL 声明，实体不挂 `@Index`（避免 index-drift 误报）。
 */
@Entity("employee_shadow_campaigns")
export class EmployeeShadowCampaign {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  @Column({ name: "prod_version_id", type: "uuid" })
  prodVersionId: string;

  @Column({ name: "candidate_version_id", type: "uuid" })
  candidateVersionId: string;

  @Column({
    name: "status",
    type: "varchar",
    length: 24,
    default: "active",
  })
  status: ShadowCampaignStatus;

  @Column({
    name: "sample_rate",
    type: "numeric",
    precision: 4,
    scale: 3,
    default: 1.0,
    transformer: numericColumnTransformer,
  })
  sampleRate: number;

  @Column({
    name: "sources",
    type: "jsonb",
    default: () =>
      `'["inbound_trigger","scheduled_trigger","duty_patrol"]'::jsonb`,
  })
  sources: string[];

  @Column({ name: "max_shadow_runs", type: "integer", default: 50 })
  maxShadowRuns: number;

  @Column({ name: "intercept_mutating_tools", type: "boolean", default: true })
  interceptMutatingTools: boolean;

  @Column({ name: "expires_at", type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
