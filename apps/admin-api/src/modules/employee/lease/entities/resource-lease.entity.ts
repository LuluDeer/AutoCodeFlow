import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** `resource_lease.mode`（迁移 234 的 `chk_resource_lease_mode`）。 */
export type ResourceLeaseMode = "shared" | "exclusive";

/**
 * `resource_lease` 表：同一 `resource_key` 同时最多一条租约行（P2-B §4）。
 *
 * 索引（`uq_resource_lease_key` / `idx_resource_lease_expiry`）只在迁移
 * `1790000000234-CreateResourceLease` 的 DDL 声明，实体不挂 `@Index`——
 * 与 `employee-decision.entity.ts` 同款取舍，避免 index-drift 守卫把属性
 * 路径与物理列名误判成漂移。
 *
 * `fencing_token` 在 PG 是 `bigint`，TypeORM 驱动返回**字符串**；服务层统一
 * 用 `BigInt` 比较、对外 DTO 再收敛成 number，避免 JS number 精度问题。
 */
@Entity("resource_lease")
export class ResourceLease {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "resource_key", type: "varchar", length: 255 })
  resourceKey: string;

  @Column({ name: "holder_run_id", type: "varchar", length: 128 })
  holderRunId: string;

  @Column({
    name: "mode",
    type: "varchar",
    length: 16,
    default: "exclusive",
  })
  mode: ResourceLeaseMode;

  @Column({ name: "fencing_token", type: "bigint" })
  fencingToken: string;

  @Column({ name: "expires_at", type: "timestamptz" })
  expiresAt: Date;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
