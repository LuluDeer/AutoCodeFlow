import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  type ValueTransformer,
} from "typeorm";

export const QUOTA_BUDGET_SCOPE_TYPES = [
  "org",
  "project",
  "employee",
  "user",
] as const;
export type QuotaBudgetScopeType = (typeof QUOTA_BUDGET_SCOPE_TYPES)[number];

export const QUOTA_BUDGET_PERIODS = ["daily", "monthly"] as const;
export type QuotaBudgetPeriod = (typeof QUOTA_BUDGET_PERIODS)[number];

export const QUOTA_BUDGET_HARD_ACTIONS = [
  "warn_only",
  "downgrade_model",
  "require_approval",
  "block",
] as const;
export type QuotaBudgetHardAction = (typeof QUOTA_BUDGET_HARD_ACTIONS)[number];

export const QUOTA_BUDGET_DECISIONS = [
  "allow",
  "warn_only",
  "downgrade_model",
  "require_approval",
  "block",
] as const;
export type QuotaBudgetDecision = (typeof QUOTA_BUDGET_DECISIONS)[number];

export const QUOTA_BUDGET_STATUSES = [
  "ok",
  "soft_warn",
  "hard_breach",
] as const;
export type QuotaBudgetStatus = (typeof QUOTA_BUDGET_STATUSES)[number];

export const DEFAULT_QUOTA_SOFT_WARN_PCT = 80;
export const MIN_QUOTA_SOFT_WARN_PCT = 1;
export const MAX_QUOTA_SOFT_WARN_PCT = 99;

/**
 * PG `bigint` ↔ JS integer `number` 安全转换器（微美元与 Token 配额均远低于 `2^53 - 1`）。
 *
 * 写库前先转为十进制整数字符串（借 `BigInt` 杜绝科学计数法与浮点误差），
 * 读库时解析为安全整数 `number`（空值原样保留）。
 */
export const quotaBigIntTransformer: ValueTransformer = {
  to: (value: number | string | bigint | null | undefined) => {
    if (value === null || value === undefined) return value;
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return "0";
      return BigInt(Math.trunc(value)).toString();
    }
    const trimmed = String(value).trim();
    if (!trimmed) return "0";
    return BigInt(trimmed).toString();
  },
  from: (value: string | number | bigint | null | undefined) => {
    if (value === null || value === undefined) return value;
    if (typeof value === "bigint") return Number(value);
    if (typeof value === "number") return Math.trunc(value);
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
  },
};

/**
 * 实时多作用域 AI 预算护栏配置实体（`quota_guardrail_budgets`，迁移 1790000000442）。
 *
 * 约定：
 *  - 物理列名 snake_case，TS 属性 camelCase；
 *  - `created_by` 为 `integer NULL`，对齐全仓 `users.id`（SERIAL）；
 *  - 全部索引只在迁移 DDL 声明，实体不挂 `@Index`（避免 index-drift 误报）。
 */
@Entity("quota_guardrail_budgets")
export class QuotaGuardrailBudget {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 预算规则名称（便于运营与治理识别）。 */
  @Column({ name: "name", type: "varchar", length: 160 })
  name: string;

  /** 作用维度：`org | project | employee | user`。 */
  @Column({ name: "scope_type", type: "varchar", length: 24 })
  scopeType: QuotaBudgetScopeType;

  /** 作用域目标标识：`org` 恒为 NULL；其余维度必填非空字符串。 */
  @Column({ name: "scope_id", type: "varchar", length: 120, nullable: true })
  scopeId: string | null;

  /** 统计窗口周期：`daily | monthly`。 */
  @Column({ name: "period", type: "varchar", length: 16 })
  period: QuotaBudgetPeriod;

  /** 金额上限（整数微美元，1 USD = 1_000_000）。 */
  @Column({
    name: "limit_micro_usd",
    type: "bigint",
    transformer: quotaBigIntTransformer,
  })
  limitMicroUsd: number;

  /** 可选 Token 消耗上限（整数 Token 数，NULL 表示仅限制金额）。 */
  @Column({
    name: "limit_tokens",
    type: "bigint",
    nullable: true,
    transformer: quotaBigIntTransformer,
  })
  limitTokens: number | null;

  /** 软告警百分比阈值（整数 1..99，默认 80）。 */
  @Column({
    name: "soft_warn_pct",
    type: "integer",
    default: DEFAULT_QUOTA_SOFT_WARN_PCT,
  })
  softWarnPct: number;

  /** 触发硬上限时的默认处置动作。 */
  @Column({ name: "hard_action", type: "varchar", length: 32 })
  hardAction: QuotaBudgetHardAction;

  /** `hard_action === 'downgrade_model'` 时强制指定的降级目标模型标识。 */
  @Column({
    name: "downgrade_target_model",
    type: "varchar",
    length: 160,
    nullable: true,
  })
  downgradeTargetModel: string | null;

  /** 规则启停状态（停用后不参与评估与自动限流）。 */
  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  /** 创建人 `users.id`（整型 SERIAL，非 UUID）。 */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
