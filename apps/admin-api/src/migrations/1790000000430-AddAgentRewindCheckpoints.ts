import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 会话检查点回溯表 `agent_rewind_checkpoints`。
 *
 * 设计要点：
 *  - 一行 = 某条 Agent 会话在指定 `step_seq` 处的具名回溯锚点（支持 manual / pre_tool /
 *    post_plan / auto 四类来源），记录截至该步的摘要、受影响产物与结构化元数据；
 *  - `session_id` 为 `uuid NOT NULL`，对齐 `agent_sessions.id`，不建跨表外键以避开
 *    会话清理或并发步进时的锁争用；
 *  - `created_by` 为 `integer NULL`，对齐 `users.id`（整型主键，绝不用 uuid）；
 *  - 全部索引由本迁移 DDL 声明（实体不加 `@Index`），`up` / `down` 严格对称且幂等
 *    （使用 `IF [NOT] EXISTS`，不使用 `CONCURRENTLY` 以适配 TypeORM 事务迁移）。
 */
export class AddAgentRewindCheckpoints1790000000430 implements MigrationInterface {
  name = "AddAgentRewindCheckpoints1790000000430";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_rewind_checkpoints" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "step_seq" integer NOT NULL,
        "label" varchar(160) NOT NULL,
        "kind" varchar(24) NOT NULL DEFAULT 'manual',
        "summary" text NULL,
        "affected_artifacts" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_rewind_checkpoints" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_rewind_checkpoints_step_seq_non_negative"
          CHECK ("step_seq" >= 0),
        CONSTRAINT "chk_agent_rewind_checkpoints_kind"
          CHECK ("kind" IN ('manual', 'pre_tool', 'post_plan', 'auto')),
        CONSTRAINT "chk_agent_rewind_checkpoints_affected_artifacts_array"
          CHECK (jsonb_typeof("affected_artifacts") = 'array'),
        CONSTRAINT "chk_agent_rewind_checkpoints_metadata_object"
          CHECK (jsonb_typeof("metadata") = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_rewind_checkpoints_session_created_at"
        ON "agent_rewind_checkpoints" ("session_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_rewind_checkpoints_session_step_seq"
        ON "agent_rewind_checkpoints" ("session_id", "step_seq" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_rewind_checkpoints_created_by"
        ON "agent_rewind_checkpoints" ("created_by", "created_at" DESC)
        WHERE "created_by" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_rewind_checkpoints_created_by"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_rewind_checkpoints_session_step_seq"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_rewind_checkpoints_session_created_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_rewind_checkpoints"`);
  }
}
