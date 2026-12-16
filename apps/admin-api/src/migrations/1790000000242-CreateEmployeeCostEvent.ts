import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 预算自动化 · 成本事件账本（`docs/PLAN-CLAIMS.md` 迁移时间戳分配表 242 预留项）。
 *
 * `employee_cost_event` 是 reserve/settle 的只追加事实日志：`scope` 仅允许
 * work_item/run，`scope_id` 是对应层级对象 id，`work_item_id` 冗余存工作项 id
 * （供按工作项查询，不建外键以免删分配/工作项时拖垮审计事实）。
 * `amount_ru` 必须 >0，固定 numeric(18,4) 与预算分配同一口径。
 *
 * up/down 全部 IF [NOT] EXISTS，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateEmployeeCostEvent1790000000242 implements MigrationInterface {
  name = "CreateEmployeeCostEvent1790000000242";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_cost_event" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scope" varchar(16) NOT NULL,
        "scope_id" uuid NOT NULL,
        "work_item_id" uuid NULL,
        "amount_ru" numeric(18,4) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_cost_event_scope" CHECK ("scope" IN ('work_item','run')),
        CONSTRAINT "chk_employee_cost_event_amount" CHECK ("amount_ru" > 0)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_cost_event_scope"
        ON "employee_cost_event" ("scope", "scope_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_cost_event_work_item"
        ON "employee_cost_event" ("work_item_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_cost_event_work_item"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_cost_event_scope"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_cost_event"`);
  }
}
