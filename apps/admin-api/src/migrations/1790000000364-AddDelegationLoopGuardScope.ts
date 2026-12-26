import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R71（Wave 34）：`pair_loop_guards` 的 scope 值域放宽，加入 `delegation`。
 *
 * 回环防护新增第三个作用域：员工委派链的**链路闸门**——同一条链里同一
 * `(chainRootId, fromEmployeeId)` 第 2 次出现即拦（与时间无关，见
 * `loop-guard.service.ts` 的 `CHAIN_HIT_SQL`）。窗口计数仍作第二道。
 *
 * ## 写法
 *
 * CHECK 约束无法原地「加值」，只能先 `DROP CONSTRAINT IF EXISTS` 再 `ADD`
 * （照 1790000000335 的 DDL 口径）。先删后加本身即幂等：重复执行时前一句先移除
 * 上一轮加的同名约束，后一句不会撞名。**不要**改成 `ADD CONSTRAINT IF NOT EXISTS`
 * ——PG 没有这个语法；也不能只 `ADD` 不删，旧的两值约束会继续拦下 delegation 行。
 *
 * down 回到两值域：回滚前必须先清掉 scope='delegation' 的行，否则 ADD 旧 CHECK
 * 会因既有行违约失败（fail-closed，比静默丢数据好）。
 */
export class AddDelegationLoopGuardScope1790000000364 implements MigrationInterface {
  name = "AddDelegationLoopGuardScope1790000000364";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "pair_loop_guards" DROP CONSTRAINT IF EXISTS "chk_pair_loop_guards_scope"`,
    );
    await queryRunner.query(`
      ALTER TABLE "pair_loop_guards"
        ADD CONSTRAINT "chk_pair_loop_guards_scope"
        CHECK ("scope" IN ('a2a', 'automation', 'delegation'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "pair_loop_guards" DROP CONSTRAINT IF EXISTS "chk_pair_loop_guards_scope"`,
    );
    await queryRunner.query(`
      ALTER TABLE "pair_loop_guards"
        ADD CONSTRAINT "chk_pair_loop_guards_scope"
        CHECK ("scope" IN ('a2a', 'automation'))
    `);
  }
}
