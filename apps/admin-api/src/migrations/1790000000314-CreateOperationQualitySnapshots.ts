import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W9-6：客观运行质量汇总快照（`operation_quality_snapshots`）。
 *
 * 一行 = 一次基于真实执行记录（`task_executions` / `agent_tool_calls`）
 * 生成的周期质量快照，与人工评测集 `agent-evals` 并存：前者看线上事实，
 * 后者看版本回归。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）。
 *
 * 值域（CHECK 约束，代码白名单同口径）：
 *  - `scope` ∈ `all | project | user`；
 *  - `"periodEnd" > "periodStart"`；
 *  - `successRate` ∈ [0, 100]（numeric(5,2)）。
 *
 * 唯一性：`(scope, COALESCE("scopeId", ''), "periodStart")` 上的表达式唯一索引
 * 保证同范围同起点的快照仅有一份（PG 普通唯一索引对 NULL 不去重）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateOperationQualitySnapshots1790000000314 implements MigrationInterface {
  name = "CreateOperationQualitySnapshots1790000000314";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "operation_quality_snapshots" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scope" varchar(16) NOT NULL DEFAULT 'all',
        "scopeId" varchar(64) NULL,
        "periodStart" timestamptz NOT NULL,
        "periodEnd" timestamptz NOT NULL,
        "totalExecutions" int NOT NULL DEFAULT 0,
        "succeeded" int NOT NULL DEFAULT 0,
        "failed" int NOT NULL DEFAULT 0,
        "timeout" int NOT NULL DEFAULT 0,
        "successRate" numeric(5,2) NOT NULL DEFAULT 0,
        "avgDurationMs" int NULL,
        "topFailures" jsonb NOT NULL DEFAULT '[]',
        "degradedTools" jsonb NOT NULL DEFAULT '[]',
        "generatedByUserId" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_operation_quality_snapshots_scope"
          CHECK ("scope" IN ('all', 'project', 'user')),
        CONSTRAINT "chk_operation_quality_snapshots_period"
          CHECK ("periodEnd" > "periodStart"),
        CONSTRAINT "chk_operation_quality_snapshots_success_rate"
          CHECK ("successRate" >= 0 AND "successRate" <= 100)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_operation_quality_snapshots_scope_period"
        ON "operation_quality_snapshots" ("scope", COALESCE("scopeId", ''), "periodStart")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_operation_quality_snapshots_scope_period_start"
        ON "operation_quality_snapshots" ("scope", "scopeId", "periodStart")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_operation_quality_snapshots_created_at"
        ON "operation_quality_snapshots" ("createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_operation_quality_snapshots_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_operation_quality_snapshots_scope_period_start"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_operation_quality_snapshots_scope_period"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "operation_quality_snapshots"`,
    );
  }
}
