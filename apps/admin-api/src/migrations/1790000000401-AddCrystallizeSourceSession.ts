import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W46-5（MA-F1）：任意数字员工对话一键蒸馏资产血缘与 SOP 参数 Schema 扩展。
 *
 * 已核实既有物理表与列风格：
 *  - `"sops"`（迁移 1790000000041，既有列为 camelCase）
 *  - `"personal_automations"`（迁移 1790000000313 / 1790000000381，既有列为 camelCase）
 *
 * 本迁移为两张表新增可空血缘列与参数模式列（无存量回填、无跨模块外键耦合）：
 *  1. `"sops"."source_session_id" uuid NULL`：记录 SOP 草稿源自哪次 Agent 会话；
 *  2. `"sops"."params_schema" jsonb NULL DEFAULT '[]'::jsonb`：记录蒸馏出的结构化参数定义数组；
 *  3. `"personal_automations"."source_session_id" uuid NULL`：记录个人自动化规则源自哪次 Agent 会话；
 *  4. 为两表的 `"source_session_id"` 建立部分索引（`WHERE "source_session_id" IS NOT NULL`），
 *     便于按源会话反查已沉淀资产且不影响存量 NULL 行。
 *
 * 幂等：up / down 全量使用 `IF [NOT] EXISTS`，可安全重复执行与逆序回滚。
 */
export class AddCrystallizeSourceSession1790000000401 implements MigrationInterface {
  name = "AddCrystallizeSourceSession1790000000401";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "sops"
        ADD COLUMN IF NOT EXISTS "source_session_id" uuid NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "sops"
        ADD COLUMN IF NOT EXISTS "params_schema" jsonb NULL DEFAULT '[]'::jsonb
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sops_source_session_id"
        ON "sops" ("source_session_id")
        WHERE "source_session_id" IS NOT NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "personal_automations"
        ADD COLUMN IF NOT EXISTS "source_session_id" uuid NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_personal_automations_source_session_id"
        ON "personal_automations" ("source_session_id")
        WHERE "source_session_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_personal_automations_source_session_id"
    `);
    await queryRunner.query(`
      ALTER TABLE "personal_automations"
        DROP COLUMN IF EXISTS "source_session_id"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_sops_source_session_id"
    `);
    await queryRunner.query(`
      ALTER TABLE "sops"
        DROP COLUMN IF EXISTS "params_schema"
    `);
    await queryRunner.query(`
      ALTER TABLE "sops"
        DROP COLUMN IF EXISTS "source_session_id"
    `);
  }
}
