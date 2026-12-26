import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 企业级维护窗口与发布冻结日历（`maintenance_windows` 表）。
 *
 * 支持全局 / 项目级 / 标签级作用域，支持一次性（`one_time`：`starts_at` / `ends_at`）
 * 与周期性（`recurring`：`cron_expr` + `duration_minutes` + `timezone`）两种排程形态，
 * 以及三种策略模式：`freeze_block`（阻断定时触发）、`require_approval`（需审批覆盖）、
 * `advisory`（仅告警提示）。
 *
 * 索引约束说明：
 *  - 所有索引均以单行 DDL 声明并与 `down()` 严格对称回收；
 *  - 实体类 `MaintenanceWindow` 不重复声明 `@Index`，避免 `check-index-drift` 漂移。
 */
export class AddMaintenanceWindows1790000000414 implements MigrationInterface {
  name = "AddMaintenanceWindows1790000000414";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "maintenance_windows" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(200) NOT NULL,
        "description" text NULL,
        "mode" varchar(32) NOT NULL DEFAULT 'freeze_block',
        "schedule_type" varchar(16) NOT NULL DEFAULT 'one_time',
        "enabled" boolean NOT NULL DEFAULT true,
        "timezone" varchar(64) NOT NULL DEFAULT 'UTC',
        "starts_at" timestamptz NULL,
        "ends_at" timestamptz NULL,
        "cron_expr" varchar(100) NULL,
        "duration_minutes" integer NULL,
        "project_id" uuid NULL,
        "task_tags" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "allow_emergency_override" boolean NOT NULL DEFAULT false,
        "created_by" integer NULL,
        "updated_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_maintenance_windows_mode"
          CHECK ("mode" IN ('freeze_block', 'require_approval', 'advisory')),
        CONSTRAINT "chk_maintenance_windows_schedule_type"
          CHECK ("schedule_type" IN ('one_time', 'recurring')),
        CONSTRAINT "chk_maintenance_windows_task_tags_array"
          CHECK (jsonb_typeof("task_tags") = 'array'),
        CONSTRAINT "chk_maintenance_windows_one_time_range"
          CHECK (
            "schedule_type" <> 'one_time'
            OR (
              "starts_at" IS NOT NULL
              AND "ends_at" IS NOT NULL
              AND "ends_at" > "starts_at"
            )
          ),
        CONSTRAINT "chk_maintenance_windows_recurring_spec"
          CHECK (
            "schedule_type" <> 'recurring'
            OR (
              "cron_expr" IS NOT NULL
              AND length(trim("cron_expr")) > 0
              AND "duration_minutes" IS NOT NULL
              AND "duration_minutes" >= 1
              AND "duration_minutes" <= 43200
            )
          )
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_maintenance_windows_enabled_schedule" ON "maintenance_windows" ("enabled", "schedule_type")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_maintenance_windows_project_id" ON "maintenance_windows" ("project_id")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_maintenance_windows_time_range" ON "maintenance_windows" ("starts_at", "ends_at") WHERE "schedule_type" = 'one_time'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_maintenance_windows_time_range"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_maintenance_windows_project_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_maintenance_windows_enabled_schedule"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "maintenance_windows"`);
  }
}
