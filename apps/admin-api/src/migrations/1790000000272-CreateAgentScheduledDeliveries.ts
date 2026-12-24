import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W3-3：Agent 自有定时任务投递表 `agent_scheduled_deliveries`。
 *
 * 一条记录 = 一条到点向某个 Agent 会话投递指令的定时任务（once / cron）。
 * 扫描器到点复用既有「追加用户消息 + 入队」链路，不直写运行态。
 *
 * ## 列与约束取舍
 *
 * - `status` 值域封闭在 `active|paused|completed|disabled_error`（varchar + CHECK，
 *   不用 PG enum——同 employee 系列）；`scheduleType` 封闭在 `once|cron`。
 * - `createdBy` 是主体令牌（`user:<id>` / `system:*`），只留痕、无外键。
 * - 约束：once 必须有 `runAt`；cron 必须有 `cronExpression`（CHECK 兜底，service
 *   层先做非法表达式拒绝）。
 *
 * ## 零回填
 *
 * 新表，无存量行。up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆
 * 索引再拆表。
 */
export class CreateAgentScheduledDeliveries1790000000272 implements MigrationInterface {
  name = "CreateAgentScheduledDeliveries1790000000272";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_scheduled_deliveries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "createdBy" varchar(64) NULL,
        "prompt" text NOT NULL,
        "scheduleType" varchar(16) NOT NULL,
        "runAt" timestamptz NULL,
        "cronExpression" varchar(128) NULL,
        "timezone" varchar(64) NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "nextRunAt" timestamptz NULL,
        "lastRunAt" timestamptz NULL,
        "lastDeliveredAt" timestamptz NULL,
        "status" varchar(20) NOT NULL DEFAULT 'active',
        "lastError" text NULL,
        "failureCount" integer NOT NULL DEFAULT 0,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_scheduled_deliveries_status" CHECK (
          "status" IN ('active','paused','completed','disabled_error')
        ),
        CONSTRAINT "chk_agent_scheduled_deliveries_scheduleType" CHECK (
          "scheduleType" IN ('once','cron')
        ),
        CONSTRAINT "chk_agent_scheduled_deliveries_once" CHECK (
          "scheduleType" = 'once' AND "runAt" IS NOT NULL
          OR "scheduleType" = 'cron' AND "cronExpression" IS NOT NULL
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_scheduled_deliveries_due"
        ON "agent_scheduled_deliveries" ("status", "enabled", "nextRunAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_scheduled_deliveries_sessionId"
        ON "agent_scheduled_deliveries" ("sessionId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_scheduled_deliveries_createdBy"
        ON "agent_scheduled_deliveries" ("createdBy")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_scheduled_deliveries_createdBy"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_scheduled_deliveries_sessionId"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_scheduled_deliveries_due"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "agent_scheduled_deliveries"`,
    );
  }
}
