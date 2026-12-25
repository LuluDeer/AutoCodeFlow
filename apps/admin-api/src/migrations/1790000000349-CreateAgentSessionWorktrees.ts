import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 20（w20-session-worktree）：会话隔离工作树 `agent_session_worktrees`。
 *
 * 一行 = 某个会话在某个仓库上开的一个工作树：
 *  - `sessionId`：归属会话（uuid，普通索引 + (sessionId, state) 复合索引）；
 *  - `repoPath` / `worktreePath`：主仓库根与派生工作树目录（varchar 1024）；
 *  - `branch`：会话独占分支 `agent-session/<sessionId 前8位>`；
 *  - `baseCommit`：可选基线提交（varchar 64）；
 *  - `state` ∈ active | removed（CHECK 同值域，软删不删行）。
 *
 * 并发兜底：`uq_agent_session_worktrees_active_session` 是部分唯一索引
 * （WHERE state = 'active'），同一会话至多一条 active 记录，可重复创建后
 * 重开（removed 后重装）。
 * 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行；down 先拆索引再拆表。
 */
export class CreateAgentSessionWorktrees1790000000349 implements MigrationInterface {
  name = "CreateAgentSessionWorktrees1790000000349";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_worktrees" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "repoPath" varchar(1024) NOT NULL,
        "worktreePath" varchar(1024) NOT NULL,
        "branch" varchar(255) NOT NULL,
        "baseCommit" varchar(64) NULL,
        "state" varchar(16) NOT NULL DEFAULT 'active',
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_session_worktrees_state"
          CHECK ("state" IN ('active', 'removed'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_worktrees_sessionId"
        ON "agent_session_worktrees" ("sessionId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_worktrees_sessionId_state"
        ON "agent_session_worktrees" ("sessionId", "state")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_worktrees_active_session"
        ON "agent_session_worktrees" ("sessionId") WHERE "state" = 'active'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_session_worktrees_active_session"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_worktrees_sessionId_state"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_worktrees_sessionId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_worktrees"`);
  }
}
