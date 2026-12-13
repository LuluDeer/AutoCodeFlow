import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * P1 S2 · 主脑裁决（employee_decision，任务书 §2.2 / §5.4）。
 *
 * DDL 逐字采用任务书 §2.2（含 `needs_human`），只补 `IF NOT EXISTS` 与 down。
 * 两个部分索引分别服务「待裁决队列」与「SLA 扫描」；`clone_id` / `thread_id`
 * 为 `ON DELETE SET NULL`——删分身/会话不删裁决历史。
 *
 * `options` jsonb 存候选项；调用侧有 evidence 时在**同一列**写
 * `{v:1,options:[...],evidence:[...]}` 信封（DDL 冻结 16 列，不新增 evidence 列），
 * API 读面用 `normalizeDecisionPayload` 拆成两个纯数组。
 *
 * up/down 均可重复执行。
 */
export class AddEmployeeDecision1790000000232 implements MigrationInterface {
  name = "AddEmployeeDecision1790000000232";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_decision" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "clone_id" uuid NULL REFERENCES "employee_clone"("id") ON DELETE SET NULL,
        "thread_id" uuid NULL REFERENCES "agent_thread"("id") ON DELETE SET NULL,
        "kind" varchar(16) NOT NULL,
        "subject_type" varchar(32) NOT NULL,
        "subject_id" varchar(128) NOT NULL,
        "question" text NOT NULL,
        "options" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "chosen" varchar(128) NULL,
        "rationale" text NULL,
        "policy_version" varchar(64) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'proposed',
        "decided_by" varchar(16) NULL,
        "needs_human" boolean NOT NULL DEFAULT false,
        "sla_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "decided_at" timestamptz NULL,
        CONSTRAINT "chk_employee_decision_kind" CHECK (kind IN ('fact','strategy')),
        CONSTRAINT "chk_employee_decision_status" CHECK (status IN ('proposed','decided','applied','superseded')),
        CONSTRAINT "chk_employee_decision_decided_by" CHECK (decided_by IS NULL OR decided_by IN ('brain','human'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_decision_pending"
        ON "employee_decision" ("employee_id", "status") WHERE status = 'proposed'
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_decision_sla"
        ON "employee_decision" ("sla_at") WHERE status = 'proposed'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_employee_decision_sla"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_decision_pending"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_decision"`);
  }
}
