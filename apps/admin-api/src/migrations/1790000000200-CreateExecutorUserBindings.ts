import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Round3 D1：新建 executor_user_bindings（设备-用户关联表）。
 *
 * 设计要点：
 * - (executorId,userId) UNIQUE：同一用户在同一设备只有一条关联，绑定服务据此
 *   做幂等 upsert；不设单列 ownerUserId，支持多用户共设备 / 单用户多设备；
 * - executorId → executors(id) ON DELETE CASCADE：设备删除时关联行随之清理；
 * - userId → users(id) ON DELETE CASCADE：users.id 为 integer（对齐
 *   project_members.userId 的类型），用户删除时其关联一并回收，避免悬垂绑定
 *   在 ownership guard 里被当作有效授权；
 * - source varchar(16) 值域 login | direct（与实体 ExecutorBindingSource 同口径），
 *   不用 PG 原生 enum，避免加值的 DDL 不可逆；
 * - IDX_executor_user_bindings_userId 支撑 listUserExecutors(userId)。
 *
 * 幂等：CREATE TABLE / CREATE INDEX 均带 IF NOT EXISTS；down 完整 DROP。
 */
export class CreateExecutorUserBindings1790000000200 implements MigrationInterface {
  name = "CreateExecutorUserBindings1790000000200";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "executor_user_bindings" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "executorId" uuid NOT NULL,
        "userId" integer NOT NULL,
        "source" varchar(16) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_executor_user_bindings" PRIMARY KEY ("id"),
        CONSTRAINT "uq_executor_user_bindings_executor_user" UNIQUE ("executorId", "userId"),
        CONSTRAINT "fk_executor_user_bindings_executorId"
          FOREIGN KEY ("executorId") REFERENCES "executors"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_executor_user_bindings_userId"
          FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_executor_user_bindings_userId"
      ON "executor_user_bindings" ("userId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_executor_user_bindings_userId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "executor_user_bindings"`);
  }
}
