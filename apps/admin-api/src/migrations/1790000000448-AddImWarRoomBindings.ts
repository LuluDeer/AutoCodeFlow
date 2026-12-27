import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * IM War-Room 通道防抖缓冲绑定与交互式审批卡片动作账本表（迁移 448，借鉴 R1 + R6）。
 *
 * 设计与安全约束：
 *  - `im_warroom_channel_bindings.enabled` 与 `allow_interactive_approvals` 缺省 `false`
 *    （安全优先：管理员完成干跑模拟后再显式开启）；
 *  - `(platform, channel_id)` 唯一索引确保同一 IM 通道仅绑定一条缓冲策略；
 *  - `created_by` 与 `actor_user_id` 均为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL，绝非 uuid）；
 *  - `im_warroom_card_actions.binding_id` 外键使用 `ON DELETE SET NULL`，删除通道绑定时完整保留审批卡片审计账本；
 *  - `action_nonce` 唯一索引配合条件更新保障交互卡片动作的单次防重放；
 *  - 全部索引均在本迁移 DDL 中以 `IF NOT EXISTS` 声明，绝不使用 `CONCURRENTLY`，实体类不挂 `@Index`/`@Unique`；
 *  - `up()` / `down()` 严格对称且幂等。
 */
export class AddImWarRoomBindings1790000000448 implements MigrationInterface {
  name = "AddImWarRoomBindings1790000000448";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "im_warroom_channel_bindings" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "platform" varchar(32) NOT NULL,
        "channel_id" varchar(160) NOT NULL,
        "channel_name" varchar(160) NOT NULL,
        "project_id" uuid NULL,
        "target_employee_id" uuid NULL,
        "war_room_id" uuid NULL,
        "enabled" boolean NOT NULL DEFAULT false,
        "debounce_window_ms" integer NOT NULL DEFAULT 4000,
        "max_batch_messages" integer NOT NULL DEFAULT 12,
        "require_mention" boolean NOT NULL DEFAULT true,
        "allow_interactive_approvals" boolean NOT NULL DEFAULT false,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_im_warroom_bindings_platform"
          CHECK ("platform" IN ('slack', 'lark', 'feishu', 'dingtalk', 'wecom', 'generic')),
        CONSTRAINT "chk_im_warroom_bindings_channel_id_nonempty"
          CHECK (char_length(btrim("channel_id")) >= 1),
        CONSTRAINT "chk_im_warroom_bindings_channel_name_nonempty"
          CHECK (char_length(btrim("channel_name")) >= 1),
        CONSTRAINT "chk_im_warroom_bindings_debounce_window_ms"
          CHECK ("debounce_window_ms" >= 0 AND "debounce_window_ms" <= 60000),
        CONSTRAINT "chk_im_warroom_bindings_max_batch_messages"
          CHECK ("max_batch_messages" >= 1 AND "max_batch_messages" <= 100),
        CONSTRAINT "chk_im_warroom_bindings_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_im_warroom_channel_bindings_platform_channel"
        ON "im_warroom_channel_bindings" ("platform", "channel_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_im_warroom_channel_bindings_project_id"
        ON "im_warroom_channel_bindings" ("project_id")
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_im_warroom_channel_bindings_war_room_id"
        ON "im_warroom_channel_bindings" ("war_room_id")
        WHERE "war_room_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_im_warroom_channel_bindings_enabled_updated"
        ON "im_warroom_channel_bindings" ("enabled", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "im_warroom_card_actions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "binding_id" uuid NULL,
        "approval_id" uuid NULL,
        "platform" varchar(32) NOT NULL,
        "channel_id" varchar(160) NOT NULL,
        "thread_key" varchar(160) NULL,
        "action_nonce" varchar(96) NOT NULL,
        "decision" varchar(16) NOT NULL DEFAULT 'pending',
        "actor_im_user_id" varchar(160) NULL,
        "actor_user_id" integer NULL,
        "payload_sha256" varchar(64) NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "decided_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_im_warroom_card_actions_binding"
          FOREIGN KEY ("binding_id")
          REFERENCES "im_warroom_channel_bindings" ("id")
          ON DELETE SET NULL,
        CONSTRAINT "chk_im_warroom_card_actions_platform"
          CHECK ("platform" IN ('slack', 'lark', 'feishu', 'dingtalk', 'wecom', 'generic')),
        CONSTRAINT "chk_im_warroom_card_actions_channel_id_nonempty"
          CHECK (char_length(btrim("channel_id")) >= 1),
        CONSTRAINT "chk_im_warroom_card_actions_nonce_nonempty"
          CHECK (char_length(btrim("action_nonce")) >= 1),
        CONSTRAINT "chk_im_warroom_card_actions_decision"
          CHECK ("decision" IN ('pending', 'approved', 'rejected', 'expired')),
        CONSTRAINT "chk_im_warroom_card_actions_actor_user_id_pos"
          CHECK ("actor_user_id" IS NULL OR "actor_user_id" > 0),
        CONSTRAINT "chk_im_warroom_card_actions_payload_sha256_len"
          CHECK (char_length("payload_sha256") = 64)
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_im_warroom_card_actions_action_nonce"
        ON "im_warroom_card_actions" ("action_nonce")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_im_warroom_card_actions_binding_created"
        ON "im_warroom_card_actions" ("binding_id", "created_at" DESC)
        WHERE "binding_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_im_warroom_card_actions_decision_expires"
        ON "im_warroom_card_actions" ("decision", "expires_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_im_warroom_card_actions_created_at"
        ON "im_warroom_card_actions" ("created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_im_warroom_card_actions_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_im_warroom_card_actions_decision_expires"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_im_warroom_card_actions_binding_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_im_warroom_card_actions_action_nonce"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "im_warroom_card_actions"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_im_warroom_channel_bindings_enabled_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_im_warroom_channel_bindings_war_room_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_im_warroom_channel_bindings_project_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_im_warroom_channel_bindings_platform_channel"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "im_warroom_channel_bindings"`,
    );
  }
}
