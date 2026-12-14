import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 会话归档切片：数字员工会话的确定性归档表（时间戳 241 已在
 * PLAN-CLAIMS 预留，不复用/不改认领板）。
 *
 * 一行 = 一个 `agent_thread` 的归档快照：`employee_id` / `clone_id` /
 * `user_id` 从 thread 行冻结点复制，`session_id` 指向会话本体（不建 FK，
 * 会话可被独立保留策略回收），`thread_id` 唯一——**一个线程只归档一次**。
 * `summary` 由服务层确定性生成（员工名 + 线程状态 + 创建时间 + 会话标题），
 * 或在创建时由调用方显式提供（≤4000 字），全程不调 LLM。
 *
 * up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序拆索引再拆表。
 * 存量零回填——本表只记录迁移上线后的新归档动作。
 */
export class CreateEmployeeSessionArchive1790000000241 implements MigrationInterface {
  name = "CreateEmployeeSessionArchive1790000000241";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_session_archive" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL
          REFERENCES "employee"("id") ON DELETE RESTRICT,
        "clone_id" uuid NULL
          REFERENCES "employee_clone"("id") ON DELETE SET NULL,
        "user_id" int NULL
          REFERENCES "users"("id") ON DELETE SET NULL,
        "session_id" uuid NOT NULL,
        "thread_id" uuid NOT NULL,
        "summary" text NOT NULL,
        "archived_at" timestamptz NOT NULL DEFAULT now(),
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    // 一个线程只归档一次：并发双建由这条唯一索引仲裁为 23505，服务层翻译成
    // EMPLOYEE_SESSION_ALREADY_ARCHIVED（409），不依赖先查后写的竞态窗口。
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_session_archive_thread"
        ON "employee_session_archive" ("thread_id")
    `);
    // 列表按 employee_id / user_id 过滤，与 agent_thread 同款索引口径。
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_session_archive_employee"
        ON "employee_session_archive" ("employee_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_session_archive_user"
        ON "employee_session_archive" ("user_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_session_archive_user"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_session_archive_employee"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_session_archive_thread"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_session_archive"`);
  }
}
