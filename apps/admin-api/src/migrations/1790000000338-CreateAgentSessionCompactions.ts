import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 19（w19-compaction）：模型摘要式上下文压缩账本
 * `agent_session_compactions`（迁移时间戳 338）。
 *
 * 一行 = 一次摘要式上下文压缩：`shadowedSeqs` 列出的 agent_steps.seq 被
 * `summaryText` 替代；原 agent_steps 行不改（可回看/可审计）。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）；
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class CreateAgentSessionCompactions1790000000338 implements MigrationInterface {
  name = "CreateAgentSessionCompactions1790000000338";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_compactions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "startSeq" int NOT NULL,
        "endSeq" int NOT NULL,
        "shadowedSeqs" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "summaryText" text NOT NULL,
        "tokenBefore" int NOT NULL,
        "tokenAfter" int NOT NULL,
        "model" varchar(128) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'ok',
        "createdBy" varchar(128) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_compactions_sessionId_createdAt"
        ON "agent_session_compactions" ("sessionId", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_compactions_sessionId_createdAt"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_compactions"`);
  }
}
