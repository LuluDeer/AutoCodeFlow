import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 模板清单项（`items` JSONB 的元素形状，与迁移 1790000000297 头注一致）。
 *
 * `dueOffsetDays` 是**相对** startedAt 的自然日偏移：模板可复用，绝对日期在
 * 实例化时按 `startedAt + dueOffsetDays` 计算落进实例项。
 */
export interface OnboardingTemplateItem {
  /** 模板内唯一（服务层强校验，重复即 ONBOARDING_DUPLICATE_ITEM_KEY）。 */
  key: string;
  title: string;
  description: string | null;
  /** 责任角色（hr / manager / buddy / employee / it 等自由词表）。 */
  ownerRole: string | null;
  dueOffsetDays: number | null;
}

/**
 * 入职模板（`onboarding_templates`，迁移 1790000000297）。
 *
 * 一行 = HR / 主管维护的一套入职清单（账号、设备、培训、导师、试用期目标…）。
 * 读面：ADMIN 全量；其他登录用户只能读 `enabled = true` 的模板（列表由服务层
 * 收口，不存在按 id 读端点）。写面：ADMIN-only（controller 级 @Roles）。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）；索引声明与 DDL 同名同列，
 * `scripts/check-index-drift.mjs` 静态对账。
 */
@Entity("onboarding_templates")
@Index("idx_onboarding_templates_enabled_department", ["enabled", "department"])
export class OnboardingTemplate {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 100 })
  name: string;

  @Column({ type: "text", nullable: true })
  description: string | null;

  /** 适用部门（可空 = 通用模板）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  department: string | null;

  /** 适用岗位键（可空 = 不限岗位）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  roleKey: string | null;

  /** 清单项数组（结构校验在服务层：非空、上限、key 唯一）。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  items: OnboardingTemplateItem[];

  /** 停用后不再出现在非管理员列表，也不能用于创建新实例。 */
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
