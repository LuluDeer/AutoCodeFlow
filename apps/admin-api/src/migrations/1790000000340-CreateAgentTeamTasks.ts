import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 19（w19-team-task）：多 Agent 共享任务板 `agent_team_tasks`（迁移 340）。
 *
 * 一行 = 某棵 root session 的任务板节点：
 *  - `status` ∈ pending | in_progress | completed | deleted（CHECK 同值域，
 *    实体 `AGENT_TEAM_TASK_STATUSES` 同口径）；
 *  - `blockedBy` / `writeScopes` 是 jsonb 数组；前者是 DAG 依赖（uuid 数组），
 *    后者是建议性路径前缀（仅告警，不拦）；
 *  - `revision` 是 CAS 期望值：每次成功变更 +1（见 team-task.service.ts）；
 *  - `ownerSessionId` 仅 in_progress 时有值；`createdBy` 可空（历史/内部行）。
 *
 * 列口径：camelCase 直落 PG；索引 (rootSessionId, status) 供按 root 列表/计数。
 * 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateAgentTeamTasks1790000000340 implements MigrationInterface {
  name = "CreateAgentTeamTasks1790000000340";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_team_tasks" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "rootSessionId" uuid NOT NULL,
        "subject" varchar(200) NOT NULL,
        "description" text NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "ownerSessionId" uuid NULL,
        "blockedBy" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "writeScopes" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "revision" int NOT NULL DEFAULT 1,
        "createdBy" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_team_tasks_status"
          CHECK ("status" IN ('pending', 'in_progress', 'completed', 'deleted'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_team_tasks_root_status"
        ON "agent_team_tasks" ("rootSessionId", "status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_team_tasks_root_status"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_team_tasks"`);
  }
}
