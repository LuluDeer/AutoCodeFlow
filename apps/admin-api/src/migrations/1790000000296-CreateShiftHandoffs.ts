import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W6-2：班次交接单表（`shift_handoffs`，时间戳 296 见 `docs/PLAN-CLAIMS.md` 迁移
 * 时间戳分配表）。
 *
 * 一行 = 一次班次 / 值班结束时的交接单：
 *  - `fromUserId` / `toUserId` 是用户标识字符串（本表 varchar(64) 口径：交班人
 *    必填，接班人可空、发布前必须补上）；读 / 改 / 删按它做归属隔离；
 *  - `status` 值域 draft | published | acknowledged | cancelled（CHECK 约束，代码
 *    白名单同口径）；`publishedAt` / `acknowledgedAt` 记录状态迁移时刻；
 *  - `context` 是自动采集的快照（未结任务 / 待审批 / 活跃会话 / 当前值班人），
 *    JSONB；采集失败的分区记进快照的 `degraded`，不阻断建单。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 索引与实体 @Index 逐字对应（`scripts/check-index-drift.mjs` 比对名称 / 表 /
 * 列序 / 唯一性）：团队按交接时刻翻页、接班人按状态看待接收单。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引、再拆
 * CHECK 约束、最后拆表。
 */
export class CreateShiftHandoffs1790000000296 implements MigrationInterface {
  name = "CreateShiftHandoffs1790000000296";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "shift_handoffs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "teamKey" varchar(64) NULL,
        "shiftLabel" varchar(64) NOT NULL,
        "fromUserId" varchar(64) NOT NULL,
        "toUserId" varchar(64) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'draft',
        "summary" text NOT NULL DEFAULT '',
        "context" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "handoffAt" timestamptz NOT NULL DEFAULT now(),
        "publishedAt" timestamptz NULL,
        "acknowledgedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_shift_handoffs_status"
          CHECK ("status" IN ('draft', 'published', 'acknowledged', 'cancelled'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_shift_handoffs_team_handoffAt"
        ON "shift_handoffs" ("teamKey", "handoffAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_shift_handoffs_to_status"
        ON "shift_handoffs" ("toUserId", "status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_shift_handoffs_to_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_shift_handoffs_team_handoffAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE IF EXISTS "shift_handoffs" DROP CONSTRAINT IF EXISTS "chk_shift_handoffs_status"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "shift_handoffs"`);
  }
}
