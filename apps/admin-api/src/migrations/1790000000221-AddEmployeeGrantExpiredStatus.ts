import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R344 切片 A · 员工授权生命周期 v1（契约 `docs/plan/employee-grant-lifecycle-v1.md`
 * §2.1 A-1）：给 `employee_grant.status` 增加 `expired` 终态。
 *
 * ## 为什么必须加（不是「等 cron 清」而是「根本没人清」）
 *
 * `employee_grant.status` 自 1790000000211 起只有 `active / revoked` 两个值，而
 * `expiry_at` 从 v1 就允许写入。到期后：
 *   · 用户侧读面 `findActiveForUser` 在内存里 fail-closed（403），业务上已失权；
 *   · 管理端 `list` 原样返回 DB `status='active'`，把过期行显示成「生效中」；
 *   · 部分唯一索引 `uq_employee_grant_active (employee_id, principal_kind,
 *     COALESCE(principal_ref, user_id::text)) WHERE status='active'` 继续被过期行
 *     占位 ⇒ 同一用户重新授权会撞 23505（单条 409）或被批量路径算成 skipped。
 * 加一个**系统终止态** `expired` 后，到期行可以退出 active 槽位、保留审计痕迹，
 * 同一用户立即可重新授权；管理员主动收回仍用 `revoked`，两者语义不混。
 *
 * 依据 D-28（离职授权失效）与 R1 `clearGrant` + `grantMessage` 的「到期即撤权」、
 * R6 `ownerLifecycleEvents` 的「过期即断连并失效令牌」语义（只借思路，不复制代码）。
 *
 * ## 约束口径
 *
 *  · `chk_employee_grant_status`：`status IN ('active','revoked','expired')`；
 *  · `chk_employee_grant_revoked_ts`：
 *      active            ⇒ `revoked_at IS NULL`
 *      revoked / expired ⇒ `revoked_at IS NOT NULL`
 *    `expired` 行要求 `revoked_at` 非空，是为了让「授权何时终止」只有一个可读时刻
 *    （系统到期时写 `revoked_at = expiry_at`，见服务层懒失效/清扫），避免读面为了
 *    过期行再引入第二套时间列。
 *
 * ## 幂等与回滚
 *
 * up：先 `DROP CONSTRAINT IF EXISTS` 再 `ADD CONSTRAINT`，重复执行收敛到同一终态；
 * 纯约束变更，不改任何业务行、不新增索引/列。
 * down：旧约束无法表达 `expired`，故先把 `status='expired'` 的行转 `status='revoked'`、
 * `revoked_at=COALESCE(revoked_at, expiry_at, now())`（保留原终止时刻；两者都空才取
 * now()），再按相反顺序恢复旧两条约束。第二次 revert 时 UPDATE 命中 0 行、DROP/ADD
 * 仍幂等，可重复执行。
 */
export class AddEmployeeGrantExpiredStatus1790000000221 implements MigrationInterface {
  name = "AddEmployeeGrantExpiredStatus1790000000221";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_grant" DROP CONSTRAINT IF EXISTS "chk_employee_grant_status"`,
    );
    await queryRunner.query(`
      ALTER TABLE "employee_grant"
        ADD CONSTRAINT "chk_employee_grant_status"
        CHECK ("status" IN ('active', 'revoked', 'expired'))
    `);

    await queryRunner.query(
      `ALTER TABLE "employee_grant" DROP CONSTRAINT IF EXISTS "chk_employee_grant_revoked_ts"`,
    );
    await queryRunner.query(`
      ALTER TABLE "employee_grant"
        ADD CONSTRAINT "chk_employee_grant_revoked_ts" CHECK (
          ("status" = 'active' AND "revoked_at" IS NULL)
          OR ("status" IN ('revoked', 'expired') AND "revoked_at" IS NOT NULL)
        )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 旧值域无法表达 expired：先降级为 revoked，并保证 revoked_at 非空。
    // 优先沿用原 revoked_at，其次 expiry_at（系统终止时刻），最后才 now()。
    await queryRunner.query(`
      UPDATE "employee_grant"
         SET "status" = 'revoked',
             "revoked_at" = COALESCE("revoked_at", "expiry_at", now()),
             "updated_at" = now()
       WHERE "status" = 'expired'
    `);

    await queryRunner.query(
      `ALTER TABLE "employee_grant" DROP CONSTRAINT IF EXISTS "chk_employee_grant_revoked_ts"`,
    );
    await queryRunner.query(`
      ALTER TABLE "employee_grant"
        ADD CONSTRAINT "chk_employee_grant_revoked_ts" CHECK (
          ("status" = 'active' AND "revoked_at" IS NULL)
          OR ("status" = 'revoked' AND "revoked_at" IS NOT NULL)
        )
    `);

    await queryRunner.query(
      `ALTER TABLE "employee_grant" DROP CONSTRAINT IF EXISTS "chk_employee_grant_status"`,
    );
    await queryRunner.query(`
      ALTER TABLE "employee_grant"
        ADD CONSTRAINT "chk_employee_grant_status"
        CHECK ("status" IN ('active', 'revoked'))
    `);
  }
}
