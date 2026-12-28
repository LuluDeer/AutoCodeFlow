import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W7-9：合规巡检（检查项模板 + 巡检运行 + 逐项结果）三张表。
 *
 * 表口径（迁移 312，见 docs/PLAN-CLAIMS.md 时间戳分配表）：
 *  - `compliance_check_templates`：管理员维护的巡检模板；`items` JSONB 存
 *    `[{ key, title, description?, severity: 'low'|'medium'|'high' }]`；
 *    `name` 唯一索引兜并发重名；
 *  - `compliance_check_runs`：一次巡检运行；`templateName` 是发起时刻的快照，
 *    模板后续改名 / 删除都不影响历史运行；状态只允许 `in_progress | completed`；
 *  - `compliance_check_results`：按模板项快照生成的结果行，`(runId, itemKey)`
 *    唯一；`passed` 三态（null = 未填写，true = 通过，false = 不通过）。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 * 归属口径：`createdByUserId` / `startedByUserId` / `checkedByUserId` 存
 * varchar(64)（与 users.id 同值，兼容未来外部目录主体），读写按当前 JWT 用户隔离。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`；down 逆序先拆索引再拆表。
 */
export class CreateComplianceChecks1790000000312 implements MigrationInterface {
  name = "CreateComplianceChecks1790000000312";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "compliance_check_templates" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(160) NOT NULL,
        "description" text NULL,
        "category" varchar(64) NULL,
        "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_compliance_check_templates_name"
        ON "compliance_check_templates" ("name")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_compliance_check_templates_enabled_created"
        ON "compliance_check_templates" ("enabled", "createdAt")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "compliance_check_runs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "templateId" uuid NOT NULL,
        "templateName" varchar(160) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'in_progress',
        "totalItems" int NOT NULL DEFAULT 0,
        "passedItems" int NOT NULL DEFAULT 0,
        "failedItems" int NOT NULL DEFAULT 0,
        "startedByUserId" varchar(64) NOT NULL,
        "startedAt" timestamptz NOT NULL DEFAULT now(),
        "completedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_compliance_check_runs_status"
          CHECK ("status" IN ('in_progress', 'completed'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_compliance_check_runs_template_created"
        ON "compliance_check_runs" ("templateId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_compliance_check_runs_starter_created"
        ON "compliance_check_runs" ("startedByUserId", "createdAt")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "compliance_check_results" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "runId" uuid NOT NULL,
        "itemKey" varchar(120) NOT NULL,
        "title" varchar(200) NOT NULL,
        "description" text NULL,
        "severity" varchar(16) NOT NULL,
        "passed" boolean NULL,
        "note" text NULL,
        "evidence" varchar(1000) NULL,
        "checkedByUserId" varchar(64) NULL,
        "checkedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_compliance_check_results_severity"
          CHECK ("severity" IN ('low', 'medium', 'high'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_compliance_check_results_run_item"
        ON "compliance_check_results" ("runId", "itemKey")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_compliance_check_results_run"
        ON "compliance_check_results" ("runId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_compliance_check_results_run"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_compliance_check_results_run_item"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "compliance_check_results"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_compliance_check_runs_starter_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_compliance_check_runs_template_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "compliance_check_runs"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_compliance_check_templates_enabled_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_compliance_check_templates_name"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "compliance_check_templates"`,
    );
  }
}
