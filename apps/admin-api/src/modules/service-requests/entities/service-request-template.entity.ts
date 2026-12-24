import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { ServiceRequestField } from "../service-requests.constants";

/**
 * 服务台申请模板（`service_request_templates`，迁移 1790000000311）。
 *
 * 一行 = 一套动态表单模板：`fields` 定义员工提交申请时要填的字段
 * （文本 / 多行文本 / 数字 / 下拉 / 日期 / 勾选）。写面 ADMIN-only；
 * 读面非管理员只看 `enabled = true` 的模板。
 *
 * `name` 唯一（索引 `uq_service_request_templates_name`）；`slaHours` 为空
 * 表示不承诺 SLA，非空时必须 > 0（迁移 CHECK 兜底）。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）；索引声明与 DDL 同名同列，
 * `scripts/check-index-drift.mjs` 静态对账。
 */
@Entity("service_request_templates")
@Index("uq_service_request_templates_name", ["name"], { unique: true })
@Index("idx_service_request_templates_enabled_created", [
  "enabled",
  "createdAt",
])
export class ServiceRequestTemplate {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 160 })
  name: string;

  @Column({ type: "text", nullable: true })
  description: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  category: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  icon: string | null;

  /** 动态字段定义数组（服务层校验：key 非空唯一、type 白名单、select 必有选项）。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  fields: ServiceRequestField[];

  /** 停用后不再出现在非管理员列表，也不能用于提交新申请。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 服务承诺时长（小时）；null = 未设置 SLA。 */
  @Column({ type: "int", nullable: true })
  slaHours: number | null;

  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
