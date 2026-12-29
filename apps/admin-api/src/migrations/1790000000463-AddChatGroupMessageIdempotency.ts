import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 64 / R79 S1：群聊消息幂等键。
 *
 * `chat_group_messages.client_message_id` 由客户端生成（uuid），用于把「超时重试 / 双击」
 * 收敛成同一条消息：同一 (group_id, sender_key, client_message_id) 只允许一行；
 * 历史行为（未带键的消息）保持逐条落库，因此索引为部分唯一索引。
 *
 * up 全部 IF NOT EXISTS，down 逆序 DROP（可重复执行）。
 */
export class AddChatGroupMessageIdempotency1790000000463 implements MigrationInterface {
  name = "AddChatGroupMessageIdempotency1790000000463";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "chat_group_messages"
        ADD COLUMN IF NOT EXISTS "client_message_id" varchar(64) NULL`,
    );

    await queryRunner.query(
      `ALTER TABLE "chat_group_messages"
        DROP CONSTRAINT IF EXISTS "chk_chat_group_messages_client_message_id_nonempty"`,
    );
    await queryRunner.query(
      `ALTER TABLE "chat_group_messages"
        ADD CONSTRAINT "chk_chat_group_messages_client_message_id_nonempty"
        CHECK (
          "client_message_id" IS NULL
          OR char_length(btrim("client_message_id")) > 0
        )`,
    );

    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_chat_group_messages_group_sender_client_id"
        ON "chat_group_messages" ("group_id", "sender_key", "client_message_id")
        WHERE "client_message_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_chat_group_messages_group_sender_client_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "chat_group_messages"
        DROP CONSTRAINT IF EXISTS "chk_chat_group_messages_client_message_id_nonempty"`,
    );
    await queryRunner.query(
      `ALTER TABLE "chat_group_messages"
        DROP COLUMN IF EXISTS "client_message_id"`,
    );
  }
}
