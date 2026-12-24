import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W7-4：数字员工评测集与回归运行（`eval_datasets` / `eval_cases` /
 * `eval_runs` / `eval_case_results`，时间戳 307 见
 * `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 数据模型：
 *  - `eval_datasets`：评测集（team 全员可见 / private 仅创建者与管理员）；
 *  - `eval_cases`：评测用例（输入 / 期望输出 / 评分标准 / 权重 / 排序）；
 *  - `eval_runs`：一次回归运行（running / completed / cancelled，manual 模式）；
 *  - `eval_case_results`：运行时对每条用例的快照与人工提交结果，唯一
 *    `(runId, caseId)` 防止同一用例在一次运行里出现两条结果。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）。
 *
 * 值域（CHECK 约束，代码白名单同口径）：
 *  - `eval_datasets.scope` ∈ `private | team`；
 *  - `eval_cases.weight` ∈ [1, 100]；
 *  - `eval_runs.status` ∈ `running | completed | cancelled`；
 *  - `eval_runs.mode` ∈ `manual`；
 *  - `eval_case_results.score` 为 NULL 或 ∈ [0, 100]。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateAgentEvals1790000000307 implements MigrationInterface {
  name = "CreateAgentEvals1790000000307";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "eval_datasets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(160) NOT NULL,
        "description" text NULL,
        "scope" varchar(16) NOT NULL DEFAULT 'team',
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_eval_datasets_scope"
          CHECK ("scope" IN ('private', 'team'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_eval_datasets_name"
        ON "eval_datasets" ("name")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_datasets_created_by"
        ON "eval_datasets" ("createdByUserId")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "eval_cases" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "datasetId" uuid NOT NULL,
        "input" text NOT NULL,
        "expectedOutput" text NULL,
        "rubric" text NULL,
        "weight" int NOT NULL DEFAULT 1,
        "orderIndex" int NOT NULL DEFAULT 0,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_eval_cases_weight"
          CHECK ("weight" >= 1 AND "weight" <= 100)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_cases_dataset_order"
        ON "eval_cases" ("datasetId", "orderIndex")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "eval_runs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "datasetId" uuid NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'running',
        "mode" varchar(16) NOT NULL DEFAULT 'manual',
        "totalCases" int NOT NULL DEFAULT 0,
        "settledCases" int NOT NULL DEFAULT 0,
        "passedCases" int NOT NULL DEFAULT 0,
        "failedCases" int NOT NULL DEFAULT 0,
        "passRate" numeric(5,2) NULL,
        "note" varchar(500) NULL,
        "createdByUserId" varchar(64) NOT NULL,
        "startedAt" timestamptz NOT NULL DEFAULT now(),
        "completedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_eval_runs_status"
          CHECK ("status" IN ('running', 'completed', 'cancelled')),
        CONSTRAINT "chk_eval_runs_mode"
          CHECK ("mode" IN ('manual'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_runs_dataset_created"
        ON "eval_runs" ("datasetId", "createdAt")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "eval_case_results" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "runId" uuid NOT NULL,
        "caseId" uuid NOT NULL,
        "inputSnapshot" text NOT NULL,
        "expectedSnapshot" text NULL,
        "rubricSnapshot" text NULL,
        "weight" int NOT NULL DEFAULT 1,
        "actualOutput" text NULL,
        "passed" boolean NULL,
        "score" int NULL,
        "note" varchar(500) NULL,
        "settledAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_eval_case_results_run_case" UNIQUE ("runId", "caseId"),
        CONSTRAINT "chk_eval_case_results_score"
          CHECK ("score" IS NULL OR ("score" >= 0 AND "score" <= 100))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_case_results_run"
        ON "eval_case_results" ("runId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_eval_case_results_run"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "eval_case_results"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_eval_runs_dataset_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "eval_runs"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_eval_cases_dataset_order"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "eval_cases"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_eval_datasets_created_by"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_eval_datasets_name"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "eval_datasets"`);
  }
}
