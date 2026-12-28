import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W5-7：运行预设周期定时触发计划表 `run_preset_schedules`。
 *
 * ## 表分工
 * - `run_presets`：预设（参数模式 + 默认值）；
 * - `run_preset_schedules`：某条预设上的一条 cron 计划，到点由 runner 认领并
 *   复用预设参数触发一次真实工单 / 任务。
 *
 * ## 零回填
 * 新表，无存量行。up 全部 `IF NOT EXISTS`，可重复执行；down 逆序拆索引再拆表。
 */
export class CreateRunPresetSchedules1790000000294 implements MigrationInterface {
  name = "CreateRunPresetSchedules1790000000294";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "run_preset_schedules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "presetId" uuid NOT NULL,
        "cronExpression" varchar(64) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "nextRunAt" timestamptz NULL,
        "lastRunAt" timestamptz NULL,
        "lastStatus" varchar(32) NULL,
        "lastError" text NULL,
        "createdBy" varchar(128) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_run_preset_schedules_due"
        ON "run_preset_schedules" ("enabled", "nextRunAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_run_preset_schedules_preset"
        ON "run_preset_schedules" ("presetId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_run_preset_schedules_preset"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_run_preset_schedules_due"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "run_preset_schedules"`);
  }
}
