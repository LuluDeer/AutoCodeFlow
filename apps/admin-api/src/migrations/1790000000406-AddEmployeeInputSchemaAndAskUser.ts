import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W47-5（UX-F5）：数字员工结构化启动参数 Schema + 会话内交互提问工具（`ask_user` Elicitation）。
 *
 * 1. 为 `employee_version` 表增量添加可空列 `input_schema jsonb NULL`，用于承载员工启动前
 *    的结构化参数表单定义（环境枚举、日期、开关、必填项与默认值等），不影响存量版本行；
 * 2. 新建 `agent_ask_user_prompts` 表，承载数字员工在运行中向用户抛出的结构化提问卡片
 *    （单选 / 多选 / 开关 / 短文本）及原子冻结后的回答记录：
 *    - `session_id` (uuid NOT NULL) + 复合索引支持按会话高效列举待答/已答卡片；
 *    - `answered_by` (integer NULL) 对齐本仓 `users.id` 物理类型（integer）；
 *    - `status` 封闭为 `'pending' | 'answered' | 'cancelled' | 'expired'`。
 *
 * 幂等与可回滚：up / down 全部使用 `IF NOT EXISTS` / `IF EXISTS`，可重复安全执行。
 */
export class AddEmployeeInputSchemaAndAskUser1790000000406 implements MigrationInterface {
  name = "AddEmployeeInputSchemaAndAskUser1790000000406";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_version"
        ADD COLUMN IF NOT EXISTS "input_schema" jsonb NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_ask_user_prompts" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "tool_call_id" varchar(128) NULL,
        "title" varchar(200) NOT NULL,
        "description" varchar(500) NULL,
        "questions" jsonb NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "answers" jsonb NULL,
        "answered_by" integer NULL,
        "answered_at" timestamptz NULL,
        "expires_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_agent_ask_user_prompts" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_ask_user_prompts_status"
          CHECK ("status" IN ('pending', 'answered', 'cancelled', 'expired'))
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_ask_user_prompts_session_id"
        ON "agent_ask_user_prompts" ("session_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_ask_user_prompts_session_status"
        ON "agent_ask_user_prompts" ("session_id", "status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_ask_user_prompts_session_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_ask_user_prompts_session_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_ask_user_prompts"`);
    await queryRunner.query(`
      ALTER TABLE "employee_version"
        DROP COLUMN IF EXISTS "input_schema"
    `);
  }
}
