import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W7-5：换班申请表（`shift_swaps`，时间戳 308 见
 * `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 一行 = 一条换班申请：员工发起 → 同事确认 → 管理员批准 → 落值班覆盖。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 值域：`status` 仅 `pending_peer | pending_admin | approved | rejected | cancelled`
 * （CHECK 约束，代码白名单同口径）；`endsAt > startsAt` 由 CHECK 兜底。
 *
 * 索引：
 *  - `idx_shift_swaps_requester_created`：申请人列表（按时间倒序）；
 *  - `idx_shift_swaps_target_status`：待我确认（目标人 + 状态）；
 *  - `idx_shift_swaps_schedule_start`：按值班表与窗口查询。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateShiftSwaps1790000000308 implements MigrationInterface {
  name = "CreateShiftSwaps1790000000308";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "shift_swaps" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scheduleId" uuid NOT NULL,
        "requesterUserId" int NOT NULL,
        "targetUserId" int NOT NULL,
        "startsAt" timestamptz NOT NULL,
        "endsAt" timestamptz NOT NULL,
        "reason" varchar(500) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending_peer',
        "peerRespondedAt" timestamptz NULL,
        "adminDecidedByUserId" int NULL,
        "adminDecidedAt" timestamptz NULL,
        "adminNote" varchar(500) NULL,
        "overrideId" uuid NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_shift_swaps_status"
          CHECK ("status" IN ('pending_peer', 'pending_admin', 'approved', 'rejected', 'cancelled')),
        CONSTRAINT "chk_shift_swaps_window"
          CHECK ("endsAt" > "startsAt")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_shift_swaps_requester_created"
        ON "shift_swaps" ("requesterUserId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_shift_swaps_target_status"
        ON "shift_swaps" ("targetUserId", "status")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_shift_swaps_schedule_start"
        ON "shift_swaps" ("scheduleId", "startsAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_shift_swaps_schedule_start"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_shift_swaps_target_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_shift_swaps_requester_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "shift_swaps"`);
  }
}
