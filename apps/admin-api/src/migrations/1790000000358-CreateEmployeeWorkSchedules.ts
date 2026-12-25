import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 21（w21-work-schedule）：数字员工工作时段窗 `employee_work_schedules`。
 *
 * 一行 = 一位员工的工作时段窗（employeeId 唯一，命名唯一索引
 * `uq_employee_work_schedules_employeeId`）。小时按 timezone 的本地墙钟解释：
 * [startHour, endHour) 开始含结束不含，endHour 允许 24（24:00），
 * startHour >= endHour 为跨零点夜班。workDays 为 0=周日…6=周六 的 int[]。
 *
 * 列名与实体 `@Index` 名逐字一致（check-index-drift 静态比对）。
 * up/down 全部 IF [NOT] EXISTS，迁移幂等；down 先拆索引再拆表。
 */
export class CreateEmployeeWorkSchedules1790000000358 implements MigrationInterface {
  name = "CreateEmployeeWorkSchedules1790000000358";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_work_schedules" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "employeeId" uuid NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "startHour" integer NOT NULL,
        "endHour" integer NOT NULL,
        "timezone" varchar(64) NOT NULL DEFAULT 'Asia/Shanghai',
        "workDays" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_employee_work_schedules" PRIMARY KEY ("id"),
        CONSTRAINT "chk_employee_work_schedules_start_hour"
          CHECK ("startHour" >= 0 AND "startHour" <= 23),
        CONSTRAINT "chk_employee_work_schedules_end_hour"
          CHECK ("endHour" >= 1 AND "endHour" <= 24),
        CONSTRAINT "chk_employee_work_schedules_work_days"
          CHECK (jsonb_typeof("workDays") = 'array'),
        CONSTRAINT "fk_employee_work_schedules_employee"
          FOREIGN KEY ("employeeId") REFERENCES "employee"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_work_schedules_employeeId"
        ON "employee_work_schedules" ("employeeId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_work_schedules_employeeId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_work_schedules"`);
  }
}
