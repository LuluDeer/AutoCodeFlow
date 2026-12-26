import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W46-7（MA-F4）：会话纠偏反馈表 `agent_session_feedback` 与知识库来源记忆血缘列
 * `kb_docs.source_memory_ids`。
 *
 * 连通记忆治理（`memory`）、知识库（`kb_docs`）与 SOP 修订建议闭环：
 *  - `agent_session_feedback` 记录用户对会话 / 轮次的正负向反馈与纠偏说明，
 *    以及触发反思提炼生成的待审经验候选 `extracted_memory_id`；
 *    `user_id` 使用 `integer` 对齐全仓 `users.id` 主键类型；
 *  - `kb_docs.source_memory_ids` 可空 jsonb 数组（默认 `'[]'::jsonb`），
 *    记录正式知识文档源自哪些已审核经验记忆 id（零回填存量行）。
 *
 * up / down 均全量幂等（`IF [NOT] EXISTS`），down 采用独立字面量语句逆序回滚。
 */
export class AddSessionFeedbackAndKbSourceMemory1790000000403 implements MigrationInterface {
  name = "AddSessionFeedbackAndKbSourceMemory1790000000403";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_feedback" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "turn_seq" integer NULL,
        "user_id" integer NOT NULL,
        "rating" varchar(16) NOT NULL,
        "correction_text" text NULL,
        "extracted_memory_id" uuid NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_session_feedback_rating"
          CHECK ("rating" IN ('up', 'down')),
        CONSTRAINT "chk_agent_session_feedback_turn_seq"
          CHECK ("turn_seq" IS NULL OR "turn_seq" >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_feedback_session_id"
        ON "agent_session_feedback" ("session_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_feedback_user_id"
        ON "agent_session_feedback" ("user_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_feedback_extracted_memory"
        ON "agent_session_feedback" ("extracted_memory_id")
        WHERE "extracted_memory_id" IS NOT NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "kb_docs"
        ADD COLUMN IF NOT EXISTS "source_memory_ids" jsonb NULL DEFAULT '[]'::jsonb
    `);

    await queryRunner.query(`
      ALTER TABLE "kb_docs"
        DROP CONSTRAINT IF EXISTS "chk_kb_docs_source_memory_ids"
    `);

    await queryRunner.query(`
      ALTER TABLE "kb_docs"
        ADD CONSTRAINT "chk_kb_docs_source_memory_ids"
        CHECK (
          "source_memory_ids" IS NULL
          OR jsonb_typeof("source_memory_ids") = 'array'
        )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "kb_docs"
        DROP CONSTRAINT IF EXISTS "chk_kb_docs_source_memory_ids"
    `);

    await queryRunner.query(`
      ALTER TABLE "kb_docs"
        DROP COLUMN IF EXISTS "source_memory_ids"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_agent_session_feedback_extracted_memory"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_agent_session_feedback_user_id"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_agent_session_feedback_session_id"
    `);

    await queryRunner.query(`
      DROP TABLE IF EXISTS "agent_session_feedback"
    `);
  }
}
