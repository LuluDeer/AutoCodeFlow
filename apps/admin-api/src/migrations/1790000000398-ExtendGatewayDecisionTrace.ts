import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 46（W46-2 / E2）：扩展网关调用台账 `llm_gateway_call_logs` 决策留痕字段（迁移 398）。
 *
 * ## 本次 DDL
 *
 * - `"providerId" varchar(64) NULL`：最终命中的 AI Provider 注册表标识；
 * - `"keyFingerprint" varchar(16) NULL`：API Key 脱敏前缀/指纹（绝不存明文密钥）；
 * - `"decisionTrace" jsonb NULL`：路由策略与准入决策结构化轨迹（绝不存请求/响应正文）；
 * - `"idx_llm_gateway_logs_provider"`：按 `providerId` 查询索引（索引只落迁移 DDL，不放实体 `@Index`）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行且对称回滚。
 */
export class ExtendGatewayDecisionTrace1790000000398 implements MigrationInterface {
  name = "ExtendGatewayDecisionTrace1790000000398";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "providerId" varchar(64) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "keyFingerprint" varchar(16) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        ADD COLUMN IF NOT EXISTS "decisionTrace" jsonb NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_gateway_logs_provider"
        ON "llm_gateway_call_logs" ("providerId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_llm_gateway_logs_provider"`,
    );
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "decisionTrace"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "keyFingerprint"
    `);
    await queryRunner.query(`
      ALTER TABLE "llm_gateway_call_logs"
        DROP COLUMN IF EXISTS "providerId"
    `);
  }
}
