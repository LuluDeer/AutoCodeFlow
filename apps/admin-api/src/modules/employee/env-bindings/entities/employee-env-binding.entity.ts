import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 环境变量绑定值形态（与迁移 `1790000000392` CHECK 约束同值）：
 * - `plain_config`：非敏感配置（业务端点 URL、项目键、区服标识等），禁止写入疑似密钥；
 * - `credential_ref`：指向 `user_credentials.id` 的引用，绝不落明文密钥。
 */
export type EmployeeEnvValueKind = "plain_config" | "credential_ref";

export const EMPLOYEE_ENV_VALUE_KINDS: readonly EmployeeEnvValueKind[] = [
  "plain_config",
  "credential_ref",
] as const;

/**
 * `employee_env_bindings` 表：数字员工级受控环境变量与凭据引用绑定（W44-16）。
 *
 * 锚定 `employee_id` 而非版本，换版本无需重配。
 * 索引只在迁移 DDL 声明，实体不挂 `@Index`（与 `employee.entity.ts` / `employee_appointments`
 * 同款取舍：snake_case 物理列与 camelCase TS 属性避免 index-drift 假漂移）。
 */
@Entity("employee_env_bindings")
export class EmployeeEnvBinding {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** 合法环境变量键名（`^[A-Z][A-Z0-9_]{1,63}$`，禁止系统保留/危险变量）。 */
  @Column({ name: "env_key", type: "varchar", length: 64 })
  envKey: string;

  @Column({ name: "value_kind", type: "varchar", length: 24 })
  valueKind: EmployeeEnvValueKind;

  /** 仅 `value_kind = 'plain_config'` 使用；`credential_ref` 恒为 NULL。 */
  @Column({
    name: "plain_value",
    type: "varchar",
    length: 1000,
    nullable: true,
  })
  plainValue: string | null;

  /** 仅 `value_kind = 'credential_ref'` 使用，指向 `user_credentials.id`。 */
  @Column({ name: "credential_id", type: "uuid", nullable: true })
  credentialId: string | null;

  /** 面向人类与 Prompt 摘要的用途说明（脱敏存储，≤ 240 字符）。 */
  @Column({
    name: "description",
    type: "varchar",
    length: 240,
    nullable: true,
  })
  description: string | null;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  /** 创建者 `users.id`（全仓用户主键为 integer）。 */
  @Column({ name: "created_by", type: "int" })
  createdBy: number;

  /** 最近更新者 `users.id`（首次创建时为 NULL）。 */
  @Column({ name: "updated_by", type: "int", nullable: true })
  updatedBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
