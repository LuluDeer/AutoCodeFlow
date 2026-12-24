import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W5-2 · 记忆写入审阅门：`status` 值域新增 `pending_review`。
 *
 * 只扩展 `chk_memory_status` CHECK 约束，不新增列 / 索引：
 * - up：DROP 旧 `chk_memory_status`，ADD 含 `active / superseded / archived /
 *   pending_review` 四态的新 CHECK；
 * - down：先把 `pending_review` 行回退为 `active`（保证有待审行时 revert 也能
 *   通过三态 CHECK），再 DROP 新约束、重建只含三态的旧 CHECK。
 *
 * 字面量 SQL，不用循环拼 DDL；列名 / 状态值与实体 `MemoryGovernanceStatus` 一致。
 */
export class AddMemoryPendingReviewStatus1790000000291 implements MigrationInterface {
  name = "AddMemoryPendingReviewStatus1790000000291";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "memory" DROP CONSTRAINT IF EXISTS "chk_memory_status"`,
    );
    await queryRunner.query(`
      ALTER TABLE "memory"
        ADD CONSTRAINT "chk_memory_status" CHECK (
          "status" IN ('active', 'superseded', 'archived', 'pending_review')
        )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "memory" SET "status" = 'active' WHERE "status" = 'pending_review'`,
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
  }
}
