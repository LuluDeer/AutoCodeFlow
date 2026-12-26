import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
} from "typeorm";
import { EmployeeVersion } from "./employee-version.entity";

/**
 * 切片 A（Phase 0 数字员工）：员工生命周期状态。
 *
 * 与任务书 §6.1 逐字一致；列用 varchar(16) 而非 PG enum（与仓内既有风格一致，
 * 避免 enum-drift 闸；值域封闭在 TS 层，写面由 DTO/service 收口）。
 */
export type EmployeeStatus = "draft" | "published" | "archived";

/**
 * P3-A：员工级别。先两级——L1 执行 / L2 主管（只有 L2 能担任主管）。
 * 值域与迁移 235 的 `chk_employee_grade` 对齐；写面由 DTO/service 收口。
 */
export type EmployeeGrade = "L1" | "L2";

/**
 * `employee` 表：数字员工实体（组织资产）。
 *
 * 物理列名保持任务书 §2.3 的 snake_case；TS 属性用 camelCase（与 funnel-event
 * 等同域先例一致）。索引只在迁移 DDL 声明——实体不挂 `@Index`：TypeORM 的
 * `@Index` 列写属性路径，DDL 用物理列名，两套命名同时声明会给 index-drift
 * 守卫制造假漂移（funnel-event.entity.ts 头注同款取舍）。
 */
@Entity("employee")
export class Employee {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 归属项目/部门（可空 = 未分配）。 */
  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** 岗位名，如「财务小美」。 */
  @Column({ name: "name", type: "varchar", length: 64 })
  name: string;

  /** 岗位头衔。 */
  @Column({ name: "title", type: "varchar", length: 64, nullable: true })
  title: string | null;

  /** 岗位头像 URL（不用人脸）。 */
  @Column({ name: "avatar", type: "varchar", length: 256, nullable: true })
  avatar: string | null;

  /** 直接主管员工 id（自关联 employee.id；NULL = 无主管）。 */
  @Column({ name: "manager_id", type: "uuid", nullable: true })
  managerId: string | null;

  /** 级别：L1 执行 / L2 主管（缺省 L1）。 */
  @Column({ name: "grade", type: "varchar", length: 8, default: "L1" })
  grade: EmployeeGrade;

  /** 当前发布版本 id（指向 employee_version.id）。 */
  @Column({ name: "current_version_id", type: "uuid", nullable: true })
  currentVersionId: string | null;

  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "draft",
  })
  status: EmployeeStatus;

  /** 创建者用户名（审计可追溯；NULL = 机器面/直调）。 */
  @Column({ name: "created_by", type: "varchar", length: 64, nullable: true })
  createdBy: string | null;

  @Column({ name: "published_by", type: "varchar", length: 64, nullable: true })
  publishedBy: string | null;

  @Column({ name: "published_at", type: "timestamptz", nullable: true })
  publishedAt: Date | null;

  /** 入职时刻（人事域；NULL = 尚未登记入职，与发布开关语义无关）。 */
  @Column({ name: "hired_at", type: "timestamptz", nullable: true })
  hiredAt: Date | null;

  /** 转正时刻（人事域；NULL = 尚未转正，不与部署域 promoted 文案混用）。 */
  @Column({ name: "regularized_at", type: "timestamptz", nullable: true })
  regularizedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;

  @OneToMany(() => EmployeeVersion, (version) => version.employee)
  versions: EmployeeVersion[];
}
