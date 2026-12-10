import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R287-C · Phase 1 3b-3：`agent_thread` 支持**系统主体**线程（`employee_run` 真实路径落锚点）。
 *
 * ## 为什么必须改表（不能靠应用层绕）
 *
 * 迁移 211 给 `agent_thread` 建的 `user_id` 是 `int NOT NULL REFERENCES users(id)`，
 * 语义是「员工 × 使用者」的一行锚点。而 `employee_run`（无人值守定时执行）是
 * **系统主体**发起：它没有登录用户，`employee_sessions` 的 `createdBy` 是
 * `system:employee_trigger`。若不给系统主体留位置，`EmployeeRunService.execute`
 * 就无法在建会话后落一行 thread 锚点 ⇒ 会话级 S（会话授予）永远只能走「调用方
 * 每次重传」的过渡形态，`agent_thread` 在真实运行路径上**一行都不会有**。
 *
 * ## 方案：`principal_kind` 判别列（不是把 user_id 一放了之）
 *
 * 只把 `user_id` 放宽为可空，等于允许「user 线程没有 user」这种无判据的脏行；
 * 下一读面根本分不清「NULL = 系统主体」还是「NULL = 写入疏漏」。因此同批加
 * 判别列 `principal_kind`：
 *
 *   · `principal_kind='user'`   ⇒ **必须** `user_id IS NOT NULL`（存量行全部落在这一支）；
 *   · `principal_kind='system'` ⇒ **必须** `user_id IS NULL`（系统主体无 users 行）。
 *
 * 两条约束合成**一条** CHECK `chk_thread_user_by_principal`：它同时封闭了
 * `principal_kind` 的值域（任何第三个取值都不满足任一分支，写不进去），因此
 * 不需要再单开一条 `IN ('user','system')` 的 CHECK——两条 CHECK 表达同一件事
 * 会让「约束漂移」多一个面。`DEFAULT 'user'` 让存量行零回填即语义正确。
 *
 * ## 幂等与回滚
 *
 * up：`ADD COLUMN IF NOT EXISTS` → `ALTER COLUMN ... DROP NOT NULL`（重复执行无副作用，
 * PG 的 DROP NOT NULL 对已是可空的列是 no-op）→ `DROP CONSTRAINT IF EXISTS` +
 * `ADD CONSTRAINT`（PG 无 ADD CONSTRAINT IF NOT EXISTS，先删再建收敛到同一终态）。
 *
 * down：**必须先清掉系统主体行**再恢复 `user_id NOT NULL`——这些行的 `user_id`
 * 是 NULL，旧约束下无法表达（先例：迁移 214 的 down 同样先改数据再恢复严格约束）。
 * 回滚路径丢的是「系统主体会话锚点」这一事实，业务会话行（`agent_sessions`）不受
 * 影响；重放 up 后新会话会重新落锚点。ORDER 不可换：先清行 → 删约束 → 删列 →
 * 恢复 NOT NULL，否则 `SET NOT NULL` 会因存量 NULL 行失败。down 可重复执行
 * （第二次删 0 行、DROP/ADD 幂等）。
 */
export class AddThreadSystemPrincipal1790000000217 implements MigrationInterface {
  name = "AddThreadSystemPrincipal1790000000217";

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 判别列：存量行默认 'user'（零回填；PG 11+ 常量默认属 catalog-only）。
    await queryRunner.query(
      `ALTER TABLE "agent_thread" ADD COLUMN IF NOT EXISTS "principal_kind" varchar(16) NOT NULL DEFAULT 'user'`,
    );
    // 系统主体没有 users 行：放宽 NOT NULL（幂等：已是可空时是 no-op）。
    await queryRunner.query(
      `ALTER TABLE "agent_thread" ALTER COLUMN "user_id" DROP NOT NULL`,
    );
    // 先删再建（PG 无 ADD CONSTRAINT IF NOT EXISTS）。判据同时封闭 principal_kind 值域。
    await queryRunner.query(
      `ALTER TABLE "agent_thread" DROP CONSTRAINT IF EXISTS "chk_thread_user_by_principal"`,
    );
    await queryRunner.query(`
      ALTER TABLE "agent_thread"
        ADD CONSTRAINT "chk_thread_user_by_principal" CHECK (
          ("principal_kind" = 'user' AND "user_id" IS NOT NULL)
          OR ("principal_kind" = 'system' AND "user_id" IS NULL)
        )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 旧约束（user_id NOT NULL）无法表达系统主体行：**只在 down 时**清理这类行。
    // up 不回填、不触碰任何业务行（214 同款纪律）。DO 包裹让重复 down 时
    // （列已被上一次删掉）不因「列不存在」报错——down 必须可重复执行。
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'agent_thread' AND column_name = 'principal_kind'
        ) THEN
          DELETE FROM "agent_thread" WHERE "principal_kind" = 'system';
        END IF;
      END $$
    `);
    await queryRunner.query(
      `ALTER TABLE "agent_thread" DROP CONSTRAINT IF EXISTS "chk_thread_user_by_principal"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_thread" DROP COLUMN IF EXISTS "principal_kind"`,
    );
    // 恢复严格约束：须在删列、清行之后（顺序不可换）。
    await queryRunner.query(
      `ALTER TABLE "agent_thread" ALTER COLUMN "user_id" SET NOT NULL`,
    );
  }
}
