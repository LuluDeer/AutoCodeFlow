import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 18（W18-core）：子代理超时回收字段（迁移 337）。
 *
 * - `agent_sessions.subagentTimeoutAt`：spawn 时写入的截止时刻（NULL = 不设超时）；
 *   定时 sweep 按 `subagentTimeoutAt < now AND status IN (非终态)` 捞取并收敛。
 * - 部分索引 `idx_agent_sessions_subagent_timeout`：只索引非 NULL 行。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序对称。
 */
export class AddSubagentTimeoutAt1790000000337 implements MigrationInterface {
  name = "AddSubagentTimeoutAt1790000000337";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "subagentTimeoutAt" timestamptz`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_agent_sessions_subagent_timeout" ON "agent_sessions" ("subagentTimeoutAt") WHERE "subagentTimeoutAt" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_sessions_subagent_timeout"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "subagentTimeoutAt"`,
    );
  }
}
