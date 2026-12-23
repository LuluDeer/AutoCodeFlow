import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R40-S2 · 值守运行记录 + 失败自动暂停（熔断）。
 *
 * ## 两张落库对象
 *
 *  1. `employee_trigger` 增三列：连续失败计数 / 最近失败时刻 / 自动暂停原因。
 *     达到阈值（缺省 3，环境变量 `EMPLOYEE_TRIGGER_FAILURE_THRESHOLD` 可配）时
 *     条件写 `enabled=false` + `autoPausedReason`；成功 run 归 0，人工 enable 清零。
 *  2. `employee_trigger_runs`：逐次触发尝试留痕（cron / manual / event），跳过与
 *     失败也落行；`resultRef` 存 execute 返回的真实关联字段（sessionId）。
 *
 * ## 索引口径
 *
 *  · `idx_employee_trigger_runs_trigger_created`：单触发器历史时间序（面板默认读面）；
 *  · `idx_employee_trigger_runs_employee_status`：按员工 + 状态聚合筛选。
 *
 * up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序拆索引、拆表、拆列。
 * 存量零回填：熔断列默认 0 / NULL，运行记录只记迁移上线后的尝试。
 */
export class CreateEmployeeTriggerRuns1790000000259 implements MigrationInterface {
  name = "CreateEmployeeTriggerRuns1790000000259";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_trigger"
        ADD COLUMN IF NOT EXISTS "consecutiveFailures" int NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "lastFailureAt" timestamptz NULL,
        ADD COLUMN IF NOT EXISTS "autoPausedReason" varchar(200) NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_trigger_runs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "triggerId" uuid NOT NULL,
        "employeeId" uuid NOT NULL,
        "triggerSource" varchar(16) NOT NULL,
        "status" varchar(16) NOT NULL,
        "skipReason" varchar(200) NULL,
        "startedAt" timestamptz NOT NULL,
        "endedAt" timestamptz NULL,
        "durationMs" int NULL,
        "resultRef" varchar(128) NULL,
        "errorSummary" varchar(500) NULL,
        "summaryText" text NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_trigger_runs_trigger_created"
        ON "employee_trigger_runs" ("triggerId", "createdAt" DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_trigger_runs_employee_status"
        ON "employee_trigger_runs" ("employeeId", "status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_trigger_runs_employee_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_trigger_runs_trigger_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_trigger_runs"`);
    await queryRunner.query(
      `ALTER TABLE "employee_trigger" DROP COLUMN IF EXISTS "autoPausedReason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_trigger" DROP COLUMN IF EXISTS "lastFailureAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_trigger" DROP COLUMN IF EXISTS "consecutiveFailures"`,
    );
  }
}
