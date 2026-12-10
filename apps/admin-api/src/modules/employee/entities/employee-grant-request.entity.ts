import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 员工授权申请状态（R347 §2.1 A-1；R354 §2.1 A-1 补 `cancelled`）：
 *  · `pending`   待管理员审批；
 *  · `approved`  已批准并桥接 `grant_id`；
 *  · `rejected`  已拒绝（可再次申请，历史行保留）；
 *  · `cancelled` 申请人本人撤回（不建 grant、释放 pending 槽位，可再次申请）。
 */
export type EmployeeGrantRequestStatus =
  "pending" | "approved" | "rejected" | "cancelled";

/**
 * `employee_grant_request` 表：员工 × 用户的授权申请生命周期。
 *
 * 迁移 `1790000000222-CreateEmployeeGrantRequest` 为唯一 DDL 事实源；实体不挂
 * `@Index`（与 employee.entity.ts 同款取舍：DDL 用物理列名、@Index 用属性路径，
 * 两套声明会给 index-drift 守卫制造假漂移）。
 *
 * 申请与 grant 分离：grant 的 revoke/expire 不反向覆盖申请状态；approve 只把新
 * grant 的 id 写回本行 `grant_id`，历史申请保留决定人/时间/备注。
 */
@Entity("employee_grant_request")
export class EmployeeGrantRequest {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1）。 */
  @Column({ name: "user_id", type: "int" })
  userId: number;

  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "pending",
  })
  status: EmployeeGrantRequestStatus;

  @Column({ name: "reason", type: "varchar", length: 500, nullable: true })
  reason: string | null;

  @Column({
    name: "decision_note",
    type: "varchar",
    length: 500,
    nullable: true,
  })
  decisionNote: string | null;

  @Column({
    name: "requested_at",
    type: "timestamptz",
    default: () => "now()",
  })
  requestedAt: Date;

  @Column({ name: "decided_at", type: "timestamptz", nullable: true })
  decidedAt: Date | null;

  @Column({ name: "decided_by", type: "varchar", length: 64, nullable: true })
  decidedBy: string | null;

  @Column({ name: "grant_id", type: "uuid", nullable: true })
  grantId: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
