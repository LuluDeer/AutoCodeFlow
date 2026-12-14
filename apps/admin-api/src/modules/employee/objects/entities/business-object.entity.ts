import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** `business_object.object_type`（迁移 1790000000233 的 `chk_business_object_type`）。 */
export type BusinessObjectType =
  "customer" | "order" | "ticket" | "project" | "custom" | "internal";

/**
 * `business_object.acl_scope` 的 P2 形状：`{users?: number[], roles?: string[]}`。
 *
 * P2 只存储与校验形状，读面仍 ADMIN-only；对象级 ACL 消费放到 P3。
 */
export interface BusinessObjectAclScope {
  users?: number[];
  roles?: string[];
}

/**
 * `business_object` 表：业务对象身份、归属与 ACL（P2-A）。
 *
 * 一行 = 一个外部业务对象（`object_type + external_ref` 全局唯一）。
 * `version` 是事实版本号（新建 1，每次条件更新 +1），并发覆盖由
 * `UPDATE ... WHERE version = :expected` 的 0 行结果兜住。
 *
 * 索引只在迁移 1790000000233 的 DDL 声明，实体不挂 `@Index`——与
 * `employee-clone.entity.ts` 同款取舍：TypeORM 的 `@Index` 写属性路径、
 * DDL 用物理列名，两套命名同时声明会给 index-drift 守卫制造假漂移。
 */
@Entity("business_object")
export class BusinessObject {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "object_type", type: "varchar", length: 32 })
  objectType: BusinessObjectType;

  /** 外部系统 ID；`internal` 对象用 `employee:<employeeId>`。 */
  @Column({ name: "external_ref", type: "varchar", length: 128 })
  externalRef: string;

  @Column({ name: "name", type: "varchar", length: 256 })
  name: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1）。 */
  @Column({ name: "owner_user_id", type: "int", nullable: true })
  ownerUserId: number | null;

  @Column({
    name: "acl_scope",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  aclScope: BusinessObjectAclScope;

  @Column({ name: "version", type: "int", default: 1 })
  version: number;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
