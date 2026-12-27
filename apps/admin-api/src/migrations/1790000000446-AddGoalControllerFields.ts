import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 自主目标执行控制器扩展字段（迁移 446，作用于既有表 `agent_session_goals`）。
 *
 * 在 `agent_session_goals`（迁移 355 创建，既有列为双引号驼峰 `"sessionId"` / `"maxGoalRounds"` /
 * `"roundsStarted"` / `"blockedReason"` / `"createdAt"` / `"updatedAt"`）上追加 5 个
 * 自主多轮推进控制列（snake_case）：
 *  - `auto_continue` boolean NOT NULL DEFAULT false：是否启用自主续航；
 *  - `wall_clock_deadline_at` timestamptz NULL：墙钟硬截止时间；
 *  - `pending_nudge` text NULL：运行中人工微调指令（脱敏后上限 1500 字，消费后清空，不污染对话历史）；
 *  - `linked_employee_goal_id` uuid NULL：可选关联的数字员工目标 ID；
 *  - `last_verdict_json` jsonb NULL：最近一次回复判定快照。
 *
 * 幂等与对称：`up()` / `down()` 全部使用 `ALTER TABLE IF EXISTS` + `IF [NOT] EXISTS`，
 * `down()` 按逆序逐列删除，且不向既有实体追加 `@Index`（避免 index-drift）。
 */
export class AddGoalControllerFields1790000000446 implements MigrationInterface {
  name = "AddGoalControllerFields1790000000446";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "agent_session_goals"
        ADD COLUMN IF NOT EXISTS "auto_continue" boolean NOT NULL DEFAULT false
    `);
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "agent_session_goals"
        ADD COLUMN IF NOT EXISTS "wall_clock_deadline_at" timestamptz NULL
    `);
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "agent_session_goals"
        ADD COLUMN IF NOT EXISTS "pending_nudge" text NULL
    `);
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "agent_session_goals"
        ADD COLUMN IF NOT EXISTS "linked_employee_goal_id" uuid NULL
    `);
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "agent_session_goals"
        ADD COLUMN IF NOT EXISTS "last_verdict_json" jsonb NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "agent_session_goals"
        DROP COLUMN IF EXISTS "last_verdict_json"
    `);
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "agent_session_goals"
        DROP COLUMN IF EXISTS "linked_employee_goal_id"
    `);
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "agent_session_goals"
        DROP COLUMN IF EXISTS "pending_nudge"
    `);
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "agent_session_goals"
        DROP COLUMN IF EXISTS "wall_clock_deadline_at"
    `);
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "agent_session_goals"
        DROP COLUMN IF EXISTS "auto_continue"
    `);
  }
}
