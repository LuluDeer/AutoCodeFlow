import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W4-2 · 我的待办凭据临期提醒去重账本表。
 *
 * `my_todo_reminders`：一行 = 「某凭据在某个到期日、某提醒日期」已发过一次站内
 * 通知。唯一约束 `(credentialId, expiresAt, remindedOn)` 保证同一凭据同一到期日
 * 每天最多提醒一次；每日扫描 / 多副本并发撞唯一键即跳过，绝不重复轰炸。
 *
 * 列名驼峰加引号（与 1790000000280 同款）；新表零回填；up/down 全部
 * `IF [NOT] EXISTS`，down 逆序先拆索引再拆表。
 */
export class CreateMyTodoReminders1790000000283 implements MigrationInterface {
  name = "CreateMyTodoReminders1790000000283";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "my_todo_reminders" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "userId" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "credentialId" uuid NOT NULL,
        "expiresAt" timestamptz NOT NULL,
        "remindedOn" date NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_my_todo_reminders_credential_expiry_day"
          UNIQUE ("credentialId", "expiresAt", "remindedOn")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_my_todo_reminders_user_day"
        ON "my_todo_reminders" ("userId", "remindedOn")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_my_todo_reminders_user_day"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "my_todo_reminders"`);
  }
}
