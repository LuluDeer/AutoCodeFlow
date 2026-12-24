import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W4-7：员工值守职责 charter 规则表 + 巡检执行账本表。
 *
 * ## 表分工
 * - `employee_duty_charters`：一条 = 某数字员工在某职责范围内的巡检策略：
 *   周期（intervalMinutes）、触发条件（triggerConditions jsonb）、动作策略
 *   （actionConfig jsonb）、冷却 / 每小时上限 / 预算配额、CAS 版本号；
 * - `employee_duty_runs`：巡检执行账本，一行 = 一次认领 / 执行结果。
 *   `dedupeKey` 唯一索引防同周期并发重复执行；状态机
 *   `running → succeeded / skipped_cooldown / skipped_budget / failed`。
 *
 * ## 命名与约束
 * 列名驼峰加双引号（与 1790000000276 / 1790000000284 同款）；值域白名单用
 * PG CHECK（不用 PG enum 类型，避免 enum-drift）。`employeeId` 只建普通列 +
 * 索引：charter 删除后历史账本保留为审计事实，不做硬级联删除（与告警路由
 * 日志同口径）；charter 删除时由服务层显式清理其账本行。
 *
 * ## 零回填
 * 新表，无存量行。up 全部 `IF NOT EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateEmployeeDutyCharters1790000000287 implements MigrationInterface {
  name = "CreateEmployeeDutyCharters1790000000287";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_duty_charters" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(100) NOT NULL,
        "employeeId" uuid NOT NULL,
        "scopeType" varchar(16) NOT NULL,
        "scopeRef" varchar(128) NULL,
        "intervalMinutes" integer NOT NULL,
        "triggerConditions" jsonb NOT NULL DEFAULT '{}',
        "actionConfig" jsonb NOT NULL DEFAULT '{}',
        "cooldownMinutes" integer NOT NULL DEFAULT 30,
        "maxRunsPerHour" integer NOT NULL DEFAULT 10,
        "budgetQuotaLimit" integer NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "version" integer NOT NULL DEFAULT 1,
        "lastRunAt" timestamptz NULL,
        "createdBy" integer NULL,
        "updatedBy" integer NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_duty_charters_scope_type"
          CHECK ("scopeType" IN ('project','skill','queue','global_readonly')),
        CONSTRAINT "chk_employee_duty_charters_interval"
          CHECK ("intervalMinutes" >= 5 AND "intervalMinutes" <= 1440),
        CONSTRAINT "uq_employee_duty_charters_employee_name"
          UNIQUE ("employeeId", "name")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_duty_charters_enabled_scope"
        ON "employee_duty_charters" ("enabled", "scopeType")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_duty_charters_employee"
        ON "employee_duty_charters" ("employeeId")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_duty_runs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "charterId" uuid NOT NULL,
        "status" varchar(20) NOT NULL DEFAULT 'running',
        "triggerSource" varchar(8) NOT NULL,
        "dedupeKey" varchar(255) NOT NULL,
        "matchedCount" integer NOT NULL DEFAULT 0,
        "summary" text NULL,
        "unitUsage" integer NOT NULL DEFAULT 0,
        "error" text NULL,
        "startedAt" timestamptz NOT NULL DEFAULT now(),
        "finishedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_duty_runs_status"
          CHECK ("status" IN ('running','succeeded','skipped_cooldown','skipped_budget','failed')),
        CONSTRAINT "chk_employee_duty_runs_source"
          CHECK ("triggerSource" IN ('cron','manual'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_duty_runs_dedupe_key"
        ON "employee_duty_runs" ("dedupeKey")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_duty_runs_charter"
        ON "employee_duty_runs" ("charterId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_duty_runs_status"
        ON "employee_duty_runs" ("status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_duty_runs_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_duty_runs_charter"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_duty_runs_dedupe_key"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_duty_runs"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_duty_charters_employee"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_duty_charters_enabled_scope"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_duty_charters"`);
  }
}
