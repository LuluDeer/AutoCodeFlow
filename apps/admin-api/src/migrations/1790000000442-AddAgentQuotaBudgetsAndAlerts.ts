import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 实时多作用域 AI 预算护栏配置表（迁移 442）。
 *
 * `quota_guardrail_budgets` 支持 `org | project | employee | user` 四级作用域、
 * `daily | monthly` 周期、微美元金额上限（整数 `bigint`，规避浮点漂移）与可选
 * Token 上限、软告警阈值及硬触发动作（仅告警 / 降级模型 / 需人工审批 / 阻断）。
 *
 * 约定：
 *  - `created_by` 为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL，绝非 uuid）；
 *  - 全部索引均在本迁移 DDL 声明，实体类不挂 `@Index`（避免 index-drift 误报）；
 *  - `up()` / `down()` 严格对称且幂等（`IF [NOT] EXISTS`，无 `CONCURRENTLY`）。
 */
export class AddAgentQuotaBudgetsAndAlerts1790000000442 implements MigrationInterface {
  name = "AddAgentQuotaBudgetsAndAlerts1790000000442";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "quota_guardrail_budgets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(160) NOT NULL,
        "scope_type" varchar(24) NOT NULL,
        "scope_id" varchar(120) NULL,
        "period" varchar(16) NOT NULL,
        "limit_micro_usd" bigint NOT NULL,
        "limit_tokens" bigint NULL,
        "soft_warn_pct" integer NOT NULL DEFAULT 80,
        "hard_action" varchar(32) NOT NULL,
        "downgrade_target_model" varchar(160) NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_quota_guardrail_budgets_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_quota_guardrail_budgets_scope_type"
          CHECK ("scope_type" IN ('org', 'project', 'employee', 'user')),
        CONSTRAINT "chk_quota_guardrail_budgets_scope_id"
          CHECK (
            ("scope_type" = 'org' AND "scope_id" IS NULL)
            OR (
              "scope_type" <> 'org'
              AND "scope_id" IS NOT NULL
              AND char_length(btrim("scope_id")) >= 1
            )
          ),
        CONSTRAINT "chk_quota_guardrail_budgets_period"
          CHECK ("period" IN ('daily', 'monthly')),
        CONSTRAINT "chk_quota_guardrail_budgets_limit_micro_usd"
          CHECK ("limit_micro_usd" > 0),
        CONSTRAINT "chk_quota_guardrail_budgets_limit_tokens"
          CHECK ("limit_tokens" IS NULL OR "limit_tokens" > 0),
        CONSTRAINT "chk_quota_guardrail_budgets_soft_warn_pct"
          CHECK ("soft_warn_pct" >= 1 AND "soft_warn_pct" <= 99),
        CONSTRAINT "chk_quota_guardrail_budgets_hard_action"
          CHECK (
            "hard_action" IN (
              'warn_only',
              'downgrade_model',
              'require_approval',
              'block'
            )
          ),
        CONSTRAINT "chk_quota_guardrail_budgets_downgrade_model"
          CHECK (
            "hard_action" <> 'downgrade_model'
            OR (
              "downgrade_target_model" IS NOT NULL
              AND char_length(btrim("downgrade_target_model")) >= 1
            )
          )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_quota_guardrail_budgets_scope_enabled"
        ON "quota_guardrail_budgets" ("scope_type", "scope_id", "enabled")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_quota_guardrail_budgets_enabled_period"
        ON "quota_guardrail_budgets" ("enabled", "period")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_quota_guardrail_budgets_created_at"
        ON "quota_guardrail_budgets" ("created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_quota_guardrail_budgets_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_quota_guardrail_budgets_enabled_period"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_quota_guardrail_budgets_scope_enabled"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "quota_guardrail_budgets"`);
  }
}
