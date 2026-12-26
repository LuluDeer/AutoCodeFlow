import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W45-5（F7）：为 `agent_sessions` 新增子代理自动回报（Push / Barrier Handoff）字段。
 *
 * ## 列设计
 *
 * - `"subagentAnnouncedAt" timestamptz NULL`：子代理终态回报已发出的原子幂等时间戳；
 *   跨副本并发终态只允许 `WHERE "subagentAnnouncedAt" IS NULL` 命中的唯一赢家唤醒父会话。
 * - `"subagentBatchId" uuid NULL`：同批次并行派生子代理的分组标识，用于 `barrier` 合流回报。
 * - `"subagentAnnounceMode" varchar(16) NULL`：回报模式（`'each' | 'barrier'`，NULL 兼容历史行按 `'each'` 解释）。
 * - 部分索引 `"idx_agent_sessions_subagentBatchId"`（`WHERE "subagentBatchId" IS NOT NULL`）：
 *   仅索引带批次号的子代理行，避免顶层普通会话膨胀索引体积。
 *
 * ## 幂等与对称回滚
 *
 * `up` 使用 `ADD COLUMN IF NOT EXISTS`、先 `DROP CONSTRAINT IF EXISTS` 再 `ADD CONSTRAINT`
 * 与 `CREATE INDEX IF NOT EXISTS`；`down` 逆序 `DROP ... IF EXISTS`，均可安全重放。
 */
export class AddSubagentAnnounceFields1790000000393 implements MigrationInterface {
  name = "AddSubagentAnnounceFields1790000000393";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "subagentAnnouncedAt" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "subagentBatchId" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "subagentAnnounceMode" varchar(16) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP CONSTRAINT IF EXISTS "chk_agent_sessions_subagentAnnounceMode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" ADD CONSTRAINT "chk_agent_sessions_subagentAnnounceMode" ` +
        `CHECK ("subagentAnnounceMode" IS NULL OR "subagentAnnounceMode" IN ('each', 'barrier'))`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_agent_sessions_subagentBatchId" ` +
        `ON "agent_sessions" ("subagentBatchId") WHERE "subagentBatchId" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_sessions_subagentBatchId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP CONSTRAINT IF EXISTS "chk_agent_sessions_subagentAnnounceMode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "subagentAnnounceMode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "subagentBatchId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "subagentAnnouncedAt"`,
    );
  }
}
