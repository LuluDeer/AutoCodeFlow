import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * PERF-BE-3（PERF-05）：为 5 张高频热路径表补齐 7 个精准索引。
 *
 * 覆盖热路径查询：
 *  1. `llm_gateway_call_logs`（camelCase）：按状态+时间倒序排查与全量时间倒序列表；
 *  2. `agent_thread`（snake_case）：按关联会话反查最近活跃线程（仅非 NULL）；
 *  3. `agent_sessions`（camelCase）：按发起人时间倒序列表（仅非 NULL）与活跃态会话巡检；
 *  4. `agent_session_resume_markers`（camelCase）：未结算未认领恢复候选按 `startedAt` 升序扫描；
 *  5. `sandbox_audit_events`（snake_case）：按 `session_id` 反查沙箱审计流水（仅非 NULL）。
 *
 * 幂等与可回滚：
 *  - `up` 全部使用 `CREATE INDEX IF NOT EXISTS`（不使用 `CONCURRENTLY` 以适配 TypeORM 事务迁移）；
 *  - `down` 按逆序逐条对称 `DROP INDEX IF EXISTS`；
 *  - camelCase 实体已同步命名 `@Index`（对齐 `check-index-drift`），snake_case 实体不挂 `@Index`。
 */
export class AddHotPathPerformanceIndexes1790000000411 implements MigrationInterface {
  name = "AddHotPathPerformanceIndexes1790000000411";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_gateway_logs_status_created"
        ON "llm_gateway_call_logs" ("status", "createdAt" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_gateway_logs_created_at"
        ON "llm_gateway_call_logs" ("createdAt" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_thread_session_last_active"
        ON "agent_thread" ("session_id", "last_active_at" DESC)
        WHERE "session_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_sessions_created_by_created_at"
        ON "agent_sessions" ("createdBy", "createdAt" DESC)
        WHERE "createdBy" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_sessions_active_updated_at"
        ON "agent_sessions" ("updatedAt" DESC)
        WHERE "status" IN ('pending', 'running', 'waiting_input')
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_resume_markers_pending_started"
        ON "agent_session_resume_markers" ("startedAt" ASC)
        WHERE "settledAt" IS NULL AND "resumedAt" IS NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sandbox_audit_events_session_id"
        ON "sandbox_audit_events" ("session_id", "occurred_at" DESC)
        WHERE "session_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sandbox_audit_events_session_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_resume_markers_pending_started"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_sessions_active_updated_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_sessions_created_by_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_thread_session_last_active"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_llm_gateway_logs_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_llm_gateway_logs_status_created"`,
    );
  }
}
