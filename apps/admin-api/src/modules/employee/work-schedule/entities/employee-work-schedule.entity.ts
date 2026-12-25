import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * `employee_work_schedules`：数字员工工作时段窗（每位员工至多一条）。
 *
 * - `employeeId` 唯一（命名唯一索引 `uq_employee_work_schedules_employeeId`，与
 *   迁移 1790000000358 的 DDL 逐字一致，check-index-drift 静态比对）；
 * - `startHour` / `endHour` 是「本地墙钟小时」，时区由 `timezone` 的 IANA 名
 *   决定；开始含、结束不含；`endHour=24` 表示 24:00；
 * - `startHour >= endHour` 表示跨零点夜班（如 22→6），凌晨段的工作日归前一天
 *   （详见 work-schedule.util.ts 顶注）。
 */
@Entity("employee_work_schedules")
@Index("uq_employee_work_schedules_employeeId", ["employeeId"], {
  unique: true,
})
export class EmployeeWorkSchedule {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 员工 id（`employee.id`）；一员工至多一条（唯一索引在迁移 DDL）。 */
  @Column({ type: "uuid" })
  employeeId: string;

  /** 是否启用；关闭时按「无排班」处理，默认全时允许。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 开始小时：0-23，含（本地墙钟）。 */
  @Column({ type: "integer" })
  startHour: number;

  /** 结束小时：1-24，不含；24 = 24:00。 */
  @Column({ type: "integer" })
  endHour: number;

  /** IANA 时区名（如 Asia/Shanghai）。 */
  @Column({ type: "varchar", length: 64, default: "Asia/Shanghai" })
  timezone: string;

  /** 工作日，0=周日 … 6=周六；跨零点凌晨段归前一天的工作日。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  workDays: number[];

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
