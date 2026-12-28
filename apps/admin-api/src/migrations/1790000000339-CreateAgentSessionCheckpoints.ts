import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 19 checkpoint slice：新增 `agent_session_checkpoints`。
 *
 * 会话步级检查点实体 `AgentSessionCheckpoint` 的持久化表：每个行保存
 * 某会话在创建时刻的只读 steps 快照（snapshotJson），供 rewind / fork
 * 在**新会话**中回放前缀；原会话只读不改。
 *
 * 索引与实体 `@Index` 的名称 / 表 / 列序逐字一致（check-index-drift 静态比对）。
 * up/down 全部 IF [NOT] EXISTS，迁移幂等。
 */
export class CreateAgentSessionCheckpoints1790000000339 implements MigrationInterface {
  name = "CreateAgentSessionCheckpoints1790000000339";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_checkpoints" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "sessionId" uuid NOT NULL,
        "seq" integer NOT NULL DEFAULT 0,
        "label" character varying(200),
        "snapshotJson" jsonb NOT NULL,
        "createdBy" character varying(64),
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_session_checkpoints" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_checkpoints_sessionId_createdAt"
        ON "agent_session_checkpoints" ("sessionId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_checkpoints_sessionId_seq"
        ON "agent_session_checkpoints" ("sessionId", "seq")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_checkpoints_sessionId_seq"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_checkpoints_sessionId_createdAt"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_checkpoints"`);
  }
}
