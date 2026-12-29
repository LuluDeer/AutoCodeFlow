import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 59 / R16 净室借鉴：员工会话定时回流绑定列。
 *
 * `personal_automations."employee_session_id"` 可空 uuid：
 *  - NULL = 现有人建 / 简报自动化，语义逐字不变（到点仍走 `dispatchEvent`）；
 *  - 非 NULL = 员工在其会话内创建的定时（`triggerType = 'schedule'`），到期把
 *    `triggerConfig.prompt` 按原投递信封送回该会话，**不新建会话**；
 *  - 索引 `idx_personal_automations_employee_session` 服务「按会话列活跃定时 /
 *    计数上限」的读路径；
 *  - CHECK `chk_personal_automations_employee_session_schedule` 只允许 schedule
 *    触发器携带会话绑定（防止非定时规则被错误绑定后永远不投递）。
 *
 * ## 为什么不建外键
 *
 * 目标会话删除后必须仍能在到期时被观测为「漏送 / 失败」（`agent_gone`）：若挂
 * `ON DELETE SET NULL`，绑定会被静默抹掉并把规则退化成「人建自动化」，语义从
 * 「回流原会话」漂成「新建会话/站内通知」；若挂 `ON DELETE CASCADE`，定时本身
 * 会随会话一起消失，漏送证据也不复存在。故按迁移 1790000000381 对
 * `personal_automation_runs.sessionId` 的同款口径：uuid 列 + 运行期归属断言。
 *
 * ## 幂等与 down 对称
 *
 * up 全部 `IF NOT EXISTS` / 先 `DROP CONSTRAINT IF EXISTS` 再 `ADD CONSTRAINT`；
 * down 逆序拆索引、拆约束、拆列，可重复执行。
 */
export class AddPersonalAutomationEmployeeSession1790000000456 implements MigrationInterface {
  name = "AddPersonalAutomationEmployeeSession1790000000456";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "personal_automations" ADD COLUMN IF NOT EXISTS "employee_session_id" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" DROP CONSTRAINT IF EXISTS "chk_personal_automations_employee_session_schedule"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" ADD CONSTRAINT "chk_personal_automations_employee_session_schedule" ` +
        `CHECK ("employee_session_id" IS NULL OR "triggerType" = 'schedule')`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_personal_automations_employee_session" ` +
        `ON "personal_automations" ("employee_session_id", "ownerUserId", "enabled")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_personal_automations_employee_session"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" DROP CONSTRAINT IF EXISTS "chk_personal_automations_employee_session_schedule"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_automations" DROP COLUMN IF EXISTS "employee_session_id"`,
    );
  }
}
