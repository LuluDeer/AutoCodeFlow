import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W46-3（E4）：预算燃尽率预警规则与去重投递台账（迁移 399）。
 *
 * 将企业预算治理从「超支后硬熔断」升级为「事前燃尽预测 + 多级去重软提醒 +
 * 突增异常即时报警」：
 *
 * 1. `budget_alert_rules`：
 *    按 `scope`（`global` / `api_key` / `employee` / `project`）与可选
 *    `target_id` 配置多级软阈值百分比（`thresholds_pct`，默认 `[70, 90]`）
 *    以及小时突增检测阈值（`spike_multiplier` + `min_spike_micro_usd`）。
 *    `updated_by` 对齐 `users.id`（`integer NULL`）。
 *
 * 2. `budget_alert_deliveries`：
 *    记录每次实际发出的预算预警，通过唯一索引
 *    `(rule_id, target_key, period_key, alert_kind)` 在数据库层保证同一周期、
 *    同一对象、同一阈值/突增窗口绝不重复刷屏。
 *
 * 幂等与对称：`up()` 全量 `IF NOT EXISTS`，`down()` 逆序先拆索引再拆表。
 */
export class AddBudgetForecastAlerts1790000000399 implements MigrationInterface {
  name = "AddBudgetForecastAlerts1790000000399";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "budget_alert_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scope" varchar(16) NOT NULL,
        "target_id" varchar(128) NULL,
        "thresholds_pct" jsonb NOT NULL DEFAULT '[70, 90]'::jsonb,
        "spike_multiplier" numeric(5,2) NOT NULL DEFAULT 3.00,
        "min_spike_micro_usd" bigint NOT NULL DEFAULT 1000000,
        "enabled" boolean NOT NULL DEFAULT true,
        "updated_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_budget_alert_rules_scope" CHECK (
          "scope" IN ('global', 'api_key', 'employee', 'project')
        ),
        CONSTRAINT "chk_budget_alert_rules_spike_multiplier" CHECK (
          "spike_multiplier" > 0
        ),
        CONSTRAINT "chk_budget_alert_rules_min_spike" CHECK (
          "min_spike_micro_usd" >= 0
        )
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_budget_alert_rules_scope_target"
        ON "budget_alert_rules" ("scope", COALESCE("target_id", ''))
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_budget_alert_rules_enabled"
        ON "budget_alert_rules" ("enabled", "scope")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "budget_alert_deliveries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "rule_id" uuid NOT NULL REFERENCES "budget_alert_rules"("id") ON DELETE CASCADE,
        "target_key" varchar(160) NOT NULL,
        "period_key" varchar(40) NOT NULL,
        "alert_kind" varchar(32) NOT NULL,
        "detail_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "delivered_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_budget_alert_deliveries_dedup"
        ON "budget_alert_deliveries" ("rule_id", "target_key", "period_key", "alert_kind")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_budget_alert_deliveries_delivered_at"
        ON "budget_alert_deliveries" ("delivered_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_budget_alert_deliveries_delivered_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_budget_alert_deliveries_dedup"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "budget_alert_deliveries"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_budget_alert_rules_enabled"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_budget_alert_rules_scope_target"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "budget_alert_rules"`);
  }
}
