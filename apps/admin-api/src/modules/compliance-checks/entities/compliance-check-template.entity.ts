import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { ComplianceCheckSeverity } from "../compliance-checks.constants";

/**
 * 巡检模板检查项（`items` JSONB 的元素形状）。
 *
 * `key` 在模板内唯一（服务层强校验，重复即 COMPLIANCE_CHECK_INVALID_TEMPLATE）；
 * `severity` 只允许 low / medium / high（与迁移 CHECK 约束、DTO 白名单同口径）。
 */
export interface ComplianceCheckTemplateItem {
  key: string;
  title: string;
  description: string | null;
  severity: ComplianceCheckSeverity;
}

/**
 * 合规巡检模板（`compliance_check_templates`，迁移 1790000000312）。
 *
 * 一行 = 管理员维护的一套巡检检查项（账号权限、日志留存、备份策略…）。
 * 读面：ADMIN 可按 includeDisabled 看全量；其他登录用户只能读 `enabled = true`
 * 的行（已停用模板按不存在处理）。写面：ADMIN-only（controller 级 @Roles +
 * service 内 assertAdmin 双保险）。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）；索引声明与 DDL 同名同列，
 * `scripts/check-index-drift.mjs` 静态对账。
 */
@Entity("compliance_check_templates")
@Index("uq_compliance_check_templates_name", ["name"], { unique: true })
@Index("idx_compliance_check_templates_enabled_created", [
  "enabled",
  "createdAt",
])
export class ComplianceCheckTemplate {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 160 })
  name: string;

  @Column({ type: "text", nullable: true })
  description: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  category: string | null;

  /** 检查项数组（结构校验在服务层：非空、上限、key 唯一、severity 白名单）。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  items: ComplianceCheckTemplateItem[];

  /** 停用后不再出现在非管理员列表，也不能用于发起新巡检。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 创建人用户 id（users.id 同值，varchar 兼容未来外部目录主体）。 */
  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
