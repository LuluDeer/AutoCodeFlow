import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W3-5：告警路由日志（去重账本 + 状态机）。
 *
 * 同一指纹在冷却窗口内重复到达：不新增外发记录，在最近一条活跃记录上累加
 * `dedupCount`、状态记 `deduped`。投递结果按渠道落 jsonb（sent/failed/skipped/
 * blocked），状态流转：`routed` → `acknowledged`；`routed`/`escalated` → `escalated`。
 */
@Entity("alert_route_logs")
@Index("idx_alert_route_logs_fingerprint", ["fingerprint"])
@Index("idx_alert_route_logs_status", ["status"])
@Index("idx_alert_route_logs_createdAt", ["createdAt"])
export class AlertRouteLog {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 告警指纹（来源 + 标题归一化 sha256 截断）。 */
  @Column({ type: "varchar", length: 64 })
  fingerprint: string;

  /** 命中规则 id（未命中规则时为空）。 */
  @Column({ type: "uuid", nullable: true })
  ruleId: string | null;

  /** 命中规则名称快照（规则删除后历史可读）。 */
  @Column({ type: "varchar", length: 100, nullable: true })
  ruleName: string | null;

  /** 告警级别。 */
  @Column({ type: "varchar", length: 16 })
  severity: string;

  /** 告警来源（可空，如任务 id / 模块名）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  source: string | null;

  /** 告警标题（≤255 字）。 */
  @Column({ type: "varchar", length: 255 })
  title: string;

  /** 路由到的值班人内部用户 id（可空：无值班表 / 无成员）。 */
  @Column({ type: "int", nullable: true })
  oncallUserId: number | null;

  /** 各渠道投递结果快照：`{ [channel]: "sent" | "failed" | "skipped" | "blocked" }`。 */
  @Column({ type: "jsonb", default: () => "'{}'" })
  delivery: Record<string, string>;

  /** 状态：`routed` / `acknowledged` / `escalated` / `deduped` / `unmatched`。 */
  @Column({ type: "varchar", length: 16, default: "routed" })
  status: string;

  /** 冷却窗口内被去重累加的次数。 */
  @Column({ type: "integer", default: 0 })
  dedupCount: number;

  /** 确认时刻（条件 UPDATE 落库，防并发重复 ack）。 */
  @Column({ type: "timestamptz", nullable: true })
  ackedAt: Date | null;

  /** 升级时刻。 */
  @Column({ type: "timestamptz", nullable: true })
  escalatedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
