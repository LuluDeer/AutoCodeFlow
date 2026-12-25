import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 21（w21-session-goal）：会话级目标 `agent_session_goals`（迁移 355）。
 *
 * 一行 = 某个会话当前唯一的 same-session goal：
 *  - `sessionId` uuid NOT NULL，唯一索引 uq_agent_session_goals_sessionId
 *    （同一会话只能有一条目标，兜并发双建）；
 *  - `objective` text；`phase` ∈ active | paused | blocked | complete
 *    （varchar(16) + CHECK 同值域）；
 *  - `blockedReason` text NULL（仅 blocked 阶段非空）；
 *  - `maxGoalRounds` int DEFAULT 10 / `roundsStarted` int DEFAULT 0 /
 *    `revision` int DEFAULT 1（CAS 版本）；
 *  - createdAt / updatedAt timestamptz DEFAULT now()。
 *
 * 索引与实体 `@Index` 的名称 / 表 / 列序 / 唯一性逐字一致（check-index-drift 静态比对）。
 * 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行；down 先拆索引再拆表。
 */
export class CreateAgentSessionGoals1790000000355 implements MigrationInterface {
  name = "CreateAgentSessionGoals1790000000355";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_goals" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "objective" text NOT NULL,
        "phase" varchar(16) NOT NULL DEFAULT 'active',
        "blockedReason" text NULL,
        "maxGoalRounds" integer NOT NULL DEFAULT 10,
        "roundsStarted" integer NOT NULL DEFAULT 0,
        "revision" integer NOT NULL DEFAULT 1,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_session_goals_phase"
          CHECK ("phase" IN ('active', 'paused', 'blocked', 'complete')),
        CONSTRAINT "chk_agent_session_goals_counters"
          CHECK ("maxGoalRounds" >= 1 AND "roundsStarted" >= 0 AND "revision" >= 1)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_goals_sessionId"
        ON "agent_session_goals" ("sessionId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_session_goals_sessionId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_goals"`);
  }
}
