import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W3-2：Provider 多 Key 池非密状态表。
 *
 * ⚠️ 只存指纹（sha256 前 16 位）与冷却 / 计数状态；密钥本体加密后存
 * `system_configs`（`ai.providers.<id>.apiKeys`，isSecret）。本表绝不落明文或可逆密文。
 *
 * 新表，无存量行；up/down 全部 `IF [NOT] EXISTS`，down 逆序回收索引与表。
 */
export class CreateAiProviderKeyStates1790000000271 implements MigrationInterface {
  name = "CreateAiProviderKeyStates1790000000271";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ai_provider_key_states" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "providerId" varchar(64) NOT NULL,
        "keyFingerprint" varchar(16) NOT NULL,
        "cooldownUntil" timestamptz NULL,
        "consecutiveFailures" integer NOT NULL DEFAULT 0,
        "lastFailureAt" timestamptz NULL,
        "lastSuccessAt" timestamptz NULL,
        "totalCalls" bigint NOT NULL DEFAULT 0,
        "totalFailures" bigint NOT NULL DEFAULT 0,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_ai_provider_key_states_provider_fp"
          UNIQUE ("providerId", "keyFingerprint")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "ai_provider_key_states"`);
  }
}
