import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W3-5：告警路由规则。
 *
 * 命中策略（定义清楚）：启用规则按 `priority` 降序、`createdAt` 升序取**首个命中**
 * （最高优先级规则独占路由；不做全部命中 fan-out）。规则可绑定专属值班表
 * `scheduleId`；为空时路由到当前首个启用值班表。
 */
@Entity("alert_route_rules")
@Index("idx_alert_route_rules_enabled", ["enabled"])
export class AlertRouteRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 规则可读名称（≤100 字）。 */
  @Column({ type: "varchar", length: 100 })
  name: string;

  /** 最低命中级别：`info` / `warning` / `critical`。 */
  @Column({ type: "varchar", length: 16, default: "info" })
  minSeverity: string;

  /** 标题/摘要关键词表（jsonb 字符串数组；空 = 不约束）。 */
  @Column({ type: "jsonb", default: () => "'[]'" })
  keywords: string[];

  /** 来源前缀表（jsonb 字符串数组；空 = 不约束）。 */
  @Column({ type: "jsonb", default: () => "'[]'" })
  sourcePrefixes: string[];

  /** 投递渠道子集（jsonb 字符串数组；`inbox` 走站内信，其余走 IM/邮件扇出）。 */
  @Column({ type: "jsonb", default: () => "'[]'" })
  channels: string[];

  /** 超时未确认升级阈值（分钟）。 */
  @Column({ type: "integer", default: 30 })
  escalateAfterMinutes: number;

  /** 同类告警冷却去重窗口（分钟）。 */
  @Column({ type: "integer", default: 15 })
  cooldownMinutes: number;

  /** 优先级（数字越大越先匹配）。 */
  @Column({ type: "integer", default: 0 })
  priority: number;

  /** 升级接收人内部用户 id（可空；为空时升级通知落到规则值班人/管理员兜底）。 */
  @Column({ type: "int", nullable: true })
  escalateToUserId: number | null;

  /** 专属值班表 id（可空；为空取首个启用值班表）。 */
  @Column({ type: "uuid", nullable: true })
  scheduleId: string | null;

  /** 是否启用。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
