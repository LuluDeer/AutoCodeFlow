import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 员工授权状态（ADR-047 §2.1）：`active` 参与部分唯一索引与发布复核；
 * `revoked` 保留审计痕迹，不参与唯一竞争。
 */
export type EmployeeGrantStatus = "active" | "revoked";

/**
 * `employee_grant` 表：员工 × 使用者授权（D-42 收窄落库）。
 *
 * 字段以迁移 `1790000000211-AddDigitalEmployeePhase1Tables` 与 ADR-047 §2.1 为准。
 * 索引只在迁移 DDL 声明，实体不挂 `@Index`（与 employee.entity.ts 同款取舍：
 * TypeORM 的 `@Index` 列写属性路径、DDL 用物理列名，两套命名同时声明会给
 * index-drift 守卫制造假漂移）。
 *
 * 收窄校验不在本实体/服务层重复实现：`employee_grant_narrowing_guard` 触发器对
 * **任何写路径**生效（管理 API / 批量导入 / 修复 SQL），服务层只负责把
 * SQLSTATE `ACF42` 翻译成稳定错误码 `EMPLOYEE_GRANT_INVALID`。
 */
@Entity("employee_grant")
export class EmployeeGrant {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1），不是 uuid。 */
  @Column({ name: "user_id", type: "int" })
  userId: number;

  /** 收窄链父行；`ON DELETE RESTRICT` 由迁移保证。 */
  @Column({ name: "parent_grant_id", type: "uuid", nullable: true })
  parentGrantId: string | null;

  /** 岗位能力收窄子集（Capability.key）；空数组 = 不额外收窄（G = E）。 */
  @Column({
    name: "capability_subset",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  capabilitySubset: string[];

  /** 资源级边界（Phase 1 先落 `{ projects, resources }`）。 */
  @Column({
    name: "scope_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  scopeJson: Record<string, unknown>;

  /** `{ tokens, runs, minutes }`；Phase 1 只存不计量。 */
  @Column({
    name: "quota",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  quota: Record<string, unknown>;

  /** 允许的设备指纹列表；空数组 = 不限。 */
  @Column({
    name: "device_binding",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  deviceBinding: string[];

  @Column({ name: "expiry_at", type: "timestamptz", nullable: true })
  expiryAt: Date | null;

  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "active",
  })
  status: EmployeeGrantStatus;

  @Column({ name: "granted_by", type: "varchar", length: 64, nullable: true })
  grantedBy: string | null;

  @Column({
    name: "granted_at",
    type: "timestamptz",
    default: () => "now()",
  })
  grantedAt: Date;

  @Column({ name: "revoked_at", type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  @CreateDateColumn({ name: "created_at" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt: Date;
}
