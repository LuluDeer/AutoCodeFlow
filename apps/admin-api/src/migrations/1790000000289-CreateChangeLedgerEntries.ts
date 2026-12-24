import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W4-9：资产变更 diff 时间线与白名单安全回滚账本表（`change_ledger_entries`，
 * 时间戳 289 见 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 一行 = 一次「可回滚资产」（知识库文章 `kb_article` / 系统配置 `system_config`）
 * 的写入事件：
 *  - `beforeSnapshot` / `afterSnapshot` 脱敏前后快照（jsonb，敏感字段值记 `'***'`）；
 *  - `diffFields` 字段级差异数组（字段名 / 变更前 / 变更后 / 变更类型）；
 *  - 回滚事件另写一条 `action='rollback'` 的新行，`rollbackOfId` 指回被回滚的原条目。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）；
 * 快照 / diff 不落明文凭据、密钥、私钥或 Bearer 形态值。
 *
 * 并发兜底：部分唯一索引 `uq_change_ledger_rollback_of` 从数据库层硬性保证
 * 一条原变更最多被回滚一次（`rollbackOfId` 非空唯一）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 * 存量零回填——本表只记录迁移上线后的新变更。
 */
export class CreateChangeLedgerEntries1790000000289 implements MigrationInterface {
  name = "CreateChangeLedgerEntries1790000000289";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "change_ledger_entries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "assetType" varchar(32) NOT NULL,
        "assetId" varchar(128) NOT NULL,
        "assetVersion" integer NOT NULL DEFAULT 1,
        "action" varchar(16) NOT NULL,
        "beforeSnapshot" jsonb NULL,
        "afterSnapshot" jsonb NULL,
        "diffFields" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "actorId" integer NULL,
        "reason" text NULL,
        "rollbackOfId" uuid NULL,
        "rolledBackAt" timestamptz NULL,
        "rolledBackById" uuid NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_change_ledger_entries_asset_type"
          CHECK ("assetType" IN ('kb_article', 'system_config')),
        CONSTRAINT "chk_change_ledger_entries_action"
          CHECK ("action" IN ('create', 'update', 'rollback'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_change_ledger_entries_asset"
        ON "change_ledger_entries" ("assetType", "assetId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_change_ledger_entries_rolled_back_at"
        ON "change_ledger_entries" ("rolledBackAt")
    `);
    // 部分唯一索引：一条原变更至多被回滚一次（并发第二个回滚条目撞唯一约束失败）。
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_change_ledger_rollback_of"
        ON "change_ledger_entries" ("rollbackOfId")
        WHERE "rollbackOfId" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_change_ledger_rollback_of"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_change_ledger_entries_rolled_back_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_change_ledger_entries_asset"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "change_ledger_entries"`);
  }
}
