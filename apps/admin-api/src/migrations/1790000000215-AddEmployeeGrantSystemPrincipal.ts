import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R287-B · Phase 1 3b-3：给 `employee_grant` 落「系统主体」维度（ADR-047 §2.1 /
 * §4「system:schedule 作为合法 subject 进入 G 层」）。
 *
 * ## 为什么要有独立的主体列
 *
 * 原先 `employee_grant` 只有 `user_id int NOT NULL`，一行授权只能表达「员工 × 使用者」。
 * Phase 1 过渡期让 `evaluateSystemEmployeeRun` 在内存里构造隐式 grant = E（员工当前
 * 发布能力集），于是「系统主体能做什么」不可管理、不可撤销、不可审计归因到授权行。
 * 本迁移把主体维度持久化：用户行保持原样（principal_kind='user' + user_id），
 * 系统行用 `principal_kind='system'` + `principal_ref='system:schedule'`，`user_id` 为 NULL。
 * R287-B 的另一条 data-only 迁移（1790000000216）回填存量 published 员工的 system 行。
 *
 * ## 列与约束
 *
 * - `principal_kind varchar(16) NOT NULL DEFAULT 'user'` + CHECK IN ('user','system')：
 *   存量行不改，默认 user（零回填）；
 * - `principal_ref varchar(64) NULL`：system 主体标识（如 `system:schedule`），user 行必须为 NULL；
 * - `user_id` 改可空（FK `→ users(id) ON DELETE CASCADE` 不变）：system 行没有使用者；
 * - CHECK `chk_employee_grant_principal`：主体一致性封闭——
 *   `(user 且 user_id 非空 且 principal_ref 空) OR (system 且 user_id 空 且 principal_ref 非空)`；
 * - 部分唯一索引重建：`uq_employee_grant_active` 从 `(employee_id, user_id) WHERE active`
 *   改为 `(employee_id, principal_kind, COALESCE(principal_ref, user_id::text)) WHERE active`。
 *   COALESCE 让 user 行继续按 `user_id::text` 竞争、system 行按 `principal_ref` 竞争，
 *   同一员工可以同时有一条 user grant 和一条 system grant（不同主体不互相占位）。
 *
 * ## D-42 收窄触发器口径（已核对，本迁移不改函数体）
 *
 * R282 迁移 211 的 `employee_grant_narrowing_guard` **不引用 `user_id`**：它按
 * `NEW."employee_id"` 取员工当前发布版本的 capability_set 作 E，校验
 * `capability_subset ⊆ E`、父链、scope_json 包含关系。故 system 行天然受同一把 E 收窄闸
 * 约束（空子集仍 = 不额外收窄），无需 CREATE OR REPLACE FUNCTION 或重建触发器。
 * 真 PG 用例会显式断言「system 行写越岗 capability → ACF42」，防止后续改动破坏该口径。
 *
 * ## 幂等与回滚
 *
 * up：`ALTER TABLE ... ADD COLUMN IF NOT EXISTS` ×2、`ALTER COLUMN ... DROP NOT NULL`、
 * `DROP CONSTRAINT IF EXISTS` + `ADD CONSTRAINT` ×2、`DROP INDEX IF EXISTS` +
 * `CREATE UNIQUE INDEX IF NOT EXISTS`。重复执行收敛到同一终态。
 * down：先删 system 主体行（旧 schema 没有主体列，这些行无法表达；data-only 216 的 down
 * 会先删 system:schedule 行，这里兜底删所有 system 行），恢复 `user_id NOT NULL`、
 * 旧部分唯一索引，再 DROP 两列与两个 CHECK。重复 revert 安全。
 */
export class AddEmployeeGrantSystemPrincipal1790000000215 implements MigrationInterface {
  name = "AddEmployeeGrantSystemPrincipal1790000000215";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_grant"
        ADD COLUMN IF NOT EXISTS "principal_kind" varchar(16) NOT NULL DEFAULT 'user'
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_grant"
        ADD COLUMN IF NOT EXISTS "principal_ref" varchar(64) NULL
    `);
    // system 行没有 user_id；先放开 NOT NULL，再加主体一致性 CHECK。
    await queryRunner.query(
      `ALTER TABLE "employee_grant" ALTER COLUMN "user_id" DROP NOT NULL`,
    );

    await queryRunner.query(
      `ALTER TABLE "employee_grant" DROP CONSTRAINT IF EXISTS "chk_employee_grant_principal_kind"`,
    );
    await queryRunner.query(`
      ALTER TABLE "employee_grant"
        ADD CONSTRAINT "chk_employee_grant_principal_kind"
        CHECK ("principal_kind" IN ('user', 'system'))
    `);

    await queryRunner.query(
      `ALTER TABLE "employee_grant" DROP CONSTRAINT IF EXISTS "chk_employee_grant_principal"`,
    );
    await queryRunner.query(`
      ALTER TABLE "employee_grant"
        ADD CONSTRAINT "chk_employee_grant_principal" CHECK (
          ("principal_kind" = 'user' AND "user_id" IS NOT NULL AND "principal_ref" IS NULL)
          OR ("principal_kind" = 'system' AND "user_id" IS NULL AND "principal_ref" IS NOT NULL)
        )
    `);

    // 先 DROP 旧定义，再 CREATE IF NOT EXISTS：同名索引的定义必须被替换，
    // 单独 CREATE UNIQUE INDEX IF NOT EXISTS 会命中旧定义而静默跳过。
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_employee_grant_active"`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_grant_active"
        ON "employee_grant"
        ("employee_id", "principal_kind", COALESCE("principal_ref", "user_id"::text))
        WHERE "status" = 'active'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 旧 schema 的 user_id NOT NULL 无法表达 system 行；先兜底清理（幂等）。
    // 第二次 revert 时 principal_kind 已删除，用 DO 块判列存在避免 42703。
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name = 'employee_grant' AND column_name = 'principal_kind'
        ) THEN
          DELETE FROM "employee_grant" WHERE "principal_kind" = 'system';
        END IF;
      END
      $$
    `);

    await queryRunner.query(`DROP INDEX IF EXISTS "uq_employee_grant_active"`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_grant_active"
        ON "employee_grant" ("employee_id", "user_id")
        WHERE "status" = 'active'
    `);

    await queryRunner.query(
      `ALTER TABLE "employee_grant" DROP CONSTRAINT IF EXISTS "chk_employee_grant_principal"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_grant" DROP CONSTRAINT IF EXISTS "chk_employee_grant_principal_kind"`,
    );

    await queryRunner.query(
      `ALTER TABLE "employee_grant" ALTER COLUMN "user_id" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_grant" DROP COLUMN IF EXISTS "principal_ref"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_grant" DROP COLUMN IF EXISTS "principal_kind"`,
    );
  }
}
