import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 员工主动汇报（Phase 3 最小主动闭环）：两张表的唯一 DDL 事实源。
 *
 * ## 为什么是两张表，而不是一张
 *
 *   · `employee_proactive_report` —— **每次汇报尝试**的落痕（含被抑制的那几次）。
 *     「超限不发送」必须留下可查记录，否则等于静默丢弃；抑制原因写在
 *     `status` + `suppress_reason` 上，与真正发出去的行**同表同形状**，
 *     查询方不需要 union 两张表。
 *   · `employee_proactive_mute` —— 用户级静音开关（员工 × 用户 一格）。
 *     开关是**长期偏好**，与一次汇报记录的生命周期完全不同，故分表。
 *
 * ## 索引口径
 *
 *   · `idx_employee_proactive_report_window`：24 小时频率上限的计数查询
 *     （`employee_id` + `user_id` + `status` + `created_at DESC`）逐列命中；
 *   · `idx_employee_proactive_report_user_created`：用户读面（我的汇报列表）；
 *   · `uq_employee_proactive_report_subject`：**部分唯一索引**（`subject_id` 非空时
 *     生效）—— 同一 (员工, 用户, 信号, 主体) 只落一行，让「扫描器每 10 分钟重新
 *     推导同一批失败工作项」不会变成每轮一条重复记录。冲突 23505 由服务层翻译成
 *     「已汇报过（跳过）」，不依赖先查后写的竞态窗口；
 *   · `uq_employee_proactive_mute_scope`：员工 × 用户唯一，静音开关是 upsert 语义。
 *
 * up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序拆索引再拆表。
 * 存量零回填——本表只记录迁移上线后的主动汇报动作。
 */
export class CreateEmployeeProactiveReport1790000000252 implements MigrationInterface {
  name = "CreateEmployeeProactiveReport1790000000252";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_proactive_report" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL
          REFERENCES "employee"("id") ON DELETE CASCADE,
        "user_id" int NOT NULL
          REFERENCES "users"("id") ON DELETE CASCADE,
        "signal" varchar(32) NOT NULL,
        "report_class" varchar(16) NOT NULL,
        "subject_id" varchar(128) NULL,
        "title" varchar(200) NOT NULL,
        "body" text NOT NULL,
        "status" varchar(32) NOT NULL,
        "suppress_reason" varchar(200) NULL,
        "window_started_at" timestamptz NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_proactive_report_window"
        ON "employee_proactive_report"
          ("employee_id", "user_id", "status", "created_at" DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_proactive_report_user_created"
        ON "employee_proactive_report" ("user_id", "created_at" DESC)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_proactive_report_subject"
        ON "employee_proactive_report"
          ("employee_id", "user_id", "signal", "subject_id")
        WHERE "subject_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_proactive_mute" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL
          REFERENCES "employee"("id") ON DELETE CASCADE,
        "user_id" int NOT NULL
          REFERENCES "users"("id") ON DELETE CASCADE,
        "muted" boolean NOT NULL DEFAULT false,
        "updated_by" varchar(64) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_proactive_mute_scope"
        ON "employee_proactive_mute" ("employee_id", "user_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_proactive_mute_user"
        ON "employee_proactive_mute" ("user_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_proactive_mute_user"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_proactive_mute_scope"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_proactive_mute"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_proactive_report_subject"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_proactive_report_user_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_proactive_report_window"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_proactive_report"`);
  }
}
