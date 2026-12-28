import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R71（Wave 34）：员工委派链——`employee_delegations` 增加 root / depth / parent 三列。
 *
 * ## 三列各自的作用
 *
 *  - `root_id`：链根委派单 id。**链内回环判重的范围键**——「同一条链里同一
 *    `(from,to)` 只允许出现一次」若没有它就只能全表比对，跨链的合法重复会被
 *    误杀。链根行的 `root_id` 等于自身 `id`。
 *  - `depth`：含链根的层级，从 1 起。业务上限 3（`MAX_DELEGATION_DEPTH`），
 *    DB CHECK 放宽到 **1..8** —— CHECK 是外层栅栏，留出把业务上限提到 8 的余量，
 *    那时不必再改 DDL；真正的判据在 `delegation-chain.util.ts`。
 *  - `parent_delegation_id`：链上直接前驱，链根为 NULL。自引用外键，
 *    `ON DELETE RESTRICT`（与 `from_employee_id` / `to_employee_id` /
 *    `work_item_id` 同口径）：链是被审计的历史，宁可删不掉也不能静默留下
 *    指向不存在父行的悬空指针。
 *
 * ## 回填
 *
 * 存量行在补链之前没有父子概念，全部视为链根：`root_id = id`、`depth` 用列默认值
 * 1。回填用 `WHERE root_id IS NULL` 而不是无条件 `SET`，重跑时不会覆盖已被
 * 新代码写过的真实链根。
 *
 * ## 索引
 *
 * `(root_id, depth)`：判重查询按 `root_id` 收范围，链深排序/取最深层也都走它。
 *
 * 幂等：列 `ADD COLUMN IF NOT EXISTS`、索引 `CREATE INDEX IF NOT EXISTS`、
 * 两个约束走 `pg_constraint` 判定的 DO 块，可重复执行。
 */
export class AddEmployeeDelegationChain1790000000363 implements MigrationInterface {
  name = "AddEmployeeDelegationChain1790000000363";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" ADD COLUMN IF NOT EXISTS "root_id" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" ADD COLUMN IF NOT EXISTS "depth" int NOT NULL DEFAULT 1`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" ADD COLUMN IF NOT EXISTS "parent_delegation_id" uuid NULL`,
    );

    // 回填：补链之前的所有行都是链根。
    await queryRunner.query(
      `UPDATE "employee_delegations" SET "root_id" = "id" WHERE "root_id" IS NULL`,
    );

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'fk_employee_delegations_parent'
            AND conrelid = 'employee_delegations'::regclass
        ) THEN
          ALTER TABLE "employee_delegations"
            ADD CONSTRAINT "fk_employee_delegations_parent"
            FOREIGN KEY ("parent_delegation_id")
            REFERENCES "employee_delegations"("id") ON DELETE RESTRICT;
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_employee_delegations_depth'
            AND conrelid = 'employee_delegations'::regclass
        ) THEN
          ALTER TABLE "employee_delegations"
            ADD CONSTRAINT "chk_employee_delegations_depth"
            CHECK ("depth" BETWEEN 1 AND 8);
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_delegations_root_depth"
        ON "employee_delegations" ("root_id","depth")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delegations_root_depth"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP CONSTRAINT IF EXISTS "chk_employee_delegations_depth"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP CONSTRAINT IF EXISTS "fk_employee_delegations_parent"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "parent_delegation_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "depth"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "root_id"`,
    );
  }
}
