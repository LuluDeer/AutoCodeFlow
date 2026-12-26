import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W41-E（r77 E-1）：为 `audit_logs` 增加防篡改哈希链列 `prevHash` / `rowHash`。
 *
 * - 均允许 NULL：存量历史行保持 `rowHash = NULL`，绝不回填（表上挂有 SEC-10
 *   BEFORE UPDATE OR DELETE 触发器，且历史行本就无链式证据，回填只会伪造起链点）；
 * - 新写入行从最近一条非空 `rowHash` 接续计算 SHA-256（64 位小写 hex）；
 * - 部分索引 `idx_audit_logs_row_hash` 仅索引非空 `rowHash`，与实体 `@Index`
 *   声明逐字一致（`scripts/check-index-drift.mjs` 静态核对）；
 * - `up` / `down` 均幂等（`IF [NOT] EXISTS`），`down` 对称删除索引与列。
 */
export class AddAuditLogHashChain1790000000379 implements MigrationInterface {
  name = "AddAuditLogHashChain1790000000379";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "prevHash" varchar(64) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "rowHash" varchar(64) NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_audit_logs_row_hash"
         ON "audit_logs" ("rowHash")
         WHERE "rowHash" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_audit_logs_row_hash"`);
    await queryRunner.query(
      `ALTER TABLE "audit_logs" DROP COLUMN IF EXISTS "rowHash"`,
    );
    await queryRunner.query(
      `ALTER TABLE "audit_logs" DROP COLUMN IF EXISTS "prevHash"`,
    );
  }
}
