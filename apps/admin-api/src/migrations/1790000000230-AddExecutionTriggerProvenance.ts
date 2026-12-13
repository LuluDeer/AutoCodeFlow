import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * ADR-048（S0-a）：`task_executions` 执行触发来源与执行谱系。
 *
 * 四列均为 NULL、**零回填**：
 * - `trigger_source`：human / agent / schedule / webhook / dependency / system；
 * - `trigger_context`：actorType/actorId/actorLabel/principalId/apiKeyId/
 *   agentSessionId/client 的 jsonb 快照；
 * - `correlation_id`：一次业务请求贯穿多次触发的关联 id；
 * - `parent_execution_id`：直接因果父执行（依赖扇出=上游执行）。
 *
 * 存量行没有可还原的历史信息，NULL 即「不知道」；读面按 `triggerType` 回退。
 * 三个单列索引分别服务来源筛选、关联链回查与父子追链。
 */
export class AddExecutionTriggerProvenance1790000000230 implements MigrationInterface {
  name = "AddExecutionTriggerProvenance1790000000230";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "task_executions"
      ADD COLUMN IF NOT EXISTS "trigger_source" varchar(16) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "task_executions"
      ADD COLUMN IF NOT EXISTS "trigger_context" jsonb NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "task_executions"
      ADD COLUMN IF NOT EXISTS "correlation_id" uuid NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "task_executions"
      ADD COLUMN IF NOT EXISTS "parent_execution_id" uuid NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_task_executions_trigger_source"
        ON "task_executions" ("trigger_source")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_task_executions_correlation_id"
        ON "task_executions" ("correlation_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_task_executions_parent_execution_id"
        ON "task_executions" ("parent_execution_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_task_executions_parent_execution_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_task_executions_correlation_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_task_executions_trigger_source"`,
    );
    await queryRunner.query(`
      ALTER TABLE "task_executions"
      DROP COLUMN IF EXISTS "parent_execution_id"
    `);
    await queryRunner.query(`
      ALTER TABLE "task_executions"
      DROP COLUMN IF EXISTS "correlation_id"
    `);
    await queryRunner.query(`
      ALTER TABLE "task_executions"
      DROP COLUMN IF EXISTS "trigger_context"
    `);
    await queryRunner.query(`
      ALTER TABLE "task_executions"
      DROP COLUMN IF EXISTS "trigger_source"
    `);
  }
}
