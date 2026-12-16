import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * P4-A · `employee_node` 表：员工/分身节点绑定（迁移 1790000000244，任务书 §2.3）。
 *
 * `grant_snapshot` 必须是父 grant 子集（五层求值 any-deny），`policy_version`
 * 保证可复现。索引/唯一约束只在迁移 DDL 声明，实体不挂 @Index / @Unique
 * （仓库惯例，check-index-drift 校验）。列名 snake_case（DDL 原样），
 * TS 属性 camelCase。
 */
@Entity("employee_node")
export class EmployeeNode {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "node_id", type: "uuid" }) nodeId: string;

  @Column({ name: "employee_id", type: "uuid" }) employeeId: string;

  @Column({ name: "clone_id", type: "uuid", nullable: true })
  cloneId: string | null;

  @Column({ name: "owner_user_id", type: "int", nullable: true })
  ownerUserId: number | null;

  @Column({
    name: "grant_snapshot",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  grantSnapshot: Record<string, unknown>;

  @Column({ name: "policy_version", type: "varchar", length: 64 })
  policyVersion: string;

  @Column({ name: "manager_employee_id", type: "uuid", nullable: true })
  managerEmployeeId: string | null;

  @Column({ name: "human_owner_user_id", type: "int", nullable: true })
  humanOwnerUserId: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
