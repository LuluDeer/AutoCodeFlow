import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 61 / R16 净室借鉴：圆桌席位监听档位持久化。
 *
 * `roundtable_participants` 增两列（缺省即既有行为：主动参与 + 全量通知）：
 *  - `listen_mode` varchar(16) NOT NULL DEFAULT 'active'（`passive` | `active`）；
 *  - `notification_level` varchar(16) NOT NULL DEFAULT 'all'（`all` | `important` | `none`）。
 * 两条 CHECK 约束把取值钉死；up 全部 IF NOT EXISTS / 先 DROP CONSTRAINT 再 ADD，
 * down 逆序 DROP 约束与列，可重复执行（与迁移 456 同款对称写法）。
 */
export class AddRoundtableSeatListening1790000000460 implements MigrationInterface {
  name = "AddRoundtableSeatListening1790000000460";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "roundtable_participants" ADD COLUMN IF NOT EXISTS "listen_mode" varchar(16) NOT NULL DEFAULT 'active'`,
    );
    await queryRunner.query(
      `ALTER TABLE "roundtable_participants" ADD COLUMN IF NOT EXISTS "notification_level" varchar(16) NOT NULL DEFAULT 'all'`,
    );
    await queryRunner.query(
      `ALTER TABLE "roundtable_participants" DROP CONSTRAINT IF EXISTS "chk_roundtable_participants_listen_mode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "roundtable_participants" ADD CONSTRAINT "chk_roundtable_participants_listen_mode" CHECK ("listen_mode" IN ('passive', 'active'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "roundtable_participants" DROP CONSTRAINT IF EXISTS "chk_roundtable_participants_notification_level"`,
    );
    await queryRunner.query(
      `ALTER TABLE "roundtable_participants" ADD CONSTRAINT "chk_roundtable_participants_notification_level" CHECK ("notification_level" IN ('all', 'important', 'none'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "roundtable_participants" DROP CONSTRAINT IF EXISTS "chk_roundtable_participants_notification_level"`,
    );
    await queryRunner.query(
      `ALTER TABLE "roundtable_participants" DROP CONSTRAINT IF EXISTS "chk_roundtable_participants_listen_mode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "roundtable_participants" DROP COLUMN IF EXISTS "notification_level"`,
    );
    await queryRunner.query(
      `ALTER TABLE "roundtable_participants" DROP COLUMN IF EXISTS "listen_mode"`,
    );
  }
}
