/**
 * Wave 21（w21-work-schedule）· 迁移 358 的静态形状守卫（不连 PG）。
 */
import { CreateEmployeeWorkSchedules1790000000358 } from "../../../../migrations/1790000000358-CreateEmployeeWorkSchedules";

describe("CreateEmployeeWorkSchedules1790000000358", () => {
  it("建 employee_work_schedules 完整列、唯一索引与 CHECK；down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as any;

    const migration = new CreateEmployeeWorkSchedules1790000000358();
    expect(migration.name).toBe("CreateEmployeeWorkSchedules1790000000358");

    await migration.up(queryRunner);
    const upSql = queries.join("\n");

    expect(upSql).toContain(
      'CREATE TABLE IF NOT EXISTS "employee_work_schedules"',
    );
    for (const column of [
      '"id" uuid NOT NULL DEFAULT gen_random_uuid()',
      '"employeeId" uuid NOT NULL',
      '"enabled" boolean NOT NULL DEFAULT true',
      '"startHour" integer NOT NULL',
      '"endHour" integer NOT NULL',
      "\"timezone\" varchar(64) NOT NULL DEFAULT 'Asia/Shanghai'",
      "\"workDays\" jsonb NOT NULL DEFAULT '[]'::jsonb",
      '"createdAt" timestamptz NOT NULL DEFAULT now()',
      '"updatedAt" timestamptz NOT NULL DEFAULT now()',
    ]) {
      expect(upSql).toContain(column);
    }
    expect(upSql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_work_schedules_employeeId"',
    );
    expect(upSql).toContain('ON "employee_work_schedules" ("employeeId")');
    expect(upSql).toContain('"chk_employee_work_schedules_start_hour"');
    expect(upSql).toContain('"chk_employee_work_schedules_end_hour"');
    expect(upSql).toContain('CHECK ("startHour" >= 0 AND "startHour" <= 23)');
    expect(upSql).toContain('CHECK ("endHour" >= 1 AND "endHour" <= 24)');

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'DROP INDEX IF EXISTS "uq_employee_work_schedules_employeeId"',
    );
    expect(downSql).toContain('DROP TABLE IF EXISTS "employee_work_schedules"');
  });
});
