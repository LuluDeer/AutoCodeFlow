import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * LLM 网关灰度影子流量镜像（Dark-Launch / Shadow-Traffic）规则与采样对照表（迁移 434）。
 *
 * 两张表：
 *  - `llm_gateway_shadow_rules`：定义从生产别名（`source_alias`）向候选影子模型
 *    （`shadow_target_model`）镜像流量的采样率、每日成本预算上限、当日累计消耗与过期时间；
 *  - `llm_gateway_shadow_samples`：记录单次主/影子模型并排对照的延迟、微美元成本、
 *    结束原因一致性、Schema 校验结果、已脱敏差异预览及执行状态。
 *
 * 约定：
 *  - `created_by` 为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL）；
 *  - 全部索引均在本迁移 DDL 声明，实体类不挂 `@Index`（避免 index-drift 误报）；
 *  - `up()` / `down()` 严格对称且幂等（`IF [NOT] EXISTS`，无 `CONCURRENTLY`）。
 */
export class AddLlmShadowRules1790000000434 implements MigrationInterface {
  name = "AddLlmShadowRules1790000000434";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "llm_gateway_shadow_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(120) NOT NULL,
        "source_alias" varchar(120) NOT NULL,
        "shadow_target_model" varchar(160) NOT NULL,
        "sample_rate_pct" integer NOT NULL DEFAULT 10,
        "max_daily_cost_micro_usd" bigint NOT NULL DEFAULT 5000000,
        "spent_today_micro_usd" bigint NOT NULL DEFAULT 0,
        "spent_day_key" varchar(16) NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "expires_at" timestamptz NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_llm_shadow_rules_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_llm_shadow_rules_source_alias_nonempty"
          CHECK (char_length(btrim("source_alias")) >= 1),
        CONSTRAINT "chk_llm_shadow_rules_target_model_nonempty"
          CHECK (char_length(btrim("shadow_target_model")) >= 1),
        CONSTRAINT "chk_llm_shadow_rules_sample_rate_pct"
          CHECK ("sample_rate_pct" >= 1 AND "sample_rate_pct" <= 100),
        CONSTRAINT "chk_llm_shadow_rules_max_daily_cost"
          CHECK ("max_daily_cost_micro_usd" >= 0),
        CONSTRAINT "chk_llm_shadow_rules_spent_today"
          CHECK ("spent_today_micro_usd" >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_shadow_rules_alias_enabled"
        ON "llm_gateway_shadow_rules" ("source_alias", "enabled")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_shadow_rules_created_at"
        ON "llm_gateway_shadow_rules" ("created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "llm_gateway_shadow_samples" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "rule_id" uuid NOT NULL,
        "primary_model" varchar(160) NOT NULL,
        "shadow_model" varchar(160) NOT NULL,
        "primary_latency_ms" integer NOT NULL,
        "shadow_latency_ms" integer NOT NULL,
        "primary_cost_micro_usd" bigint NOT NULL DEFAULT 0,
        "shadow_cost_micro_usd" bigint NOT NULL DEFAULT 0,
        "finish_reason_match" boolean NOT NULL DEFAULT true,
        "schema_valid" boolean NOT NULL DEFAULT true,
        "masked_diff_preview" text NULL,
        "status" varchar(24) NOT NULL DEFAULT 'ok',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_llm_shadow_samples_rule"
          FOREIGN KEY ("rule_id") REFERENCES "llm_gateway_shadow_rules" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "chk_llm_shadow_samples_primary_model_nonempty"
          CHECK (char_length(btrim("primary_model")) >= 1),
        CONSTRAINT "chk_llm_shadow_samples_shadow_model_nonempty"
          CHECK (char_length(btrim("shadow_model")) >= 1),
        CONSTRAINT "chk_llm_shadow_samples_primary_latency"
          CHECK ("primary_latency_ms" >= 0),
        CONSTRAINT "chk_llm_shadow_samples_shadow_latency"
          CHECK ("shadow_latency_ms" >= 0),
        CONSTRAINT "chk_llm_shadow_samples_primary_cost"
          CHECK ("primary_cost_micro_usd" >= 0),
        CONSTRAINT "chk_llm_shadow_samples_shadow_cost"
          CHECK ("shadow_cost_micro_usd" >= 0),
        CONSTRAINT "chk_llm_shadow_samples_status"
          CHECK ("status" IN ('ok', 'timeout', 'error'))
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_shadow_samples_rule_created"
        ON "llm_gateway_shadow_samples" ("rule_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_shadow_samples_created_at"
        ON "llm_gateway_shadow_samples" ("created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_llm_shadow_samples_created_at"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_llm_shadow_samples_rule_created"
    `);

    await queryRunner.query(`
      DROP TABLE IF EXISTS "llm_gateway_shadow_samples"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_llm_shadow_rules_created_at"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_llm_shadow_rules_alias_enabled"
    `);

    await queryRunner.query(`
      DROP TABLE IF EXISTS "llm_gateway_shadow_rules"
    `);
  }
}
