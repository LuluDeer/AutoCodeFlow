import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Phase 2 收尾 · 工作项预算预留接线（`docs/plan/employee-quota-followup-budget-link-v1.md` §2.1）。
 *
 * `work_item.budget_reservation_id` 指向该工作项的 work_item 层 budget_allocation；
 * `ON DELETE SET NULL`（分配被删不拖垮工作项）。只加列，存量零回填。
 * up/down 全部 IF [NOT] EXISTS，可重复执行；down 逆序先拆索引再拆列。
 */
export class AddWorkItemBudgetReservation1790000000240 implements MigrationInterface {
  name = "AddWorkItemBudgetReservation1790000000240";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "work_item"
        ADD COLUMN IF NOT EXISTS "budget_reservation_id" uuid NULL
          REFERENCES "budget_allocation"("id") ON DELETE SET NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_work_item_budget_reservation"
        ON "work_item" ("budget_reservation_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_work_item_budget_reservation"`,
    );
    await queryRunner.query(
      `ALTER TABLE "work_item" DROP COLUMN IF EXISTS "budget_reservation_id"`,
    );
  }
}
