import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W45-7（F4-b）：持久化作用域审批票据表 `agent_durable_approvals`。
 *
 * 用于解决数字员工批量执行同类低风险写操作时的审批疲劳问题，同时通过
 * 有界次数（`max_uses <= 100`）、有限有效期（`expires_at`）、可撤销（`revoked_at`）、
 * 确定性参数模式摘要（`pattern_digest`）与策略指纹（`policy_fingerprint`）守住企业安全底线。
 *
 * 字段类型对齐：
 *  - `users.id` 在本仓为自增 `integer`（非 uuid），因此 `granted_by` / `revoked_by`
 *    使用 `integer`；
 *  - `scope_id` 对应 `agent_sessions.id` / `employee.id` / `projects.id`（均为 `uuid`）；
 *  - `scope_type` 采用 `varchar(16)` + CHECK 约束（不建 PG enum，避免 enum-drift）。
 *
 * 幂等与可回滚：
 *  - `up` 全部采用 `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`
 *    （不使用 `CONCURRENTLY`：TypeORM 迁移在事务内执行）；
 *  - `down` 逆序先拆索引再拆表，全部 `DROP ... IF EXISTS`，重复执行无副作用。
 */
export class AddDurableApprovals1790000000395 implements MigrationInterface {
  name = "AddDurableApprovals1790000000395";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_durable_approvals" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "scope_type" varchar(16) NOT NULL,
        "scope_id" uuid NOT NULL,
        "tool_name" varchar(120) NOT NULL,
        "pattern_digest" varchar(64) NOT NULL,
        "pattern_preview" varchar(300) NOT NULL,
        "policy_fingerprint" varchar(64) NULL,
        "max_uses" integer NOT NULL DEFAULT 20,
        "used_count" integer NOT NULL DEFAULT 0,
        "expires_at" timestamptz NOT NULL,
        "granted_by" integer NOT NULL,
        "revoked_at" timestamptz NULL,
        "revoked_by" integer NULL,
        "reason" varchar(300) NULL,
        "created_at" timestamptz NOT NULL DEFAULT NOW(),
        CONSTRAINT "PK_agent_durable_approvals" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_durable_approvals_scope_type"
          CHECK ("scope_type" IN ('session', 'employee', 'project')),
        CONSTRAINT "chk_agent_durable_approvals_max_uses"
          CHECK ("max_uses" >= 1 AND "max_uses" <= 100),
        CONSTRAINT "chk_agent_durable_approvals_used_count"
          CHECK ("used_count" >= 0 AND "used_count" <= "max_uses")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_durable_approvals_match_active"
        ON "agent_durable_approvals" ("scope_type", "scope_id", "tool_name", "pattern_digest", "expires_at")
        WHERE "revoked_at" IS NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_durable_approvals_granted_by_created"
        ON "agent_durable_approvals" ("granted_by", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_durable_approvals_scope_created"
        ON "agent_durable_approvals" ("scope_type", "scope_id", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_durable_approvals_scope_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_durable_approvals_granted_by_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_durable_approvals_match_active"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_durable_approvals"`);
  }
}
