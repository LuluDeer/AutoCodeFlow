import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W4-3：SOP / 任务模板参数化表单预设 + 团队共享运行预设表。
 *
 * ## 表分工
 * - `run_presets`：一条预设绑定一个目标（SOP 或任务模板），保存参数模式
 *   （`paramsSchema` JSONB）与已填默认值（`values` JSONB）；private 仅属主，
 *   team 团队共享（可读可跑，改删仍仅属主 / 管理员）。
 *
 * ## 安全
 * 预设不落任何明文密钥；`values` 只存表单参数，敏感凭据由既有凭据域受控代取。
 *
 * ## 零回填
 * 新表，无存量行。up 全部 `IF NOT EXISTS`，可重复执行；down 逆序拆索引再拆表。
 */
export class CreateRunPresets1790000000284 implements MigrationInterface {
  name = "CreateRunPresets1790000000284";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "run_presets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(128) NOT NULL,
        "description" varchar(500) NULL,
        "targetKind" varchar(20) NOT NULL,
        "targetId" uuid NOT NULL,
        "paramsSchema" jsonb NOT NULL DEFAULT '[]',
        "values" jsonb NOT NULL DEFAULT '{}',
        "visibility" varchar(16) NOT NULL DEFAULT 'private',
        "ownerUserId" integer NOT NULL,
        "createdBy" varchar(128) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_run_presets_visibility_target"
        ON "run_presets" ("visibility", "targetKind")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_run_presets_ownerUser"
        ON "run_presets" ("ownerUserId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_run_presets_ownerUser"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_run_presets_visibility_target"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "run_presets"`);
  }
}
