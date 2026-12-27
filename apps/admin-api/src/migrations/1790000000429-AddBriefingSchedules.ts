import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 定时主动运维简报与订阅投递引擎（`briefing_schedules` 表）。
 *
 * 覆盖四类平台运行态主动简报（严控零 OA 漂移，聚焦运维/自动化/成本/值守）：
 *  - `ops_briefing`：自动化任务、Agent 会话、值守触发与审批积压综合态势；
 *  - `cost_anomaly`：AI 调用量与 Token 异动、配额拒单及预算超限归因；
 *  - `failure_pareto`：任务失败帕累托（80/20 高频故障任务与错误成因分布）；
 *  - `duty_summary`：数字员工值守运行、待审积压与值班会话汇总。
 *
 * 索引约束说明：
 *  - 全部索引均以单行 DDL 声明，并与 `down()` 严格对称回收；
 *  - 实体 `BriefingSchedule` 不重复声明 `@Index`，避免 `check-index-drift` 漂移；
 *  - `created_by` 为 `integer`（与全仓 `users.id` 主键类型严格一致，绝不使用 `uuid`）。
 */
export class AddBriefingSchedules1790000000429 implements MigrationInterface {
  name = "AddBriefingSchedules1790000000429";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "briefing_schedules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(120) NOT NULL,
        "digest_kind" varchar(40) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "cron_expr" varchar(80) NOT NULL,
        "timezone" varchar(64) NOT NULL DEFAULT 'Asia/Shanghai',
        "window_hours" integer NOT NULL DEFAULT 24,
        "project_id" uuid NULL,
        "delivery_channel" varchar(32) NOT NULL,
        "delivery_target" varchar(512) NOT NULL,
        "only_if_anomalies" boolean NOT NULL DEFAULT false,
        "last_run_at" timestamptz NULL,
        "last_status" varchar(24) NULL,
        "last_summary" text NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_briefing_schedules_digest_kind"
          CHECK ("digest_kind" IN ('ops_briefing', 'cost_anomaly', 'failure_pareto', 'duty_summary')),
        CONSTRAINT "chk_briefing_schedules_delivery_channel"
          CHECK ("delivery_channel" IN ('inbox', 'webhook', 'im_route', 'email')),
        CONSTRAINT "chk_briefing_schedules_window_hours"
          CHECK ("window_hours" >= 1 AND "window_hours" <= 168),
        CONSTRAINT "chk_briefing_schedules_last_status"
          CHECK ("last_status" IS NULL OR "last_status" IN ('sent', 'skipped_quiet', 'failed', 'dry_run'))
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_briefing_schedules_enabled_kind" ON "briefing_schedules" ("enabled", "digest_kind")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_briefing_schedules_project_id" ON "briefing_schedules" ("project_id")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_briefing_schedules_created_at" ON "briefing_schedules" ("created_at" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_briefing_schedules_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_briefing_schedules_project_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_briefing_schedules_enabled_kind"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "briefing_schedules"`);
  }
}
