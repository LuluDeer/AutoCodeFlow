import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 扩展 `agent_session_folders` 为上下文承载型工作区文件夹（Context-Bearing Workspace Folders）。
 *
 * 在既有 `agent_session_folders` 表上幂等新增 8 个受治理的可继承上下文字段，
 * 全部兼容存量行（可空或带安全默认值，零回填、零外键、零 DML）：
 *  1. `system_prompt_override text NULL`：受控追加式文件夹系统指令层（服务/DTO 层硬上限 4,000 字符，永不覆盖管理员安全护栏）；
 *  2. `bound_kb_doc_ids jsonb NOT NULL DEFAULT '[]'::jsonb`：绑定的知识库文档 UUID 列表（最多 20 篇）；
 *  3. `kb_folder_prefix varchar(200) NULL`：绑定的知识库目录前缀；
 *  4. `default_model_ref varchar(160) NULL`：默认模型引用（别名或 provider/model）；
 *  5. `default_employee_id uuid NULL`：默认数字员工 ID；
 *  6. `default_executor_id uuid NULL`：默认执行器 ID；
 *  7. `default_working_dir varchar(512) NULL`：默认工作目录；
 *  8. `memory_mode varchar(24) NOT NULL DEFAULT 'inherit'`：记忆隔离模式（`inherit` | `folder_only` | `disabled`）。
 *
 * `up` / `down` 均幂等（`IF [NOT] EXISTS` + `pg_constraint` 探测），`down` 严格逆序拆约束与全部新增列。
 */
export class ExtendSessionFolderContext1790000000422 implements MigrationInterface {
  name = "ExtendSessionFolderContext1790000000422";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        ADD COLUMN IF NOT EXISTS "system_prompt_override" text NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        ADD COLUMN IF NOT EXISTS "bound_kb_doc_ids" jsonb NOT NULL DEFAULT '[]'::jsonb
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        ADD COLUMN IF NOT EXISTS "kb_folder_prefix" varchar(200) NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        ADD COLUMN IF NOT EXISTS "default_model_ref" varchar(160) NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        ADD COLUMN IF NOT EXISTS "default_employee_id" uuid NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        ADD COLUMN IF NOT EXISTS "default_executor_id" uuid NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        ADD COLUMN IF NOT EXISTS "default_working_dir" varchar(512) NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        ADD COLUMN IF NOT EXISTS "memory_mode" varchar(24) NOT NULL DEFAULT 'inherit'
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conname = 'chk_agent_session_folders_memory_mode'
            AND conrelid = '"agent_session_folders"'::regclass
        ) THEN
          ALTER TABLE "agent_session_folders"
            ADD CONSTRAINT "chk_agent_session_folders_memory_mode"
            CHECK ("memory_mode" IN ('inherit', 'folder_only', 'disabled'));
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conname = 'chk_agent_session_folders_bound_kb_doc_ids_array'
            AND conrelid = '"agent_session_folders"'::regclass
        ) THEN
          ALTER TABLE "agent_session_folders"
            ADD CONSTRAINT "chk_agent_session_folders_bound_kb_doc_ids_array"
            CHECK (jsonb_typeof("bound_kb_doc_ids") = 'array');
        END IF;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        DROP CONSTRAINT IF EXISTS "chk_agent_session_folders_bound_kb_doc_ids_array"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        DROP CONSTRAINT IF EXISTS "chk_agent_session_folders_memory_mode"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        DROP COLUMN IF EXISTS "memory_mode"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        DROP COLUMN IF EXISTS "default_working_dir"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        DROP COLUMN IF EXISTS "default_executor_id"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        DROP COLUMN IF EXISTS "default_employee_id"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        DROP COLUMN IF EXISTS "default_model_ref"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        DROP COLUMN IF EXISTS "kb_folder_prefix"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        DROP COLUMN IF EXISTS "bound_kb_doc_ids"
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_session_folders"
        DROP COLUMN IF EXISTS "system_prompt_override"
    `);
  }
}
