import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W43-A（r76 缺口 X-1 / X-4）：员工人事生命周期——入职/转正时间 + 任免异动时间线。
 *
 * ## 为什么是这张表 + 两列
 *
 * 此前 `employee.status` 只是发布开关语义（draft / published / archived），库里
 * 没有「这人哪天入职、哪天转正、何时调岗、何时离职」的事实源：试用员工与十年
 * 老员工在库里完全等价，人事问题只能靠人脑记。本迁移把人事时间线拆成两层：
 *
 *  - `employee.hired_at` / `employee.regularized_at`：两个最常被查询的单点事实
 *  （入职时刻 / 转正时刻），可空——存量行与尚未走到该节点的员工一律 NULL，
 *  语义等价于「尚未发生」，不做全表回填。
 *  - `employee_appointments`：极薄的任免/异动事件流水，一行 = 一次
 *  `hire`（入职）/ `regularize`（转正）/ `transfer`（调岗）/ `offboard`（离职）
 *  事件；`payload` jsonb 承载当次事件的补充上下文（前后部门、备注等自由键值），
 *  不建第二套列去固化尚未定型的人事字段。
 *
 * ## 值域与外键
 *
 * `kind` 由 CHECK `chk_employee_appointments_kind` 封闭在四种取值内（与部署域
 * 已被占用的「转正 / promoted」文案不混用；人事域中文用词为「入职 / 转正（人事）」）。
 * `employee_id` 与 `employee.id` 同为 uuid；外键 `ON DELETE CASCADE`——员工行
 * 被硬删时其时间线一并清除（本仓员工只做软删归档，不存在硬删路径，CASCADE 只是
 * 与 `employee_work_schedules` 同款的防御性取舍）。
 *
 * ## 幂等与可回滚
 *
 * up 全部 `ADD COLUMN IF NOT EXISTS` / `CREATE TABLE IF NOT EXISTS` /
 * `CREATE INDEX IF NOT EXISTS`（不用 `CONCURRENTLY`：TypeORM 迁移在事务内执行）；
 * down 逆序先拆索引再拆表，最后逆序删两列，逐条 `DROP ... IF EXISTS`，重复
 * 回滚不报错。
 */
export class AddEmployeeAppointmentsAndLifecycle1790000000382 implements MigrationInterface {
  name = "AddEmployeeAppointmentsAndLifecycle1790000000382";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee" ADD COLUMN IF NOT EXISTS "hired_at" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee" ADD COLUMN IF NOT EXISTS "regularized_at" timestamptz NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_appointments" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL,
        "kind" varchar(16) NOT NULL,
        "effective_at" timestamptz NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "operator_id" varchar(64) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_employee_appointments" PRIMARY KEY ("id"),
        CONSTRAINT "chk_employee_appointments_kind"
          CHECK ("kind" IN ('hire','regularize','transfer','offboard')),
        CONSTRAINT "fk_employee_appointments_employee"
          FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_appointments_employee_effective"
        ON "employee_appointments" ("employee_id", "effective_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_appointments_employee_effective"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_appointments"`);
    await queryRunner.query(
      `ALTER TABLE "employee" DROP COLUMN IF EXISTS "regularized_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee" DROP COLUMN IF EXISTS "hired_at"`,
    );
  }
}
