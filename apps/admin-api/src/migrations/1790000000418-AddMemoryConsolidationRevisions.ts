import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 记忆自动整合版本修订表 `memory_consolidation_revisions`（Audit Diff & Atomic Rollback）。
 *
 * 设计要点：
 *  - 每次非 dryRun 的记忆整合落盘一条修订记录，顺序号 `revision_seq` 严格递增；
 *  - `trigger_mode` 区分定时任务（`cron`）与管理员手动触发（`manual`）；
 *  - `actor_user_id` / `rolled_back_by_user_id` 采用 `integer NULL`，对齐 `users.id` 主键类型；
 *  - `summary_json` 保存本轮统计、生效阈值与起止时间；
 *  - `operations_json` 保存每条受影响记忆的变更前/后紧凑快照，供分组 Diff 与事务内原子回滚消费；
 *  - `rolled_back_at` / `rolled_back_by_user_id` 标记单次幂等回滚态（防重复回滚）；
 *  - 全部索引由本迁移 DDL 声明（实体不加 `@Index`），`up` / `down` 严格对称且幂等
 *    （全部使用 `IF [NOT] EXISTS`，不使用 `CONCURRENTLY` 以适配 TypeORM 事务迁移）。
 */
export class AddMemoryConsolidationRevisions1790000000418 implements MigrationInterface {
  name = "AddMemoryConsolidationRevisions1790000000418";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "memory_consolidation_revisions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "revision_seq" integer NOT NULL,
        "trigger_mode" varchar(16) NOT NULL,
        "actor_user_id" integer NULL,
        "summary_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "operations_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "affected_count" integer NOT NULL DEFAULT 0,
        "rolled_back_at" timestamptz NULL,
        "rolled_back_by_user_id" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_mem_consol_rev_seq_positive"
          CHECK ("revision_seq" >= 1),
        CONSTRAINT "chk_mem_consol_rev_trigger_mode"
          CHECK ("trigger_mode" IN ('cron', 'manual')),
        CONSTRAINT "chk_mem_consol_rev_affected_non_neg"
          CHECK ("affected_count" >= 0),
        CONSTRAINT "chk_mem_consol_rev_summary_object"
          CHECK (jsonb_typeof("summary_json") = 'object'),
        CONSTRAINT "chk_mem_consol_rev_operations_array"
          CHECK (jsonb_typeof("operations_json") = 'array')
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_memory_consolidation_revisions_seq"
        ON "memory_consolidation_revisions" ("revision_seq")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_memory_consolidation_revisions_created_at"
        ON "memory_consolidation_revisions" ("created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_memory_consolidation_revisions_rolled_back_at"
        ON "memory_consolidation_revisions" ("rolled_back_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_memory_consolidation_revisions_rolled_back_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_memory_consolidation_revisions_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_memory_consolidation_revisions_seq"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "memory_consolidation_revisions"`,
    );
  }
}
