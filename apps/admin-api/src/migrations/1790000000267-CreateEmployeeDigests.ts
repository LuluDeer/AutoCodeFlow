import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R40-W2 · 员工周期汇总表族（迁移时间戳 267）：
 *   · `employee_digests` —— 日报 / 周报正式汇总（同员工同周期只一份）；
 *   · `employee_digest_subscriptions` —— 汇总订阅计划（推送窗口 / 通知开关）。
 *
 * ## 列与索引口径
 *
 * 列名沿用本仓 camelCase 直落 PG 约定（实体属性名 = 库列名，先例 `employee_goals`）；
 * 值域用 varchar + CHECK 封闭（不用 PG enum）。
 *
 *   · `uq_employee_digests_period`：同员工同周期类型同期次只一份正式汇总；手动重新
 *     生成走 upsert / 23505 回落更新，不插重复行；
 *   · `idx_employee_digests_employee`：列表按员工 + 周期类型过滤；
 *   · 订阅表索引：按员工查订阅、按创建者查「我的订阅」。
 *
 * up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。存量零回填。
 */
export class CreateEmployeeDigests1790000000267 implements MigrationInterface {
  name = "CreateEmployeeDigests1790000000267";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_digests" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employeeId" uuid NOT NULL
          REFERENCES "employee"("id") ON DELETE CASCADE,
        "periodType" varchar(8) NOT NULL,
        "periodStart" timestamptz NOT NULL,
        "periodEnd" timestamptz NOT NULL,
        "periodLabel" varchar(16) NOT NULL,
        "triggerSource" varchar(8) NOT NULL DEFAULT 'manual',
        "status" varchar(8) NOT NULL DEFAULT 'ready',
        "contentMarkdown" text NULL,
        "metrics" jsonb NULL,
        "generatedBy" varchar(32) NOT NULL DEFAULT 'system',
        "deliveredAt" timestamptz NULL,
        "error" text NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_digests_periodType"
          CHECK ("periodType" IN ('daily', 'weekly')),
        CONSTRAINT "chk_employee_digests_triggerSource"
          CHECK ("triggerSource" IN ('cron', 'manual')),
        CONSTRAINT "chk_employee_digests_status"
          CHECK ("status" IN ('ready', 'failed'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_digests_period"
        ON "employee_digests" ("employeeId", "periodType", "periodLabel")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_digests_employee"
        ON "employee_digests" ("employeeId", "periodType")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_digest_subscriptions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employeeId" uuid NOT NULL
          REFERENCES "employee"("id") ON DELETE CASCADE,
        "periodType" varchar(8) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "hour" integer NOT NULL DEFAULT 18,
        "minute" integer NOT NULL DEFAULT 0,
        "weekday" integer NOT NULL DEFAULT 1,
        "timezone" varchar(64) NOT NULL DEFAULT 'Asia/Shanghai',
        "notifyEnabled" boolean NOT NULL DEFAULT true,
        "createdByUserId" integer NULL
          REFERENCES "users"("id") ON DELETE SET NULL,
        "lastDeliveredPeriodLabel" varchar(16) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_digest_subscriptions_periodType"
          CHECK ("periodType" IN ('daily', 'weekly')),
        CONSTRAINT "chk_employee_digest_subscriptions_hour"
          CHECK ("hour" >= 0 AND "hour" <= 23),
        CONSTRAINT "chk_employee_digest_subscriptions_minute"
          CHECK ("minute" >= 0 AND "minute" <= 59),
        CONSTRAINT "chk_employee_digest_subscriptions_weekday"
          CHECK ("weekday" >= 0 AND "weekday" <= 6)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_digest_subscriptions_employee"
        ON "employee_digest_subscriptions" ("employeeId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_digest_subscriptions_creator"
        ON "employee_digest_subscriptions" ("createdByUserId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_digest_subscriptions_creator"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_digest_subscriptions_employee"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "employee_digest_subscriptions"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_digests_employee"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_digests_period"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_digests"`);
  }
}
