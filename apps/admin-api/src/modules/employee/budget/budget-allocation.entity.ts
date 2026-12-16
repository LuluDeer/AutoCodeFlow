import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { BudgetScope } from "./budget.util";

/**
 * `budget_allocation` 表（P3-C 任务书 §1）：四层预算分配账本。
 *
 * `period` 是 `tstzrange`——TypeORM 的 Postgres 驱动在 ColumnTypes 里支持
 * 该类型，但没有专用的 JS 值包装：驱动按 driver 原生形态（PG 文本范围字面量）
 * 原样返回，服务层全程用 raw SQL 的 `lower("period")` / `upper("period")`
 * 取边界（不依赖该字段的 JS 形态）。
 *
 * 索引（idx_budget_scope / idx_budget_parent / idx_budget_period）只在迁移 238
 * 的 DDL 声明，实体不挂 @Index——与 resource-lease 实体同款取舍，避免
 * index-drift 守卫把 GIST 表达式索引误判成漂移。
 */
@Entity("budget_allocation")
export class BudgetAllocation {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "scope", type: "varchar", length: 16 })
  scope: BudgetScope;

  @Column({ name: "scope_id", type: "uuid" })
  scopeId: string;

  @Column({ name: "parent_id", type: "uuid", nullable: true })
  parentId: string | null;

  @Column({ name: "period", type: "tstzrange" })
  period: string;

  @Column({ name: "amount_ru", type: "numeric", precision: 18, scale: 4 })
  amountRu: string;

  @Column({ name: "reserved", type: "numeric", precision: 18, scale: 4 })
  reserved: string;

  @Column({ name: "settled", type: "numeric", precision: 18, scale: 4 })
  settled: string;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
