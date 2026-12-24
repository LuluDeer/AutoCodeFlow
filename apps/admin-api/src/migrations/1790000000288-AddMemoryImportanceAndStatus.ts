import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W4-8 · 记忆治理：重要性评分 / 治理状态 / 合并来源列。
 *
 * 只改 `memory` 表：
 * - `importance`：`double precision` NOT NULL DEFAULT 0.5（取值 0..1），
 *   治理打分与召回同分决胜用；
 * - `status`：`varchar(16)` NOT NULL DEFAULT 'active'，值域
 *   `active` / `superseded` / `archived`（用 varchar + CHECK，不用 PG enum，
 *   防 enum-drift）；
 * - `supersededById`：`uuid` NULL，指向合并后保留的记忆 id；不加外键，
 *   避免自引用迁移 / 清理顺序坑，仅以索引支撑反查。
 *
 * 列名驼峰加引号（与 1790000000280 / 1790000000283 同款）；新列零回填，
 * 既有行由默认值收口为 `importance=0.5`、`status='active'`，既有读面零破坏。
 *
 * 索引：
 * - `idx_memory_status_importance`：状态 + 重要性复合索引（治理列表 / 低重要性
 *   扫描走 btree）；
 * - `idx_memory_superseded_by`：被合并来源反查索引。
 * 实体 `@Index` 与本文件 DDL 逐名逐列一致（见 memory.entity.ts）。
 *
 * down() 全部为独立字面量 DROP 语句（不用循环数组拼 DROP COLUMN，对称守卫
 * 只解析字面量列名）；先拆索引，再拆 CHECK，最后逐列拆除，逆序回滚。
 */
export class AddMemoryImportanceAndStatus1790000000288 implements MigrationInterface {
  name = "AddMemoryImportanceAndStatus1790000000288";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "importance" double precision NOT NULL DEFAULT 0.5`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "status" varchar(16) NOT NULL DEFAULT 'active'`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "supersededById" uuid NULL`,
    );

    await queryRunner.query(
      `ALTER TABLE "memory" DROP CONSTRAINT IF EXISTS "chk_memory_status"`,
    );
    await queryRunner.query(`
      ALTER TABLE "memory"
        ADD CONSTRAINT "chk_memory_status" CHECK (
          "status" IN ('active', 'superseded', 'archived')
        )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_memory_status_importance"
        ON "memory" ("status", "importance")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_memory_superseded_by"
        ON "memory" ("supersededById")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_memory_superseded_by"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_memory_status_importance"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP CONSTRAINT IF EXISTS "chk_memory_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "supersededById"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "importance"`,
    );
  }
}
