import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Phase 0 切片 A：`employee` / `employee_version` 两张表。
 *
 * 表结构与任务书 §2.3 逐字一致（字段名 / 类型 / 索引 / 唯一约束）：
 *  - `employee`：数字员工实体；`current_version_id` 指向当前发布版本；
 *  - `employee_version`：版本化人格 / 能力 / 策略；`(employee_id, version)`
 *    唯一；FK `ON DELETE CASCADE`；旧版本发布后置 `deprecated`，不删行。
 *
 * 状态列用 `varchar(16)` 而非 PG enum（与仓内既有风格一致，避免 enum-drift 闸）；
 * 值域封闭在 TS 层（§6.1）。
 *
 * 幂等：CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS；
 * down 先 DROP INDEX 再 DROP TABLE（外键顺序：版本表先于员工表），可重复 revert。
 */
export class AddEmployeeTables1790000000209 implements MigrationInterface {
  name = "AddEmployeeTables1790000000209";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "project_id" uuid NULL,
        "name" varchar(64) NOT NULL,
        "title" varchar(64) NULL,
        "avatar" varchar(256) NULL,
        "current_version_id" uuid NULL,
        "status" varchar(16) NOT NULL DEFAULT 'draft',
        "created_by" varchar(64) NULL,
        "published_by" varchar(64) NULL,
        "published_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_project" ON "employee" ("project_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_status" ON "employee" ("status")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_version" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "version" int NOT NULL,
        "persona_prompt" text NULL,
        "capability_set" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "memory_policy" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "trigger_config" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "approval_policy" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "changelog" text NULL,
        "status" varchar(16) NOT NULL DEFAULT 'draft',
        "created_by" varchar(64) NULL,
        "published_by" varchar(64) NULL,
        "published_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_employee_version" UNIQUE ("employee_id", "version")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_version_employee" ON "employee_version" ("employee_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_version_status" ON "employee_version" ("employee_id", "status")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_version_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_version_employee"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_version"`);

    await queryRunner.query(`DROP INDEX IF EXISTS "idx_employee_status"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_employee_project"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "employee"`);
  }
}
