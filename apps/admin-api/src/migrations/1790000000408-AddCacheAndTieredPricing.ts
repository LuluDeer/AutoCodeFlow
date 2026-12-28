import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 47（W47-2 / E3）：Prompt Cache（缓存读/写）与长上下文阶梯定价全链路计费列扩展（迁移 408）。
 *
 * ## 本次 DDL
 *
 * - `model_prices`（与既有 camelCase 列约定一致）：
 *   - `"cacheReadMicroUsdPer1k" bigint NULL`：Prompt Cache 读单价（微美元 / 1k token；NULL 时计费回落 `inputMicroUsdPer1k`）；
 *   - `"cacheWriteMicroUsdPer1k" bigint NULL`：Prompt Cache 写单价（微美元 / 1k token；NULL 时计费回落 `inputMicroUsdPer1k`）；
 *   - `"tieredPricing" jsonb NULL`：长上下文阶梯定价数组 `[{ minInputTokens, inputMicroUsdPer1k, outputMicroUsdPer1k, cacheReadMicroUsdPer1k?, cacheWriteMicroUsdPer1k? }]`；
 *   - 非负 CHECK 约束（`chk_model_prices_cache_read_nonnegative` / `chk_model_prices_cache_write_nonnegative`）。
 * - `llm_gateway_call_logs`（与既有 camelCase 列约定一致，零回填安全默认值 0）：
 *   - `"cachedInputTokens" integer NOT NULL DEFAULT 0`：命中 Prompt Cache 的输入 token 数；
 *   - `"cacheWriteTokens" integer NOT NULL DEFAULT 0`：写入 Prompt Cache 的输入 token 数；
 *   - `"reasoningTokens" integer NOT NULL DEFAULT 0`：推理/思考 token 数；
 *   - `"cacheSavingsMicroUsd" bigint NOT NULL DEFAULT 0`：本次调用因 Prompt Cache 节省的微美元金额。
 *
 * 幂等：up / down 均使用 `IF [NOT] EXISTS`，down 严格逆序清理，可重复执行且对称回滚。
 */
export class AddCacheAndTieredPricing1790000000408 implements MigrationInterface {
  name = "AddCacheAndTieredPricing1790000000408";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "model_prices"
        ADD COLUMN IF NOT EXISTS "cacheReadMicroUsdPer1k" bigint NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "model_prices"
        ADD COLUMN IF NOT EXISTS "cacheWriteMicroUsdPer1k" bigint NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "model_prices"
        ADD COLUMN IF NOT EXISTS "tieredPricing" jsonb NULL
    `);
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_model_prices_cache_read_nonnegative'
        ) THEN
          ALTER TABLE "model_prices"
            ADD CONSTRAINT "chk_model_prices_cache_read_nonnegative"
            CHECK ("cacheReadMicroUsdPer1k" IS NULL OR "cacheReadMicroUsdPer1k" >= 0);
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_model_prices_cache_write_nonnegative'
        ) THEN
          ALTER TABLE "model_prices"
            ADD CONSTRAINT "chk_model_prices_cache_write_nonnegative"
            CHECK ("cacheWriteMicroUsdPer1k" IS NULL OR "cacheWriteMicroUsdPer1k" >= 0);
        END IF;
      END $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "cachedInputTokens" integer NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "cacheWriteTokens" integer NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "reasoningTokens" integer NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "cacheSavingsMicroUsd" bigint NOT NULL DEFAULT 0
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "cacheSavingsMicroUsd"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "reasoningTokens"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "cacheWriteTokens"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "cachedInputTokens"
    `);

    await queryRunner.query(`
      ALTER TABLE "model_prices"
        DROP CONSTRAINT IF EXISTS "chk_model_prices_cache_write_nonnegative"
    `);
    await queryRunner.query(`
      ALTER TABLE "model_prices"
        DROP CONSTRAINT IF EXISTS "chk_model_prices_cache_read_nonnegative"
    `);
    await queryRunner.query(`
      ALTER TABLE "model_prices"
        DROP COLUMN IF EXISTS "tieredPricing"
    `);
    await queryRunner.query(`
      ALTER TABLE "model_prices"
        DROP COLUMN IF EXISTS "cacheWriteMicroUsdPer1k"
    `);
    await queryRunner.query(`
      ALTER TABLE "model_prices"
        DROP COLUMN IF EXISTS "cacheReadMicroUsdPer1k"
    `);
  }
}
