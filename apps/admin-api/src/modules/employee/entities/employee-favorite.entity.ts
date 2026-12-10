import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from "typeorm";

/**
 * `employee_favorite` 表：用户对员工的个人收藏（R353 §2.1 A-1）。
 *
 * 迁移 `1790000000223-CreateEmployeeFavorite` 为唯一 DDL 事实源；实体不挂
 * `@Index`（与 employee.entity.ts 同款取舍：DDL 用物理列名、@Index 用属性路径，
 * 两套声明会给 index-drift 守卫制造假漂移）。
 *
 * 收藏不是授权：不参与 grantState / 申请 / 工位可见性判定，只影响排序与星标态。
 */
@Entity("employee_favorite")
export class EmployeeFavorite {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1）。 */
  @Column({ name: "user_id", type: "int" })
  userId: number;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
