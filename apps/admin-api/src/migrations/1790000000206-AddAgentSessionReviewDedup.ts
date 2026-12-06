import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * owner-session-dedup-db：`sop_review` 会话的**数据库级**发布复核去重。
 *
 * ## 为什么需要
 *
 * 前轮 `fix-release-multipod` 让 `ReleaseApprovalService` 用
 * `findReviewSessionByKey`（按 createdBy + contextJson 精确匹配）复用既有会话，
 * 但它是「先读再建」：两个 pod 冷启动同刻都读空 ⇒ 各建一个 sop_review 会话 ⇒
 * 两个 sessionId ⇒ 两个 approvalKey（同一发布被拆成两张待批单）。进程内锁只管
 * 单进程。**根治只能靠 DB 唯一约束**：并发 INSERT 由 PG 串行化，输的一路撞
 * 23505，服务侧按 reviewKey 回读既有行（幂等命中）。
 *
 * ## 去重键口径（与 AgentSessionService.computeReviewKey 逐字同形）
 *
 * 只对 `kind = 'sop_review'` 且 context 含 sopId/cardHash/contentHash 三个非空
 * 字符串（bump 可缺省或 patch|minor|major）的行计算：
 *
 *   parts = [createdBy, sopId, cardHash, contentHash, bump ?? ""]
 *   canonical = parts.map(p => `${Buffer.byteLength(p,"utf8")}:${p}`).join("|")
 *   reviewKey = sha256(canonical) 的 64 位小写 hex
 *
 * 长度前缀消除分隔符歧义（`Buffer.byteLength` ⇔ SQL `octet_length`，UTF-8
 * 字节数一致）；bump 缺省与显式 null 都归一化成空串，与 `findReviewSessionByKey`
 * 的 `String(ctx.bump ?? "") === (key.bump ?? "")` 同口径。
 *
 * `reviewKey` 可空 + **partial 唯一索引**（`WHERE "reviewKey" IS NOT NULL`）：
 * 其它 kind、字段不全的 sop_review 行、以及全部存量行（未回填者）都不参与唯一性，
 * 零行为变化。
 *
 * ## 回填策略
 *
 * 既有 sop_review 行若 contextJson 已带四个锚点，按同一公式回填；**同键重复行
 * 只回填最早一条**（`row_number() OVER (PARTITION BY key ORDER BY createdAt, id)`，
 * rn = 1），其余保持 NULL——否则 CREATE UNIQUE INDEX 会在现场已有的重复行上
 * 直接失败，把「修去重」的迁移变成「启动即挂」。这些遗留的重复行仍可被
 * `findReviewSessionByKey` 读到，但不再产生新的 approvalKey 分叉。
 *
 * 幂等：ADD COLUMN / CREATE INDEX 均 IF NOT EXISTS；回填带 `reviewKey IS NULL`
 * 谓词，重跑选 0 行。事务：未声明 `transaction = false`，沿用
 * `migrationsTransactionMode: "each"`（整段一个事务，失败整体回滚）；因此
 * 不用 CONCURRENTLY（事务块内不允许），agent_sessions 为低频表，建索引的
 * 短暂写锁可接受。down 逆序回收索引与列，回填值随列一起消失。
 */
export class AddAgentSessionReviewDedup1790000000206 implements MigrationInterface {
  name = "AddAgentSessionReviewDedup1790000000206";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "reviewKey" varchar(64)`,
    );

    // 回填只覆盖字段齐全、类型正确的 sop_review 行；同键并发残留行只回填最早一条。
    await queryRunner.query(`
      WITH candidates AS (
        SELECT "id", "createdAt",
               encode(
                 sha256(
                   convert_to(
                     concat_ws('|',
                       octet_length("createdBy")::text || ':' || "createdBy",
                       octet_length("contextJson"->>'sopId')::text || ':' || ("contextJson"->>'sopId'),
                       octet_length("contextJson"->>'cardHash')::text || ':' || ("contextJson"->>'cardHash'),
                       octet_length("contextJson"->>'contentHash')::text || ':' || ("contextJson"->>'contentHash'),
                       octet_length(coalesce("contextJson"->>'bump',''))::text || ':' || coalesce("contextJson"->>'bump','')
                     ), 'UTF8')
                   ), 'hex') AS "reviewKey"
        FROM "agent_sessions"
        WHERE "kind" = 'sop_review'
          AND "reviewKey" IS NULL
          AND "createdBy" IS NOT NULL
          AND "contextJson" IS NOT NULL
          AND jsonb_typeof("contextJson"->'sopId') = 'string'
          AND jsonb_typeof("contextJson"->'cardHash') = 'string'
          AND jsonb_typeof("contextJson"->'contentHash') = 'string'
          AND ("contextJson"->>'sopId') <> ''
          AND ("contextJson"->>'cardHash') <> ''
          AND ("contextJson"->>'contentHash') <> ''
          AND (
                "contextJson"->'bump' IS NULL
             OR jsonb_typeof("contextJson"->'bump') = 'null'
             OR ("contextJson"->>'bump') IN ('patch','minor','major')
          )
      ), ranked AS (
        SELECT "id", "reviewKey",
               row_number() OVER (
                 PARTITION BY "reviewKey" ORDER BY "createdAt" ASC, "id" ASC
               ) AS "rn"
        FROM candidates
      )
      UPDATE "agent_sessions" AS s
      SET "reviewKey" = r."reviewKey"
      FROM ranked AS r
      WHERE s."id" = r."id" AND r."rn" = 1
    `);

    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_sessions_reviewKey" ON "agent_sessions" ("reviewKey") WHERE "reviewKey" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_sessions_reviewKey"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "reviewKey"`,
    );
  }
}
