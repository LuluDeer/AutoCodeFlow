import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 20 session-reference slice：新增 `agent_session_references`。
 *
 * 跨会话引用实体 `AgentSessionReference` 的持久化表：一行 = 把源会话
 * （fromSessionId）的若干步（messageSeqs）冻结成只读快照（snapshotText）并
 * 引用进目标会话（toSessionId），capturedThroughSeq 记录源会话当时的进度坐标。
 *
 * 索引与实体 `@Index` 的名称 / 表 / 列序逐字一致（check-index-drift 静态比对）。
 * up/down 全部 IF [NOT] EXISTS，迁移幂等。
 */
export class CreateAgentSessionReferences1790000000350 implements MigrationInterface {
  name = "CreateAgentSessionReferences1790000000350";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_references" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "fromSessionId" uuid NOT NULL,
        "toSessionId" uuid NOT NULL,
        "messageSeqs" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "snapshotText" text NOT NULL,
        "capturedThroughSeq" integer NOT NULL DEFAULT 0,
        "createdBy" character varying(64),
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_session_references" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_references_toSessionId_createdAt"
        ON "agent_session_references" ("toSessionId", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_references_toSessionId_createdAt"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_references"`);
  }
}
