import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * outbox 索引覆盖审计（owner-outbox-index）：补 `event_outbox_dead_letters`
 * 上 `deadLetteredAt` 的单列索引。
 *
 * ## 缺陷（查询-索引核对确认）
 *
 * 每日 retention（OutboxDispatcher.cleanupExpiredDeadLetters）的取 victim 查询：
 *
 *     SELECT "id", "outboxId" FROM "event_outbox_dead_letters"
 *     WHERE "deadLetteredAt" < :cutoff
 *     ORDER BY "id" ASC
 *     LIMIT 5000
 *
 * 而建表迁移 1790000000013 只建了两个索引：
 *   - "uq_event_outbox_dead_letters_outboxId" UNIQUE ("outboxId")
 *   - "idx_event_outbox_dead_letters_createdAt" ("createdAt")
 *
 * 两条都不是以 `deadLetteredAt` 为前导列——`createdAt` 虽与 `deadLetteredAt`
 * 取值接近（两者都默认 now()），但 PG 无法用 createdAt 的索引满足
 * `deadLetteredAt < cutoff`。该清理每天跑一次、只取 5000 行，却必须顺序扫完整张
 * 死信表（90d 保留期内 payload 是完整 jsonb，表体积可观）；清理成本与历史
 * 死信总量成正比，而不是与「本批要删的行数」成正比。
 *
 * ## 为什么是普通单列索引（不是 partial / 复合）
 *
 * 谓词只有 `deadLetteredAt < cutoff`（范围条件，无等值前缀），ORDER BY id 与
 * LIMIT 由 PG 在索引结果上做有界排序即可；没有额外的等值列可作为复合索引的
 * 前导列。死信表所有行都满足「终态」语义，再窄化 partial 反而可能漏掉
 * 人为回填的行。单列 btree 与谓词一一对应，保守且足够。
 *
 * ## 并发、幂等与超时（与 1790000000076 / 0201 / 0204 同纪律）
 *
 * - `CREATE INDEX CONCURRENTLY` 避免建索引期间阻塞死信写入（终败落库是热路径）；
 *   PG 硬约束「CONCURRENTLY 不能在事务块内执行」⇒ 类级 `transaction = false`。
 * - 连接池 `statement_timeout=30s` 对 CONCURRENTLY 这条单语句同样生效：超时取消
 *   会留下 `indisvalid=false` 的同名索引，重跑 `IF NOT EXISTS` 命中它直接跳过 ⇒
 *   索引永远建不起来。故会话级 `SET statement_timeout = 0` + `finally RESET`。
 *
 * ## expand-only、零回填
 *
 * 纯 CREATE INDEX，不改列、不写数据、不建约束；读路径透明加速，写路径由 PG
 * 自动维护该 btree（死信落库频率低，写放大可忽略）。down 用 CONCURRENTLY DROP
 * 与 up 对称，可重复 revert。
 */
export class AddEventOutboxDeadLetterDeadLetteredAtIndex1790000000208 implements MigrationInterface {
  name = "AddEventOutboxDeadLetterDeadLetteredAtIndex1790000000208";

  /** CONCURRENTLY 不能在事务内执行——本迁移不走外层事务（见类注释） */
  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(`
        CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_event_outbox_dead_letters_deadLetteredAt"
        ON "event_outbox_dead_letters" ("deadLetteredAt")
      `);
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(`
        DROP INDEX CONCURRENTLY IF EXISTS "idx_event_outbox_dead_letters_deadLetteredAt"
      `);
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }
}
