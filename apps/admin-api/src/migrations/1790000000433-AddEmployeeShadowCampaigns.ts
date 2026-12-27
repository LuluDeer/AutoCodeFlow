import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 数字员工灰度影子演练（Shadow-Run）与差异比对表（迁移 433）。
 *
 * 两张表：
 *  - `employee_shadow_campaigns`：定义生产版本与候选版本的对照演练活动，含采样率、
 *    流量来源过滤、最大演练样本上限（`max_shadow_runs`）、写操作拦截开关
 *    （`intercept_mutating_tools`）与生命周期状态；
 *  - `employee_shadow_comparisons`：记录单次对照样本的生产与影子意图工具调用轨迹、
 *    确定性差异分值与结构化摘要、人工裁决（`verdict`）及复核备注。
 *
 * 约定：
 *  - `created_by` / `reviewed_by` 为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL）；
 *  - 全部索引均在本迁移 DDL 声明，实体类不挂 `@Index`（避免 index-drift 误报）；
 *  - `up()` / `down()` 严格对称且幂等（`IF [NOT] EXISTS`，无 `CONCURRENTLY`）。
 */
export class AddEmployeeShadowCampaigns1790000000433 implements MigrationInterface {
  name = "AddEmployeeShadowCampaigns1790000000433";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_shadow_campaigns" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL,
        "name" varchar(120) NOT NULL,
        "prod_version_id" uuid NOT NULL,
        "candidate_version_id" uuid NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'active',
        "sample_rate" numeric(4,3) NOT NULL DEFAULT 1.0,
        "sources" jsonb NOT NULL DEFAULT '["inbound_trigger","scheduled_trigger","duty_patrol"]'::jsonb,
        "max_shadow_runs" integer NOT NULL DEFAULT 50,
        "intercept_mutating_tools" boolean NOT NULL DEFAULT true,
        "expires_at" timestamptz NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_shadow_campaigns_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_employee_shadow_campaigns_distinct_versions"
          CHECK ("prod_version_id" <> "candidate_version_id"),
        CONSTRAINT "chk_employee_shadow_campaigns_status"
          CHECK ("status" IN ('active', 'paused', 'completed', 'promoted', 'aborted')),
        CONSTRAINT "chk_employee_shadow_campaigns_sample_rate"
          CHECK ("sample_rate" >= 0 AND "sample_rate" <= 1),
        CONSTRAINT "chk_employee_shadow_campaigns_sources_array"
          CHECK (jsonb_typeof("sources") = 'array'),
        CONSTRAINT "chk_employee_shadow_campaigns_max_runs"
          CHECK ("max_shadow_runs" >= 1)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shadow_campaigns_emp_status_created"
        ON "employee_shadow_campaigns" ("employee_id", "status", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shadow_campaigns_emp_versions"
        ON "employee_shadow_campaigns" ("employee_id", "prod_version_id", "candidate_version_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_shadow_comparisons" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "campaign_id" uuid NOT NULL,
        "source_event_ref" varchar(160) NOT NULL,
        "prod_session_id" uuid NULL,
        "shadow_session_id" uuid NULL,
        "prod_tool_calls" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "shadow_intended_tool_calls" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "divergence_score" numeric(4,3) NOT NULL DEFAULT 0,
        "divergence_summary" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "verdict" varchar(24) NOT NULL DEFAULT 'pending',
        "reviewer_note" varchar(500) NULL,
        "reviewed_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_employee_shadow_comparisons_campaign"
          FOREIGN KEY ("campaign_id") REFERENCES "employee_shadow_campaigns" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "chk_employee_shadow_comparisons_source_ref_nonempty"
          CHECK (char_length(btrim("source_event_ref")) >= 1),
        CONSTRAINT "chk_employee_shadow_comparisons_prod_tools_array"
          CHECK (jsonb_typeof("prod_tool_calls") = 'array'),
        CONSTRAINT "chk_employee_shadow_comparisons_shadow_tools_array"
          CHECK (jsonb_typeof("shadow_intended_tool_calls") = 'array'),
        CONSTRAINT "chk_employee_shadow_comparisons_divergence_score"
          CHECK ("divergence_score" >= 0 AND "divergence_score" <= 1),
        CONSTRAINT "chk_employee_shadow_comparisons_summary_object"
          CHECK (jsonb_typeof("divergence_summary") = 'object'),
        CONSTRAINT "chk_employee_shadow_comparisons_verdict"
          CHECK ("verdict" IN ('pending', 'better', 'equivalent', 'regressed'))
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shadow_comparisons_campaign_created"
        ON "employee_shadow_comparisons" ("campaign_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_shadow_comparisons_campaign_verdict"
        ON "employee_shadow_comparisons" ("campaign_id", "verdict")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shadow_comparisons_campaign_verdict"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shadow_comparisons_campaign_created"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "employee_shadow_comparisons"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shadow_campaigns_emp_versions"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_shadow_campaigns_emp_status_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_shadow_campaigns"`);
  }
}
