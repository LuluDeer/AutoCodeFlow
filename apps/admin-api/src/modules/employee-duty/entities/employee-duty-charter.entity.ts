import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import {
  type DutyActionConfig,
  type DutyEffectivenessSnapshot,
  type DutyPrecheckConfig,
  type DutyScopeType,
  type DutyTriggerConditions,
} from "../employee-duty.constants";

/**
 * W4-7：值守职责 charter（迁移 1790000000287）。
 *
 * 一行 = 某数字员工在某职责范围内的巡检策略：周期、触发条件、动作策略、
 * 冷却 / 每小时上限 / 预算配额。`version` 用于 CAS 乐观锁：PATCH 必须带
 * `expectedVersion`，匹配才更新并 `version + 1`。
 *
 * 索引与迁移 DDL 一一对应（显式命名 @Index，列序 / 唯一性与 DDL 一致）。
 */
@Entity("employee_duty_charters")
@Index("idx_employee_duty_charters_enabled_scope", ["enabled", "scopeType"])
@Index("idx_employee_duty_charters_employee", ["employeeId"])
export class EmployeeDutyCharter {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** charter 名称（≤100 字）。 */
  @Column({ type: "varchar", length: 100 })
  name: string;

  /** 归属数字员工 `employee.id`（uuid；存在性由服务层校验）。 */
  @Column({ type: "uuid" })
  employeeId: string;

  /** 职责范围类型：project / skill / queue / global_readonly。 */
  @Column({ type: "varchar", length: 16 })
  scopeType: DutyScopeType;

  /** 范围引用：projectId / skillId / queueName（global_readonly 为空）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  scopeRef: string | null;

  /** 巡检周期（分钟，5..1440）。 */
  @Column({ type: "integer" })
  intervalMinutes: number;

  /** 触发条件：关键词 / 事件类型 / 最低优先级（空对象 = 不约束）。 */
  @Column({ type: "jsonb", default: () => "'{}'" })
  triggerConditions: DutyTriggerConditions;

  /** 动作策略：动作类型 + 接收目标 + 模板参数。 */
  @Column({ type: "jsonb", default: () => "'{}'" })
  actionConfig: DutyActionConfig;

  /** 冷却窗口（分钟）：距上次运行不足该时长则跳过。 */
  @Column({ type: "integer", default: 30 })
  cooldownMinutes: number;

  /** 每小时运行次数上限（终态账本计数）。 */
  @Column({ type: "integer", default: 10 })
  maxRunsPerHour: number;

  /** 预算配额上限（单位计数，可空 = 不限制）。 */
  @Column({ type: "integer", nullable: true })
  budgetQuotaLimit: number | null;

  /** 单轮巡检最多创建的工作项数（0 = 只读巡检；迁移 424）。 */
  @Column({ name: "max_work_items_per_round", type: "integer", default: 3 })
  maxWorkItemsPerRound: number;

  /** 是否启用无发现静默收口（NO_REPLY；迁移 424）。 */
  @Column({ name: "quiet_reply_enabled", type: "boolean", default: false })
  quietReplyEnabled: boolean;

  /** 零 token 预检门控配置（仅管理员可配；可空 = 不启用；迁移 424）。 */
  @Column({ name: "precheck_config_json", type: "jsonb", nullable: true })
  precheckConfig: DutyPrecheckConfig | null;

  /** 连续无发现（no-op）巡检轮次计数（迁移 424）。 */
  @Column({ name: "consecutive_noop_runs", type: "integer", default: 0 })
  consecutiveNoopRuns: number;

  /** 连续无发现自动降级/推荐降频阈值（0 = 关闭；迁移 424）。 */
  @Column({ name: "noop_stepdown_threshold", type: "integer", default: 10 })
  noopStepdownThreshold: number;

  /** 最近一次巡检后缓存的效能快照（迁移 424）。 */
  @Column({ name: "last_effectiveness_json", type: "jsonb", nullable: true })
  lastEffectiveness: DutyEffectivenessSnapshot | null;

  /** 是否启用。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** CAS 版本号：每次成功更新 +1。 */
  @Column({ type: "integer", default: 1 })
  version: number;

  /** 最近一次巡检完成时刻。 */
  @Column({ type: "timestamptz", nullable: true })
  lastRunAt: Date | null;

  /** 创建人内部用户 id（可空 = 机器面 / 直调）。 */
  @Column({ type: "integer", nullable: true })
  createdBy: number | null;

  /** 最近更新人内部用户 id。 */
  @Column({ type: "integer", nullable: true })
  updatedBy: number | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
