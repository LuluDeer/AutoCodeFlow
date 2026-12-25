import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 19（w19-llm-judge）：评测自动评分、定时调度与阈值告警（迁移时间戳 342）。
 *
 * 新表：
 *  - `eval_judge_results`：LLM Judge 对单条评测结果的裁决（passed 可空 =
 *    模型输出不可解析时降级为未判定，不编造）；`caseResultId` 唯一，重评覆盖。
 *  - `eval_schedules`：评测集定时运行计划（cron / enabled / 最近与下次运行时刻）。
 *  - `eval_alert_rules`：阈值告警规则（datasetId + minPassRate + window）。
 *  - `eval_alerts`：触发后的告警行；`(ruleId, runId)` 唯一保证同一 run 只告警一次。
 *
 * 同时把 `eval_runs.mode` 的 CHECK 从仅 `manual` 扩为 `manual | auto`
 * （`EVAL_RUN_MODES` 常量同步加 auto）。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）；幂等：up/down 全部
 * `IF [NOT] EXISTS`，可重复执行。
 */
export class AddEvalJudgeSchedules1790000000342 implements MigrationInterface {
  name = "AddEvalJudgeSchedules1790000000342";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "eval_runs" DROP CONSTRAINT IF EXISTS "chk_eval_runs_mode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "eval_runs" ADD CONSTRAINT "chk_eval_runs_mode" CHECK ("mode" IN ('manual', 'auto'))`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "eval_judge_results" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "datasetId" uuid NOT NULL,
        "runId" uuid NOT NULL,
        "caseResultId" uuid NOT NULL,
        "passed" boolean NULL,
        "reason" text NULL,
        "evidenceQuote" text NULL,
        "judgeModel" varchar(128) NULL,
        "source" varchar(32) NOT NULL DEFAULT 'llm_judge',
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_eval_judge_results_case_result" UNIQUE ("caseResultId")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_judge_results_run"
        ON "eval_judge_results" ("runId")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "eval_schedules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "datasetId" uuid NOT NULL,
        "cron" varchar(64) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "lastRunAt" timestamptz NULL,
        "nextRunAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_schedules_dataset"
        ON "eval_schedules" ("datasetId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_schedules_due"
        ON "eval_schedules" ("enabled", "nextRunAt")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "eval_alert_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "datasetId" uuid NOT NULL,
        "minPassRate" numeric(5,2) NOT NULL,
        "window" int NOT NULL DEFAULT 1,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_eval_alert_rules_min_pass_rate"
          CHECK ("minPassRate" >= 0 AND "minPassRate" <= 100),
        CONSTRAINT "chk_eval_alert_rules_window"
          CHECK ("window" >= 1)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_alert_rules_dataset_enabled"
        ON "eval_alert_rules" ("datasetId", "enabled")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "eval_alerts" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "ruleId" uuid NOT NULL,
        "runId" uuid NOT NULL,
        "passRate" numeric(5,2) NOT NULL,
        "message" text NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "notified" boolean NOT NULL DEFAULT false,
        CONSTRAINT "uq_eval_alerts_rule_run" UNIQUE ("ruleId", "runId")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_alerts_run"
        ON "eval_alerts" ("runId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_alerts_created"
        ON "eval_alerts" ("createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_eval_alerts_created"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_eval_alerts_run"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "eval_alerts"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_eval_alert_rules_dataset_enabled"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "eval_alert_rules"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_eval_schedules_due"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_eval_schedules_dataset"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "eval_schedules"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_eval_judge_results_run"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "eval_judge_results"`);

    await queryRunner.query(
      `ALTER TABLE "eval_runs" DROP CONSTRAINT IF EXISTS "chk_eval_runs_mode"`,
    );
    await queryRunner.query(
      `UPDATE "eval_runs" SET "mode" = 'manual' WHERE "mode" = 'auto'`,
    );
    await queryRunner.query(
      `ALTER TABLE "eval_runs" ADD CONSTRAINT "chk_eval_runs_mode" CHECK ("mode" IN ('manual'))`,
    );
  }
}
