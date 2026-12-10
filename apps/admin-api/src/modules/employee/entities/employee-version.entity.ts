import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
} from "typeorm";
import { Employee } from "./employee.entity";

/**
 * 切片 A（Phase 0 数字员工）：版本状态。
 *
 * 与任务书 §6.1 逐字一致；列用 varchar(16) 而非 PG enum（同 employee.entity.ts）。
 */
export type EmployeeVersionStatus = "draft" | "published" | "deprecated";

/**
 * 触发器配置（任务书 §6.1）。Phase 0 只有 cron 型；`params` 由触发执行侧消费。
 */
export interface EmployeeTriggerConfig {
  kind: "cron";
  expression: string;
  timezone: string;
  params?: Record<string, unknown>;
}

/**
 * `employee_version` 表：版本化的人格 / 能力 / 策略定义。
 *
 * 一行 = 员工的一个不可变快照；发布后旧版本置 `deprecated`，不删行（保留审计痕迹）。
 * 物理列名 snake_case（同 employee.entity.ts 取舍）；索引只在迁移 DDL 声明。
 *
 * `capabilitySet` 元素是 `Capability.key`（稳定可读、跨环境可移植），不是 uuid。
 * `memoryPolicy` / `approvalPolicy` Phase 0 只存不用，默认空对象。
 */
@Entity("employee_version")
export class EmployeeVersion {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @ManyToOne(() => Employee, (employee) => employee.versions, {
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "employee_id" })
  employee: Employee;

  /** 同员工内单调递增（1, 2, 3 …），唯一约束 (employee_id, version)。 */
  @Column({ name: "version", type: "int" })
  version: number;

  /** 人格与岗位描述（版本化）。 */
  @Column({ name: "persona_prompt", type: "text", nullable: true })
  personaPrompt: string | null;

  /** 能力 key 列表（Capability.key，非 uuid）。 */
  @Column({
    name: "capability_set",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  capabilitySet: string[];

  /** 各域写入/升格策略（Phase 0 只存不用）。 */
  @Column({
    name: "memory_policy",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  memoryPolicy: Record<string, unknown>;

  /** cron / 事件订阅配置列表（§6.1 形状）。 */
  @Column({
    name: "trigger_config",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  triggerConfig: EmployeeTriggerConfig[];

  /** 哪些能力走 ask（Phase 0 只存不用）。 */
  @Column({
    name: "approval_policy",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  approvalPolicy: Record<string, unknown>;

  @Column({ name: "changelog", type: "text", nullable: true })
  changelog: string | null;

  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "draft",
  })
  status: EmployeeVersionStatus;

  @Column({ name: "created_by", type: "varchar", length: 64, nullable: true })
  createdBy: string | null;

  @Column({ name: "published_by", type: "varchar", length: 64, nullable: true })
  publishedBy: string | null;

  @Column({ name: "published_at", type: "timestamptz", nullable: true })
  publishedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
