import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * `employee_proactive_mute` 表：用户级静音开关（**员工 × 用户**一格）。
 *
 * 「我不要再收到这个员工的主动汇报」是**长期偏好**，与一次汇报记录的生命周期
 * 完全不同，故独立成表并给唯一约束（upsert 语义）。默认**没有行 = 不静音**，
 * 只有用户显式关过才有行——不在发布/授权时预插默认行，避免把「没人表态」写成
 * 「有人表过态」。
 *
 * 迁移 `1790000000252` 是唯一 DDL 事实源；实体不挂 `@Index`。
 */
@Entity("employee_proactive_mute")
export class EmployeeProactiveMute {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1）。 */
  @Column({ name: "user_id", type: "int" })
  userId: number;

  /** 静音开关本体：true = 只落记录不推送。 */
  @Column({ name: "muted", type: "boolean", default: false })
  muted: boolean;

  /** 最后改动者（用户名快照，便于运营回答「谁关的」）。 */
  @Column({ name: "updated_by", type: "varchar", length: 64, nullable: true })
  updatedBy: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
