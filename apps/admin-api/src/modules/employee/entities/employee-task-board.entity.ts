import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * `employee_task_board` 表：员工工作事实（R358 切片 A，契约
 * `docs/plan/employee-task-board-v1.md` §2.1 A-1）。
 *
 * 一行 = 某个员工下 `(entity_type, entity_id)` 的一份结构化事实快照。
 * `version` 是乐观锁版本号（新建 1，每次条件更新 +1），并发覆盖由
 * `UPDATE ... WHERE version = :expected` 的 0 行结果兜住。
 *
 * 迁移 `1790000000226-CreateEmployeeTaskBoard` 是唯一 DDL 事实源；实体不挂
 * `@Index`（与 employee.entity.ts / employee-favorite.entity.ts 同款取舍：
 * DDL 用物理列名、@Index 用属性路径，两套声明会给 index-drift 守卫制造假漂移）。
 */
@Entity("employee_task_board")
export class EmployeeTaskBoard {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @Column({ name: "entity_type", type: "varchar", length: 64 })
  entityType: string;

  @Column({ name: "entity_id", type: "varchar", length: 128 })
  entityId: string;

  /** 结构化事实快照；DB CHECK 保证是 JSON object 且 ≤64 KiB。 */
  @Column({ name: "state", type: "jsonb" })
  state: Record<string, unknown>;

  @Column({ name: "version", type: "int", default: 1 })
  version: number;

  @Column({ name: "updated_by_thread", type: "uuid", nullable: true })
  updatedByThread: string | null;

  /** `users.id` 是 integer（ADR-047 §6 C-1）。 */
  @Column({ name: "updated_by_user_id", type: "int", nullable: true })
  updatedByUserId: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
