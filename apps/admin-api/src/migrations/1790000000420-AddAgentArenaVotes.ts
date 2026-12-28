import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * FEAT-ARENA-BLIND-ELO：多模型对比竞技场盲测记录表 `agent_arena_runs` 与
 * 成对投票表 `agent_arena_votes`。
 *
 * 设计要点：
 *  - `agent_arena_runs` 保存每次对比的通道映射（盲测模式下已用加密随机数打乱为
 *    A/B/C/D）、脱敏后的 `prompt_preview`（最长 300 字符）与每路真实指标；
 *  - `agent_arena_votes` 保存用户对单次对比的成对裁决（`A`/`B`/`C`/`D`/`tie`/`both_bad`）、
 *    归因模型标识、任务标签与脱敏备注；
 *  - `user_id` 为 `integer NOT NULL`，严格对齐 `users.id` 主键类型（与
 *    `agent_session_bookmarks.user_id`、`agent_session_feedback.user_id` 一致）；
 *  - 唯一索引 `(arena_run_id, user_id)` 从数据库层彻底阻断重复投票；
 *  - 索引 `(task_tag, created_at DESC)` 与 `(created_at ASC, id ASC)` 支撑按任务标签
 *    筛选与确定性 Elo 重放；
 *  - 全部索引由本迁移 DDL 声明（实体不加 `@Index`），`up` / `down` 严格对称且幂等
 *    （均使用 `IF [NOT] EXISTS`，不使用 `CONCURRENTLY` 以适配 TypeORM 事务迁移）。
 */
export class AddAgentArenaVotes1790000000420 implements MigrationInterface {
  name = "AddAgentArenaVotes1790000000420";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_arena_runs" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "user_id" integer NOT NULL,
        "session_id" uuid NULL,
        "blind_mode" boolean NOT NULL DEFAULT false,
        "prompt_preview" varchar(300) NOT NULL DEFAULT '',
        "lanes_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "revealed_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_arena_runs" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_arena_runs_lanes_array"
          CHECK (jsonb_typeof("lanes_json") = 'array')
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_arena_runs_user_created"
        ON "agent_arena_runs" ("user_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_arena_votes" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "arena_run_id" uuid NOT NULL,
        "user_id" integer NOT NULL,
        "winner_lane" varchar(16) NOT NULL,
        "winner_model_ref" varchar(160) NULL,
        "loser_model_refs_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "task_tag" varchar(64) NULL,
        "note" varchar(500) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_arena_votes" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_arena_votes_winner_lane"
          CHECK ("winner_lane" IN ('A', 'B', 'C', 'D', 'tie', 'both_bad')),
        CONSTRAINT "chk_agent_arena_votes_losers_array"
          CHECK (jsonb_typeof("loser_model_refs_json") = 'array')
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_arena_votes_run_user"
        ON "agent_arena_votes" ("arena_run_id", "user_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_arena_votes_task_tag_created"
        ON "agent_arena_votes" ("task_tag", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_arena_votes_created_id"
        ON "agent_arena_votes" ("created_at" ASC, "id" ASC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_arena_votes_created_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_arena_votes_task_tag_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_arena_votes_run_user"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_arena_votes"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_arena_runs_user_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_arena_runs"`);
  }
}
