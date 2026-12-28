import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W44-16（r78 G8）：数字员工受控环境变量与凭据引用绑定表 `employee_env_bindings`。
 *
 * 同一岗位的数字员工跨版本共享一组受控业务端点、配置键与凭据引用
 * （例如 `ERP_API_BASE_URL`、`JIRA_PROJECT_KEY`、`REPORT_API_TOKEN -> ref:user_credential:<id>`）：
 *  - 归属 `employee_id`（不绑版本），换版本不重配；
 *  - `value_kind = 'plain_config'` 仅承载非敏感配置，服务层拒绝疑似密钥模式强迫走 `credential_ref`；
 *  - `value_kind = 'credential_ref'` 仅存 `user_credentials.id` 引用，不落明文密钥；
 *  - `credential_id` 外键 `ON DELETE SET NULL`：避免用户注销/清理凭据时级联失败，
 *    行留存并在读面/运行时标记为 `missing` 自动跳过并记审计警告；
 *  - `created_by` / `updated_by` 使用 `integer`（对应全仓 `users.id` SERIAL 主键，
 *    与迁移 `1790000000255` 注 ① 一致）；不建级联删除外键，管理员离职不影响组织岗位配置。
 *
 * 索引只在迁移 DDL 声明（实体不挂 `@Index`，与 `employee.entity.ts` / `employee_appointments`
 * 同款取舍，避免 snake_case 物理列与 camelCase 属性触发 index-drift 假漂移）。
 * up / down 均全量幂等（IF [NOT] EXISTS），可重复执行与对称回滚。
 */
export class AddEmployeeEnvBindings1790000000392 implements MigrationInterface {
  name = "AddEmployeeEnvBindings1790000000392";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_env_bindings" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL,
        "env_key" varchar(64) NOT NULL,
        "value_kind" varchar(24) NOT NULL,
        "plain_value" varchar(1000) NULL,
        "credential_id" uuid NULL,
        "description" varchar(240) NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "created_by" integer NOT NULL,
        "updated_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_employee_env_bindings" PRIMARY KEY ("id"),
        CONSTRAINT "fk_employee_env_bindings_employee"
          FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_employee_env_bindings_credential"
          FOREIGN KEY ("credential_id") REFERENCES "user_credentials"("id") ON DELETE SET NULL,
        CONSTRAINT "chk_employee_env_bindings_env_key"
          CHECK ("env_key" ~ '^[A-Z][A-Z0-9_]{1,63}$'),
        CONSTRAINT "chk_employee_env_bindings_value_kind"
          CHECK ("value_kind" IN ('plain_config', 'credential_ref')),
        CONSTRAINT "chk_employee_env_bindings_payload"
          CHECK (
            ("value_kind" = 'plain_config' AND "plain_value" IS NOT NULL AND "credential_id" IS NULL)
            OR
            ("value_kind" = 'credential_ref' AND "plain_value" IS NULL)
          )
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_env_bindings_employee_key"
        ON "employee_env_bindings" ("employee_id", "env_key")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_env_bindings_employee_id"
        ON "employee_env_bindings" ("employee_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_env_bindings_credential_id"
        ON "employee_env_bindings" ("credential_id")
        WHERE "credential_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_env_bindings_credential_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_env_bindings_employee_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_env_bindings_employee_key"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_env_bindings"`);
  }
}
