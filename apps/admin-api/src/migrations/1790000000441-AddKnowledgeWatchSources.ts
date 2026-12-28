import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 知识库文档新鲜度策略与重建索引请求表（`kb_freshness_policies`）。
 *
 * 设计与约束：
 *  - 一篇文档（`doc_id`）至多一条策略记录（`UNIQUE ("doc_id")`）；
 *  - `max_age_days` 默认 90 天，CHECK 约束范围为 1..3650；
 *  - `owner_user_id` 与 `last_verified_by` 均为 `integer`（与 `users.id` 保持一致，严禁 `uuid`）；
 *  - 不设指向 `kb_docs` 的硬外键（对齐 `kb_doc_chunks` 迁移 331），便于隔离测试库 fail-open 与软归档文档解耦；
 *  - 所有索引集中在本迁移 DDL 声明，实体类上不声明任何 `@Index`，避免索引漂移；
 *  - `up()` / `down()` 严格对称且幂等（`IF [NOT] EXISTS`）。
 */
export class AddKnowledgeWatchSources1790000000441 implements MigrationInterface {
  name = "AddKnowledgeWatchSources1790000000441";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_freshness_policies" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "doc_id" uuid NOT NULL,
        "max_age_days" integer NOT NULL DEFAULT 90,
        "source_uri" varchar(512) NULL,
        "content_sha256" varchar(64) NULL,
        "owner_user_id" integer NULL,
        "last_verified_at" timestamptz NULL,
        "last_verified_by" integer NULL,
        "reindex_requested_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_kb_freshness_policies_doc_id" UNIQUE ("doc_id"),
        CONSTRAINT "chk_kb_freshness_policies_max_age_days"
          CHECK ("max_age_days" >= 1 AND "max_age_days" <= 3650),
        CONSTRAINT "chk_kb_freshness_policies_owner_user_id_pos"
          CHECK ("owner_user_id" IS NULL OR "owner_user_id" > 0),
        CONSTRAINT "chk_kb_freshness_policies_last_verified_by_pos"
          CHECK ("last_verified_by" IS NULL OR "last_verified_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_freshness_policies_owner_user_id"
        ON "kb_freshness_policies" ("owner_user_id")
        WHERE "owner_user_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_freshness_policies_reindex_requested_at"
        ON "kb_freshness_policies" ("reindex_requested_at")
        WHERE "reindex_requested_at" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_kb_freshness_policies_last_verified_at"
        ON "kb_freshness_policies" ("last_verified_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_freshness_policies_last_verified_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_freshness_policies_reindex_requested_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_kb_freshness_policies_owner_user_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_freshness_policies"`);
  }
}
