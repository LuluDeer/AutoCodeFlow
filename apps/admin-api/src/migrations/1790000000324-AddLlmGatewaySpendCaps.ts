import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W16-2：LLM 网关花费上限 / 预算熔断（模型单价 + 花费台账 + Key 预算上限）。
 *
 * - `model_prices`：`(provider, model)` 唯一，单价以「微美元 / 1k token」整数存储，
 *   避免浮点累计误差；
 * - `llm_gateway_key_policies`：可选 `spendCapPeriod`（day / month / total）与
 *   `spendCapMicroUsd`（≥0），NULL 表示不设预算上限；
 * - `llm_gateway_call_logs`：补 `costMicroUsd`（按查询时单价估算、NOT NULL DEFAULT 0）
 *   与 `pricingVersion`（生效时间戳，写台账时快照）。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class AddLlmGatewaySpendCaps1790000000324 implements MigrationInterface {
  name = "AddLlmGatewaySpendCaps1790000000324";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "model_prices" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "provider" varchar(64) NOT NULL,
        "model" varchar(128) NOT NULL,
        "inputMicroUsdPer1k" bigint NOT NULL,
        "outputMicroUsdPer1k" bigint NOT NULL,
        "effectiveFrom" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_model_prices_provider_model" UNIQUE ("provider", "model"),
        CONSTRAINT "chk_model_prices_input_nonnegative" CHECK ("inputMicroUsdPer1k" >= 0),
        CONSTRAINT "chk_model_prices_output_nonnegative" CHECK ("outputMicroUsdPer1k" >= 0)
      )
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_key_policies"
        ADD COLUMN IF NOT EXISTS "spendCapPeriod" varchar(16) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_key_policies"
        ADD COLUMN IF NOT EXISTS "spendCapMicroUsd" bigint NULL
    `);
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_llm_gateway_policies_spend_cap_period'
        ) THEN
          ALTER TABLE "llm_gateway_key_policies"
            ADD CONSTRAINT "chk_llm_gateway_policies_spend_cap_period"
            CHECK ("spendCapPeriod" IN ('day', 'month', 'total'));
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_llm_gateway_policies_spend_cap_micro_usd'
        ) THEN
          ALTER TABLE "llm_gateway_key_policies"
            ADD CONSTRAINT "chk_llm_gateway_policies_spend_cap_micro_usd"
            CHECK ("spendCapMicroUsd" >= 0);
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "costMicroUsd" bigint NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "pricingVersion" varchar(64) NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "pricingVersion"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "costMicroUsd"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_key_policies"
        DROP CONSTRAINT IF EXISTS "chk_llm_gateway_policies_spend_cap_micro_usd"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_key_policies"
        DROP CONSTRAINT IF EXISTS "chk_llm_gateway_policies_spend_cap_period"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_key_policies"
        DROP COLUMN IF EXISTS "spendCapMicroUsd"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_key_policies"
        DROP COLUMN IF EXISTS "spendCapPeriod"
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS "model_prices"`);
  }
}
