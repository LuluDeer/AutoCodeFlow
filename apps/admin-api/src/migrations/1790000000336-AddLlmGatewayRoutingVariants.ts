import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 17（W17-4）：LLM 网关模型路由 A/B 变体 + 调用台账决策留痕（迁移 336）。
 *
 * ## 本次 DDL
 *
 * - `llm_gateway_routing_variants`：按 alias 存的加权变体组。`weight` 0..100
 *   （CHECK），`enabled` 开关，`(alias, model)` 唯一；一行 = 该 alias 的一个候选 model。
 * - `llm_gateway_call_logs` 增 `routingVariant`（命中的变体 model）与 `routingReason`
 *   （weighted / explicit / fallback / single）两列：只记路由决策结果，不存请求正文。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序拆列 / 拆表。
 */
export class AddLlmGatewayRoutingVariants1790000000336 implements MigrationInterface {
  name = "AddLlmGatewayRoutingVariants1790000000336";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "llm_gateway_routing_variants" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "alias" varchar(128) NOT NULL,
        "model" varchar(128) NOT NULL,
        "weight" int NOT NULL DEFAULT 0,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_llm_gateway_routing_variants_weight"
          CHECK ("weight" >= 0 AND "weight" <= 100),
        CONSTRAINT "uq_llm_gateway_routing_variants_alias_model"
          UNIQUE ("alias", "model")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_gateway_routing_variants_alias"
        ON "llm_gateway_routing_variants" ("alias")
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "routingVariant" varchar(128) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "routingReason" varchar(32) NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_gateway_logs_routing_variant"
        ON "llm_gateway_call_logs" ("routingVariant")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_llm_gateway_logs_routing_variant"`,
    );
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "routingReason"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "routingVariant"
    `);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_llm_gateway_routing_variants_alias"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "llm_gateway_routing_variants"`,
    );
  }
}
