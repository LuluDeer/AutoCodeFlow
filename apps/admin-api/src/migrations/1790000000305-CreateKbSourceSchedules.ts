import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W7-2：知识库采集定时同步计划与运行记录（迁移时间戳 305 见
 * `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 表 1 `kb_source_schedules`：一行 = 某个网页来源（`kb_sources.id`）的定时
 * 重同步计划。
 *  - `sourceId` 唯一（`uq_kb_source_schedules_source`），同一来源至多一个计划；
 *  - 外键 `fk_kb_source_schedules_source` 指向 `kb_sources.id`，删除来源时级联
 *    删除计划；
 *  - `intervalMinutes` 合法区间 5~10080（CHECK 约束，代码白名单同口径）；
 *  - `lastStatus` 仅 `ok | failed`（可空，CHECK 约束）；
 *  - `idx_kb_source_schedules_due` 服务 cron 到期认领（`enabled = true AND
 *    "nextRunAt" <= now()`）。
 *
 * 表 2 `kb_source_schedule_runs`：一行 = 某个计划的一次执行记录（手动立即
 * 运行或 cron 到期执行）。
 *  - 外键 `fk_kb_source_schedule_runs_schedule` 指向 `kb_source_schedules.id`，
 *    删除计划时级联删除运行记录；
 *  - `status` 仅 `ok | failed`（CHECK 约束）；
 *  - `idx_kb_source_schedule_runs_schedule_created` 服务按计划分页倒序查运行记录。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateKbSourceSchedules1790000000305 implements MigrationInterface {
  name = "CreateKbSourceSchedules1790000000305";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_source_schedules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sourceId" uuid NOT NULL,
        "intervalMinutes" int NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "nextRunAt" timestamptz NOT NULL,
        "lastRunAt" timestamptz NULL,
        "lastStatus" varchar(16) NULL,
        "lastError" text NULL,
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_kb_source_schedules_interval"
          CHECK ("intervalMinutes" >= 5 AND "intervalMinutes" <= 10080),
        CONSTRAINT "chk_kb_source_schedules_last_status"
          CHECK ("lastStatus" IS NULL OR "lastStatus" IN ('ok', 'failed')),
        CONSTRAINT "fk_kb_source_schedules_source"
          FOREIGN KEY ("sourceId") REFERENCES "kb_sources"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_kb_source_schedules_source"
        ON "kb_source_schedules" ("sourceId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_source_schedules_due"
        ON "kb_source_schedules" ("enabled", "nextRunAt")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_source_schedule_runs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scheduleId" uuid NOT NULL,
        "sourceId" uuid NOT NULL,
        "status" varchar(16) NOT NULL,
        "startedAt" timestamptz NOT NULL,
        "finishedAt" timestamptz NOT NULL,
        "documentsUpserted" int NOT NULL DEFAULT 0,
        "errorMessage" text NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_kb_source_schedule_runs_status"
          CHECK ("status" IN ('ok', 'failed')),
        CONSTRAINT "fk_kb_source_schedule_runs_schedule"
          FOREIGN KEY ("scheduleId") REFERENCES "kb_source_schedules"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_source_schedule_runs_schedule_created"
        ON "kb_source_schedule_runs" ("scheduleId", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_source_schedule_runs_schedule_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_source_schedule_runs"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_source_schedules_due"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_kb_source_schedules_source"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_source_schedules"`);
  }
}
