import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 20（w20-session-query）：跨会话消息全文检索 `agent_session_search_docs`
 * （迁移时间戳 346）。
 *
 * 一行 = 会话内某一步（`agent_steps.seq`）的可检索文本副本。为什么单独建表而不是
 * 直接给 `agent_steps` 加索引：steps 表是被读回来再外发的权威源，检索需要的是
 * 「有界片段 + 命中定位」，与重建 messages 的读面互不影响；独立表也让保留期
 * 策略可以单独收紧而不动步骤本体。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）；
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class CreateAgentSessionSearchDocs1790000000346 implements MigrationInterface {
  name = "CreateAgentSessionSearchDocs1790000000346";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_search_docs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL REFERENCES "agent_sessions"("id") ON DELETE CASCADE,
        "seq" int NOT NULL,
        "role" varchar(32) NOT NULL,
        "toolName" varchar(64) NULL,
        "text" text NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_search_docs_sessionId_seq"
        ON "agent_session_search_docs" ("sessionId", "seq")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_search_docs_sessionId_createdAt"
        ON "agent_session_search_docs" ("sessionId", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_search_docs_sessionId_createdAt"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_session_search_docs_sessionId_seq"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_search_docs"`);
  }
}
