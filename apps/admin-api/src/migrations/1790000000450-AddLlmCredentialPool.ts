import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * LLM Provider 凭据池与订阅配额路由表（`llm_provider_pool_keys`，迁移 450，受 R3 + R13 启发）。
 *
 * 为每个上游 LLM Provider 管理多条加密隔离的账号凭据（支持 `standard` / `pro` /
 * `enterprise` / `free_tier` 订阅层级），配合权重、优先级、RPM/TPM 与日微美元预算上限、
 * 熔断冷却状态及确定性 KV-Cache 粘性亲和路由实现多账号池化调度与故障自动切换。
 *
 * 约定：
 *  - `encrypted_api_key` 仅存 AES-256-GCM 密文信封，绝不在任何 API 响应/日志中回显明文；
 *  - `created_by` 为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL，绝非 uuid）；
 *  - 全部索引均在本迁移 DDL 声明，实体类不挂 `@Index`/`@Unique`（避免 index-drift）；
 *  - `up()` / `down()` 严格对称且幂等（`IF [NOT] EXISTS`，无 `CONCURRENTLY`）。
 */
export class AddLlmCredentialPool1790000000450 implements MigrationInterface {
  name = "AddLlmCredentialPool1790000000450";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "llm_provider_pool_keys" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "provider_id" varchar(80) NOT NULL,
        "label" varchar(160) NOT NULL,
        "account_tier" varchar(32) NOT NULL DEFAULT 'standard',
        "encrypted_api_key" text NOT NULL,
        "key_mask" varchar(32) NOT NULL,
        "key_sha256_prefix" varchar(16) NOT NULL,
        "base_url_override" varchar(512) NULL,
        "weight" integer NOT NULL DEFAULT 100,
        "priority" integer NOT NULL DEFAULT 10,
        "rpm_limit" integer NOT NULL DEFAULT 60,
        "tpm_limit" integer NOT NULL DEFAULT 120000,
        "daily_budget_micro_usd" bigint NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "circuit_state" varchar(24) NOT NULL DEFAULT 'closed',
        "cooldown_until" timestamptz NULL,
        "consecutive_failures" integer NOT NULL DEFAULT 0,
        "last_error_code" varchar(64) NULL,
        "last_used_at" timestamptz NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_llm_provider_pool_keys_provider_nonempty"
          CHECK (char_length(btrim("provider_id")) >= 1),
        CONSTRAINT "chk_llm_provider_pool_keys_label_nonempty"
          CHECK (char_length(btrim("label")) >= 1),
        CONSTRAINT "chk_llm_provider_pool_keys_account_tier"
          CHECK ("account_tier" IN ('standard', 'pro', 'enterprise', 'free_tier')),
        CONSTRAINT "chk_llm_provider_pool_keys_encrypted_nonempty"
          CHECK (char_length("encrypted_api_key") >= 1),
        CONSTRAINT "chk_llm_provider_pool_keys_mask_nonempty"
          CHECK (char_length(btrim("key_mask")) >= 1),
        CONSTRAINT "chk_llm_provider_pool_keys_sha256_prefix"
          CHECK (char_length("key_sha256_prefix") = 16),
        CONSTRAINT "chk_llm_provider_pool_keys_weight"
          CHECK ("weight" >= 1 AND "weight" <= 10000),
        CONSTRAINT "chk_llm_provider_pool_keys_priority"
          CHECK ("priority" >= 0 AND "priority" <= 1000),
        CONSTRAINT "chk_llm_provider_pool_keys_rpm_limit"
          CHECK ("rpm_limit" >= 1 AND "rpm_limit" <= 1000000),
        CONSTRAINT "chk_llm_provider_pool_keys_tpm_limit"
          CHECK ("tpm_limit" >= 1 AND "tpm_limit" <= 1000000000),
        CONSTRAINT "chk_llm_provider_pool_keys_daily_budget"
          CHECK ("daily_budget_micro_usd" IS NULL OR "daily_budget_micro_usd" >= 0),
        CONSTRAINT "chk_llm_provider_pool_keys_circuit_state"
          CHECK ("circuit_state" IN ('closed', 'open', 'half_open')),
        CONSTRAINT "chk_llm_provider_pool_keys_consecutive_failures"
          CHECK ("consecutive_failures" >= 0),
        CONSTRAINT "chk_llm_provider_pool_keys_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_provider_pool_keys_provider_enabled"
        ON "llm_provider_pool_keys" ("provider_id", "enabled", "priority")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_provider_pool_keys_provider_fp"
        ON "llm_provider_pool_keys" ("provider_id", "key_sha256_prefix")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_provider_pool_keys_circuit_cooldown"
        ON "llm_provider_pool_keys" ("circuit_state", "cooldown_until")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_provider_pool_keys_created_at"
        ON "llm_provider_pool_keys" ("created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_llm_provider_pool_keys_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_llm_provider_pool_keys_circuit_cooldown"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_llm_provider_pool_keys_provider_fp"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_llm_provider_pool_keys_provider_enabled"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "llm_provider_pool_keys"`);
  }
}
