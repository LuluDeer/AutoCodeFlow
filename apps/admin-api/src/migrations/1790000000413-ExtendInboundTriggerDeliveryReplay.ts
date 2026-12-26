import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W49-6：入站触发器投递检视与重放扩展列（迁移 413）。
 *
 * 在既有 `agent_inbound_trigger_deliveries` 表上幂等新增 4 个可空列，
 * 不改动任何旧约束、旧索引或旧列定义：
 *  1. `raw_payload_redacted jsonb NULL`：脱敏后的原始入站载荷快照，供在线检视与精确重放；
 *  2. `headers_redacted jsonb NULL`：脱敏后的入站请求头快照（鉴权/签名头一律掩码）；
 *  3. `signature_verified boolean NULL`：入站验签结果（管理面内部重放时可为 NULL）；
 *  4. `replayed_from_delivery_id uuid NULL`：重放溯源键，指向原投递记录 UUID。
 *
 * 附带非唯一部分索引 `idx_agent_inbound_trigger_deliveries_replayed_from` 加速重放谱系查询。
 * `up` / `down` 均全量幂等（`IF [NOT] EXISTS`），`down` 逆序清理索引与 4 个新增列。
 */
export class ExtendInboundTriggerDeliveryReplay1790000000413 implements MigrationInterface {
  name = "ExtendInboundTriggerDeliveryReplay1790000000413";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "agent_inbound_trigger_deliveries"
        ADD COLUMN IF NOT EXISTS "raw_payload_redacted" jsonb NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_inbound_trigger_deliveries"
        ADD COLUMN IF NOT EXISTS "headers_redacted" jsonb NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_inbound_trigger_deliveries"
        ADD COLUMN IF NOT EXISTS "signature_verified" boolean NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_inbound_trigger_deliveries"
        ADD COLUMN IF NOT EXISTS "replayed_from_delivery_id" uuid NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_inbound_trigger_deliveries_replayed_from"
        ON "agent_inbound_trigger_deliveries" ("replayed_from_delivery_id")
        WHERE "replayed_from_delivery_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_agent_inbound_trigger_deliveries_replayed_from"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_inbound_trigger_deliveries"
        DROP COLUMN IF EXISTS "replayed_from_delivery_id"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_inbound_trigger_deliveries"
        DROP COLUMN IF EXISTS "signature_verified"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_inbound_trigger_deliveries"
        DROP COLUMN IF EXISTS "headers_redacted"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_inbound_trigger_deliveries"
        DROP COLUMN IF EXISTS "raw_payload_redacted"
    `);
  }
}
