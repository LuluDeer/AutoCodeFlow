import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W7-10：个人自动化规则与运行记录表（`personal_automations` /
 * `personal_automation_runs`，时间戳 313 见迁移时间戳分配表）。
 *
 * 表 1 `personal_automations`：一行 = 某用户的一条「当…则…」规则。
 *  - `ownerUserId` varchar(64)（与 JWT 用户 id 字符串形态比较）；
 *  - `triggerType` 仅 task_failed / approval_pending / mention / schedule /
 *    manual（CHECK）；`triggerConfig` / `actionConfig` 为 jsonb，本轮只存不调度；
 *  - `actionType` 仅 notify / record（CHECK）；
 *  - `enabled` 默认 true，`lastRunAt` 可空，`runCount` 默认 0。
 *
 * 表 2 `personal_automation_runs`：一行 = 规则的一次执行记录。
 *  - `automationId` 为规则 id（不建外键，删除由服务层事务级联清 runs）；
 *  - `status` 仅 ok / failed / skipped（CHECK）；
 *  - `detail` varchar(500) 可空；`payload` jsonb 默认 '{}'；
 *  - `startedAt` / `finishedAt` / `createdAt` 默认 now()。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 索引：
 *  - `idx_personal_automations_owner_created`：按所有者 + 创建时间（列表主路径）；
 *  - `idx_personal_automations_owner_enabled_trigger`：dispatchEvent 匹配
 *    （owner + enabled + triggerType）；
 *  - `idx_personal_automation_runs_automation_created`：单规则运行记录分页；
 *  - `idx_personal_automation_runs_owner_created`：当前用户全部运行记录分页。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreatePersonalAutomations1790000000313 implements MigrationInterface {
  name = "CreatePersonalAutomations1790000000313";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "personal_automations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(160) NOT NULL,
        "description" text NULL,
        "ownerUserId" varchar(64) NOT NULL,
        "triggerType" varchar(32) NOT NULL,
        "triggerConfig" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "actionType" varchar(32) NOT NULL,
        "actionConfig" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "enabled" boolean NOT NULL DEFAULT true,
        "lastRunAt" timestamptz NULL,
        "runCount" int NOT NULL DEFAULT 0,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_personal_automations_trigger_type"
          CHECK ("triggerType" IN ('task_failed', 'approval_pending', 'mention', 'schedule', 'manual')),
        CONSTRAINT "chk_personal_automations_action_type"
          CHECK ("actionType" IN ('notify', 'record'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_personal_automations_owner_created"
        ON "personal_automations" ("ownerUserId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_personal_automations_owner_enabled_trigger"
        ON "personal_automations" ("ownerUserId", "enabled", "triggerType")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "personal_automation_runs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "automationId" uuid NOT NULL,
        "ownerUserId" varchar(64) NOT NULL,
        "triggerType" varchar(32) NOT NULL,
        "actionType" varchar(32) NOT NULL,
        "status" varchar(16) NOT NULL,
        "detail" varchar(500) NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "startedAt" timestamptz NOT NULL DEFAULT now(),
        "finishedAt" timestamptz NOT NULL DEFAULT now(),
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_personal_automation_runs_status"
          CHECK ("status" IN ('ok', 'failed', 'skipped'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_personal_automation_runs_automation_created"
        ON "personal_automation_runs" ("automationId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_personal_automation_runs_owner_created"
        ON "personal_automation_runs" ("ownerUserId", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_personal_automation_runs_owner_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_personal_automation_runs_automation_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "personal_automation_runs"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_personal_automations_owner_enabled_trigger"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_personal_automations_owner_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "personal_automations"`);
  }
}
