import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W44-7（r78 G2）：会话分组 / 项目文件夹（私有 + 团队共享）。
 *
 * 新增两张持久化表：
 *  1. `agent_session_folders`：文件夹元数据，支持个人私有（`scope='private'`）与
 *     团队共享（`scope='team'`，可按 `project_id` 绑定到指定项目或全团队可见）。
 *  2. `agent_session_folder_items`：文件夹与 Agent 会话的多对多归类映射；
 *     外键 `folder_id -> agent_session_folders(id) ON DELETE CASCADE` 保证删除
 *     文件夹只清理映射关系，绝不影响 `agent_sessions` 会话本身。
 *
 * 字段类型对齐：
 *  - 本仓 `users.id` 为自增整数（`integer`，与 `workbench_pins.userId`、
 *    `project_members.userId`、`agent_sessions.assignedToUserId` 同型），因此
 *    `owner_user_id` 与 `added_by` 落库为 `integer NOT NULL`；
 *  - `project_id` 与 `session_id` 对齐 `projects.id` / `agent_sessions.id`（`uuid`）。
 *
 * 幂等与可回滚：
 *  - up 全部 `CREATE TABLE IF NOT EXISTS` / `CREATE [UNIQUE] INDEX IF NOT EXISTS`
 *    （不使用 `CONCURRENTLY`：TypeORM 迁移在事务内执行）；
 *  - down 逆序先拆索引再拆表，全部 `DROP ... IF EXISTS`，可重复执行。
 */
export class AddAgentSessionFolders1790000000386 implements MigrationInterface {
  name = "AddAgentSessionFolders1790000000386";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_folders" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "owner_user_id" integer NOT NULL,
        "project_id" uuid NULL,
        "scope" varchar(16) NOT NULL DEFAULT 'private',
        "name" varchar(80) NOT NULL,
        "color" varchar(24) NULL,
        "icon" varchar(40) NULL,
        "sort_order" integer NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_session_folders" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_session_folders_scope"
          CHECK ("scope" IN ('private', 'team'))
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_folders_owner_scope_sort"
        ON "agent_session_folders" ("owner_user_id", "scope", "sort_order")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_folders_scope_project"
        ON "agent_session_folders" ("scope", "project_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_folder_items" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "folder_id" uuid NOT NULL,
        "session_id" uuid NOT NULL,
        "added_by" integer NOT NULL,
        "added_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_session_folder_items" PRIMARY KEY ("id"),
        CONSTRAINT "fk_agent_session_folder_items_folder"
          FOREIGN KEY ("folder_id")
          REFERENCES "agent_session_folders"("id")
          ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_folder_items_folder_session"
        ON "agent_session_folder_items" ("folder_id", "session_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_folder_items_session_id"
        ON "agent_session_folder_items" ("session_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_folder_items_session_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_session_folder_items_folder_session"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "agent_session_folder_items"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_folders_scope_project"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_folders_owner_scope_sort"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_folders"`);
  }
}
