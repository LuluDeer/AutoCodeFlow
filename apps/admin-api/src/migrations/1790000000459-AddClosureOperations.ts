import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 60 / R16 净室借鉴：受控数据导出/销毁（closure）操作账本 + 已退役主体写入栅栏。
 *
 * ## 表 `closure_operations`
 *
 * 一行 = 一次人显式发起的导出/销毁操作，绑定一个主体（subjectType + subjectKey）与
 * 一条检查点链：
 *  - `idempotencyKey` 唯一：同键同内容返回同一操作（重复点击不产生第二次删除）；
 *  - `checkpoints` jsonb：每步 { done, at, counts, error }，失败恢复沿原操作继续；
 *  - `backupRef`：首份备份占位，只允许从 NULL 写一次（条件 UPDATE），绝不覆盖；
 *  - `doneAt` 条件更新（IS NULL）即原子完成标记；CHECK 约束保证
 *    `state='completed'` ⇔ `doneAt IS NOT NULL`，不存在「已写 done 却仍 running」的中间态；
 *  - 索引 `idx_closure_operations_subject_state` 服务「同主体是否已有完成/进行中操作」读路径。
 *
 * ## 已退役主体写入栅栏（DB 触发器）
 *
 * 主体完成 delete closure 后，`memory` / `kb_docs` / `task_executions` 上针对该主体的
 * INSERT/UPDATE 在 **BEFORE ROW** 触发器里被拒绝（P0001）：迟到批次、第二条连接或
 * 后台任务无法把已销毁主体的数据回灌进来。triggers 只读 closure_operations 的
 * `kind='delete' AND state='completed'` 行，没有常开后门；属主/超管可 DISABLE TRIGGER，
 * 这是 PG 固有边界，与 audit_logs 防篡改守卫同口径。
 *
 * ## 幂等与 down 对称
 *
 * up 全部 IF NOT EXISTS / CREATE OR REPLACE / DROP TRIGGER IF EXISTS 后再建；
 * down 逆序拆触发器、函数、索引、表，可重复执行。
 */
export class AddClosureOperations1790000000459 implements MigrationInterface {
  name = "AddClosureOperations1790000000459";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "closure_operations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "kind" varchar(16) NOT NULL,
        "subjectType" varchar(16) NOT NULL,
        "subjectKey" varchar(128) NOT NULL,
        "state" varchar(16) NOT NULL DEFAULT 'running',
        "checkpoints" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "backupRef" varchar(256) NULL,
        "idempotencyKey" varchar(128) NOT NULL,
        "summary" jsonb NULL,
        "generation" integer NOT NULL DEFAULT 1,
        "doneAt" timestamptz NULL,
        "createdBy" integer NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_closure_operations_idempotency" UNIQUE ("idempotencyKey"),
        CONSTRAINT "chk_closure_operations_kind" CHECK ("kind" IN ('export', 'delete')),
        CONSTRAINT "chk_closure_operations_subject_type" CHECK ("subjectType" IN ('user', 'employee', 'task')),
        CONSTRAINT "chk_closure_operations_state" CHECK ("state" IN ('running', 'completed', 'failed')),
        CONSTRAINT "chk_closure_operations_done_at" CHECK (("state" = 'completed') = ("doneAt" IS NOT NULL)),
        CONSTRAINT "chk_closure_operations_generation" CHECK ("generation" >= 1)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_closure_operations_subject_state"
        ON "closure_operations" ("subjectType", "subjectKey", "state")
    `);

    // ── 已退役主体写入栅栏：memory（user / employee 两种主体列） ──
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION closure_subject_fence_memory() RETURNS trigger AS $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM "closure_operations" c
          WHERE c."kind" = 'delete'
            AND c."state" = 'completed'
            AND (
              (c."subjectType" = 'user'
                AND NEW."owner_user_id" IS NOT NULL
                AND NEW."owner_user_id"::text = c."subjectKey")
              OR (c."subjectType" = 'employee'
                AND NEW."employee_id" IS NOT NULL
                AND NEW."employee_id"::text = c."subjectKey")
            )
        ) THEN
          RAISE EXCEPTION 'subject is retired: write fenced by closure operation'
            USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_closure_fence_memory ON "memory"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER trg_closure_fence_memory
      BEFORE INSERT OR UPDATE ON "memory"
      FOR EACH ROW EXECUTE FUNCTION closure_subject_fence_memory()
    `);

    // ── 已退役主体写入栅栏：kb_docs（user） ──
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION closure_subject_fence_kb_docs() RETURNS trigger AS $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM "closure_operations" c
          WHERE c."kind" = 'delete'
            AND c."state" = 'completed'
            AND c."subjectType" = 'user'
            AND c."subjectKey" = NEW."ownerUserId"::text
        ) THEN
          RAISE EXCEPTION 'subject is retired: write fenced by closure operation'
            USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_closure_fence_kb_docs ON "kb_docs"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER trg_closure_fence_kb_docs
      BEFORE INSERT OR UPDATE ON "kb_docs"
      FOR EACH ROW EXECUTE FUNCTION closure_subject_fence_kb_docs()
    `);

    // ── 已退役主体写入栅栏：task_executions（task） ──
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION closure_subject_fence_task_executions() RETURNS trigger AS $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM "closure_operations" c
          WHERE c."kind" = 'delete'
            AND c."state" = 'completed'
            AND c."subjectType" = 'task'
            AND c."subjectKey" = NEW."taskId"::text
        ) THEN
          RAISE EXCEPTION 'subject is retired: write fenced by closure operation'
            USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_closure_fence_task_executions ON "task_executions"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER trg_closure_fence_task_executions
      BEFORE INSERT OR UPDATE ON "task_executions"
      FOR EACH ROW EXECUTE FUNCTION closure_subject_fence_task_executions()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 逆序回收：先摘触发器再删函数，最后拆索引与表；均 IF EXISTS（重复 revert 无副作用）。
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_closure_fence_task_executions ON "task_executions"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS closure_subject_fence_task_executions()`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_closure_fence_kb_docs ON "kb_docs"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS closure_subject_fence_kb_docs()`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_closure_fence_memory ON "memory"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS closure_subject_fence_memory()`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_closure_operations_subject_state"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "closure_operations"`);
  }
}
