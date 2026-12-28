import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 声明式 Agent 权限规则引擎主表（迁移 428）。
 *
 * 表 `agent_permission_rules`：
 *  - 支持按 `priority ASC`（数值越小优先级越高）有序求值，配合前端可视化拖拽重排
 *    与只读模拟器（`POST /permission-rules/test`）做命中溯源与冲突检测；
 *  - 覆盖 `tool_pattern`、`command_pattern`、`path_prefix`、`host_pattern` 四维条件；
 *  - `created_by` 采用 `integer NULL`，严格对齐本仓 `users.id`（SERIAL）与 `AuthUser.id`（number）；
 *  - 全部索引均在本迁移 DDL 声明，实体类不挂 `@Index`（避免 `check-index-drift` 误报）；
 *  - `up()` / `down()` 严格对称且幂等（`IF [NOT] EXISTS`，无 `CONCURRENTLY`）。
 */
export class AddPermissionRuleSets1790000000428 implements MigrationInterface {
  name = "AddPermissionRuleSets1790000000428";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_permission_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(120) NOT NULL,
        "description" text NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "priority" integer NOT NULL DEFAULT 100,
        "scope" varchar(24) NOT NULL DEFAULT 'global',
        "scope_id" uuid NULL,
        "effect" varchar(16) NOT NULL,
        "tool_pattern" varchar(160) NOT NULL,
        "command_pattern" varchar(256) NULL,
        "path_prefix" varchar(512) NULL,
        "host_pattern" varchar(256) NULL,
        "reason" varchar(300) NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_permission_rules_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_agent_permission_rules_scope"
          CHECK ("scope" IN ('global', 'project', 'employee')),
        CONSTRAINT "chk_agent_permission_rules_effect"
          CHECK ("effect" IN ('allow', 'ask', 'deny')),
        CONSTRAINT "chk_agent_permission_rules_tool_pattern_nonempty"
          CHECK (char_length(btrim("tool_pattern")) >= 1)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_agent_permission_rules_priority_order" ON "agent_permission_rules" ("enabled", "priority" ASC, "created_at" ASC)`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_agent_permission_rules_scope" ON "agent_permission_rules" ("scope", "scope_id", "enabled")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_agent_permission_rules_effect" ON "agent_permission_rules" ("effect")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_permission_rules_effect"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_permission_rules_scope"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_permission_rules_priority_order"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_permission_rules"`);
  }
}
