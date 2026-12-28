import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 入站认证邮件（IMAP）触发器与受限读取投递流水表（迁移 447）。
 *
 * 设计与安全约束：
 *  - `inbound_email_triggers.enabled` 缺省 `false`（安全优先，管理员验证策略后再启用）；
 *  - `allow_private_network` 缺省 `false`（仅内网 Exchange/Dovecot 场景显式放开；云元数据与链路本地恒拒）；
 *  - `last_seen_uid` 单调高水位游标（`bigint DEFAULT 0`），严禁回填历史收件箱邮件；
 *  - `created_by` 为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL，绝非 uuid）；
 *  - `inbound_email_deliveries` 通过外键级联删除，且仅保存脱敏后的发件人与主题摘要，
 *    通过 `(trigger_id, message_id)` 唯一索引保证幂等去重；
 *  - 全部索引均在本迁移 DDL 中以 `IF NOT EXISTS` 声明，实体类不挂 `@Index`/`@Unique`；
 *  - `up()` / `down()` 严格对称且幂等。
 */
export class AddInboundEmailTriggers1790000000447 implements MigrationInterface {
  name = "AddInboundEmailTriggers1790000000447";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "inbound_email_triggers" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(160) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT false,
        "imap_host" varchar(255) NOT NULL,
        "imap_port" integer NOT NULL DEFAULT 993,
        "use_tls" boolean NOT NULL DEFAULT true,
        "allow_private_network" boolean NOT NULL DEFAULT false,
        "mailbox" varchar(120) NOT NULL DEFAULT 'INBOX',
        "credential_id" uuid NULL,
        "sender_allowlist" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "require_spf_dkim_pass" boolean NOT NULL DEFAULT true,
        "subject_contains" varchar(200) NULL,
        "last_seen_uid" bigint NOT NULL DEFAULT 0,
        "target_kind" varchar(24) NOT NULL,
        "target_id" uuid NOT NULL,
        "cooldown_seconds" integer NOT NULL DEFAULT 60,
        "project_id" uuid NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_inbound_email_triggers_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_inbound_email_triggers_imap_host_nonempty"
          CHECK (char_length(btrim("imap_host")) >= 1),
        CONSTRAINT "chk_inbound_email_triggers_imap_port"
          CHECK ("imap_port" >= 1 AND "imap_port" <= 65535),
        CONSTRAINT "chk_inbound_email_triggers_mailbox_nonempty"
          CHECK (char_length(btrim("mailbox")) >= 1),
        CONSTRAINT "chk_inbound_email_triggers_last_seen_uid"
          CHECK ("last_seen_uid" >= 0),
        CONSTRAINT "chk_inbound_email_triggers_target_kind"
          CHECK ("target_kind" IN ('employee', 'sop')),
        CONSTRAINT "chk_inbound_email_triggers_cooldown_seconds"
          CHECK ("cooldown_seconds" >= 0 AND "cooldown_seconds" <= 86400),
        CONSTRAINT "chk_inbound_email_triggers_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_inbound_email_triggers_enabled"
        ON "inbound_email_triggers" ("enabled", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_inbound_email_triggers_project_id"
        ON "inbound_email_triggers" ("project_id")
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_inbound_email_triggers_target"
        ON "inbound_email_triggers" ("target_kind", "target_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "inbound_email_deliveries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "trigger_id" uuid NOT NULL,
        "message_id" varchar(255) NOT NULL,
        "imap_uid" bigint NULL,
        "sender_redacted" varchar(200) NOT NULL,
        "subject_redacted" varchar(240) NOT NULL,
        "spf_dkim_ok" boolean NOT NULL DEFAULT false,
        "outcome" varchar(24) NOT NULL,
        "session_id" uuid NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_inbound_email_deliveries_trigger_id"
          FOREIGN KEY ("trigger_id")
          REFERENCES "inbound_email_triggers" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "chk_inbound_email_deliveries_message_id_nonempty"
          CHECK (char_length(btrim("message_id")) >= 1),
        CONSTRAINT "chk_inbound_email_deliveries_imap_uid"
          CHECK ("imap_uid" IS NULL OR "imap_uid" >= 0),
        CONSTRAINT "chk_inbound_email_deliveries_outcome"
          CHECK (
            "outcome" IN (
              'dispatched',
              'deduped',
              'rejected_sender',
              'rejected_auth',
              'rejected_filter',
              'dry_run'
            )
          )
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_inbound_email_deliveries_trigger_message"
        ON "inbound_email_deliveries" ("trigger_id", "message_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_inbound_email_deliveries_trigger_created_at"
        ON "inbound_email_deliveries" ("trigger_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_inbound_email_deliveries_outcome"
        ON "inbound_email_deliveries" ("trigger_id", "outcome")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_inbound_email_deliveries_outcome"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_inbound_email_deliveries_trigger_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_inbound_email_deliveries_trigger_message"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "inbound_email_deliveries"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_inbound_email_triggers_target"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_inbound_email_triggers_project_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_inbound_email_triggers_enabled"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "inbound_email_triggers"`);
  }
}
