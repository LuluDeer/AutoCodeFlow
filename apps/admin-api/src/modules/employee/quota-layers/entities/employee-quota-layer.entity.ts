import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 三层配额的 scope 值域（迁移 1790000000239 的 `chk_employee_quota_scope`）。 */
export const EMPLOYEE_QUOTA_LAYER_SCOPES = [
  "user",
  "employee",
  "node",
] as const;

export type EmployeeQuotaLayerScope =
  (typeof EMPLOYEE_QUOTA_LAYER_SCOPES)[number];

/**
 * `employee_quota_layer`：Phase 2 三层配额的配置事实源。
 *
 * `scope_id` 是 varchar(128) 而不是 uuid：user 层存的是 `users.id` 的十进制
 * 字符串（users.id 是 integer），employee / node 层才是 uuid。唯一性由迁移
 * 里的 `uq_employee_quota_layer_scope_id` 保证；实体不挂 `@Index`（与
 * `employee.entity.ts` / `agent-thread.entity.ts` 同款取舍：索引只在迁移
 * DDL 声明，避免 index-drift 守卫看到两套命名）。
 */
@Entity("employee_quota_layer")
export class EmployeeQuotaLayer {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "scope", type: "varchar", length: 16 })
  scope: EmployeeQuotaLayerScope;

  @Column({ name: "scope_id", type: "varchar", length: 128 })
  scopeId: string;

  /** 复用 v1 三键形状；运行期由 `parseQuota` 防御性解析。 */
  @Column({ name: "rules", type: "jsonb", default: () => "'{}'::jsonb" })
  rules: Record<string, unknown>;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
