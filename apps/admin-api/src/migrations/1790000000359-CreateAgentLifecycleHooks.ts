import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 21（w21-hooks）：Agent 生命周期 Hook 两张表（迁移 359）。
 *
 *  - `agent_lifecycle_hooks`：一行 = 一个 Hook 配置。event 限七种生命周期事件，
 *    handlerType 限 command|webhook，onError 限 allow|deny；matcher 空 = 全部。
 *  - `agent_hook_runs`：一行 = 一次 Hook 执行（每命中 Hook 一行账本）。
 *  - 两表均为新表，无存量；索引名与实体 @Index 同名（check-index-drift 静态比对）。
 *  - 幂等：up/down 全部 IF [NOT] EXISTS；down 先拆索引再拆表。
 */
export class CreateAgentLifecycleHooks1790000000359 implements MigrationInterface {
  name = "CreateAgentLifecycleHooks1790000000359";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_lifecycle_hooks" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(200) NOT NULL,
        "event" varchar(32) NOT NULL,
        "matcher" varchar(200) NULL,
        "handlerType" varchar(16) NOT NULL,
        "handler" text NOT NULL,
        "timeoutMs" int NOT NULL DEFAULT 5000,
        "onError" varchar(8) NOT NULL DEFAULT 'allow',
        "enabled" boolean NOT NULL DEFAULT true,
        "priority" int NOT NULL DEFAULT 0,
        "createdBy" varchar(128) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_lifecycle_hooks_event"
          CHECK ("event" IN ('PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'UserPromptSubmit', 'SessionStart', 'Stop')),
        CONSTRAINT "chk_agent_lifecycle_hooks_handlerType"
          CHECK ("handlerType" IN ('command', 'webhook')),
        CONSTRAINT "chk_agent_lifecycle_hooks_onError"
          CHECK ("onError" IN ('allow', 'deny')),
        CONSTRAINT "chk_agent_lifecycle_hooks_timeoutMs"
          CHECK ("timeoutMs" > 0)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_lifecycle_hooks_event_enabled_priority"
        ON "agent_lifecycle_hooks" ("event", "enabled", "priority")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_hook_runs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "hookId" uuid NOT NULL,
        "event" varchar(32) NOT NULL,
        "decision" varchar(16) NULL,
        "status" varchar(16) NOT NULL,
        "durationMs" int NOT NULL,
        "error" text NULL,
        "sessionId" varchar(128) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_hook_runs_status"
          CHECK ("status" IN ('ok', 'timeout', 'error')),
        CONSTRAINT "chk_agent_hook_runs_decision"
          CHECK ("decision" IS NULL OR "decision" IN ('allow', 'ask', 'deny'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_hook_runs_hookId"
        ON "agent_hook_runs" ("hookId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_hook_runs_createdAt"
        ON "agent_hook_runs" ("createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_hook_runs_sessionId"
        ON "agent_hook_runs" ("sessionId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_hook_runs_sessionId"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_hook_runs_createdAt"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_hook_runs_hookId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_hook_runs"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_lifecycle_hooks_event_enabled_priority"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_lifecycle_hooks"`);
  }
}
