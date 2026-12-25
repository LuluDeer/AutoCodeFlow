import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 21（w21-tool-permission）：统一工具权限规则表 `agent_tool_permission_rules`。
 *
 * 一行 = 一条按作用域匹配的工具权限规则：
 *  - scopeType ∈ global | project | employee；global 的 scopeId 必须为空，
 *    其余必须填写（CHECK 兜底）；
 *  - toolPattern 支持 `*` 通配；ruleContent 可空（空 = 不限定内容）；
 *  - behavior ∈ allow | ask | deny；priority 越大同作用域越先；enabled 默认 true。
 *
 * 索引与实体 @Index 的名称 / 表 / 列序逐字一致（check-index-drift 静态比对）。
 * up/down 全部 IF [NOT] EXISTS，迁移幂等。
 */
export class CreateAgentToolPermissionRules1790000000353 implements MigrationInterface {
  name = "CreateAgentToolPermissionRules1790000000353";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_tool_permission_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scopeType" varchar(16) NOT NULL,
        "scopeId" varchar(128) NULL,
        "toolPattern" varchar(200) NOT NULL,
        "ruleContent" varchar(500) NULL,
        "behavior" varchar(8) NOT NULL,
        "priority" int NOT NULL DEFAULT 0,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdBy" varchar(128) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_tool_permission_rules_scopeType"
          CHECK ("scopeType" IN ('global', 'project', 'employee')),
        CONSTRAINT "chk_agent_tool_permission_rules_behavior"
          CHECK ("behavior" IN ('allow', 'ask', 'deny')),
        CONSTRAINT "chk_agent_tool_permission_rules_scope"
          CHECK (
            ("scopeType" = 'global' AND "scopeId" IS NULL)
            OR ("scopeType" <> 'global' AND "scopeId" IS NOT NULL)
          )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_tool_permission_rules_scope"
        ON "agent_tool_permission_rules" ("scopeType", "scopeId", "enabled")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_tool_permission_rules_pattern"
        ON "agent_tool_permission_rules" ("toolPattern")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_tool_permission_rules_pattern"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_tool_permission_rules_scope"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "agent_tool_permission_rules"`,
    );
  }
}
