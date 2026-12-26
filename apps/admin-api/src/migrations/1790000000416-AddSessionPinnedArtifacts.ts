import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 工作台实时会话画布与置顶产物表 `session_workspace_items`。
 *
 * 设计要点：
 *  - 一行 = 单条 Agent 会话中的一个可版本化工作画布产物（支持 markdown / code /
 *    json / csv / mermaid / checklist / html_preview）；
 *  - `session_id` 为 `uuid NOT NULL`，对齐 `agent_sessions.id`，不建跨表外键以避开
 *    会话删除/并发更新时的锁争用（与 `agent_session_bookmarks` 同口径）；
 *  - `owner_user_id` / `updated_by_user_id` 为 `integer NULL`，对齐 `users.id`；
 *  - `revisions_json` 存不可变版本历史快照数组（服务层按上限 20 条滚动保留）；
 *  - `promoted_assets_json` 记录沉淀到知识库 / SOP / 任务草稿的血缘回链；
 *  - 全部索引由本迁移 DDL 声明（实体不加 `@Index`），`up` / `down` 严格对称且幂等
 *    （均使用 `IF [NOT] EXISTS`，不使用 `CONCURRENTLY` 以适配 TypeORM 事务迁移）。
 */
export class AddSessionPinnedArtifacts1790000000416 implements MigrationInterface {
  name = "AddSessionPinnedArtifacts1790000000416";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "session_workspace_items" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "owner_user_id" integer NULL,
        "title" varchar(200) NOT NULL,
        "artifact_type" varchar(32) NOT NULL DEFAULT 'markdown',
        "language" varchar(48) NULL,
        "content" text NOT NULL DEFAULT '',
        "summary" varchar(500) NULL,
        "tags" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "source_step_seq" integer NULL,
        "pinned" boolean NOT NULL DEFAULT false,
        "pin_order" integer NOT NULL DEFAULT 0,
        "pinned_at" timestamptz NULL,
        "version" integer NOT NULL DEFAULT 1,
        "revisions_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "promoted_assets_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "metadata_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "updated_by_user_id" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_session_workspace_items" PRIMARY KEY ("id"),
        CONSTRAINT "chk_session_workspace_items_artifact_type"
          CHECK ("artifact_type" IN ('markdown', 'code', 'json', 'csv', 'mermaid', 'checklist', 'html_preview')),
        CONSTRAINT "chk_session_workspace_items_version_positive"
          CHECK ("version" >= 1),
        CONSTRAINT "chk_session_workspace_items_tags_array"
          CHECK (jsonb_typeof("tags") = 'array'),
        CONSTRAINT "chk_session_workspace_items_revisions_array"
          CHECK (jsonb_typeof("revisions_json") = 'array'),
        CONSTRAINT "chk_session_workspace_items_promoted_assets_array"
          CHECK (jsonb_typeof("promoted_assets_json") = 'array'),
        CONSTRAINT "chk_session_workspace_items_metadata_object"
          CHECK (jsonb_typeof("metadata_json") = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_session_workspace_items_session_pin_order"
        ON "session_workspace_items" ("session_id", "pinned" DESC, "pin_order" ASC, "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_session_workspace_items_session_type"
        ON "session_workspace_items" ("session_id", "artifact_type")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_session_workspace_items_owner_updated"
        ON "session_workspace_items" ("owner_user_id", "updated_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_session_workspace_items_owner_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_session_workspace_items_session_type"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_session_workspace_items_session_pin_order"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "session_workspace_items"`);
  }
}
