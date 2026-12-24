import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 10 (R47)：个人自动化 cron 真调度计划表（迁移时间戳 317）。
 *
 * 一行 = 一条 `triggerType = 'schedule'` 个人自动化规则的调度状态
 * （按 `automationId` 唯一；规则删除时外键级联删除计划）。
 *  - `cron` varchar(120)：已通过严格 5 字段语法校验的 cron 表达式；
 *  - `nextRunAt`：到期认领依据；`runDue` 用条件 UPDATE + `FOR UPDATE SKIP LOCKED`
 *    原子认领并推进到下一落点，多副本 / 多 Leader 不重复执行；
 *  - `lastStatus` 仅 `ok | failed`（可空，CHECK 约束）；
 *  - `idx_personal_automation_schedules_due` 服务每分钟到期扫描主路径。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreatePersonalAutomationSchedules1790000000317 implements MigrationInterface {
  name = "CreatePersonalAutomationSchedules1790000000317";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "personal_automation_schedules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "automationId" uuid NOT NULL,
        "ownerUserId" varchar(64) NOT NULL,
        "cron" varchar(120) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "nextRunAt" timestamptz NOT NULL,
        "lastRunAt" timestamptz NULL,
        "lastStatus" varchar(16) NULL,
        "lastError" text NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_personal_automation_schedules_last_status"
          CHECK ("lastStatus" IS NULL OR "lastStatus" IN ('ok', 'failed')),
        CONSTRAINT "fk_personal_automation_schedules_automation"
          FOREIGN KEY ("automationId") REFERENCES "personal_automations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_personal_automation_schedules_automation"
        ON "personal_automation_schedules" ("automationId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_personal_automation_schedules_due"
        ON "personal_automation_schedules" ("enabled", "nextRunAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_personal_automation_schedules_due"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_personal_automation_schedules_automation"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "personal_automation_schedules"`,
    );
  }
}
