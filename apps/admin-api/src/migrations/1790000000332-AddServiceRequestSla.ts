import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W16-9：服务台申请单 SLA 到期 / 升级字段（时间戳 332）。
 *
 * 三列可空时间标记与唯一复合索引：
 *  - `dueAt`：提交时按模板 `slaHours` 快照计算的承诺到期时间；
 *  - `breachedAt`：首次超时扫描命中的时刻（条件写防重复，只置一次）；
 *  - `escalationNotifiedAt`：首次升级通知占位的时刻（条件写防重复，只置一次）。
 *  - `idx_service_requests_status_dueAt`：`(status, dueAt)` 支撑按状态扫描到期申请。
 *
 * 列名逐字 camelCase（与实体属性名一致）；索引与实体 `@Index` 同名同列。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class AddServiceRequestSla1790000000332 implements MigrationInterface {
  name = "AddServiceRequestSla1790000000332";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "service_requests"
        ADD COLUMN IF NOT EXISTS "dueAt" timestamptz NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "service_requests"
        ADD COLUMN IF NOT EXISTS "breachedAt" timestamptz NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "service_requests"
        ADD COLUMN IF NOT EXISTS "escalationNotifiedAt" timestamptz NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_service_requests_status_dueAt"
        ON "service_requests" ("status", "dueAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_service_requests_status_dueAt"`,
    );
    await queryRunner.query(`
      ALTER TABLE "service_requests"
        DROP COLUMN IF EXISTS "escalationNotifiedAt"
    `);
    await queryRunner.query(`
      ALTER TABLE "service_requests"
        DROP COLUMN IF EXISTS "breachedAt"
    `);
    await queryRunner.query(`
      ALTER TABLE "service_requests"
        DROP COLUMN IF EXISTS "dueAt"
    `);
  }
}
