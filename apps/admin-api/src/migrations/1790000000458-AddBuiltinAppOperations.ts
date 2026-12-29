import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 60（R16 净室借鉴）：内置 App 绑定控制的幂等操作账本。
 *
 * `builtin_app_operations` 一行 = 一次带 `operationId` 的绑定请求的幂等事实：
 *  - `operation_id` 主键：同 id 同内容重放回放既有回执，不再变更；
 *  - `(subject_key, app_id, revision)` 部分唯一索引（仅 `result_status = 'applied'`）
 *    兜底乐观并发：同 subject 同 App 同 revision 只能有一个 applied，撞 23505
 *    的并发请求由服务层翻译成 `conflict`；
 *  - `(subject_key, app_id, revision)` 普通索引服务「按用户 + App 取最新 applied」读面；
 *  - `receipt` jsonb 保存对外回执原文，重放时逐字回放。
 *
 * up 全部 `IF NOT EXISTS` 幂等；down 逆序拆索引后拆表，可重复执行。
 */
export class AddBuiltinAppOperations1790000000458 implements MigrationInterface {
  name = "AddBuiltinAppOperations1790000000458";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "builtin_app_operations" (` +
        `"operation_id" varchar(128) NOT NULL, ` +
        `"subject_key" varchar(128) NOT NULL, ` +
        `"actor_user_id" integer NOT NULL, ` +
        `"app_id" varchar(120) NOT NULL, ` +
        `"session_id" uuid NULL, ` +
        `"request_digest" varchar(64) NOT NULL, ` +
        `"result_status" varchar(16) NOT NULL, ` +
        `"receipt" jsonb NOT NULL DEFAULT '{}'::jsonb, ` +
        `"revision" integer NOT NULL, ` +
        `"created_at" timestamptz NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "pk_builtin_app_operations" PRIMARY KEY ("operation_id")` +
        `)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_builtin_app_operations_subject_app" ` +
        `ON "builtin_app_operations" ("subject_key", "app_id", "revision")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_builtin_app_operations_applied_revision" ` +
        `ON "builtin_app_operations" ("subject_key", "app_id", "revision") ` +
        `WHERE "result_status" = 'applied'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_builtin_app_operations_applied_revision"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_builtin_app_operations_subject_app"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "builtin_app_operations"`);
  }
}
