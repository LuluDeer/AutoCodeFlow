import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W47-1（E1）：扩展 Provider 多 Key 池状态表 `ai_provider_key_states`。
 *
 * 新增列均对齐既有引号驼峰列名风格（见 1790000000271-CreateAiProviderKeyStates.ts）：
 * - `status`：三态健康分级 + 人工禁用（`ok` | `cooldown` | `exhausted` | `disabled`），默认 `ok`；
 * - `weight`：加权池调度权重（正整数，默认 1）；
 * - `label`：管理面单把 Key 备注（可空）；
 * - `lastErrorKind`：最近一次失败归类短标签（如 `http_429` / `http_401` / `insufficient_quota`，可空）；
 * - `cooldownReason`：冷却或耗尽隔离原因说明（可空）。
 *
 * 索引仅放迁移 DDL，不挂实体 `@Index`。
 * up / down 均幂等（IF [NOT] EXISTS + pg_constraint 探测），可重复执行且对称回滚。
 */
export class ExtendAiKeyPoolState1790000000404 implements MigrationInterface {
  name = "ExtendAiKeyPoolState1790000000404";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" ADD COLUMN IF NOT EXISTS "status" varchar(16) NOT NULL DEFAULT 'ok'`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" ADD COLUMN IF NOT EXISTS "weight" integer NOT NULL DEFAULT 1`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" ADD COLUMN IF NOT EXISTS "label" varchar(64) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" ADD COLUMN IF NOT EXISTS "lastErrorKind" varchar(64) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" ADD COLUMN IF NOT EXISTS "cooldownReason" varchar(256) NULL`,
    );
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conname = 'chk_ai_provider_key_states_status'
            AND conrelid = '"ai_provider_key_states"'::regclass
        ) THEN
          ALTER TABLE "ai_provider_key_states"
            ADD CONSTRAINT "chk_ai_provider_key_states_status"
            CHECK ("status" IN ('ok', 'cooldown', 'exhausted', 'disabled'));
        END IF;
      END
      $$;
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_ai_provider_key_states_provider_status" ON "ai_provider_key_states" ("providerId", "status")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_ai_provider_key_states_provider_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" DROP CONSTRAINT IF EXISTS "chk_ai_provider_key_states_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" DROP COLUMN IF EXISTS "cooldownReason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" DROP COLUMN IF EXISTS "lastErrorKind"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" DROP COLUMN IF EXISTS "label"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" DROP COLUMN IF EXISTS "weight"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_provider_key_states" DROP COLUMN IF EXISTS "status"`,
    );
  }
}
