import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 19（w19-auto-resume）：崩溃后会话自动恢复 `agent_session_resume_markers`
 * （迁移时间戳 344）。
 *
 * 一行 = 一个 turn 的恢复标记：turn 开始时写 startedAt（未结算），正常结束
 * settle 置 settledAt；崩溃遗留的未结算行由 scan 在 settle 窗口后按 policy
 * 处理。`(sessionId, turn)` 唯一保证重复 markTurnStart 幂等；`settledAt`
 * 索引服务「未结算候选」的扫描谓词。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）；
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class CreateAgentSessionResumeMarkers1790000000344 implements MigrationInterface {
  name = "CreateAgentSessionResumeMarkers1790000000344";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_resume_markers" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "turn" int NOT NULL,
        "title" varchar(255) NULL,
        "startedAt" timestamptz NOT NULL,
        "settledAt" timestamptz NULL,
        "resumedAt" timestamptz NULL,
        "resumeCount" int NOT NULL DEFAULT 0,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_resume_markers_session_turn"
        ON "agent_session_resume_markers" ("sessionId", "turn")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_resume_markers_settled_at"
        ON "agent_session_resume_markers" ("settledAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_resume_markers_settled_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_session_resume_markers_session_turn"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "agent_session_resume_markers"`,
    );
  }
}
