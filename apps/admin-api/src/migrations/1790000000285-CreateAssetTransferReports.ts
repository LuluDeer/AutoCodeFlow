import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W4-4：转岗 / 离职资产移交盘点与确认报告表（`asset_transfer_reports`，时间戳
 * 285 见 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 一行 = 一次「发起人 → 接收人」之间的业务资产移交：
 *  - 盘点快照 `items`（发起时点的各类资产 id / 数量 / 样例标题，确认时按快照 ids
 *    逐项过户，发起后新创建的资产不被卷入）；
 *  - 确认后逐项实际过户结果 `resultSummary`；
 *  - 状态机：`pending_confirmation`（待接收人确认）→ `confirmed` / `cancelled`。
 *
 * 列口径：
 * - camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）；用户 id 列对齐
 *   `users.id` 自增整型（非 uuid），外键 CASCADE；
 * - `items` / `resultSummary` 只存结构化计数与 id 列表，不存明文凭据 / 密钥 / 私有会话；
 * - 同一 `fromUserId` 同一时刻只允许一张进行中报告：部分唯一索引兜底。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 * 存量零回填——本表只记录迁移上线后的新移交动作。
 */
export class CreateAssetTransferReports1790000000285 implements MigrationInterface {
  name = "CreateAssetTransferReports1790000000285";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "asset_transfer_reports" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "fromUserId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "toUserId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "initiatorId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "status" varchar(32) NOT NULL DEFAULT 'pending_confirmation',
        "reason" text NULL,
        "items" jsonb NOT NULL,
        "resultSummary" jsonb NULL,
        "confirmedBy" integer NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "confirmedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_asset_transfer_reports_status"
          CHECK ("status" IN ('pending_confirmation', 'confirmed', 'cancelled'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_asset_transfer_reports_from_status"
        ON "asset_transfer_reports" ("fromUserId", "status")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_asset_transfer_reports_to_status"
        ON "asset_transfer_reports" ("toUserId", "status")
    `);
    // 部分唯一索引：同一原持有人至多一张待确认进行中单（并发重复发起由库级兜底）。
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_asset_transfer_reports_pending_from"
        ON "asset_transfer_reports" ("fromUserId")
        WHERE "status" = 'pending_confirmation'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_asset_transfer_reports_pending_from"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_asset_transfer_reports_to_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_asset_transfer_reports_from_status"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "asset_transfer_reports"`);
  }
}
