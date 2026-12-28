import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 审批 SLA 分级升级与自动催办规则表（迁移 427）。
 *
 * 表 `approval_escalation_rules`：
 *  - 支持按优先级（`priority` 越小越优先）、项目作用域（`project_id`）、
 *    风险等级集合（`risk_levels`）与工具通配模式（`tool_pattern`）匹配待审批单；
 *  - `tiers` 为升序分级升级阶梯（tier 1/2/3，`afterMinutes` 1..10080，
 *    目标类型 `user|role|oncall|channel`，动作 `notify|reassign|auto_expire`）；
 *  - `quiet_hours` 为可选静默时段配置（IANA 时区 + 起止小时 + 非严重延后策略）。
 *
 * 字段与索引纪律：
 *  - `created_by` 采用 `integer NULL`，严格对齐本仓 `users.id`（SERIAL）与
 *    `AuthUser.id`（number）主键类型，绝不使用 uuid；
 *  - 所有索引均在本迁移 DDL 声明，实体类不挂 `@Index`（避免 `check-index-drift`
 *    把 snake_case 物理列名与 camelCase 属性名误报为漂移）；
 *  - `up()` / `down()` 严格对称且幂等（`IF [NOT] EXISTS`，无 `CONCURRENTLY`）。
 */
export class AddApprovalEscalationRules1790000000427 implements MigrationInterface {
  name = "AddApprovalEscalationRules1790000000427";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "approval_escalation_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(120) NOT NULL,
        "description" text NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "priority" integer NOT NULL DEFAULT 100,
        "project_id" uuid NULL,
        "risk_levels" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "tool_pattern" varchar(160) NULL,
        "tiers" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "quiet_hours" jsonb NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_approval_escalation_rules_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_approval_escalation_rules_priority_range"
          CHECK ("priority" >= 0 AND "priority" <= 10000),
        CONSTRAINT "chk_approval_escalation_rules_risk_levels_arr"
          CHECK (jsonb_typeof("risk_levels") = 'array'),
        CONSTRAINT "chk_approval_escalation_rules_tiers_arr"
          CHECK (jsonb_typeof("tiers") = 'array'),
        CONSTRAINT "chk_approval_escalation_rules_quiet_hours_obj"
          CHECK (
            "quiet_hours" IS NULL
            OR jsonb_typeof("quiet_hours") = 'object'
          )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_escalation_rules_enabled_priority"
        ON "approval_escalation_rules" ("enabled", "priority" ASC, "created_at" ASC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_escalation_rules_project_id"
        ON "approval_escalation_rules" ("project_id")
        WHERE "project_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_escalation_rules_project_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_escalation_rules_enabled_priority"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "approval_escalation_rules"`);
  }
}
