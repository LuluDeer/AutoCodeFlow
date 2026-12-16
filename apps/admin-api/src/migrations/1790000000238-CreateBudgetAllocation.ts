import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * P3-C · 预算分配账本（`docs/plan/employee-budget-allocation-p3c-tasks.md` §1）。
 *
 * `budget_allocation` 是四层预算分配树（employee → clone → work_item → run）
 * 的单一事实源：`amount_ru` 是额度，`reserved` / `settled` 是累计数。
 * 同 `(scope, scope_id, period)` 的唯一性由服务层同事务 advisory lock + SELECT
 * 预检保证（本切片不引入 btree_gist 扩展）；DB 只兜底 5 条 CHECK 与 3 条索引。
 *
 * up/down 全部 IF [NOT] EXISTS，可重复执行；down 逆序拆索引再拆表。
 */
export class CreateBudgetAllocation1790000000238 implements MigrationInterface {
  name = "CreateBudgetAllocation1790000000238";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "budget_allocation" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scope" varchar(16) NOT NULL,
        "scope_id" uuid NOT NULL,
        "parent_id" uuid NULL REFERENCES "budget_allocation"("id") ON DELETE SET NULL,
        "period" tstzrange NOT NULL,
        "amount_ru" numeric(18,4) NOT NULL DEFAULT 0,
        "reserved" numeric(18,4) NOT NULL DEFAULT 0,
        "settled" numeric(18,4) NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_budget_scope" CHECK ("scope" IN ('employee','clone','work_item','run')),
        CONSTRAINT "chk_budget_amount" CHECK ("amount_ru" >= 0),
        CONSTRAINT "chk_budget_reserved" CHECK ("reserved" >= 0),
        CONSTRAINT "chk_budget_settled" CHECK ("settled" >= 0),
        CONSTRAINT "chk_budget_not_over" CHECK ("reserved" + "settled" <= "amount_ru")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_budget_scope" ON "budget_allocation" ("scope", "scope_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_budget_parent" ON "budget_allocation" ("parent_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_budget_period" ON "budget_allocation" USING GIST ("period")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 只在 current_schema 内拆除：测试会用 `search_path=<临时 schema>,public` 隔离，
    // 表已删掉后无条件的 `DROP TABLE "budget_allocation"` 会沿 search_path 解析到
    // public 的同名表（连带其它 schema 的 FK 依赖一起报错），不是幂等 down。
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass(format('%I.%I', current_schema(), 'budget_allocation')) IS NOT NULL THEN
          DROP INDEX IF EXISTS "idx_budget_period";
          DROP INDEX IF EXISTS "idx_budget_parent";
          DROP INDEX IF EXISTS "idx_budget_scope";
          DROP TABLE IF EXISTS "budget_allocation";
        END IF;
      END $$
    `);
  }
}
