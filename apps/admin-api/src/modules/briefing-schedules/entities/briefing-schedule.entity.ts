import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 定时主动运维简报类型（严控零 OA 漂移，仅覆盖运维 / 自动化 / 成本 / 值守）。
 *
 * 使用 `as const` 字符串元组而非 TS `enum`：本列物理类型为 `varchar(40)` + DB CHECK，
 * 并非 PG enum，避免触发 `check-enum-drift` 误报。
 */
export const BRIEFING_DIGEST_KINDS = [
  "ops_briefing",
  "cost_anomaly",
  "failure_pareto",
  "duty_summary",
] as const;
export type BriefingDigestKind = (typeof BRIEFING_DIGEST_KINDS)[number];

/** 简报投递渠道类型（站内收件箱 / 出站 Webhook / IM 路由 / 邮件）。 */
export const BRIEFING_DELIVERY_CHANNELS = [
  "inbox",
  "webhook",
  "im_route",
  "email",
] as const;
export type BriefingDeliveryChannel =
  (typeof BRIEFING_DELIVERY_CHANNELS)[number];

/** 最近一次投递执行状态。 */
export const BRIEFING_RUN_STATUSES = [
  "sent",
  "skipped_quiet",
  "failed",
  "dry_run",
] as const;
export type BriefingRunStatus = (typeof BRIEFING_RUN_STATUSES)[number];

/** 默认统计时间窗口与合法上下界（小时）。 */
export const BRIEFING_DEFAULT_WINDOW_HOURS = 24;
export const BRIEFING_MIN_WINDOW_HOURS = 1;
export const BRIEFING_MAX_WINDOW_HOURS = 168;
export const BRIEFING_DEFAULT_TIMEZONE = "Asia/Shanghai";

/**
 * 定时主动运维简报订阅实体（表 `briefing_schedules`，迁移 `1790000000429`）。
 *
 * 约定：
 * - 所有索引与 CHECK 约束仅在迁移 DDL 声明，实体严禁声明 `@Index`（对齐 `check-index-drift`）；
 * - 物理列名 snake_case，TS 属性 camelCase；
 * - `created_by` 为 `integer`（与 `users.id` 主键严格一致，绝不使用 `uuid`）；
 * - `delivery_target` 可包含 Webhook 凭据/Token，API 响应与日志/审计必须先脱敏再输出。
 */
@Entity("briefing_schedules")
export class BriefingSchedule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  @Column({ name: "digest_kind", type: "varchar", length: 40 })
  digestKind: BriefingDigestKind;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  @Column({ name: "cron_expr", type: "varchar", length: 80 })
  cronExpr: string;

  @Column({
    name: "timezone",
    type: "varchar",
    length: 64,
    default: BRIEFING_DEFAULT_TIMEZONE,
  })
  timezone: string;

  @Column({
    name: "window_hours",
    type: "integer",
    default: BRIEFING_DEFAULT_WINDOW_HOURS,
  })
  windowHours: number;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  @Column({ name: "delivery_channel", type: "varchar", length: 32 })
  deliveryChannel: BriefingDeliveryChannel;

  @Column({ name: "delivery_target", type: "varchar", length: 512 })
  deliveryTarget: string;

  @Column({ name: "only_if_anomalies", type: "boolean", default: false })
  onlyIfAnomalies: boolean;

  @Column({ name: "last_run_at", type: "timestamptz", nullable: true })
  lastRunAt: Date | null;

  @Column({ name: "last_status", type: "varchar", length: 24, nullable: true })
  lastStatus: BriefingRunStatus | null;

  @Column({ name: "last_summary", type: "text", nullable: true })
  lastSummary: string | null;

  /** 创建者 `users.id`（全仓用户主键为 integer）。 */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
