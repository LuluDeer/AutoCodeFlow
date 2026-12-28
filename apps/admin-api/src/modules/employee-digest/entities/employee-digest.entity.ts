import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 周期类型：日报 / 周报。 */
export type DigestPeriodType = "daily" | "weekly";

/** 汇总生成状态：`ready` 已生成；`failed` 生成失败（error 字段留痕）。 */
export type DigestStatus = "ready" | "failed";

/** 触发来源：订阅定时扫描 / 手动立即生成。 */
export type DigestTriggerSource = "cron" | "manual";

/** 汇总结构化指标（`metrics` jsonb）。 */
export interface DigestMetrics {
  /** 本周期新建工作项数。 */
  createdCount: number;
  /** 本周期进入成功终态（done）的工作项数。 */
  completedCount: number;
  /** 本周期进入失败终态（failed）的工作项数。 */
  failedCount: number;
  /** 本周期新建且尚未收口（非 done/failed/cancelled）的工作项数。 */
  activeCount: number;
  /** 成功率 0-100；无样本（完成 + 失败 = 0）时为 null，不记 0%。 */
  successRate: number | null;
  /** 本周期该员工产生的主动汇报条数。 */
  proactiveReportCount: number;
  /** 其中高优先级（urgent）汇报条数。 */
  urgentReportCount: number;
  /** 典型完成事项标题 Top N。 */
  highlightTitles: string[];
  /** 阻塞 / 失败原因摘要 Top N（截断 120 字）。 */
  blockerSummaries: string[];
}

export const DIGEST_PERIOD_TYPES: readonly DigestPeriodType[] = [
  "daily",
  "weekly",
];

/**
 * `employee_digests` 表：面向人的员工周期汇总（日报 / 周报，R40-W2）。
 *
 * 区别于实时 usage 数字与失败告警 digest：本表沉淀一段完整自然周期内的
 * 规则模板汇总（零 token 成本、可预期），可投递到通知渠道。
 *
 * 列名沿用本仓 camelCase 直落 PG 约定（实体属性名 = 库列名），`@Index` 与
 * 迁移 1790000000267 DDL 逐字一致。
 */
@Entity("employee_digests")
@Index(
  "uq_employee_digests_period",
  ["employeeId", "periodType", "periodLabel"],
  { unique: true },
)
@Index("idx_employee_digests_employee", ["employeeId", "periodType"])
export class EmployeeDigest {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 归属员工（`employee.id`）。 */
  @Column({ type: "uuid" })
  employeeId: string;

  @Column({ type: "varchar", length: 8 })
  periodType: DigestPeriodType;

  /** 周期开始边界（timestamptz，按订阅时区换算后的 UTC 时间）。 */
  @Column({ type: "timestamptz" })
  periodStart: Date;

  /** 周期结束边界（timestamptz，不含端点）。 */
  @Column({ type: "timestamptz" })
  periodEnd: Date;

  /** 期次标签：日报 `YYYY-MM-DD`；周报 `YYYY-Www`。 */
  @Column({ type: "varchar", length: 16 })
  periodLabel: string;

  @Column({ type: "varchar", length: 8, default: "manual" })
  triggerSource: DigestTriggerSource;

  @Column({ type: "varchar", length: 8, default: "ready" })
  status: DigestStatus;

  /** 人话汇总正文（Markdown，规则模板生成）。 */
  @Column({ type: "text", nullable: true })
  contentMarkdown: string | null;

  /** 结构化指标 jsonb。 */
  @Column({ type: "jsonb", nullable: true })
  metrics: DigestMetrics | null;

  /** `system` 或生成者用户 id（字符串形态）。 */
  @Column({ type: "varchar", length: 32, default: "system" })
  generatedBy: string;

  /** 通知投递成功时间；未投递 / 投递失败保持 NULL（不造假）。 */
  @Column({ type: "timestamptz", nullable: true })
  deliveredAt: Date | null;

  /** 生成失败原因（status=failed 时留痕）。 */
  @Column({ type: "text", nullable: true })
  error: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
