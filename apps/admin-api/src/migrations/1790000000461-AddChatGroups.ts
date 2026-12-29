import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 62 群聊 MVP（群 + 数字员工）三张表。
 *
 *  - `chat_groups`：常驻群（name/description/created_by/status/last_message_at）；
 *  - `chat_group_members`：human / employee 席位（member_key = user:<id> | employee:<uuid>，
 *    listen_mode / notification_level / active / last_read_seq）；
 *  - `chat_group_messages`：群消息流（group 内递增 seq、sender、mode=request|notice、
 *    mentioned_member_keys / mention_all / whisper_to_member_keys / to_member_keys /
 *    reply_to_message_id / important）。
 *
 * 约束/索引全部在 DDL 命名声明（实体不挂 @Index/@Unique，守 check-index-drift）；
 * up 全部 IF NOT EXISTS，down 逆序 DROP（可重复执行）。
 */
export class AddChatGroups1790000000461 implements MigrationInterface {
  name = "AddChatGroups1790000000461";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "chat_groups" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(120) NOT NULL,
        "description" text NULL,
        "project_id" uuid NULL,
        "created_by" varchar(64) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "last_message_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_chat_groups_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_chat_groups_status"
          CHECK ("status" IN ('active', 'archived')),
        CONSTRAINT "chk_chat_groups_created_by_nonempty"
          CHECK (char_length(btrim("created_by")) >= 1)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_chat_groups_last_message"
        ON "chat_groups" ("last_message_at" DESC NULLS LAST, "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "chat_group_members" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "group_id" uuid NOT NULL REFERENCES "chat_groups" ("id") ON DELETE CASCADE,
        "member_type" varchar(16) NOT NULL,
        "member_key" varchar(120) NOT NULL,
        "member_ref" varchar(80) NOT NULL,
        "display_name" varchar(120) NOT NULL,
        "role_label" varchar(64) NULL,
        "listen_mode" varchar(16) NOT NULL DEFAULT 'active',
        "notification_level" varchar(16) NOT NULL DEFAULT 'all',
        "active" boolean NOT NULL DEFAULT true,
        "last_read_seq" bigint NOT NULL DEFAULT 0,
        "joined_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_chat_group_members_type"
          CHECK ("member_type" IN ('human', 'employee')),
        CONSTRAINT "chk_chat_group_members_listen_mode"
          CHECK ("listen_mode" IN ('active', 'passive')),
        CONSTRAINT "chk_chat_group_members_notification_level"
          CHECK ("notification_level" IN ('all', 'important', 'none')),
        CONSTRAINT "chk_chat_group_members_last_read_seq"
          CHECK ("last_read_seq" >= 0),
        CONSTRAINT "chk_chat_group_members_display_name_nonempty"
          CHECK (char_length(btrim("display_name")) >= 1),
        CONSTRAINT "uq_chat_group_members_group_member"
          UNIQUE ("group_id", "member_key")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_chat_group_members_group_active"
        ON "chat_group_members" ("group_id", "active")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "chat_group_messages" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "group_id" uuid NOT NULL REFERENCES "chat_groups" ("id") ON DELETE CASCADE,
        "seq" bigint NOT NULL,
        "sender_type" varchar(16) NOT NULL,
        "sender_key" varchar(120) NOT NULL,
        "sender_label" varchar(120) NOT NULL,
        "content" text NOT NULL,
        "mode" varchar(16) NOT NULL DEFAULT 'request',
        "mentioned_member_keys" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "mention_all" boolean NOT NULL DEFAULT false,
        "whisper_to_member_keys" jsonb NULL,
        "to_member_keys" jsonb NULL,
        "reply_to_message_id" uuid NULL,
        "important" boolean NOT NULL DEFAULT false,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_chat_group_messages_seq_pos" CHECK ("seq" >= 1),
        CONSTRAINT "chk_chat_group_messages_sender_type"
          CHECK ("sender_type" IN ('human', 'employee', 'system')),
        CONSTRAINT "chk_chat_group_messages_mode"
          CHECK ("mode" IN ('request', 'notice')),
        CONSTRAINT "chk_chat_group_messages_mentioned_array"
          CHECK (jsonb_typeof("mentioned_member_keys") = 'array'),
        CONSTRAINT "uq_chat_group_messages_group_seq"
          UNIQUE ("group_id", "seq")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_chat_group_messages_group_seq"
        ON "chat_group_messages" ("group_id", "seq" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_chat_group_messages_group_seq"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "chat_group_messages"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_chat_group_members_group_active"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "chat_group_members"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_chat_groups_last_message"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "chat_groups"`);
  }
}
