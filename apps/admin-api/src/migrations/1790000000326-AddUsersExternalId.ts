import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 16 (R10) W16-3：为 `users` 增加外部目录身份与显示名（迁移时间戳 326）。
 *
 * `users` 是本仓 `user.entity.ts` 的真实表名。部分唯一索引
 * `uq_users_externalId` 仅约束已绑定的外部身份（本地账号恒 NULL），
 * 与 `users.oidcSub` 的唯一部分索引同款口径。
 *
 * `displayName` 供 SCIM `replace displayName` 落库，读取时为空则回落 username。
 * 幂等：ADD COLUMN / CREATE UNIQUE INDEX / DROP 均带 IF [NOT] EXISTS。
 */
export class AddUsersExternalId1790000000326 implements MigrationInterface {
  name = "AddUsersExternalId1790000000326";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "externalId" varchar(128) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "displayName" varchar(160) NULL`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_users_externalId"
        ON "users" ("externalId") WHERE "externalId" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_users_externalId"`);
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "displayName"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "externalId"`,
    );
  }
}
