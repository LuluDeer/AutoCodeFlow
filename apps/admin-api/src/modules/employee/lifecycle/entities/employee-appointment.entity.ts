import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from "typeorm";

/**
 * 人事任免/异动事件值域（与迁移 1790000000382 的 CHECK
 * `chk_employee_appointments_kind` 同值）。
 *
 * 注意：人事域「转正」不与部署域的 promoted 文案混用；`regularize` 是人事转正，
 * 不是版本发布状态。
 */
export type EmployeeAppointmentKind =
  "hire" | "regularize" | "transfer" | "offboard";

/**
 * `employee_appointments` 表：员工任免/异动时间线（W43-A / r76 缺口 X-1）。
 *
 * 一行 = 一次人事事件；`payload` jsonb 承载当次事件的补充上下文（前后部门、
 * 备注等自由键值），不固化尚未定型的人事字段。索引只在迁移 DDL 声明，实体不挂
 * `@Index`——与 `employee.entity.ts` 同款取舍：TypeORM 的 `@Index` 写属性路径、
 * DDL 用物理列名，两套命名同时声明会给 index-drift 守卫制造假漂移。
 */
@Entity("employee_appointments")
export class EmployeeAppointment {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @Column({ name: "kind", type: "varchar", length: 16 })
  kind: EmployeeAppointmentKind;

  @Column({ name: "effective_at", type: "timestamptz" })
  effectiveAt: Date;

  @Column({
    name: "payload",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  payload: Record<string, unknown>;

  /** 操作者快照（username；NULL = 机器面/直调）。 */
  @Column({ name: "operator_id", type: "varchar", length: 64, nullable: true })
  operatorId: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
