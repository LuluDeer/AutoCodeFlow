import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 跨会话可操作跟进待办（Follow-Up Todos）与有界会话自唤醒调度器（Bounded Self-Wake Scheduler）。
 *
 * 建表清单：
 *  1. `agent_followup_todos`：跨会话/跨巡检沉淀的可操作跟进项，支持按人/数字员工归类、
 *     一键交接（仅预填不自动发送）与 `https://` 严格外链约束；
 *  2. `agent_followup_todo_dismissals`：跟进项去重抑制窗口（交接 14 天 / 忽略或完成 30 天），
 *     阻止定时巡检反复重提已被处置的同一项；
 *  3. `agent_session_wakes`：会话定时自唤醒计划，服务端硬性约束延迟范围（1 分钟..30 天）、
 *     单会话最多 5 条打开态唤醒与连续自唤醒接力上限（`MAX_WAKE_RELAYS = 24`，仅人工消息复位）。
 *
 * 设计要点：
 *  - `owner_user_id` 为 `integer NOT NULL`，严格对齐本仓 `users.id` / `AuthUser.id` 物理类型
 *    （与 `agent_session_attachments`、`agent_session_folders`、`prompt_snippets`、`session_workspace_items` 一致）；
 *  - `employee_id` / `session_id` / `trigger_id` 为 `uuid`，不建跨表外键以避开并发锁争用；
 *  - 全部索引由本迁移 DDL 声明（实体不加 `@Index`），`up` / `down` 严格对称且幂等
 *    （均使用 `IF [NOT] EXISTS`，不使用 `CONCURRENTLY` 以适配 TypeORM 事务迁移）。
 */
export class AddAgentFollowupsAndWakes1790000000423 implements MigrationInterface {
  name = "AddAgentFollowupsAndWakes1790000000423";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_followup_todos" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "owner_user_id" integer NOT NULL,
        "employee_id" uuid NULL,
        "session_id" uuid NULL,
        "trigger_id" uuid NULL,
        "assignee_kind" varchar(16) NOT NULL DEFAULT 'user',
        "group_title" varchar(160) NOT NULL DEFAULT 'General',
        "title" varchar(240) NOT NULL,
        "detail" text NULL,
        "dedupe_key" varchar(180) NULL,
        "handover_prompt" text NULL,
        "link_url" varchar(512) NULL,
        "status" varchar(24) NOT NULL DEFAULT 'open',
        "handed_at" timestamptz NULL,
        "completed_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_followup_todos" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_followup_todos_assignee_kind"
          CHECK ("assignee_kind" IN ('user', 'employee')),
        CONSTRAINT "chk_agent_followup_todos_status"
          CHECK ("status" IN ('open', 'done', 'handed_over', 'dismissed')),
        CONSTRAINT "chk_agent_followup_todos_link_https"
          CHECK ("link_url" IS NULL OR "link_url" LIKE 'https://%')
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_followup_todos_owner_status_created"
        ON "agent_followup_todos" ("owner_user_id", "status", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_followup_todos_owner_employee"
        ON "agent_followup_todos" ("owner_user_id", "employee_id", "status")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_followup_todos_owner_dedupe"
        ON "agent_followup_todos" ("owner_user_id", "dedupe_key")
        WHERE "dedupe_key" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_followup_todo_dismissals" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "owner_user_id" integer NOT NULL,
        "trigger_id" uuid NULL,
        "dedupe_key" varchar(180) NOT NULL,
        "reason" varchar(24) NOT NULL,
        "suppress_until" timestamptz NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_followup_todo_dismissals" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_followup_todo_dismissals_reason"
          CHECK ("reason" IN ('completed', 'handed_over', 'dismissed'))
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_followup_todo_dismissals_lookup"
        ON "agent_followup_todo_dismissals" ("owner_user_id", "dedupe_key", "suppress_until" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_followup_todo_dismissals_trigger_lookup"
        ON "agent_followup_todo_dismissals" ("owner_user_id", "trigger_id", "dedupe_key", "suppress_until" DESC)
        WHERE "trigger_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_wakes" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "owner_user_id" integer NOT NULL,
        "employee_id" uuid NULL,
        "wake_at" timestamptz NOT NULL,
        "note" text NOT NULL,
        "relay_count" integer NOT NULL DEFAULT 1,
        "status" varchar(24) NOT NULL DEFAULT 'scheduled',
        "fired_at" timestamptz NULL,
        "error_message" text NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_session_wakes" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_session_wakes_status"
          CHECK ("status" IN ('scheduled', 'fired', 'cancelled', 'blocked_cap', 'failed')),
        CONSTRAINT "chk_agent_session_wakes_relay_non_negative"
          CHECK ("relay_count" >= 0),
        CONSTRAINT "chk_agent_session_wakes_note_length"
          CHECK (char_length("note") <= 2000)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_wakes_due_scan"
        ON "agent_session_wakes" ("status", "wake_at" ASC)
        WHERE "status" = 'scheduled'
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_wakes_session_status"
        ON "agent_session_wakes" ("session_id", "status", "wake_at" ASC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_wakes_owner_status"
        ON "agent_session_wakes" ("owner_user_id", "status", "wake_at" ASC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_wakes_owner_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_wakes_session_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_wakes_due_scan"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_wakes"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_followup_todo_dismissals_trigger_lookup"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_followup_todo_dismissals_lookup"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "agent_followup_todo_dismissals"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_followup_todos_owner_dedupe"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_followup_todos_owner_employee"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_followup_todos_owner_status_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_followup_todos"`);
  }
}
