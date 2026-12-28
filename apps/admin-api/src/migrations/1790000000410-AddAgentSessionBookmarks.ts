import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * FEAT-SESSION-PINS-BOOKMARKS：工作台会话置顶 / 星标 / 自定义标签表
 * `agent_session_bookmarks`。
 *
 * 设计要点：
 *  - 一行 = 单个用户对单条 `AgentSession` 的个人书签状态（置顶、星标、自定义标签、色标、短备注）；
 *  - `user_id` 为 `integer NOT NULL`，严格对齐 `users.id` 主键类型（与 `agent_session_folders.owner_user_id`、`workbench_pins.userId` 同型）；
 *  - `session_id` 为 `uuid NOT NULL`，对齐 `agent_sessions.id`，不建跨表外键以避免会话删除锁争用；
 *  - 全部索引由本迁移 DDL 声明（实体不加 `@Index`），包含唯一索引 `(user_id, session_id)` 与查询索引 `(user_id, pinned)`；
 *  - `up` / `down` 严格对称且幂等（均使用 `IF [NOT] EXISTS`，不使用 `CONCURRENTLY` 以适配 TypeORM 事务迁移）。
 */
export class AddAgentSessionBookmarks1790000000410 implements MigrationInterface {
  name = "AddAgentSessionBookmarks1790000000410";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_bookmarks" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "user_id" integer NOT NULL,
        "session_id" uuid NOT NULL,
        "pinned" boolean NOT NULL DEFAULT false,
        "starred" boolean NOT NULL DEFAULT false,
        "tags" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "color" varchar(24) NULL,
        "note" varchar(240) NULL,
        "pinned_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_session_bookmarks" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_session_bookmarks_tags_array"
          CHECK (jsonb_typeof("tags") = 'array')
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_bookmarks_user_session"
        ON "agent_session_bookmarks" ("user_id", "session_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_bookmarks_user_pinned"
        ON "agent_session_bookmarks" ("user_id", "pinned")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_bookmarks_user_pinned"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_session_bookmarks_user_session"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_bookmarks"`);
  }
}
