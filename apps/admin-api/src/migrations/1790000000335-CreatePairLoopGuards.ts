import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 17（W17-3）：A2A / 个人自动化回环防护账本 `pair_loop_guards`（迁移时间戳 335）。
 *
 * 一行 = 一个规范化 pair 的窗口计数与冷却状态：
 *  - `pairKey`：sender/receiver 规范化后按字典序排序的稳定键（含 scope），最长 256；
 *  - `scope` ∈ `a2a | automation`；
 *  - `windowCount` / `windowStartedAt` 为固定窗口计数与窗口起点；
 *  - `cooldownUntil` 非空且 > now 时直接拒绝；窗口过期（或冷却到期）由下一次
 *    `checkAndHit` 的单条 SQL 重置为 1。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）；
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class CreatePairLoopGuards1790000000335 implements MigrationInterface {
  name = "CreatePairLoopGuards1790000000335";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pair_loop_guards" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "pairKey" varchar(256) NOT NULL,
        "scope" varchar(32) NOT NULL,
        "windowCount" int NOT NULL DEFAULT 0,
        "windowStartedAt" timestamptz NOT NULL DEFAULT now(),
        "cooldownUntil" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_pair_loop_guards_pair_scope" UNIQUE ("pairKey", "scope"),
        CONSTRAINT "chk_pair_loop_guards_scope"
          CHECK ("scope" IN ('a2a', 'automation')),
        CONSTRAINT "chk_pair_loop_guards_window_count"
          CHECK ("windowCount" >= 0)
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "pair_loop_guards"`);
  }
}
