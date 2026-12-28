import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W3-5：值班表 / 覆盖窗口 / 告警路由规则 / 路由日志五张表。
 *
 * ## 表分工
 * - `oncall_schedules`：值班表（周期、锚点、时区、启停）；
 * - `oncall_members`：有序成员子表（position 表内唯一，userId 内部用户）；
 * - `oncall_overrides`：临时覆盖窗口（半开区间，优先于轮换）；
 * - `alert_route_rules`：匹配条件 + 渠道 + 升级/冷却阈值 + 优先级；
 * - `alert_route_logs`：路由账本 + 状态机（routed/acknowledged/escalated/deduped/unmatched）。
 *
 * ## 不建硬外键
 * `scheduleId` / `ruleId` / `userId` 只建普通列 + 索引：规则/值班表删除后历史
 * 路由账本保留为审计事实，不做级联硬删。
 *
 * ## 零回填
 * 新表，无存量行。up 全部 `IF NOT EXISTS`，可重复执行；down 逆序拆索引再拆表。
 */
export class CreateOncallAndAlertRoutes1790000000276 implements MigrationInterface {
  name = "CreateOncallAndAlertRoutes1790000000276";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "oncall_schedules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(100) NOT NULL,
        "timezone" varchar(64) NOT NULL DEFAULT 'Asia/Shanghai',
        "rotationPeriod" varchar(16) NOT NULL DEFAULT 'daily',
        "anchorAt" timestamptz NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_oncall_schedules_enabled"
        ON "oncall_schedules" ("enabled")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "oncall_members" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scheduleId" uuid NOT NULL,
        "userId" integer NOT NULL,
        "position" integer NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_oncall_members_schedule_user"
        ON "oncall_members" ("scheduleId", "userId")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_oncall_members_schedule_position"
        ON "oncall_members" ("scheduleId", "position")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "oncall_overrides" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scheduleId" uuid NOT NULL,
        "userId" integer NOT NULL,
        "startsAt" timestamptz NOT NULL,
        "endsAt" timestamptz NOT NULL,
        "reason" varchar(255) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_oncall_overrides_schedule"
        ON "oncall_overrides" ("scheduleId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_oncall_overrides_window"
        ON "oncall_overrides" ("startsAt", "endsAt")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "alert_route_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(100) NOT NULL,
        "minSeverity" varchar(16) NOT NULL DEFAULT 'info',
        "keywords" jsonb NOT NULL DEFAULT '[]',
        "sourcePrefixes" jsonb NOT NULL DEFAULT '[]',
        "channels" jsonb NOT NULL DEFAULT '[]',
        "escalateAfterMinutes" integer NOT NULL DEFAULT 30,
        "cooldownMinutes" integer NOT NULL DEFAULT 15,
        "priority" integer NOT NULL DEFAULT 0,
        "escalateToUserId" integer NULL,
        "scheduleId" uuid NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_alert_route_rules_enabled"
        ON "alert_route_rules" ("enabled")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "alert_route_logs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "fingerprint" varchar(64) NOT NULL,
        "ruleId" uuid NULL,
        "ruleName" varchar(100) NULL,
        "severity" varchar(16) NOT NULL,
        "source" varchar(128) NULL,
        "title" varchar(255) NOT NULL,
        "oncallUserId" integer NULL,
        "delivery" jsonb NOT NULL DEFAULT '{}',
        "status" varchar(16) NOT NULL DEFAULT 'routed',
        "dedupCount" integer NOT NULL DEFAULT 0,
        "ackedAt" timestamptz NULL,
        "escalatedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_alert_route_logs_fingerprint"
        ON "alert_route_logs" ("fingerprint")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_alert_route_logs_status"
        ON "alert_route_logs" ("status")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_alert_route_logs_createdAt"
        ON "alert_route_logs" ("createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_alert_route_logs_createdAt"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_alert_route_logs_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_alert_route_logs_fingerprint"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "alert_route_logs"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_alert_route_rules_enabled"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "alert_route_rules"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_oncall_overrides_window"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_oncall_overrides_schedule"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "oncall_overrides"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_oncall_members_schedule_position"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_oncall_members_schedule_user"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "oncall_members"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_oncall_schedules_enabled"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "oncall_schedules"`);
  }
}
