import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 19（w19-kill-switch）：Agent 全局紧急停机闸账本 `runtime_kill_switches`
 * （迁移时间戳 343）。
 *
 * 一行 = 一个作用域的闸状态：
 *  - `scope` ∈ `global | project`；`scopeId` 为 varchar(128) 可空；
 *  - `paused` 默认 false，`reason` / `by` 记最近一次操作；
 *  - 唯一约束 (scope, scopeId)：**global 的 scopeId 归一为空串**（不是 NULL）——
 *    PG 唯一约束把多个 NULL 视为互不相等，空串才能拦住重复 global 行；
 *  - index (scope) 供按作用域取状态。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）；
 * 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行。
 */
export class CreateRuntimeKillSwitches1790000000343 implements MigrationInterface {
  name = "CreateRuntimeKillSwitches1790000000343";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "runtime_kill_switches" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scope" varchar(16) NOT NULL,
        "scopeId" varchar(128) NULL,
        "paused" boolean NOT NULL DEFAULT false,
        "reason" text NOT NULL,
        "by" varchar(128) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_runtime_kill_switches_scope_scope_id" UNIQUE ("scope", "scopeId"),
        CONSTRAINT "chk_runtime_kill_switches_scope"
          CHECK ("scope" IN ('global', 'project')),
        CONSTRAINT "chk_runtime_kill_switches_scope_id"
          CHECK (
            ("scope" = 'global' AND COALESCE("scopeId", '') = '')
            OR ("scope" = 'project' AND "scopeId" IS NOT NULL AND "scopeId" <> '')
          )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_runtime_kill_switches_scope"
        ON "runtime_kill_switches" ("scope")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_runtime_kill_switches_scope"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "runtime_kill_switches"`);
  }
}
