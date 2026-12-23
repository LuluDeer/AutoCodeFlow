import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
} from "typeorm";
import { Employee } from "./employee.entity";
import { EmployeeVersion } from "./employee-version.entity";

/**
 * 切片 B（Phase 0 数字员工）：定时触发器。
 *
 * 一行 = 某发布版本上的一条 cron 触发配置；发布新版本时旧行不删，只置
 * `enabled=false`（保留审计痕迹），按新版本 `trigger_config` 另插新行。
 *
 * 物理列名 snake_case（同 employee.entity.ts 取舍）；索引只在迁移 DDL 声明，
 * 实体不挂 `@Index`（避免 index-drift 假漂移）。
 */
@Entity("employee_trigger")
export class EmployeeTrigger {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @ManyToOne(() => Employee, (employee) => employee.versions, {
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "employee_id" })
  employee: Employee;

  @Column({ name: "employee_version_id", type: "uuid" })
  employeeVersionId: string;

  @ManyToOne(() => EmployeeVersion, { onDelete: "CASCADE" })
  @JoinColumn({ name: "employee_version_id" })
  version: EmployeeVersion;

  /** 触发类型：Phase 0 只有 cron 型（§6.1）。 */
  @Column({ name: "kind", type: "varchar", length: 16, default: "cron" })
  kind: string;

  /** cron 表达式（5 段），如每日 9 点或每 2 分钟。 */
  @Column({ name: "cron_expression", type: "varchar", length: 128 })
  cronExpression: string;

  /** IANA 时区，缺省 Asia/Shanghai。 */
  @Column({
    name: "timezone",
    type: "varchar",
    length: 64,
    default: "Asia/Shanghai",
  })
  timezone: string;

  /** 触发参数（如 params.goal）；Phase 0 形状为自由键值对象。 */
  @Column({
    name: "params",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  params: Record<string, unknown>;

  /** 停用开关：发布新版本时旧行置 false，不删行。 */
  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  /** 下一次计划触发时刻（null = 未算出/表达式非法，扫描器不拾取）。 */
  @Column({ name: "next_run_at", type: "timestamptz", nullable: true })
  nextRunAt: Date | null;

  /** 上一次触发时刻（成功推进时写入）。 */
  @Column({ name: "last_run_at", type: "timestamptz", nullable: true })
  lastRunAt: Date | null;

  /**
   * 连续失败次数（R40-S2 熔断计数）：失败原子 +1，成功 run 归 0，人工 enable 清零。
   * 列名 camelCase 与迁移 1790000000259 DDL 逐字一致。
   */
  @Column({
    name: "consecutiveFailures",
    type: "int",
    default: 0,
  })
  consecutiveFailures: number;

  /** 最近一次失败时刻（R40-S2）；无失败行为 NULL。 */
  @Column({
    name: "lastFailureAt",
    type: "timestamptz",
    nullable: true,
  })
  lastFailureAt: Date | null;

  /** 自动暂停原因（达到失败阈值自动停用写入；人工 enable 清空）；人工停用为 NULL。 */
  @Column({
    name: "autoPausedReason",
    type: "varchar",
    length: 200,
    nullable: true,
  })
  autoPausedReason: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
