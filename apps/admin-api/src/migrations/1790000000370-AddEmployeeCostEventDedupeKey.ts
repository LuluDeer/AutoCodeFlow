import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W38-4（r74 P1-2）：预算 settle 追加的系统成本事件需要幂等身份。
 *
 * `employee_cost_event."dedupe_key"` 可空：既有「人调工作项 API」写入的行
 * 不带这个键（保持原样，不补、不编造）；预算 settle 自开事务追加的行带
 * 「分配行 + 结算前态 + 金额」构成的确定性键，重放同一笔时由
 * `ON CONFLICT ("dedupe_key") DO NOTHING` 吸收。
 *
 * 部分唯一索引只约束非空键（NULL 可多行）；可空列 + 索引，存量行零回填。
 * up/down 全部 IF [NOT] EXISTS，可重复执行。
 */
export class AddEmployeeCostEventDedupeKey1790000000370 implements MigrationInterface {
  name = "AddEmployeeCostEventDedupeKey1790000000370";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_cost_event"
         ADD COLUMN IF NOT EXISTS "dedupe_key" varchar(255) NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_cost_event_dedupe_key"
         ON "employee_cost_event" ("dedupe_key")
         WHERE "dedupe_key" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_cost_event_dedupe_key"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_cost_event"
         DROP COLUMN IF EXISTS "dedupe_key"`,
    );
  }
}
