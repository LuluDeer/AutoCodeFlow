import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W38-3（r73 P0-1 中台半边）：给 `task_executions` 加**「已领取」回执**两列。
 *
 * ## 为什么需要落库（而不是只在 Redis 里记 FLAG）
 * stale sweep 是**数据库扫描**：它按 `status=RUNNING` + 年龄捞候选，若回执只在
 * Redis，则 sweep 每捞一行都要再问一次 Redis（N 次往返，且 Redis 不可用时判据
 * 退化成「没 ack 过」）。落库后回执与执行行同一次 SELECT 取回，判据零额外 I/O。
 *
 * ## 为什么是两列（`claimedAt` + `claimedAttemptSeq`）而不是一列时间戳
 * `task.processor` 的 claim 会把 `attemptSeq` 自增（迁移 1790000000092），而
 * claim 写路径不在本切片写域。若只存 `claimedAt`，重投后的新回合仍会被判成
 * 「已 ack」；带上 `claimedAttemptSeq` 后，sweep 用
 * `claimedAttemptSeq === attemptSeq` 自校验——世代一变，旧回执自动失效，
 * **无需改 claim 的写路径**。
 *
 * ## 列类型与默认值
 * 两列都可空且无默认值：`NULL` = 从未收到回执（这是真实存在的第三种状态，
 * 不能塌成「0 时刻」。`claimedAt` 用 timestamptz 与 `execution_finalizations`
 * 的租约列同口径，避免时区歧义）。
 *
 * 幂等：`IF NOT EXISTS` / `IF EXISTS`，重复执行与回退重放均无副作用。
 */
export class AddTaskExecutionsClaimAck1790000000367 implements MigrationInterface {
  name = "AddTaskExecutionsClaimAck1790000000367";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "task_executions"
        ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS "claimedAttemptSeq" INTEGER NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 逐条 DROP：check-migration-symmetry 按「一条语句一个对象」配平，
    // 把两列写在同一条 ALTER 里会被判成 claimedAt [missing-drop]。
    await queryRunner.query(
      `ALTER TABLE "task_executions" DROP COLUMN IF EXISTS "claimedAttemptSeq"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_executions" DROP COLUMN IF EXISTS "claimedAt"`,
    );
  }
}
