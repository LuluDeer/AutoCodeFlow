import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W45-6（F6）：企业级签名入站事件路由器表（迁移 394）。
 *
 * 两张表：
 *  1. `agent_inbound_triggers`：入站事件路由规则定义
 *     - `source_type`：'hmac_generic' | 'github' | 'gitlab' | 'alertmanager'
 *     - `secret_encrypted`：由 SecretsCryptoService AES-256-GCM 加密的入站验签密钥
 *     - `match_rules`：JSONB 规则数组 `[{ path, op, value? }]`
 *     - `dedup_key_path` / `coalesce_window_sec`：告警风暴去噪合并键与合并窗口（秒）
 *     - `target_kind` / `target_id` / `session_strategy`：目标（数字员工或任务）及会话策略（隔离 / 活跃会话 Steer 注入）
 *     - `created_by`：integer（对齐全仓 `users.id` SERIAL 主键，不设级联删除外键）
 *  2. `agent_inbound_trigger_deliveries`：投递、去重、合并、过滤与派发流水
 *     - `trigger_id`：FK → `agent_inbound_triggers(id) ON DELETE CASCADE`
 *     - 部分唯一索引 `uq_agent_inbound_trigger_deliveries_first_delivery`：
 *       保证同一 `(trigger_id, delivery_id)` 并发到达时至多一条非 `deduplicated` 主记录，
 *       其余重复投递落 `deduplicated` 审计行，兼顾原子幂等与全量可观测。
 *
 * 索引只在迁移 DDL 声明（实体不挂 `@Index`，避免 index-drift 误报）。
 * up / down 均全量幂等（IF [NOT] EXISTS），down 逆序先拆索引再拆子表与主表。
 */
export class AddInboundTriggers1790000000394 implements MigrationInterface {
  name = "AddInboundTriggers1790000000394";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_inbound_triggers" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "project_id" uuid NULL,
        "name" varchar(120) NOT NULL,
        "source_type" varchar(32) NOT NULL,
        "secret_encrypted" text NOT NULL,
        "match_rules" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "dedup_key_path" varchar(160) NULL,
        "coalesce_window_sec" integer NOT NULL DEFAULT 60,
        "target_kind" varchar(24) NOT NULL,
        "target_id" uuid NOT NULL,
        "session_strategy" varchar(32) NOT NULL DEFAULT 'isolated',
        "prompt_template" text NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "created_by" integer NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_inbound_triggers" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_inbound_triggers_source_type"
          CHECK ("source_type" IN ('hmac_generic', 'github', 'gitlab', 'alertmanager')),
        CONSTRAINT "chk_agent_inbound_triggers_target_kind"
          CHECK ("target_kind" IN ('employee', 'task')),
        CONSTRAINT "chk_agent_inbound_triggers_session_strategy"
          CHECK ("session_strategy" IN ('isolated', 'reuse_active_steer')),
        CONSTRAINT "chk_agent_inbound_triggers_coalesce_window_sec"
          CHECK ("coalesce_window_sec" >= 0 AND "coalesce_window_sec" <= 86400)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_inbound_triggers_project_created"
        ON "agent_inbound_triggers" ("project_id", "created_at" DESC)
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_inbound_triggers_target"
        ON "agent_inbound_triggers" ("target_kind", "target_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_inbound_triggers_enabled_created"
        ON "agent_inbound_triggers" ("enabled", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_inbound_trigger_deliveries" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "trigger_id" uuid NOT NULL,
        "delivery_id" varchar(128) NULL,
        "dedup_key" varchar(200) NULL,
        "status" varchar(24) NOT NULL,
        "payload_summary" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "session_id" uuid NULL,
        "error_message" varchar(500) NULL,
        "received_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_inbound_trigger_deliveries" PRIMARY KEY ("id"),
        CONSTRAINT "fk_agent_inbound_trigger_deliveries_trigger"
          FOREIGN KEY ("trigger_id") REFERENCES "agent_inbound_triggers"("id") ON DELETE CASCADE,
        CONSTRAINT "chk_agent_inbound_trigger_deliveries_status"
          CHECK ("status" IN ('accepted', 'deduplicated', 'coalesced', 'filtered', 'dispatched', 'failed'))
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_inbound_trigger_deliveries_trigger_received"
        ON "agent_inbound_trigger_deliveries" ("trigger_id", "received_at" DESC)
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_inbound_trigger_deliveries_first_delivery"
        ON "agent_inbound_trigger_deliveries" ("trigger_id", "delivery_id")
        WHERE "delivery_id" IS NOT NULL AND "status" <> 'deduplicated'
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_inbound_trigger_deliveries_coalesce_lookup"
        ON "agent_inbound_trigger_deliveries" ("trigger_id", "dedup_key", "received_at" DESC)
        WHERE "dedup_key" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_inbound_trigger_deliveries_coalesce_lookup"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_inbound_trigger_deliveries_first_delivery"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_inbound_trigger_deliveries_trigger_received"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "agent_inbound_trigger_deliveries"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_inbound_triggers_enabled_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_inbound_triggers_target"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_inbound_triggers_project_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_inbound_triggers"`);
  }
}
