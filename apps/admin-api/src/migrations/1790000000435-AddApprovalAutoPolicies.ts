import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 条件式审批自动放行策略引擎表（`approval_auto_policy_rules`）。
 *
 * 设计与安全约束：
 *  - `enabled` 默认 `false`（安全缺省：管理员新建规则后先跑历史回放模拟确认影响半径，再显式启用）；
 *  - 作用域一致性检查约束：`scope_type = 'global'` 时 `scope_id` 必须为 NULL，
 *    `scope_type IN ('project', 'employee')` 时 `scope_id` 必须非空；
 *  - 硬安全不变量双保险：数据库 CHECK 约束与服务层校验同时禁止
 *    `action = 'auto_approve'` 配置 `maxRiskLevel` 为 `high` 或 `critical`；
 *  - `created_by` 为 `integer`（与 `users.id` 保持一致，严禁使用 `uuid`）；
 *  - 所有索引集中在本迁移 DDL 声明，实体类上不重复声明 `@Index`，避免漂移。
 */
export class AddApprovalAutoPolicies1790000000435 implements MigrationInterface {
  name = "AddApprovalAutoPolicies1790000000435";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "approval_auto_policy_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(120) NOT NULL,
        "description" text NULL,
        "enabled" boolean NOT NULL DEFAULT false,
        "priority" integer NOT NULL DEFAULT 100,
        "scope_type" varchar(24) NOT NULL DEFAULT 'global',
        "scope_id" uuid NULL,
        "match_conditions" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "action" varchar(32) NOT NULL DEFAULT 'auto_approve',
        "guardrails" jsonb NOT NULL DEFAULT '{"maxPerHour":30,"maxPerSession":10,"tripOnConsecutiveErrors":3}'::jsonb,
        "breaker_tripped" boolean NOT NULL DEFAULT false,
        "breaker_tripped_reason" varchar(300) NULL,
        "expires_at" timestamptz NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_approval_auto_policy_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_approval_auto_policy_priority_range"
          CHECK ("priority" >= 0 AND "priority" <= 10000),
        CONSTRAINT "chk_approval_auto_policy_scope_type"
          CHECK ("scope_type" IN ('global', 'project', 'employee')),
        CONSTRAINT "chk_approval_auto_policy_scope_id_consistency"
          CHECK (
            ("scope_type" = 'global' AND "scope_id" IS NULL)
            OR ("scope_type" IN ('project', 'employee') AND "scope_id" IS NOT NULL)
          ),
        CONSTRAINT "chk_approval_auto_policy_match_conditions_obj"
          CHECK (jsonb_typeof("match_conditions") = 'object'),
        CONSTRAINT "chk_approval_auto_policy_action"
          CHECK ("action" IN ('auto_approve', 'require_cosign', 'escalate_immediately')),
        CONSTRAINT "chk_approval_auto_policy_no_high_auto_approve"
          CHECK (
            "action" <> 'auto_approve'
            OR COALESCE(lower("match_conditions"->>'maxRiskLevel'), 'low') IN ('low', 'medium')
          ),
        CONSTRAINT "chk_approval_auto_policy_guardrails_obj"
          CHECK (jsonb_typeof("guardrails") = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_auto_policy_enabled_priority"
        ON "approval_auto_policy_rules" ("enabled", "priority" ASC, "created_at" ASC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_auto_policy_scope"
        ON "approval_auto_policy_rules" ("scope_type", "scope_id")
        WHERE "scope_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_auto_policy_breaker_tripped"
        ON "approval_auto_policy_rules" ("breaker_tripped")
        WHERE "breaker_tripped" = true
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_auto_policy_breaker_tripped"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_auto_policy_scope"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_auto_policy_enabled_priority"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "approval_auto_policy_rules"`,
    );
  }
}
