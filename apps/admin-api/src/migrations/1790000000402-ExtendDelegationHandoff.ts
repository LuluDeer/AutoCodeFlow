import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W46-6（MA-F3）跨员工委派交付物交接契约 & 委派链一键固化为编排图：
 * 为 `employee_delegations` 增量追加可空列：
 *  - `deliverable_ids`：交接附带的交付物 id 列表（jsonb 数组，默认 `'[]'`）；
 *  - `structured_context`：交接结构化 JSON 上下文（jsonb 对象，默认 `'{}'`）；
 *  - `source_session_id`：发起本次委派的源会话 uuid（可空）；
 *  - `saved_graph_id`：委派链固化生成的 `orchestration_graph.id`（可空，防重复固化并便于跳转）。
 *
 * up / down 均采用 IF [NOT] EXISTS 与 pg_constraint 判定，完全幂等且逆序对称。
 */
export class ExtendDelegationHandoff1790000000402 implements MigrationInterface {
  name = "ExtendDelegationHandoff1790000000402";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_delegations"
        ADD COLUMN IF NOT EXISTS "deliverable_ids" jsonb NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS "structured_context" jsonb NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS "source_session_id" uuid NULL,
        ADD COLUMN IF NOT EXISTS "saved_graph_id" uuid NULL
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_employee_delegations_deliverable_ids'
            AND conrelid = 'employee_delegations'::regclass
        ) THEN
          ALTER TABLE "employee_delegations"
            ADD CONSTRAINT "chk_employee_delegations_deliverable_ids"
            CHECK (
              "deliverable_ids" IS NULL
              OR jsonb_typeof("deliverable_ids") = 'array'
            );
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_employee_delegations_structured_context'
            AND conrelid = 'employee_delegations'::regclass
        ) THEN
          ALTER TABLE "employee_delegations"
            ADD CONSTRAINT "chk_employee_delegations_structured_context"
            CHECK (
              "structured_context" IS NULL
              OR jsonb_typeof("structured_context") = 'object'
            );
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_delegations_saved_graph_id"
        ON "employee_delegations" ("saved_graph_id")
        WHERE "saved_graph_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delegations_saved_graph_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP CONSTRAINT IF EXISTS "chk_employee_delegations_structured_context"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP CONSTRAINT IF EXISTS "chk_employee_delegations_deliverable_ids"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "saved_graph_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "source_session_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "structured_context"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "deliverable_ids"`,
    );
  }
}
